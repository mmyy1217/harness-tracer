"""Optional, read-only wall-time evidence for legacy Whitebox exports."""
from collections import defaultdict

from .contracts import parse_aware_iso_instant as instant
from .tilelang_history import _native_history, _RUN_SLUG


def attach_history(doc, rows, project):
    """Only open files discovered under the explicit CLI root, never snapshot paths."""
    root = project.resolve(strict=True)
    if root.name != doc["project"] or not (root / "runs").is_dir():
        raise ValueError("--history-dir must point to the matching harness project directory")
    by_run = defaultdict(dict)
    for row in rows:
        if isinstance(row.get("run"), str) and row.get("generation", doc["generation"]) == doc["generation"]:
            by_run[row["run"]][row["evaluation_id"]] = row
    for path in (root / "runs").glob("*/history.jsonl"):
        run = path.parent.name
        if run not in by_run or not _RUN_SLUG.fullmatch(run) or path.resolve() != path or not path.is_file():
            continue
        starts, cases, terminals = defaultdict(list), defaultdict(list), defaultdict(list)
        # Older freeze_case receipts have no evaluation ID. Only associate a
        # contiguous batch ending in the exact freeze terminal from this export.
        freeze = []
        for line, _, record, op, data in _native_history(path, False):
            at = record.get("timestamp")
            if (instant(at) is None or data.get("run", run) != run or data.get("project", root.name) != root.name
                    or data.get("generation", doc["generation"]) != doc["generation"]):
                freeze.clear()
                continue
            key = data.get("evaluation_id")
            if not key and op == "freeze_case" and isinstance(data.get("case"), str):
                freeze.append((at, data["case"], line))
                continue
            if not key and op == "freeze":
                for row in by_run[run].values():
                    if row.get("evaluation_kind") == "freeze" and row.get("recorded_at") == at and row["complete"]:
                        cases[row["evaluation_id"]] = freeze
            freeze = []
            if not isinstance(key, str) or key not in by_run[run]:
                continue
            if op == "evaluation_start":
                starts[key].append((at, line))
            elif op in ("bench", "probe", "freeze", "evaluation_interrupted"):
                terminals[key].append((at, line))
            elif op == "promote":
                by_run[run][key].setdefault("promotion_events", []).append(dict(
                    at=at, line=line, status="failed" if data.get("ok") is False else "completed",
                    promoted=data.get("promoted") is True))
            elif op == "bench_case" and isinstance(data.get("case"), str):
                cases[key].append((at, data["case"], line))

        for key, row in by_run[run].items():
            finish = row.get("recorded_at")
            if starts[key]:
                if len(starts[key]) != 1:
                    continue
                start, first = starts[key][0]
                if row["complete"]:
                    if len(terminals[key]) != 1 or terminals[key][0][0] != finish or terminals[key][0][1] <= first:
                        continue
                    if instant(start) > instant(finish):
                        continue
                elif terminals[key] or start != finish:
                    continue
                row.setdefault("started_at", start)
            if cases[key]:
                lo = instant(row.get("started_at"))
                hi = instant(finish) if row["complete"] else None
                row["case_checkpoints"] = [
                    dict(at=at, case=name, line=line) for at, name, line in cases[key]
                    if (lo is None or lo <= instant(at)) and (hi is None or instant(at) <= hi)
                    and name in row["case_status"]
                ]
