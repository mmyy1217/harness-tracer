"""Read observable TileLang activity from the project's public evidence files."""
import hashlib
import json
import math

from .history import history_rows, host_receipts
from .transcript import safe_details
from .contracts import parse_aware_iso_instant


HOST_SESSION_SCHEMA = "tilelang-harness/host-session@1"


def native_activity(project):
    """Project each recorded clock separately. Never infer elapsed time across hosts."""
    spans = {}
    gaps = []
    markers = []
    host_runs = set()
    bench_runs = set()
    session_bindings = {}
    receipts = {}
    observed_sessions = set()

    def consume(event, path, source, run):
        span_id = event.get("span_id")
        if not isinstance(span_id, str) or not span_id:
            raise ValueError("missing span_id")
        key = (path.relative_to(project).as_posix(), span_id)
        row = spans.setdefault(key, dict(run=run, source=source, span_id=span_id))
        for name in ("started_at", "ended_at", "clock_domain", "phase", "activity", "status", "tool",
                     "case", "candidate_id", "evaluation_id", "planned_run", "strategy_id", "declaration_sha256", "public_summary", "session_id", "time_basis"):
            if isinstance(event.get(name), str):
                row[name] = event[name]
        # Never import arbitrary raw Codex fields, including aggregated_output.
        if source in ("codex_exec", "pi_exec", "claude_exec", "agy_exec") and event.get("tool") == "command_execution":
            row.update(safe_details(event))
            if event.get("binding_checked") is True:
                row["binding_checked"] = True
            if "recovery_verified" in event:
                row["recovery_verified"] = event["recovery_verified"]
        cmd = event.get("command")
        if isinstance(cmd, list) and all(isinstance(arg, str) for arg in cmd):
            row["command"] = cmd
        duration = event.get("duration_s")
        if type(duration) in (int, float) and math.isfinite(duration) and duration >= 0:
            row["duration_s"] = duration
        if type(event.get("exit_code")) is int:
            row["exit_code"] = event["exit_code"]

    def inspect(row, path):
        if not isinstance(row, dict):
            raise ValueError("expected a record")
        if path.name == "timeline.jsonl":
            consume(row, path, "supervise", row.get("run") or path.parent.name)
            return
        ev = row.get("response")
        if not isinstance(ev, dict):
            return
        op = ev.get("operation")
        run = path.parent.name
        if op in ("activity_start", "activity_end"):
            consume(ev, path, "host", run)
        status = ev.get("phase_trace")
        if isinstance(status, dict) and isinstance(status.get("host_session_id"), str):
            session_bindings.setdefault(run, set()).add(status["host_session_id"])
        if isinstance(status, dict) and status.get("enabled") is not False:
            capture = status.get("host_capture")
            if capture == "pending":
                if run not in receipts:
                    receipts[run] = host_receipts(path.parent / "host-capture.jsonl")
                capture = receipts[run].get(ev.get("evaluation_id"), capture)
            if capture in ("pending", "unavailable", "session_unavailable", "scope_mismatch"):
                gaps.append(dict(run=run, evaluation_id=ev.get("evaluation_id"), detail=capture,
                                 message="宿主采集待完成" if capture == "pending" else "宿主采集失败"))
            elif status.get("host_session_id") or capture in ("imported", "host_log_not_attached"):
                bench_runs.add(run)
            if status.get("dropped_events"):
                gaps.append(dict(run=run, message="阶段记录写入失败", detail=status.get("first_gap")))

    def inspect_session(path):
        details = {}
        sidecar = path.with_suffix(".tools.json")
        if sidecar.is_file() and not sidecar.is_symlink():
            try:
                data = json.loads(sidecar.read_bytes())
                if (data["schema"] != "tilelang-harness/tool-details@1"
                        or data["journal_sha256"] != hashlib.sha256(path.read_bytes()).hexdigest()
                        or not isinstance(data["calls"], dict)):
                    raise ValueError()
                # Legacy sidecars remain readable, but cannot establish export identity.
                with path.open("rb") as receipt:
                    last = None
                    for last in receipt:
                        pass
                export = json.loads(last or b"{}").get("export_sha256")
                if export and data.get("export_sha256") != export:
                    raise ValueError("wrong export")
                if not export:
                    gaps.append(dict(source=sidecar.name, message="旧版补录缺少会话摘要，未核实"))
                details = data["calls"]
            except (KeyError, TypeError, OSError, ValueError):
                gaps.append(dict(source=sidecar.name, message="工具详情与原会话不匹配"))
        with path.open("rb") as stream:
            raw = stream.readline()
            if not raw.endswith(b"\n"):
                return
            header = json.loads(raw)
            if (header.get("schema") != HOST_SESSION_SCHEMA or header.get("operation") != "session_start"
                    or header.get("project") != project.name or header.get("source") not in ("codex_exec", "pi_exec", "claude_exec", "agy_exec")
                    or header.get("time_basis") != "launcher_receive" or not isinstance(header.get("clock_domain"), str)):
                raise ValueError("invalid host session header")
            for n, raw in enumerate(stream, 2):
                if not raw.endswith(b"\n"):
                    break
                try:
                    record = json.loads(raw)
                    operation = record.get("operation")
                    if record.get("schema") != HOST_SESSION_SCHEMA:
                        continue
                    if operation in ("turn_start", "message_received"):
                        if parse_aware_iso_instant(record.get("at")) is None:
                            raise ValueError("missing event time")
                        marker = dict(source=header["source"], session_id=path.stem, sequence=n, operation=operation,
                                      at=record["at"], clock_domain=header["clock_domain"])
                        text = record.get("public_text")
                        if isinstance(text, str) and text:
                            marker.update(public_text=text[:16384],
                                          truncated=record.get("truncated") is True or len(text) > 16384)
                        markers.append(marker)
                        continue
                    if operation not in ("tool_start", "tool_end"):
                        continue
                    if parse_aware_iso_instant(record.get("at")) is None:
                        raise ValueError("missing launcher timestamp")
                    timestamp = "started_at" if operation == "tool_start" else "ended_at"
                    event = dict(record, session_id=path.stem, clock_domain=header["clock_domain"],
                                 time_basis=header["time_basis"], **{timestamp: record["at"]})
                    extra = details.get(record.get("span_id"))
                    if operation == "tool_end" and isinstance(extra, dict):
                        event["recovery_verified"] = bool(export)
                        for name in ("command_text", "cwd", "stdout", "stderr", "combined_output", "details_redacted", "details_truncated"):
                            if name in extra:
                                event.setdefault(name, extra[name])
                    consume(event, path, header["source"], None)
                    key = (path.relative_to(project).as_posix(), event["span_id"])
                    spans[key].setdefault("sequence", n)
                    observed_sessions.add(path.stem)
                except (TypeError, ValueError, KeyError, AttributeError):
                    gaps.append(dict(source=path.name, line=n, message="Agent 活动记录无法读取"))

    for pattern in ("runs/*/history.jsonl", "supervision/*/timeline.jsonl", "runs/*/host-events/*.json", "host-sessions/*.jsonl"):
        for path in sorted(project.glob(pattern)):
            if not path.is_file() or path.resolve() != path:
                continue
            try:
                if path.parent.name == "host-sessions":
                    inspect_session(path)
                    continue
                if path.suffix == ".json":
                    data = json.loads(path.read_bytes())
                    run = path.parent.parent.name
                    for event in data["calls"].values():
                        consume(event, path, "codex", run)
                    for gap in data.get("gaps", []):
                        gaps.append(dict(run=run, message="宿主记录不完整", detail=gap))
                    if data["calls"]:
                        host_runs.add(run)
                    continue
                for n, _, row in history_rows(path):
                    try:
                        inspect(row, path)
                    except (TypeError, ValueError, KeyError, AttributeError):
                        gaps.append(dict(source=str(path.relative_to(project)), line=n, message="记录无法读取"))
            except (OSError, ValueError, TypeError, AttributeError, KeyError):
                gaps.append(dict(source=str(path.relative_to(project)), message="活动文件无法读取"))
    host_runs.update(run for run, bound in session_bindings.items() if bound & observed_sessions)
    for run in sorted(bench_runs - host_runs):
        gaps.append(dict(run=run, message="尚无宿主工具记录"))
    for key, row in spans.items():
        if not row.get("clock_domain"):
            row["clock_domain"] = "unknown:" + key[0]
        if parse_aware_iso_instant(row.get("started_at")) is None:
            gaps.append(dict(run=row["run"], message="活动缺少开始时间"))
    alignments = []
    for path in sorted((project / "clock-alignments").glob("*.json")):
        try:
            if path.resolve() != path or path.stat().st_size > 4096:
                raise ValueError()
            sample = json.loads(path.read_bytes())
            if sample["schema"] == "tilelang-harness/clock-failure@1":
                gaps.append(dict(source=path.name, message="跨机时钟校准失败", reason="clock_calibration_failed",
                                 detail=sample.get("reason"), at=sample.get("at")))
                continue
            if sample["schema"] != "tilelang-harness/clock-alignment@1":
                continue
            source, target = sample["source_clock"], sample["target_clock"]
            if not all(isinstance(c, str) and c.startswith("host:") for c in (source, target)) or source == target:
                raise ValueError()
            a, b, c, d = map(int, sample["timestamps_ns"])
            lo, hi = a - b, d - c
            if (hi < lo or c < b or d < a or str((lo + hi)//2) != sample["offset_ns"]
                    or str((hi - lo + 1)//2) != sample["uncertainty_ns"]):
                raise ValueError()
            alignments.append(dict(source_clock=source, target_clock=target, offset_ns=sample["offset_ns"],
                                   uncertainty_ns=sample["uncertainty_ns"], timestamps_ns=list(map(str, (a,b,c,d)))))
        except (OSError, TypeError, ValueError, KeyError):
            gaps.append(dict(source=path.name, message="跨机校准记录无效"))
    return {"spans": list(spans.values()), "gaps": gaps, "markers": markers, "alignments": alignments}
