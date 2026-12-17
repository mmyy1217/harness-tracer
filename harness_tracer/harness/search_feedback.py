"""Join archived policy outputs and explicit responses without running a search policy."""

import json
import re
from collections import defaultdict


VERSIONS = {"tilelang-harness/search-feedback@1", "tilelang-harness/search-feedback@2"}


def _read(project, row):
    eid, run = row["evaluation_id"], row["run"]
    if not all(isinstance(v, str) and re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]*", v) for v in (eid, run)):
        return
    path = project / "runs" / run / "feedback" / (eid + ".json")
    try:
        if path.resolve() != path or not path.is_file():
            if row.get("plan") and row.get("evaluation_terminal") != "unknown":
                row["feedback_gap"] = "not_archived"
            return
        data = json.loads(path.read_bytes())
        f = data["feedback"]
        if (data.get("schema") == "tilelang-harness/feedback-record@1"
                and data.get("generation") == row["generation"] and data.get("run") == run
                and isinstance(f.get("policy"), str) and f["policy"] in VERSIONS
                and f.get("evaluation_id") == eid and isinstance(f.get("state"), str)
                and isinstance(f.get("evidence"), list) and all(isinstance(k, str) for k in f["evidence"])):
            # Old reports contain policy advice. Preserve the file, project only facts.
            return {k: v for k, v in f.items() if k not in ("alternatives", "recommendation", "reason")}
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError):
        pass
    row["feedback_gap"] = "invalid_feedback"


def join_feedback(project, candidates, nodes):
    index = defaultdict(list)
    for cid, candidate in candidates.items():
        for row in candidate.get("bench_results", []):
            if row.get("generation") and row.get("evaluation_id") and row.get("run"):
                index[row["generation"], row["evaluation_id"]].append((cid, row))

    for entries in index.values():
        if len(entries) != 1:
            for _, row in entries:
                row["feedback_gap"] = "ambiguous_evaluation"
            continue
        cid, row = entries[0]
        feedback = _read(project, row)
        if feedback:
            strategy = (row.get("plan") or {}).get("strategy_id") or candidates[cid].get("search_node_id")
            if row.get("plan_gap") or feedback.get("strategy_id") != strategy:
                row["feedback_gap"] = "strategy_mismatch"
            else:
                row["search_feedback"] = feedback

    # A response belongs to a plan, even before its first evaluation. Repeats
    # share that response. Never infer adoption from the next chronological run.
    for node in nodes:
        for run, binding in node.pop("_response_bindings", {}).items():
            decision = binding["search_decision"]
            if (not isinstance(decision, dict) or not isinstance(decision.get("after"), str)
                    or ("action" in decision and not isinstance(decision["action"], str))
                    or not isinstance(decision.get("policy"), str) or decision["policy"] not in VERSIONS):
                continue
            decision = {k: v for k, v in decision.items() if k not in ("recommendation", "followed")}
            matches = index.get((node["generation"], decision["after"]), [])
            if len(matches) != 1:
                continue
            source, previous = matches[0]
            feedback = previous.get("search_feedback")
            if previous.get("plan_gap") or previous.get("evaluation_terminal") == "unknown":
                continue
            # A new plan may cite an old evaluation after a version upgrade.
            # Only the same projection version must produce identical evidence.
            if (feedback and decision["policy"] == feedback["policy"]
                    and decision.get("evidence") != feedback["evidence"]):
                previous["feedback_gap"] = "decision_conflict"
                continue
            targets = []
            for cid in node["candidate_ids"]:
                for row in candidates[cid]["bench_results"]:
                    if row.get("run") == run and row.get("plan") == binding and not row.get("plan_gap"):
                        row["responds_to"] = dict(source=source, decision=decision)
                        if cid not in targets:
                            targets.append(cid)
            previous.setdefault("search_responses", []).append(dict(
                run=run, strategy_id=node["id"], targets=targets, decision=decision))
