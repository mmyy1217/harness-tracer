"""Pure replay of native evaluation identities. Keep compatible across both readers."""
import hashlib
import json
from graphlib import CycleError, TopologicalSorter


def source_id(generation, files, prefix="bench", *, derived_from=None):
    identity = [generation, files]
    if derived_from:
        identity.append(sorted(derived_from))
    return prefix + "-" + hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()[:16]


def version_ids(records):
    """Split a source on rollback. Never use filesystem order to infer ancestry."""
    rows = {r["evaluation_id"]: r for r in records if r.get("evaluation_id") and r.get("candidate_files")}
    edges = {eid: sorted(p for p in row.get("parents") or () if isinstance(p, str) and p in rows
                         and rows[p].get("generation") == row.get("generation"))
             for eid, row in sorted(rows.items())}
    # Each run is streamed in journal order. Only an earlier declaration can
    # qualify a repeat. Appending a rollback must never relabel prior evidence.
    origins = {}
    for eid, row in rows.items():
        if not row.get("run"):
            continue
        key = row["run"], source_id(row.get("generation"), row["candidate_files"])
        previous = origins.setdefault(key, set())
        if row.get("parents"):
            previous.add(tuple(edges[eid]))
        elif len(previous) == 1:
            origin, = previous
            pending, seen = list(origin), set()
            while pending:
                parent = pending.pop()
                if parent not in seen:
                    seen.add(parent)
                    pending.extend(edges[parent])
            if eid not in seen:
                edges[eid] = list(origin)
    graph = TopologicalSorter(edges)
    try:
        graph.prepare()
    except CycleError:
        # Keep unaffected components. Cyclic inputs have no trusted order.
        pass
    versions, links = {}, {}
    while graph.is_active():
        ready = graph.get_ready()
        for eid in ready:
            row = rows[eid]
            gen, files = row.get("generation"), row["candidate_files"]
            source = source_id(gen, files)
            parents = {versions[p] for p in edges[eid]}
            cid = source
            if len(parents) == 1 and any(rows[p]["candidate_files"] == files for p in edges[eid]):
                # An exact repeat retains the parent's rollback identity too.
                cid = next(iter(parents))
            elif source in links:
                pending, seen = list(parents - {source}), set()
                while pending:
                    parent = pending.pop()
                    if parent == source:
                        cid = source_id(gen, files, derived_from=parents)
                        break
                    if parent not in seen:
                        seen.add(parent)
                        pending.extend(links[parent])
            links.setdefault(cid, set()).update(parents - {cid})
            versions[eid] = cid
        graph.done(*ready)
    for eid, row in rows.items():
        versions.setdefault(eid, source_id(row.get("generation"), row["candidate_files"]))
    return versions
