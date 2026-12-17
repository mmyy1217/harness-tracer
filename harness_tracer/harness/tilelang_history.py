"""Project local TileLang benchmark observations onto registered Harness runs."""

from copy import deepcopy
import hashlib
import json
import math
import re
from statistics import median

from .versions import version_ids
from .history import history_rows
from .contracts import MAX_CODE_SNAPSHOT_BYTES, parse_aware_iso_instant, snapshot_blob


_OPERATIONS = {"bench_phase_start", "bench_phase_end"}
_PHASES = {"accuracy", "fallback", "benchmark", "profile", "environment"}
_ENDS = {"completed", "failed", "interrupted"}
_UUID = re.compile(r"[0-9a-f]{32}\Z")
_RUN_SLUG = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._-]{0,63}\Z")


def native_project(project):
    """Recognize a plain TileLang project before its first measurement."""
    if project.parent.name != ".tilelang-harness":
        return False
    tree = project / "search/tree.json"
    if tree.exists():
        baseline = project / "baseline.json"
        if any(not path.is_file() or path.resolve() != path for path in (baseline, tree)):
            return False
        try:
            ledger = json.loads(tree.read_bytes())
            frozen = json.loads(baseline.read_bytes())
            if (ledger.get("schema") != "tilelang-harness/search@1" or frozen.get("require_case_strategies")
                    or not frozen.get("generation") or frozen["generation"] in ledger.get("generations", {})):
                return False
        except (AttributeError, OSError, TypeError, ValueError):
            return False
    if any(path.is_file() and path.resolve() == path for path in project.glob("runs/*/history.jsonl")):
        return True
    spec = project / "spec.json"
    if spec.is_file() and spec.resolve() == spec:
        try:
            data = json.loads(spec.read_bytes())
            return isinstance(data, dict) and isinstance(data.get("cases"), dict) and bool(data["cases"])
        except (OSError, ValueError):
            pass
    return False


def _is_id(value):
    return isinstance(value, str) and _UUID.fullmatch(value) is not None


def _phase_record(record):
    if not isinstance(record, dict) or record.get("schema") != "tilelang-harness/history@1":
        return None
    arguments = record.get("arguments")
    response = record.get("response")
    if not isinstance(arguments, dict) or not isinstance(response, dict):
        return None
    operation = arguments.get("operation")
    if not isinstance(operation, str) or operation not in _OPERATIONS:
        return None
    evaluation = response.get("evaluation_id")
    span = response.get("span_id")
    kind = response.get("evaluation_kind")
    phase = response.get("phase")
    case = response.get("case")
    start = response.get("started_at")
    if (response.get("operation") != operation or not _is_id(evaluation) or not _is_id(span)
            or kind not in ("bench", "freeze", "probe") or not isinstance(phase, str) or phase not in _PHASES
            or (case is not None and not isinstance(case, str)) or parse_aware_iso_instant(start) is None):
        raise ValueError("invalid bench phase identity or start")
    row = dict(evaluation_id=evaluation, evaluation_kind=kind, span_id=span, phase=phase,
               case_id=case, started_at=start, ended_at=None, duration_s=None, status="end_unknown",
               source="tilelang_bench")
    if isinstance(response.get("candidate_id"), str):
        row["candidate_id"] = response["candidate_id"]
    if isinstance(response.get("clock_domain"), str):
        row["clock_domain"] = response["clock_domain"]
    if operation == "bench_phase_end":
        end, duration, status = (response.get(k) for k in ("ended_at", "duration_s", "status"))
        if (parse_aware_iso_instant(end) is None or type(duration) not in (int, float)
                or duration < 0 or not math.isfinite(duration) or not isinstance(status, str) or status not in _ENDS):
            raise ValueError("invalid bench phase end")
        row.update(ended_at=end, duration_s=duration, status=status)
    return row


def _positive(value):
    return type(value) in (int, float) and math.isfinite(value) and value > 0


def _paired_rows(cases):
    rows = {}
    for name, data in cases.items():
        if not isinstance(data, dict):
            continue
        base, measured = data.get("baseline_ms"), data.get("candidate_ms")
        if not all(isinstance(series, list) and series and all(map(_positive, series))
                   for series in (base, measured)):
            continue
        ratio = data.get("ratio")
        if len(base) == len(measured) and _positive(ratio) and math.isfinite(1 / ratio):
            rows[name] = [median(base), median(measured), 1 / ratio]
    return rows


def _evaluation(result, run_id, rows):
    routes = {name: row["observed_routes"] for name, row in result["cases"].items()
              if isinstance(row, dict) and isinstance(row.get("observed_routes"), list)}
    evaluation = dict(run=run_id, evaluation_id=result.get("evaluation_id"), cases=rows, observed_routes=routes,
                      case_results=result["cases"], profiles=result.get("profiles", []),
                      generation=result.get("generation"), ok=result.get("ok"))
    for key in ("experiment_role", "same_callable", "baseline_entry", "baseline_evaluation_id", "plan", "plan_gap", "decision_scope", "candidate_id", "parents", "evaluation_terminal", "promotion_deferred", "promoted", "promoted_groups", "official_comparison",
                "phase_trace", "case_status", "case_settings", "missing_cases", "ineligible_reasons", "would_promote", "would_promote_groups"):
        if key in result:
            evaluation[key] = result[key]
    if result.get("error"):
        evaluation["error"] = str(result["error"])
    if isinstance(result.get("decision"), dict):
        evaluation["decision"] = deepcopy(result["decision"])
    return evaluation


def _matches_source(candidate, files):
    identity = candidate.get("source_identity") or candidate.get("files")
    if identity:
        return files == identity
    return bool(candidate.get("source_sha256") and files == {candidate.get("declared_source"): candidate["source_sha256"]})


def _native_history(path, include_incomplete):
    pending = {}
    finished = set()
    for line, raw, record in history_rows(path):
        if not isinstance(record, dict) or record.get("schema") != "tilelang-harness/history@1":
            continue
        args, data = record.get("arguments"), record.get("response")
        if not isinstance(args, dict) or not isinstance(data, dict):
            continue
        op = args.get("operation")
        if include_incomplete and _is_id(data.get("evaluation_id")):
            key = data["evaluation_id"]
            if op == "evaluation_start":
                pending[key] = (line, raw, record)
            elif op in ("bench", "freeze", "probe"):
                finished.add(key)
        yield line, raw, record, op, data
    for key, (line, raw, record) in pending.items():
        data = record["response"]
        kind = data.get("evaluation_kind")
        if key not in finished and kind in ("bench", "freeze", "probe"):
            data = {k: v for k, v in data.items() if k != "ok"}
            data["evaluation_terminal"] = "unknown"
            yield line, raw, record, kind, data


def collect_native_runs(project, registered, candidates, run_records, store, *, light=False, whitebox=False, versions=None):
    """Replay versions from snapshots and explicit evaluation parents."""
    if project.parent.name != ".tilelang-harness":
        return
    prior = {ev["event_id"]: ev.get("attempt_id") for ev in store.load_events()
             if str(ev.get("event_id")).startswith("oh:native-result:")} if whitebox else {}
    batches = {}
    for path in sorted((project / "runs").glob("*/history.jsonl")):
        rid = path.parent.name
        if rid in registered or not _RUN_SLUG.fullmatch(rid) or path.resolve() != path:
            continue
        # Keep only evaluations for the cross-run ancestry pass, not phase payloads.
        batch = batches[path] = []
        for item in _native_history(path, whitebox):
            if item[3] in ("bench", "probe", "freeze"):
                batch.append(item)
            elif not batch and item[3] in ("evaluation_start", "bench_phase_start", "bench_phase_end",
                                           "activity_start", "activity_end"):
                batch.append(item)
    version_map = version_ids(dict(item[4], run=path.parent.name) for path, batch in batches.items() for item in batch
                              if item[3] in ("bench", "probe")) if whitebox else {}
    for path, batch in batches.items():
        rid = path.parent.name
        observed_run = False
        evaluated = set()
        evaluations = {}
        summaries = []
        for line, raw, record, op, result in batch:
            if op in ("evaluation_start", "bench_phase_start", "bench_phase_end", "activity_start", "activity_end"):
                observed_run = True
            if op not in ("bench", "probe", "freeze") or not isinstance(result.get("cases"), dict):
                continue
            if op in ("bench", "probe") and result.get("run") != rid:
                continue
            if op == "freeze" and result.get("evaluation_terminal") == "unknown":
                continue  # The generation and final source identity are not available yet.
            files = result.get("frozen_files" if op == "freeze" else "candidate_files") or {}
            if not isinstance(files, dict):
                continue
            registered_id = result.get("candidate_id")
            eid = result.get("evaluation_id")
            if isinstance(eid, str) and eid in evaluations:
                # The performance projection flags conflicting terminals and
                # excludes them from ranking. Keep unrelated candidates visible.
                continue
            if isinstance(eid, str):
                evaluations[eid] = result
            if light or registered_id in candidates and candidates[registered_id].get("manifest_path"):
                if result.get("gate_rejected") or not registered_id:
                    continue
                cid = result["candidate_id"]
                candidate = candidates.get(cid)
                eid = result.get("evaluation_id")
                if (not candidate or not _is_id(eid) or not _matches_source(candidate, files)
                        or light and (candidate["generation"] != result.get("generation") or
                                      (op == "freeze") != (candidate["role"] == "baseline"))):
                    raise ValueError(f"invalid ledger identity in {rid}/{eid}")
            else:
                identity = files or result.get("generation") or [rid, result.get("evaluation_id")]
                prefix = op
                if whitebox:
                    prefix = "freeze" if op == "freeze" else "bench"
                    identity = files or [rid, result.get("evaluation_id")]
                    # Older reports used only the source hash. Resolve this alias only
                    # when it maps to exactly one candidate across all generations.
                    legacy = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()[:16]
                    identity = [result.get("generation"), identity]
                digest = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
                cid = f"{prefix}-{digest[:16]}"
                if whitebox and prefix == "bench":
                    cid = version_map.get(eid, cid)
                if versions is not None and prefix == "bench":
                    versions.setdefault(cid, {})
                title = "冻结基线" if op == "freeze" else "实测源码" if files else "源码未知"
                candidate = candidates.setdefault(cid, dict(candidate_id=cid, description=title,
                    source=list(files), source_identity=files, assignments={"cases": {}}, bench_results=[]))
                if whitebox and prefix == "bench":
                    candidate["legacy_id"] = "bench-" + legacy
                store.add_attempt(title=f"{title} · {rid}", attempt_id=cid, capture_git=False,
                                  event_id=f"oh:native:{cid}", ts_unknown=True)
            evaluated.add(cid)
            rows = _paired_rows(result["cases"])
            summary = ["评测开始，终态未知"] if result.get("evaluation_terminal") == "unknown" else []
            for name, data in result["cases"].items():
                if not isinstance(data, dict):
                    continue
                samples = data.get("samples_ms")
                value = rows.get(name)
                timing = f"{value[1]:.4g} ms · {value[2]:.3g}×" if value else ""
                if isinstance(samples, list) and samples and all(map(_positive, samples)):
                    timing = f"{median(samples):.4g} ms"
                summary.append(f"{name} · accuracy={data.get('accuracy')} {timing}")
            if result.get("error"):
                summary.append(str(result["error"]))
            summaries.extend(summary)
            evaluation = _evaluation(result, rid, rows)
            evaluation["evaluation_kind"] = op
            if not result.get("evaluation_id"):
                evaluation["history_line"] = line
            evaluation["observed_at"] = record.get("timestamp")
            candidate.setdefault("bench_results", []).append(evaluation)
            artifacts = []
            for name, sha in files.items():
                if isinstance(sha, str) and re.fullmatch(r"[0-9a-f]{64}", sha):
                    blob = snapshot_blob(project, sha)
                    if blob:
                        art = store.reference_artifact(str(blob), kind="source", copy_if_small=True,
                                                       max_copy_bytes=MAX_CODE_SNAPSHOT_BYTES)
                        artifacts.append(art)
                        # A previous sync may have recorded the digest without a
                        # copy. Preserve immutable events and repair the read view.
                        if art.get("snapshot") and art["sha256"] == sha:
                            candidate.setdefault("source_snapshots", {})[sha] = art["snapshot"]
            if result.get("evaluation_terminal") == "unknown":
                continue  # Show code without publishing terminal evidence.
            key = result["evaluation_id"] if light and result.get("candidate_id") else hashlib.sha256(raw).hexdigest()
            if whitebox and prior.get(f"oh:native-result:{rid}:{key}", cid) != cid:
                key = f"{cid}:{key}"  # Reattach evidence recorded under a pre-generation ID.
            store.add_evidence(title=rid, attempt_id=cid, primitive="eval_accuracy",
                source=str(path.relative_to(project.parent.parent)), summary="\n".join(summary),
                artifacts=artifacts, event_id=f"oh:native-result:{rid}:{key}", ts=record.get("timestamp"))
        if evaluated or observed_run:
            run_records[rid] = dict(stage="bench", lifecycle_status="recorded", summary="\n".join(summaries),
                                    evaluated_candidate_id=next(iter(evaluated)) if len(evaluated) == 1 else None)


def number_versions(candidates, versions):
    """Allocate once, even when a later refresh discovers an alphabetically earlier run."""

    def order(row):
        return (row.get("observed_at") or "~", row["run"])

    origins = {cid: min(candidate["bench_results"], key=order)
               for cid, candidate in candidates.items() if cid in versions}
    last = max((entry.get("number", 0) for entry in versions.values()), default=0)
    for cid in sorted(origins, key=lambda key: order(origins[key])):
        entry = versions[cid]
        rows = candidates[cid]["bench_results"]
        if (any(r["run"] == "aa" for r in rows)
                and all(r.get("same_callable") is True and not r.get("plan")
                        and (r["run"] == "aa" or r.get("evaluation_kind") == "probe") for r in rows)
                and not candidates[cid].get("search_node_id") and not candidates[cid].get("parents")):
            candidates[cid].update(origin_run="aa", version_number=None)
            continue
        run = entry.setdefault("run", origins[cid]["run"])
        # A free-form run name cannot establish an A/A or a reference.
        if not entry.get("number"):
            last += 1
            entry["number"] = last
        candidates[cid].update(origin_run=run, version_number=entry.get("number"))


def _collect_bench_result(record, run, candidates):
    if not isinstance(record, dict) or record.get("schema") != "tilelang-harness/history@1":
        return
    args = record.get("arguments")
    result = record.get("response")
    if not isinstance(args, dict) or args.get("operation") != "bench" or not isinstance(result, dict):
        return
    files, cases = result.get("candidate_files"), result.get("cases")
    if result.get("run") != run["run_id"] or not isinstance(files, dict) or not isinstance(cases, dict):
        return
    roles = set(run.get("produced_candidate_ids", []))
    roles.update((run.get("input_candidate_id"), run.get("evaluated_candidate_id")))
    for cid in roles:
        candidate = candidates.get(cid, {})
        if result.get("candidate_id") and result["candidate_id"] != cid:
            continue
        if (candidate.get("manifest_path") or candidate.get("declared_source")) and _matches_source(candidate, files):
            rows = _paired_rows(cases)
            if rows or result.get("decision") or result.get("error"):
                previous = candidate.setdefault("bench_results", [])
                if result.get("evaluation_id") and any(
                       item.get("run") == run["run_id"] and item.get("evaluation_id") == result["evaluation_id"]
                       for item in previous):
                    continue
                previous.append(_evaluation(result, run["run_id"], rows))


def _read_phases(path, run, candidates):
    spans, conflicts, invalid_count = {}, set(), 0
    for _, raw, record in history_rows(path):
        if not raw.strip():
            continue
        try:
            if record is None:
                raise ValueError("invalid history row")
            _collect_bench_result(record, run, candidates)
            row = _phase_record(record)
        except (ValueError, OverflowError, RecursionError):
            invalid_count += 1
            continue
        if row is None:
            continue
        key = row["evaluation_id"], row["span_id"]
        if key in conflicts:
            continue
        prev = spans.get(key)
        if prev is not None:
            fields = ("evaluation_kind", "phase", "case_id", "started_at")
            if (any(prev[field] != row[field] for field in fields)
                    or (prev["ended_at"] is not None and row["ended_at"] is not None and prev != row)):
                conflicts.add(key)
                del spans[key]
                invalid_count += 1
                continue
            if row["ended_at"] is None:
                continue
        spans[key] = row
    return spans.values(), invalid_count


def add_tilelang_bench_phases(project_dir, execution_timeline, *, checked_at, candidates=None):
    """Attach local observations without modifying acceptance or receipt data."""
    warnings = []
    if project_dir.parent.name != ".tilelang-harness":
        return warnings
    for run in execution_timeline["runs"]:
        run_id = run["run_id"]
        if not isinstance(run_id, str) or ".." in run_id or not _RUN_SLUG.fullmatch(run_id):
            continue
        path = project_dir / "runs" / run_id / "history.jsonl"
        source_path = path.relative_to(project_dir.parent.parent).as_posix()
        try:
            if path.resolve() != path or not path.is_file():
                continue
            observations, invalid_count = _read_phases(path, run, candidates or {})
            if invalid_count:
                warnings.append(dict(kind="bench_phase_invalid", severity="warning", run_id=run_id,
                                     target=source_path, message=f"Skipped {invalid_count} invalid history records"))
        except (OSError, RuntimeError) as exc:
            warnings.append(dict(kind="bench_history_unavailable", severity="warning", run_id=run_id,
                                 target=source_path, message=f"Cannot read benchmark history ({type(exc).__name__})"))
            continue
        lo = parse_aware_iso_instant(run.get("admitted_at"))
        hi = parse_aware_iso_instant(checked_at if run.get("open") else run.get("ended_at"))
        evaluations = {evaluation.get("evaluation_id"): (cid, evaluation)
                       for cid, candidate in (candidates or {}).items()
                       for evaluation in candidate.get("bench_results", [])
                       if evaluation.get("run") == run_id and evaluation.get("evaluation_id")}
        for row in observations:
            start = parse_aware_iso_instant(row["started_at"])
            end = parse_aware_iso_instant(row["ended_at"]) if row["ended_at"] is not None else start
            duration = row["duration_s"]
            # Window overlap alone does not establish that two machines share a clock.
            same_clock = row.get("clock_domain") and row["clock_domain"] == run.get("coordinator_clock_domain")
            aligned = bool(same_clock and lo is not None and hi is not None and lo <= start <= end <= hi
                       and (duration is None or abs(end - start - duration) < 1))
            span = dict(row, aligned=aligned, alignment_basis="same_clock" if same_clock else "unverified", source_path=source_path)
            binding = evaluations.get(row["evaluation_id"])
            if binding:
                cid, evaluation = binding
                span["candidate_id"] = cid
                evaluation.setdefault("phase_spans", []).append(span)
            run["phase_spans"].append(span)
    return warnings

def knowledge_activity(project, candidates, nodes=None):
    """Resolve explicit citations against reads in this project's run histories."""
    events = []
    reads = {}
    evaluated_by = {}
    for cid, candidate in candidates.items():
        for batch in candidate.get("bench_results", []):
            if batch.get("evaluation_id"):
                evaluated_by.setdefault(batch["evaluation_id"], set()).add(cid)
    for path in sorted((project / "runs").glob("*/history.jsonl")):
        if path.resolve() != path:
            continue
        for _, raw, row in history_rows(path):
            if not isinstance(row, dict) or row.get("schema") != "tilelang-harness/history@1":
                continue
            args, response = row.get("arguments"), row.get("response")
            if not isinstance(args, dict) or not isinstance(response, dict) or response.get("operation") != "kb" or not response.get("ok"):
                continue
            result = response.get("result")
            if isinstance(result, dict) and isinstance(args.get("distill"), dict):
                entry, saved = args["distill"], result.get("distilled")
                if isinstance(saved, dict) and saved.get("id") and saved.get("written") is not False:
                    context = result.get("context") or {}
                    producer = context.get("candidate_id", entry.get("candidate_id"))
                    matches = evaluated_by.get(context.get("evaluation_id", entry.get("evaluation_id")), set())
                    node = context.get("search_node_id", entry.get("search_node_id"))
                    conflict = len(matches) > 1 or bool(matches and producer and producer not in matches)
                    resolved = producer or (next(iter(matches)) if len(matches) == 1 else None)
                    owner = candidates.get(resolved, {}).get("search_node_id")
                    if owner and node and node != owner:
                        conflict = True
                    events.append(dict(run=path.parent.name, at=row.get("timestamp"), kind="created",
                        card=saved["id"], title=entry.get("title"), body=entry.get("body") or entry.get("summary"),
                        producer=resolved if not conflict and resolved in candidates else None,
                        producer_node=(node or owner) if not conflict else None,
                        context_conflict=conflict, reason=context.get("reason"), citations=[]))
                continue
            if not isinstance(result, dict):
                continue
            card = args.get("read")
            event = dict(run=path.parent.name, at=row.get("timestamp"), card=card,
                         query=args.get("query"), hits=result.get("paths", []), citations=[])
            events.append(event)
            receipt = result.get("receipt")
            content = result.get("content")
            if not isinstance(receipt, dict) or not isinstance(content, str):
                continue
            if (receipt.get("project") == project.name and receipt.get("run") == path.parent.name
                    and receipt.get("card") == card and receipt.get("backend") == result.get("backend")
                    and receipt.get("sha256") == hashlib.sha256(content.encode()).hexdigest()
                    and isinstance(receipt.get("id"), str)):
                event.update(receipt, body=content[:65536])
                reads[event["id"]] = event
    for cid, candidate in candidates.items():
        for evaluation in candidate.get("bench_results", []):
            decision = evaluation.get("decision") or {}
            if evaluation.get("decision_scope") == "strategy":
                continue
            for ref in decision.get("references", []):
                if not isinstance(ref, dict) or ref.get("kind") != "knowledge":
                    continue
                read = reads.get(ref.get("read_id"))
                if read:
                    ref["card"] = read["card"]
                    read["citations"].append(dict(candidate=cid, run=evaluation["run"],
                        hypothesis=decision.get("hypothesis"), contribution=ref.get("contribution"),
                        evaluation_id=evaluation.get("evaluation_id"), cases=evaluation.get("cases", {}),
                        error=evaluation.get("error")))
    for nid, node in (nodes or {}).items():
        for ref in node.get("references", []):
            if ref.get("kind") == "knowledge" and ref.get("read_id") in reads:
                read = reads[ref["read_id"]]
                ref["card"] = read["card"]
                for field in ("excerpt", "source"):
                    value = (read.get("context") or {}).get(field)
                    if value:
                        ref.setdefault(field, value)
                read["citations"].append(dict(node=nid, hypothesis=node.get("hypothesis"),
                                              contribution=ref.get("contribution")))
    return sorted(events, key=lambda event: event.get("at") or "")
