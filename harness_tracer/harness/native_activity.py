"""Read observable TileLang activity from the project's public evidence files."""
import json

from .contracts import parse_aware_iso_instant


def native_activity(project):
    """Project each recorded clock separately. Never infer elapsed time across hosts."""
    spans = {}
    gaps = []
    host_runs = set()
    bench_runs = set()

    def consume(event, path, source, run):
        span_id = event.get("span_id")
        if not isinstance(span_id, str) or not span_id:
            raise ValueError("missing span_id")
        key = (path.relative_to(project).as_posix(), span_id)
        row = spans.setdefault(key, dict(run=run, source=source, span_id=span_id))
        for name in ("started_at", "ended_at", "clock_domain", "phase", "activity", "status", "tool",
                     "case", "candidate_id", "evaluation_id", "public_summary"):
            if isinstance(event.get(name), str):
                row[name] = event[name]
        # Only the safe command projection from the Harness activity producer.
        cmd = event.get("command")
        if isinstance(cmd, list) and all(isinstance(arg, str) for arg in cmd):
            row["command"] = cmd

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
        if isinstance(status, dict) and (status.get("dropped_events") or status.get("enabled") is False):
            message = "阶段计时已关闭" if status.get("enabled") is False else "阶段记录写入失败"
            gaps.append(dict(run=run, message=message, detail=status.get("first_gap")))

    for pattern in ("runs/*/history.jsonl", "supervision/*/timeline.jsonl", "runs/*/host-events/*.json"):
        for path in sorted(project.glob(pattern)):
            if not path.is_file() or path.resolve() != path:
                continue
            try:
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
    for run in sorted(bench_runs - host_runs):
        gaps.append(dict(run=run, message="尚无宿主工具记录"))
    for key, row in spans.items():
        if not row.get("clock_domain"):
            row["clock_domain"] = "unknown:" + key[0]
        if parse_aware_iso_instant(row.get("started_at")) is None:
            gaps.append(dict(run=row["run"], message="活动缺少开始时间"))
    return {"spans": list(spans.values()), "gaps": gaps}
