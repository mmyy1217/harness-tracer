"""Project local TileLang benchmark observations onto registered Harness runs."""

import hashlib
import json
import math
import re
from statistics import median

from .contracts import parse_aware_iso_instant


_OPERATIONS = {"bench_phase_start", "bench_phase_end"}
_PHASES = {"accuracy", "fallback", "benchmark", "profile"}
_ENDS = {"completed", "failed", "interrupted"}
_UUID = re.compile(r"[0-9a-f]{32}\Z")
_RUN_SLUG = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._-]{0,63}\Z")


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
            or kind not in ("bench", "freeze") or not isinstance(phase, str) or phase not in _PHASES
            or (case is not None and not isinstance(case, str)) or parse_aware_iso_instant(start) is None):
        raise ValueError("invalid bench phase identity or start")
    row = dict(evaluation_id=evaluation, evaluation_kind=kind, span_id=span, phase=phase,
               case_id=case, started_at=start, ended_at=None, duration_s=None, status="end_unknown",
               source="tilelang_bench")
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
    for key in ("candidate_id", "promotion_deferred", "promoted", "promoted_groups", "official_comparison",
                "missing_cases", "ineligible_reasons", "would_promote", "would_promote_groups"):
        if key in result:
            evaluation[key] = result[key]
    if result.get("error"):
        evaluation["error"] = str(result["error"])
    if isinstance(result.get("decision"), dict):
        evaluation["decision"] = result["decision"]
    return evaluation


def collect_native_runs(project, registered, candidates, run_records, store, *, light=False):
    """Index unregistered measurements by immutable source identity, never by execution order."""
    if project.parent.name != ".tilelang-harness":
        return
    for path in sorted((project / "runs").glob("*/history.jsonl")):
        rid = path.parent.name
        if rid in registered or not _RUN_SLUG.fullmatch(rid) or path.resolve() != path:
            continue
        evaluated = set()
        evaluations = {}
        summaries = []
        with path.open("rb") as stream:
            for raw in stream:
                if not raw.endswith(b"\n"):
                    break
                try:
                    record = json.loads(raw)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(record, dict) or record.get("schema") != "tilelang-harness/history@1":
                    continue
                args, result = record.get("arguments"), record.get("response")
                if not isinstance(args, dict) or not isinstance(result, dict):
                    continue
                op = args.get("operation")
                if op not in ("bench", "freeze") or not isinstance(result.get("cases"), dict):
                    continue
                if op == "bench" and result.get("run") != rid:
                    continue
                files = result.get("candidate_files" if op == "bench" else "frozen_files") or {}
                if not isinstance(files, dict):
                    continue
                if light:
                    if result.get("gate_rejected") or not result.get("candidate_id"):
                        continue
                    cid = result["candidate_id"]
                    candidate = candidates.get(cid)
                    eid = result.get("evaluation_id")
                    if (not candidate or not _is_id(eid) or candidate["files"] != files
                            or candidate["generation"] != result.get("generation")
                            or (op == "freeze") != (candidate["role"] == "baseline")):
                        raise ValueError(f"invalid ledger identity in {rid}/{eid}")
                    if eid in evaluations:
                        if evaluations[eid] != result:
                            raise ValueError(f"conflicting evaluation in {rid}/{eid}")
                        continue
                    evaluations[eid] = result
                else:
                    identity = files or result.get("generation") or [rid, result.get("evaluation_id")]
                    digest = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
                    cid = f"{op}-{digest[:16]}"
                    title = "冻结基线" if op == "freeze" else "实测源码"
                    candidate = candidates.setdefault(cid, dict(candidate_id=cid, description=title,
                        source=list(files), source_identity=files, assignments={"cases": {}}, bench_results=[]))
                    store.add_attempt(title=f"{title} · {rid}", attempt_id=cid, capture_git=False,
                                      event_id=f"oh:native:{cid}", ts_unknown=True)
                evaluated.add(cid)
                rows = _paired_rows(result["cases"])
                summary = []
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
                candidate["bench_results"].append(_evaluation(result, rid, rows))
                artifacts = []
                for name, sha in files.items():
                    if isinstance(sha, str) and re.fullmatch(r"[0-9a-f]{64}", sha):
                        blob = project / "sources" / sha
                        if blob.resolve() == blob and blob.is_file() and hashlib.sha256(blob.read_bytes()).hexdigest() == sha:
                            artifacts.append(store.reference_artifact(str(blob), kind="source", copy_if_small=True))
                key = result["evaluation_id"] if light and result.get("candidate_id") else hashlib.sha256(raw).hexdigest()
                store.add_evidence(title=rid, attempt_id=cid, primitive="eval_accuracy",
                    source=str(path.relative_to(project.parent.parent)), summary="\n".join(summary),
                    artifacts=artifacts, event_id=f"oh:native-result:{rid}:{key}", ts=record.get("timestamp"))
        if evaluated:
            run_records[rid] = dict(stage="bench", lifecycle_status="recorded", summary="\n".join(summaries),
                                    evaluated_candidate_id=next(iter(evaluated)) if len(evaluated) == 1 else None)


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
        digest = candidate.get("source_sha256")
        if result.get("candidate_id") and result["candidate_id"] != cid:
            continue
        if digest and files.get(candidate.get("declared_source")) == digest:
            rows = _paired_rows(cases)
            if rows or result.get("decision") or result.get("error"):
                candidate.setdefault("bench_results", []).append(_evaluation(result, run["run_id"], rows))


def _read_phases(path, run, candidates):
    spans, conflicts, invalid_count = {}, set(), 0
    with path.open("rb") as stream:
        for raw in stream:
            # The append-only writer may still be writing its last line.
            if not raw.endswith(b"\n"):
                break
            if not raw.strip():
                continue
            try:
                record = json.loads(raw)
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
            aligned = (lo is not None and hi is not None and lo <= start <= end <= hi
                       and (duration is None or abs(end - start - duration) < 1))
            span = dict(row, aligned=aligned, source_path=source_path)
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
        with path.open("rb") as stream:
            for raw in stream:
                if not raw.endswith(b"\n") or b'"kb"' not in raw:
                    continue
                try:
                    row = json.loads(raw)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(row, dict) or row.get("schema") != "tilelang-harness/history@1":
                    continue
                args, response = row.get("arguments"), row.get("response")
                if not isinstance(args, dict) or not isinstance(response, dict) or response.get("operation") != "kb" or not response.get("ok"):
                    continue
                result = response.get("result")
                if isinstance(result, dict) and isinstance(args.get("distill"), dict):
                    entry, saved = args["distill"], result.get("distilled")
                    if isinstance(saved, dict) and saved.get("id") and saved.get("written") is not False:
                        producer = entry.get("candidate_id")
                        matches = evaluated_by.get(entry.get("evaluation_id"), set())
                        if producer is None and len(matches) == 1:
                            producer = next(iter(matches))
                        events.append(dict(run=path.parent.name, at=row.get("timestamp"), kind="created",
                            card=saved["id"], title=entry.get("title"), body=entry.get("body") or entry.get("summary"),
                            producer=producer if producer in candidates else None, citations=[]))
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
                read["citations"].append(dict(node=nid, hypothesis=node.get("hypothesis"),
                                              contribution=ref.get("contribution")))
    return sorted(events, key=lambda event: event.get("at") or "")
