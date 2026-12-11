"""Read observable TileLang activity from the project's public evidence files."""
import json
import math

from .contracts import parse_aware_iso_instant


HOST_SESSION_SCHEMA = "tilelang-harness/host-session@1"


def native_activity(project):
    """Project each recorded clock separately. Never infer elapsed time across hosts."""
    spans = {}
    gaps = []
    host_runs = set()
    bench_runs = set()
    session_bindings = {}
    observed_sessions = set()

    def consume(event, path, source, run):
        span_id = event.get("span_id")
        if not isinstance(span_id, str) or not span_id:
            raise ValueError("missing span_id")
        key = (path.relative_to(project).as_posix(), span_id)
        row = spans.setdefault(key, dict(run=run, source=source, span_id=span_id))
        for name in ("started_at", "ended_at", "clock_domain", "phase", "activity", "status", "tool",
                     "case", "candidate_id", "evaluation_id", "public_summary", "session_id", "time_basis"):
            if isinstance(event.get(name), str):
                row[name] = event[name]
        # Only the safe command projection from the Harness activity producer.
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
        if op in ("bench", "probe", "freeze", "evaluation_start", "bench_phase_start", "bench_phase_end"):
            bench_runs.add(run)
        if op in ("activity_start", "activity_end"):
            consume(ev, path, "host", run)
        status = ev.get("phase_trace")
        if isinstance(status, dict) and isinstance(status.get("host_session_id"), str):
            session_bindings.setdefault(run, set()).add(status["host_session_id"])
        if isinstance(status, dict) and (status.get("dropped_events") or status.get("enabled") is False):
            message = "阶段计时已关闭" if status.get("enabled") is False else "阶段记录写入失败"
            gaps.append(dict(run=run, message=message, detail=status.get("first_gap")))

    def inspect_session(path):
        with path.open("rb") as stream:
            raw = stream.readline()
            if not raw.endswith(b"\n"):
                return
            header = json.loads(raw)
            if (header.get("schema") != HOST_SESSION_SCHEMA or header.get("operation") != "session_start"
                    or header.get("project") != project.name or header.get("source") != "codex_exec"
                    or header.get("time_basis") != "launcher_receive" or not isinstance(header.get("clock_domain"), str)):
                raise ValueError("invalid Codex host session header")
            for n, raw in enumerate(stream, 2):
                if not raw.endswith(b"\n"):
                    break
                try:
                    record = json.loads(raw)
                    operation = record.get("operation")
                    if record.get("schema") != HOST_SESSION_SCHEMA or operation not in ("tool_start", "tool_end"):
                        continue
                    if parse_aware_iso_instant(record.get("at")) is None:
                        raise ValueError("missing launcher timestamp")
                    timestamp = "started_at" if operation == "tool_start" else "ended_at"
                    event = dict(record, session_id=path.stem, clock_domain=header["clock_domain"],
                                 time_basis=header["time_basis"], **{timestamp: record["at"]})
                    consume(event, path, "codex_exec", None)
                    observed_sessions.add(path.stem)
                except (TypeError, ValueError, KeyError, AttributeError):
                    gaps.append(dict(source=path.name, line=n, message="Codex 活动记录无法读取"))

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
                with path.open("rb") as stream:
                    for n, raw in enumerate(stream, 1):
                        if not raw.endswith(b"\n"):
                            break
                        try:
                            inspect(json.loads(raw), path)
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
    return {"spans": list(spans.values()), "gaps": gaps}
