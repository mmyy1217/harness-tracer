"""Read TileLang measurement checkpoints for the existing comparison table."""

import json
import math
from statistics import geometric_mean, median

from .history import history_rows, host_receipts
from .tilelang_history import _matches_source


def _legacy_id(run, line):
    return f"history-{run}-line-{line}"


def measurement_matrix(project, candidates):
    if project.parent.name != ".tilelang-harness":
        return {}
    evaluations, rooflines, warnings = {}, [], []
    phase_ids, promotions, conflicts = {}, [], set()
    terminals = {}
    bindings = {}
    for cid, candidate in candidates.items():
        for batch in candidate.get("bench_results", []):
            key = batch.get("run"), batch.get("evaluation_id") or _legacy_id(batch.get("run"), batch.get("history_line"))
            if key in bindings and bindings[key] != cid:
                conflicts.add(key)
            bindings[key] = cid
    for path in sorted(project.glob("runs/*/history.jsonl")):
        if path.resolve() != path:
            continue
        run = path.parent.name
        for line, _, record in history_rows(path):
            if record is None:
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
            if op == "promotion_error" and isinstance(data.get("evaluation_id"), str):
                # Older writers marked the terminal promoted before writing best.json.
                row = evaluations.get((run, data["evaluation_id"]))
                if row:
                    row.update(promoted=False, promoted_groups=[])
                    warnings.append(f"{run}/{data['evaluation_id']} 晋升写入中断")
                continue
            if op == "promote" and data.get("run") == run and data.get("ok") is True:
                promotions.append(data)
                continue
            if op not in ("bench_phase_start", "evaluation_start", "bench", "probe", "freeze", "bench_case", "freeze_case", "bench_phase_end"):
                continue
            eid = data.get("evaluation_id")
            if not isinstance(eid, str):
                if op not in ("bench", "probe", "freeze"):
                    continue
                eid = _legacy_id(run, line)
            if data.get("gate_rejected") or data.get("run", run) != run:
                continue
            if op in ("bench", "probe", "freeze"):
                key = run, eid
                if key in terminals:
                    if terminals[key] != data:
                        conflicts.add(key)
                    continue
                terminals[key] = data
            row = evaluations.setdefault((run, eid), dict(run=run, evaluation_id=eid, cases={},
                                      case_status={}, requested_out=[], complete=False))
            if op == "evaluation_start":
                row["started_at"] = record.get("timestamp")
            if op in ("bench_phase_start", "bench_phase_end"):
                if isinstance(data.get("candidate_id"), str):
                    phase_ids.setdefault((run, eid), set()).add(data["candidate_id"])
                name, state = data.get("case"), data.get("status")
                if (isinstance(name, str) and state in ("failed", "interrupted")
                        and row["case_status"].get(name) != "measured"):
                    row["case_status"][name] = state
                    row["cases"].setdefault(name, {}).setdefault("failure", {"phase": data.get("phase"),
                                                                            "status": state})
                continue
            for k in ("experiment_role", "baseline_entry", "same_callable", "device", "generation", "candidate_files", "candidate_id", "official_comparison", "timing_mode", "baseline_evaluation_id",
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
                trace = data.get("phase_trace")
                row.update(evaluation_kind=op, complete=True, recorded_at=record.get("timestamp"),
                           host_capture=trace.get("host_capture", "unknown") if isinstance(trace, dict) else "unknown",
                           ok=data.get("ok"), promoted=data.get("promoted") is True and data.get("ok") is True,
                           promoted_groups=_groups(data) if data.get("ok") is True else [])
    captures = {}
    rows = list(evaluations.values())
    for row in rows:
        key = row["run"], row["evaluation_id"]
        cid = row.get("candidate_id")
        bound = bindings.get(key)
        if key in conflicts:
            row.update(candidate_id=None, promoted=False, promoted_groups=[])
            warnings.append(f"{key[0]}/{key[1]} 评测标识冲突")
        elif bound:
            row["candidate_id"] = bound
        elif isinstance(cid, str) and cid in candidates and _matches_source(candidates[cid], row.get("candidate_files", {})):
            row["candidate_id"] = cid
        elif not row["complete"] and not cid and not row.get("candidate_files") and len(phase_ids.get(key, ())) == 1:
            row["candidate_id"] = next(iter(phase_ids[key]))
        else:
            row["candidate_id"] = None
        row.setdefault("host_capture", "unknown")
        if row["host_capture"] == "pending":
            if row["run"] not in captures:
                captures[row["run"]] = host_receipts(project / "runs" / row["run"] / "host-capture.jsonl")
            row["host_capture"] = captures[row["run"]].get(key[1], "pending")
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
            row.update(evaluation_terminal="unknown", promotion="blocked", mechanism_verdict="insufficient")
            for case, status in row["case_status"].items():
                if status == "not_measured":
                    row["case_status"][case] = "unknown"
    baseline = _promotions(project, evaluations, candidates, promotions, conflicts, warnings)
    # Preserve registered candidates lacking any run independently of other candidates' measurements.
    seen = {r["candidate_id"] for r in rows if isinstance(r.get("candidate_id"), str)}
    for cid, candidate in candidates.items():
        assignments = candidate.get("assignments") or {}
        if cid not in seen and assignments.get("cases"):
            rows.append(dict(candidate_id=cid, generation=candidate.get("generation"), cases={},
                             case_status={name: "no_measurement_record" for name in assignments["cases"]}))
    matrix = dict(rows=rows, rooflines=rooflines, warnings=warnings)
    highlight = _highlight(rows, candidates, baseline)
    if highlight:
        matrix["highlight"] = highlight
    return matrix


def _groups(record):
    values = record.get("promoted_groups")
    return [g for g in values if isinstance(g, str)] if isinstance(values, list) else []


def _promotions(project, evaluations, candidates, promotions, conflicts, warnings):
    """History records promotion decisions. Only matching snapshots establish current winners."""
    def load(name):
        path = project / name
        if path.is_file() and path.resolve() == path:
            try:
                value = json.loads(path.read_bytes())
                if isinstance(value, dict):
                    return value
            except (ValueError, OSError):
                pass
            warnings.append(f"{name} 无法读取")
        return {}

    baseline = load("baseline.json")
    current = baseline.get("generation")

    def match(entry, generation, snapshot=False):
        if not isinstance(entry, dict) or not isinstance(generation, str) or not generation:
            return None
        key = entry.get("run"), entry.get("evaluation_id")
        if not all(isinstance(v, str) for v in key) or key in conflicts:
            return None
        row = evaluations.get(key)
        if not row or not row["complete"] or row.get("evaluation_kind") != "bench" or row.get("ok") is not True:
            return None
        cid = row.get("candidate_id")
        if (cid not in candidates or generation != row.get("generation")
                or entry.get("candidate_id", cid) != cid
                or not row.get("candidate_files") or not _matches_source(candidates[cid], row["candidate_files"])):
            return None
        if snapshot and (generation != current or entry.get("candidate_files") != row["candidate_files"]):
            return None
        return row

    for entry in promotions:
        row = match(entry, entry.get("generation"))
        if row is not None:
            row["promoted"] |= entry.get("promoted") is True
            row["promoted_groups"] = sorted(set(row["promoted_groups"]) | set(_groups(entry)))
    best = load("best.json")
    if best:
        row = match(best, best.get("generation"), True)
        if row is None:
            warnings.append("best.json 与评测记录不符" if current else "缺少可核对的基线，无法确认当前最优")
        else:
            row["current_best"] = True
    groups = load("group_best.json")
    if isinstance(groups.get("groups"), dict):
        for name, entry in groups["groups"].items():
            row = match(entry, groups.get("generation"), True)
            if row is not None:
                row.setdefault("current_groups", []).append(name)
            else:
                warnings.append(f"group_best.json 与评测记录不符 · {name}")
    for cid, candidate in candidates.items():
        for batch in candidate.get("bench_results", []):
            eid = batch.get("evaluation_id") or _legacy_id(batch.get("run"), batch.get("history_line"))
            row = evaluations.get((batch.get("run"), eid))
            if row and cid == row["candidate_id"]:
                for field in ("promoted", "promoted_groups", "current_best", "current_groups", "host_capture"):
                    if field in row:
                        batch[field] = row[field]
    return baseline


def _highlight(rows, candidates, baseline):
    """Viewer-only lineage targets. Never populate promotion fields from timing ranks."""
    def target(row, cases):
        return dict(candidate_id=row["candidate_id"], run=row["run"],
                    evaluation_id=row["evaluation_id"], cases=sorted(cases))

    for field in ("current_best", "current_groups"):
        winners = [target(row, row.get("current_groups", []) if field == "current_groups" else [])
                   for row in rows if row.get(field)]
        if winners:
            rank = _timing_rank(rows, candidates, baseline)
            return dict(kind="official", targets=winners, summaries=(rank or {}).get("standings", []))
    return _timing_rank(rows, candidates, baseline)


def _timing_rank(rows, candidates, baseline):

    frozen = baseline.get("timings_ms")
    if not isinstance(frozen, dict) or not frozen or not baseline.get("generation") or not baseline.get("evaluation_id"):
        return None

    def positive(value):
        return type(value) in (int, float) and 0 < value < math.inf

    def samples(values):
        return isinstance(values, list) and bool(values) and all(positive(v) for v in values)

    allowed = {"probe", "missing_cases", "diagnostic_pairs", "baseline_cache_not_flushed",
               "cache_not_flushed", "fallback_not_checked"}
    mode = baseline.get("timing_mode") or next((r.get("timing_mode") for r in rows
        if r.get("evaluation_id") == baseline["evaluation_id"] and r.get("evaluation_kind") == "freeze"), None)
    full, local = {}, {}
    for row in rows:
        cid = row.get("candidate_id")
        reasons = row.get("ineligible_reasons", [])
        if (not candidates.get(cid, {}).get("version_number")
                or (mode and row.get("timing_mode") != mode)
                or row.get("experiment_role") in ("aa", "aa_control", "reference", "torch-reference", "torch_reference", "control", "diagnostic")
                or not _matches_source(candidates[cid], row.get("candidate_files"))
                or row.get("generation") != baseline["generation"]
                or row.get("baseline_evaluation_id") != baseline["evaluation_id"]
                or row.get("evaluation_kind") not in ("bench", "probe")
                or not row.get("complete") or row.get("ok") is not True
                or not isinstance(reasons, list) or any(str(r) not in allowed for r in reasons)):
            continue
        ratios = {}
        for name, case in row["cases"].items():
            if (name in frozen and row["case_status"].get(name) == "measured"
                    and isinstance(case, dict) and case.get("accuracy") is True
                    and positive(case.get("ratio")) and not case.get("failure")
                    and samples(case.get("candidate_ms")) and samples(case.get("baseline_ms"))):
                ratios[name] = case["ratio"]
        if not ratios or len(ratios) != len(row["cases"]):
            continue
        if (row["evaluation_kind"] == "bench" and ratios.keys() == frozen.keys()
                and not row.get("requested_out") and not {"probe", "missing_cases"}.intersection(reasons)):
            full.setdefault(cid, []).append((ratios, row))
        for name, ratio in ratios.items():
            local.setdefault(name, {}).setdefault(cid, []).append((ratio, row))

    def summarize(samples):
        ordered = sorted(samples, key=lambda pair: pair[0])
        center = ordered[(len(ordered)-1)//2:len(ordered)//2+1]
        return dict(median_ratio=median(value for value, _ in ordered),
                    median_sources=[dict(run=row["run"], evaluation_id=row["evaluation_id"])
                                    for _, row in center])

    if full:
        standings = []
        for cid, rounds in full.items():
            # Every shape uses the same complete rounds. Different shapes can
            # have different central observations, so there is no single winner ID.
            shapes = {name: summarize([(ratios[name], row) for ratios, row in rounds])
                      for name in sorted(frozen)}
            for name, point in shapes.items():
                for field in ("baseline_ms", "candidate_ms"):
                    point[field] = median(median(row["cases"][name][field]) for _, row in rounds)
            score = geometric_mean(item["median_ratio"] for item in shapes.values())
            standings.append(dict(candidate_id=cid, cases=list(shapes), case_medians=shapes,
                                  rounds=[dict(run=row["run"], evaluation_id=row["evaluation_id"])
                                          for _, row in rounds],
                                  sample_count=len(rounds), score_ratio=score))
        standings.sort(key=lambda entry: entry["score_ratio"])
        return dict(kind="diagnostic", candidate_count=len(full), generation=baseline["generation"],
                    aggregation="geomean_of_case_medians", standings=standings, targets=standings[:1])
    if local:
        targets = []
        for name, group in local.items():
            cid, samples = min(group.items(), key=lambda item: median(v for v, _ in item[1]))
            summary = summarize(samples)
            targets.append(dict(candidate_id=cid, cases=[name], sample_count=len(samples),
                                **summary["median_sources"][0], **summary))
        return dict(kind="local", targets=targets)
