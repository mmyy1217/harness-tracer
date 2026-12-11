"""Project a strategy report over recorded candidate and evaluation identities."""
from collections import defaultdict
from hashlib import sha256


STRATEGY_REPORT_SCHEMA = "tilelang-harness/strategy-report@1"


def _structured_report(report):
    if "schema" not in report:
        return False
    if report["schema"] != STRATEGY_REPORT_SCHEMA:
        raise ValueError(f"unsupported strategy report schema: {report['schema']!r}")
    return True


def _benefit(fields, label):
    value = fields["expected_benefit"]
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label}.expected_benefit must be nonempty text or null")
    return value.strip()


def _check_explanations(zh, en, *, evidence=False):
    required = ("title", "summary", "basis") if evidence else ("title", "summary")
    for locale, fields in (("zh-CN", zh), ("en", en)):
        for key in required:
            if not isinstance(fields.get(key), str) or not fields[key].strip():
                raise ValueError(f"strategy explanation {locale}.{key} must be nonempty text")
        if "expected_benefit" not in fields:
            raise ValueError(f"strategy explanation {locale}.expected_benefit is required (use null when unknown)")
    if (zh["expected_benefit"] is None) != (en["expected_benefit"] is None):
        raise ValueError("strategy expected benefit must be known or unknown in both languages")


def _group(title, candidates, *, basis="", baseline=False, origin="unknown"):
    key = sha256("\n".join(sorted(candidates)).encode()).hexdigest()[:16]
    return dict(id=f"N-{key}", title=title, hypothesis=basis or title, candidate_ids=list(candidates),
                parent=None, parents=[], is_baseline=baseline, origin=origin, status="open")


def _strategy_translations(translations):
    if not isinstance(translations, dict):
        raise ValueError("strategy translations must be an object")
    cleaned = {}
    for locale, fields in translations.items():
        if locale not in ("zh-CN", "en") or not isinstance(fields, dict):
            raise ValueError("strategy translations must use zh-CN or en")
        localized = {}
        for key in ("title", "summary", "basis"):
            if key in fields:
                value = fields[key]
                if not isinstance(value, str) or not value.strip():
                    raise ValueError(f"strategy translation {locale}.{key} must be nonempty text")
                localized[key] = value.strip()
        if "expected_benefit" in fields:
            localized["expected_benefit"] = _benefit(fields, f"strategy translation {locale}")
        if localized:
            cleaned[locale] = localized
    return cleaned


def localize_registered_strategies(nodes, report):
    structured = _structured_report(report)
    translations = report.get("node_translations")
    if not isinstance(translations, dict):
        raise ValueError("registered strategy report needs a node_translations object")
    by_id = {node["id"]: node for node in nodes}
    for node_id, copy in translations.items():
        if node_id not in by_id:
            raise ValueError(f"strategy translation references unknown node {node_id}")
        localized = _strategy_translations(copy)
        if structured:
            _check_explanations(localized.get("zh-CN", {}), localized.get("en", {}))
        by_id[node_id]["translations"] = localized


def _groups(candidates, report):
    assigned = set()
    groups = []
    if report is not None:
        if not isinstance(report, dict) or not isinstance(report.get("strategies"), list):
            raise ValueError("strategy report needs a strategies array")
        structured = _structured_report(report)
        for entry in report["strategies"]:
            if not isinstance(entry, dict):
                raise ValueError("each inferred strategy must be an object")
            title, basis, ids = (entry.get(key) for key in ("title", "basis", "candidate_ids"))
            if (not all(isinstance(v, str) and v.strip() for v in (title, basis))
                    or not isinstance(ids, list) or not ids or not all(isinstance(cid, str) for cid in ids)):
                raise ValueError("each inferred strategy needs a title, basis and candidate IDs")
            if len(set(ids)) != len(ids) or assigned.intersection(ids) or any(
                    cid not in candidates or cid.startswith("freeze-") for cid in ids):
                raise ValueError("inferred strategy has a missing, baseline or duplicate candidate")
            origins = {row["decision"].get("origin", "unknown")
                       for cid in ids for row in candidates[cid]["bench_results"] if row.get("decision")}
            has_decisions = all(any(row.get("decision") for row in candidates[cid]["bench_results"]) for cid in ids)
            origin = next(iter(origins)) if len(origins) == 1 and has_decisions else "unknown"
            summary = entry.get("summary", "")
            if not isinstance(summary, str):
                raise ValueError("strategy summary must be text")
            translations = _strategy_translations(entry.get("translations", {}))
            if structured:
                _check_explanations(entry, translations.get("en", {}), evidence=True)
                if "zh-CN" in translations:
                    _check_explanations(translations["zh-CN"], translations["en"], evidence=True)
            recorded = (row["decision"].get("hypothesis") for cid in ids
                        for row in candidates[cid]["bench_results"] if row.get("decision"))
            hypotheses = {text.strip() for text in recorded if isinstance(text, str) and text.strip()}
            group = _group("事后归纳 · " + title.strip(), ids, basis=basis.strip(), origin=origin)
            if "expected_benefit" in entry:
                group["expected_benefit"] = _benefit(entry, "strategy")
            group.update(summary=summary.strip() or (next(iter(hypotheses)) if len(hypotheses) == 1 else basis.strip()),
                         translations=translations, posthoc=True)
            groups.append(group)
            assigned.update(ids)
    for cid, candidate in candidates.items():
        if cid in assigned:
            continue
        if cid.startswith("freeze-"):
            groups.append(_group("冻结基线", [cid], baseline=True))
            continue
        # A different version may share the wording. Keep these separate until
        # the report explicitly groups them.
        decisions = [row["decision"] for row in candidate["bench_results"] if row.get("decision")]
        hypotheses = dict.fromkeys(d.get("hypothesis") for d in decisions if d.get("hypothesis"))
        if hypotheses:
            origins = {d.get("origin", "unknown") for d in decisions}
            groups.append(_group("探索记录 · " + next(iter(hypotheses)), [cid], basis="\n".join(hypotheses),
                                 origin=next(iter(origins)) if len(origins) == 1 else "unknown"))
    return groups


def _link(parents, child, parent):
    """Keep a DAG when merging source versions or grouping multiple versions."""
    pending = [parent]
    seen = set()
    while pending:
        item = pending.pop()
        if item == child:
            return False
        if item not in seen:
            seen.add(item)
            pending.extend(parents[item])
    parents[child].add(parent)
    return True


def project_strategy_report(candidates, store, report=None):
    groups = _groups(candidates, report)
    owners = {cid: node for node in groups for cid in node["candidate_ids"]}
    evaluated = defaultdict(set)
    for cid, candidate in candidates.items():
        for row in candidate["bench_results"]:
            if row.get("evaluation_id"):
                evaluated[row["evaluation_id"]].add(cid)
        if cid in owners:
            candidate["search_node_id"] = owners[cid]["id"]

    code_parents, strategy_parents = defaultdict(set), defaultdict(set)
    parent_reasons = defaultdict(dict)
    for cid, candidate in candidates.items():
        for batch in candidate["bench_results"]:
            ids = batch.get("parents")
            if not isinstance(ids, (tuple, list)):
                continue
            for eid in ids:
                matched = evaluated.get(eid, ()) if isinstance(eid, str) else ()
                if len(matched) != 1:
                    continue
                parent = next(iter(matched))
                if parent in code_parents[cid] or not _link(code_parents, cid, parent):
                    continue
                store.add_edge(source=parent, target=cid, edge_type="code_from",
                               reason=f"探索时显式引用评测 {eid}",
                               event_id=f"oh:whitebox:code:{parent}->{cid}", ts_unknown=True)
                node, source = owners.get(cid), owners.get(parent)
                decision = batch.get("decision") or {}
                if (node and source and node != source and node["origin"] != "independent"
                        and decision.get("origin") != "independent"
                        and _link(strategy_parents, node["id"], source["id"])):
                    parent_reasons[node["id"]].setdefault(source["id"], f"由候选 {cid} 引用的评测 {eid} 推导")
        candidate["parents"] = sorted(code_parents[cid])
    for node in groups:
        node["parents"] = sorted(strategy_parents[node["id"]])
        node["parent"] = next(iter(node["parents"]), None)
        node["parent_reasons"] = parent_reasons[node["id"]]
    return groups
