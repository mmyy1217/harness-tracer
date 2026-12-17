"""Project a strategy report over recorded candidate and evaluation identities."""
import json
import re
import shlex

from .contracts import parse_aware_iso_instant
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
        aliases = defaultdict(list)
        for cid, candidate in candidates.items():
            if candidate.get("legacy_id"):
                aliases[candidate["legacy_id"]].append(cid)
        for entry in report["strategies"]:
            if not isinstance(entry, dict):
                raise ValueError("each inferred strategy must be an object")
            title, basis, ids = (entry.get(key) for key in ("title", "basis", "candidate_ids"))
            if (not all(isinstance(v, str) and v.strip() for v in (title, basis))
                    or not isinstance(ids, list) or not ids or not all(isinstance(cid, str) for cid in ids)):
                raise ValueError("each inferred strategy needs a title, basis and candidate IDs")
            if any(len(aliases.get(cid, [])) > 1 for cid in ids):
                raise ValueError("legacy candidate spans multiple generations, refresh strategy IDs")
            ids = [aliases[cid][0] if cid in aliases else cid for cid in ids]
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


def project_strategy_report(candidates, store, report=None, *, groups=None):
    if groups is None:
        groups = _groups(candidates, report)
    # Run folders are scanned lexically. Use the stable live/offline C numbers
    # for display and leave unnumbered legacy groups in their original order.
    for node in groups:
        node["candidate_ids"] = sorted(node["candidate_ids"],
            key=lambda cid: candidates[cid].get("version_number") or float("inf"))
    owners = {cid: node for node in groups for cid in node["candidate_ids"]}
    evaluated = defaultdict(set)
    for cid, candidate in candidates.items():
        for row in candidate["bench_results"]:
            if row.get("evaluation_id"):
                evaluated[row.get("generation"), row["evaluation_id"]].add(cid)
        if cid in owners:
            candidate["search_node_id"] = owners[cid]["id"]

    code_parents, strategy_parents = defaultdict(set), defaultdict(set)
    parent_reasons = defaultdict(dict)
    for cid, candidate in candidates.items():
        ordered = []
        for batch in candidate["bench_results"]:
            ids = batch.get("parents")
            if not isinstance(ids, (tuple, list)):
                continue
            for eid in ids:
                matched = evaluated.get((batch.get("generation"), eid), ()) if isinstance(eid, str) else ()
                if len(matched) != 1:
                    # A legacy ID alone cannot prove two revisions share a baseline.
                    gap = f"unresolved_parent_evaluation: {eid}"
                    if gap not in candidate.setdefault("gaps", []):
                        candidate["gaps"].append(gap)
                    continue
                parent = next(iter(matched))
                if parent in code_parents[cid] or not _link(code_parents, cid, parent):
                    continue
                ordered.append(parent)
                store.add_edge(source=parent, target=cid, edge_type="code_from",
                               reason=f"探索时显式引用评测 {eid}",
                               event_id=f"oh:whitebox:code:{parent}->{cid}", ts_unknown=True)
                node, source = owners.get(cid), owners.get(parent)
                decision = batch.get("decision") or {}
                if (node and node.get("mode") != "registered" and source and node != source and node["origin"] != "independent"
                        and decision.get("origin") != "independent"
                        and _link(strategy_parents, node["id"], source["id"])):
                    parent_reasons[node["id"]].setdefault(source["id"], f"由候选 {cid} 引用的评测 {eid} 推导")
        candidate["parents"] = ordered
    for node in groups:
        if node.get("mode") == "registered":
            continue
        node["parents"] = sorted(strategy_parents[node["id"]])
        node["parent"] = next(iter(node["parents"]), None)
        node["parent_reasons"] = parent_reasons[node["id"]]
    return groups


def planned_groups(candidates, data):
    """Only explicit, generation-matched evaluation bindings establish membership."""
    if not isinstance(data, dict) or data.get("schema") != "tilelang-harness/plans@1":
        raise ValueError("invalid plans.json")
    nodes = {}
    for key, entry in data["nodes"].items():
        digest = data.get("declarations", {}).get(key)
        if digest and digest != sha256(json.dumps(entry, sort_keys=True, allow_nan=False).encode()).hexdigest():
            raise ValueError(f"changed declaration: {key}")
        parents = entry["parents"]
        if entry["id"] != key or any(p not in nodes or nodes[p]["generation"] != entry["generation"]
                                     for p in parents):
            raise ValueError(f"invalid plan ancestry for {key}")
        nodes[key] = dict(entry, title=entry["hypothesis"], status="open", candidate_ids=[],
                          parent=parents[0] if len(parents) == 1 else None, mode="registered",
                          is_baseline=False, parent_reasons={p: "plan --from" for p in parents})
    for cid, candidate in candidates.items():
        owners = set()
        for batch in candidate["bench_results"]:
            binding = batch.get("plan")
            if not binding:
                continue
            key = binding["strategy_id"]
            if (binding != data["runs"].get(batch["run"]) or key not in nodes
                    or nodes[key]["generation"] != batch.get("generation")
                    or binding["generation"] != batch.get("generation")):
                batch["plan_gap"] = "unverified_plan_binding"
                continue
            # Early plan records copied the entire strategy decision into every
            # evaluation. Match only that exact legacy shape, never an explicit C.
            node = nodes[key]
            digest = binding.get("declaration_sha256")
            if digest and digest != sha256(json.dumps(data["nodes"][key], sort_keys=True, allow_nan=False).encode()).hexdigest():
                batch["plan_gap"] = "changed_plan_binding"
                continue
            refs = node["references"]
            if ("decision_scope" not in batch and refs and batch.get("decision") == dict(
                    hypothesis=node["hypothesis"], origin="referenced", references=refs)):
                batch["decision_scope"] = "strategy"
                batch["decision_scope_inferred"] = True
            owners.add(key)
        if len(owners) == 1:
            nodes[owners.pop()]["candidate_ids"].append(cid)
        elif owners:
            candidate["strategy_conflict"] = sorted(owners)
    for run, binding in data.get("runs", {}).items():
        node = nodes.get(binding.get("strategy_id"))
        if node and node["generation"] == binding.get("generation"):
            digest = data.get("declarations", {}).get(node["id"])
            if digest and digest == binding.get("declaration_sha256"):
                if binding.get("search_decision"):
                    node.setdefault("_response_bindings", {})[run] = binding
                node.setdefault("planned_runs", {})[run] = digest
                node.setdefault("planned_at", {})[run] = binding.get("planned_at")
    return list(nodes.values())


def _legacy_launch_run(span):
    # Old exports have no binding. Only accept a single literal launcher command
    # with an observed Python startup failure, never arbitrary shell fragments.
    text = span.get("command_text", "")
    if not re.search(r"(?m)^(SyntaxError|ImportError|ModuleNotFoundError):", span.get("combined_output", "")):
        return None
    try:
        args = shlex.split(text)
        if len(args) == 3 and args[1] in ("-lc", "-c"):
            text = args[2]
            args = shlex.split(text)
        if (re.search(r"[;&|`$\n]", text) or len(args) < 5 or not re.fullmatch(r"python[0-9.]*", args[0])
                or args[1:3] != ["run.py", "bench"] or args.count("--run") != 1):
            return None
        return args[args.index("--run")+1]
    except (ValueError, IndexError):
        return None


def _masked_launch(span):
    """Infer only a literal bench followed by a read of its freshly replaced stderr."""
    if span.get("status") not in ("returned", "completed") or span.get("exit_code") != 0:
        return None
    output = span.get("combined_output") or span.get("stdout") or ""
    error = re.search(r"(?m)^(SyntaxError|IndentationError|TabError|ImportError|ModuleNotFoundError):[^\n]*\s*\Z", output)
    if not error or not re.search(r'(?m)^\s*File "(?:[^"\n]*/)?[\w.-]+\.py", line \d+', output):
        return None
    script = span.get("command_text", "").strip()
    try:
        args = shlex.split(script)
    except ValueError:
        return None
    if len(args) == 3 and args[1] in ("-c", "-lc") and args[0].split("/")[-1] in ("sh", "bash", "zsh"):
        script = args[2].strip()
    # Allow a candidate written inline, but never interpret its body as commands.
    prefix = re.match(r"cat[ \t]+>[ \t]*candidate\.py[ \t]+<<'([A-Za-z_]\w*)'[ \t]*\n", script)
    if prefix:
        _, sep, script = script[prefix.end():].partition("\n" + prefix[1] + "\n")
        if not sep:
            return None
        script = script.strip()
    match = re.fullmatch(
        r"python[0-9.]*[ \t]+run\.py[ \t]+bench[ \t]+([\w./=,:-]+(?:[ \t]+[\w./=,:-]+)*)[ \t]+2>[ \t]*"
        r"([\w./-]+)[ \t]*(?:;|\n)[ \t]*tail(?:[ \t]+-(?:n[ \t]*)?\d+)?[ \t]+\2", script)
    if not match:
        return None
    flags = match[1].split()
    if any(arg in ("--help", "-h", "--version", "--") for arg in flags):
        return None
    runs = [arg[6:] for arg in flags if arg.startswith("--run=")]
    runs.extend(flags[i+1] for i, arg in enumerate(flags[:-1]) if arg == "--run")
    if not flags or flags[-1] == "--run":
        return None
    if len(runs) == 1 and re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9._-]{0,63}", runs[0]):
        return runs[0], error[1]


def attach_launch_failures(nodes, spans):
    """Expose failed launcher calls independently from candidate measurements."""
    # Replace the previous projection, including nodes restored during live refresh.
    for node in nodes.values():
        node.pop("launch_failures", None)
    for span in spans:
        if span.get("activity") != "benchmark_command":
            continue
        masked = _masked_launch(span)
        if masked:
            span["inferred_launch_run"], span["inferred_launch_error"] = masked
        elif span.get("status") != "failed":
            continue
        node = nodes.get(span.get("strategy_id"))
        run = span.get("planned_run")
        digest = span.get("declaration_sha256")
        if masked and run and run != masked[0]:
            continue
        if not digest and (masked or (not run and not span.get("binding_checked"))):
            run = masked[0] if masked else _legacy_launch_run(span)
            matches = [n for n in nodes.values() if run in n.get("planned_runs", {})]
            if len(matches) == 1 and (not span.get("strategy_id") or node is matches[0]):
                node, = matches
                planned = parse_aware_iso_instant(node.get("planned_at", {}).get(run))
                started = parse_aware_iso_instant(span.get("started_at"))
                if planned is None or started is None or started < planned:
                    continue
                digest = node["planned_runs"][run]
                span.update(planned_run=run, strategy_id=node["id"], binding_inferred=True)
        if node and digest and node.get("planned_runs", {}).get(run) == digest:
            failure = {k: span.get(k) for k in ("planned_run", "session_id", "span_id", "exit_code", "started_at", "inferred_launch_error")}
            failure["binding_inferred"] = bool(span.get("binding_inferred"))
            node.setdefault("launch_failures", []).append(failure)
