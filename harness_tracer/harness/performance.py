"""Read TileLang measurement checkpoints for the existing comparison table."""

import json

from .tilelang_history import _matches_source


def measurement_matrix(project, candidates):
    if project.parent.name != ".tilelang-harness":
        return {}
    evaluations, rooflines, warnings = {}, [], []
    bindings = {(row.get("run"), row.get("evaluation_id")): cid for cid, candidate in candidates.items()
                for row in candidate.get("bench_results", [])}
    for path in sorted(project.glob("runs/*/history.jsonl")):
        if path.resolve() != path:
            continue
        run = path.parent.name
        with path.open("rb") as stream:
            for line, raw in enumerate(stream, 1):
                if not raw.endswith(b"\n"):
                    break
                try:
                    record = json.loads(raw)
                except (ValueError, RecursionError):
                    warnings.append(f"{run}:{line} 记录无法解析")
                    continue
                if not isinstance(record, dict) or record.get("schema") != "tilelang-harness/history@1":
                    continue
                data, args = record.get("response"), record.get("arguments")
                if not isinstance(data, dict) or not isinstance(args, dict):
                    continue
                op = data.get("operation") or args.get("operation")
                if op == "roofline":
                    rooflines.append(dict(run=run, response=data, arguments=args))
                    continue
                if op not in ("evaluation_start", "bench", "probe", "freeze", "bench_case", "freeze_case", "bench_phase_end"):
                    continue
                eid = data.get("evaluation_id")
                if not isinstance(eid, str):
                    if op not in ("bench", "probe", "freeze"):
                        continue
                    eid = f"history-line-{line}"
                if data.get("gate_rejected") or data.get("run", run) != run:
                    continue
                row = evaluations.setdefault((run, eid), dict(run=run, evaluation_id=eid, cases={},
                                          case_status={}, requested_out=[], complete=False))
                if isinstance(record.get("timestamp"), str):
                    row.setdefault("recorded_at", record["timestamp"])
                if op == "bench_phase_end":
                    name, state = data.get("case"), data.get("status")
                    if (isinstance(name, str) and state in ("failed", "interrupted")
                            and row["case_status"].get(name) != "measured"):
                        row["case_status"][name] = state
                        row["cases"].setdefault(name, {}).setdefault("failure", {"phase": data.get("phase"),
                                                                                "status": state})
                    continue
                if not data.get("evaluation_id") and bindings.get((run, None)):
                    candidate = candidates[bindings[run, None]]
                    if candidate.get("source_identity") == (data.get("candidate_files") or data.get("frozen_files")):
                        row["candidate_id"] = bindings[run, None]
                for k in ("device", "generation", "candidate_files", "candidate_id", "official_comparison", "timing_mode", "baseline_evaluation_id",
                          "evaluation_kind", "environment", "case_settings", "error", "ineligible_reasons"):
                    if k in data:
                        row[k] = data[k]
                if op in ("bench_case", "freeze_case"):
                    if isinstance(data.get("case"), str) and isinstance(data.get("data"), dict):
                        row["cases"][data["case"]] = data["data"]
                        row["case_status"][data["case"]] = "measured"
                    continue
                if isinstance(data.get("cases"), dict):
                    row["cases"].update(data["cases"])
                if isinstance(data.get("case_status"), dict):
                    row["case_status"].update(data["case_status"])
                if isinstance(data.get("missing_cases"), list):
                    row["requested_out"] = data["missing_cases"]
                if op != "evaluation_start":
                    row.update(evaluation_kind=op, complete=True)
    rows = list(evaluations.values())
    for row in rows:
        key = row["run"], row["evaluation_id"]
        cid = row.get("candidate_id")
        bound = bindings.get(key)
        if bound:
            row["candidate_id"] = bound
        elif cid in candidates and _matches_source(candidates[cid], row.get("candidate_files", {})):
            row["candidate_id"] = cid
        else:
            row["candidate_id"] = None
        for case, metrics in row["cases"].items():
            if not isinstance(metrics, dict):
                continue
            if metrics.get("candidate_ms") or metrics.get("samples_ms"):
                row["case_status"][case] = "measured"
            elif metrics.get("accuracy") is False:
                row["case_status"].setdefault(case, "failed")
        for case in row["requested_out"]:
            if isinstance(case, str):
                row["case_status"].setdefault(case, "not_requested")
        if not row["complete"]:
            for case, status in row["case_status"].items():
                if status == "not_measured":
                    row["case_status"][case] = "unknown"
    # Preserve registered candidates lacking any run independently of other candidates' measurements.
    seen = {r["candidate_id"] for r in rows if isinstance(r.get("candidate_id"), str)}
    for cid, candidate in candidates.items():
        assignments = candidate.get("assignments") or {}
        if cid not in seen and assignments.get("cases"):
            rows.append(dict(candidate_id=cid, generation=candidate.get("generation"), cases={},
                             case_status={name: "no_measurement_record" for name in assignments["cases"]}))
    return dict(rows=rows, rooflines=rooflines, warnings=warnings)
