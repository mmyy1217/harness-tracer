"""Read-only grouping of native freeze and same-implementation control runs."""

import ast


def _module(text):
    try:
        return ast.parse(text).body
    except (SyntaxError, ValueError, RecursionError):
        return []


def _entry(files, baseline):
    """Accept only a direct re-export, optionally preceded by a module docstring."""
    if len(files) != 1:
        return None
    path, text = next(iter(files.items()))
    if not path.endswith(".py"):
        return None
    body = _module(text)
    if body and ast.get_docstring(ast.Module(body=body, type_ignores=[])) is not None:
        body = body[1:]
    if len(body) != 1 or not isinstance(body[0], ast.ImportFrom):
        return None
    imp = body[0]
    if imp.level or not imp.module or len(imp.names) != 1 or imp.names[0].asname:
        return None
    source = imp.module.replace(".", "/") + ".py"
    name = imp.names[0].name
    if source not in baseline or not any(isinstance(n, ast.FunctionDef) and n.name == name
                                         for n in _module(baseline[source])):
        return None
    return dict(source=source, path=path, symbol=name)


def original_versions(view, attempts):
    """Scope C0 to a specific frozen evaluation, never just the run name."""
    records = view.get("tilelang_measurements", {}).get("rows", [])
    candidates = view.get("candidates", {})
    by_id = {a["id"]: a for a in attempts if a["id"] in candidates}
    originals, aliases, paired, entries = {}, {}, {}, {}
    frozen, batches, symbols = {}, {}, {}
    for row in records:
        cid = row.get("candidate_id")
        if cid not in by_id:
            continue
        generation, eid = row.get("generation"), row.get("evaluation_id")
        if row.get("evaluation_kind") == "freeze":
            if (cid.startswith("freeze-") and row.get("complete") and row.get("ok") is True
                    and isinstance(generation, str) and generation and isinstance(eid, str) and eid):
                key = generation, eid
                frozen[key] = cid if key not in frozen else None
                originals[cid] = dict(controls=[])
                symbols[cid] = row.get("baseline_entry")
                if isinstance(symbols[cid], dict) and symbols[cid].get("source"):
                    originals[cid]["entry"] = dict(symbols[cid])
        else:
            batches.setdefault(cid, []).append(row)

    def texts(cid):
        return {f["path"]: f["content"] for f in by_id[cid]["code_changes"]["files"]
                if f.get("content") is not None and not f.get("content_truncated")}

    for cid, rows in batches.items():
        keys = [(r.get("generation"), r.get("baseline_evaluation_id")) for r in rows]
        if not all(isinstance(g, str) and isinstance(e, str) for g, e in keys) or len(set(keys)) != 1:
            continue
        base = frozen.get(keys[0])
        if not base:
            continue
        candidate = candidates[cid]
        if candidate.get("version_number"):
            paired[cid] = base
        elif (candidate.get("origin_run") == "aa" and not candidate.get("parents")
              and not candidate.get("search_node_id") and any(r.get("run") == "aa" for r in rows)
              and all(not r.get("plan") and (r.get("run") == "aa" or r.get("evaluation_kind") == "probe")
                      for r in rows)):
            symbol = symbols[base]
            if not isinstance(symbol, dict) or not all(r.get("same_callable") is True
                    and r.get("baseline_entry") == symbol for r in rows):
                continue
            files = texts(cid)
            if set(files) != set(candidate.get("source_identity", {})):
                continue
            baseline = texts(base)
            entry = _entry(files, baseline)
            if not entry or any(entry[k] != symbol.get(k) for k in ("source", "symbol")):
                continue
            entries.setdefault(base, []).append(entry)
            aliases[cid] = base
            originals[base]["controls"].append(cid)

    for base, mappings in entries.items():
        if all(m == mappings[0] for m in mappings):
            originals[base]["entry"] = mappings[0]
    return dict(originals=originals, aliases=aliases, paired=paired)
