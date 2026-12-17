"""Project immutable lightweight ledger candidates and their verified snapshots."""
import re
from pathlib import PurePosixPath

from .contracts import MAX_CODE_SNAPSHOT_BYTES, _require, snapshot_blob
from .strategies import case_assignments

SCHEMA = "tilelang-harness/search@1"


def project_candidates(project, tree, store):
    workspace = project.parent.parent
    nodes, candidates = tree["nodes"], tree["candidates"]
    view = {}
    artifacts = {}
    for collection, parent_key in ((nodes, "parent"), (candidates, "parent_candidate")):
        for key in collection:
            cursor, seen = key, set()
            while cursor is not None:
                _require(cursor in collection and cursor not in seen, "invalid lightweight lineage")
                seen.add(cursor)
                cursor = collection[cursor][parent_key]
    for cid, candidate in candidates.items():
        nid = candidate["search_node_id"]
        _require(nid in nodes and candidate["role"] in ("candidate", "baseline"), "invalid candidate node or role")
        generation = tree["generations"][candidate["generation"]]
        _require((generation["baseline_candidate_id"] == cid) == (candidate["role"] == "baseline"),
                 "invalid generation baseline")
        ref = candidate["case_strategies"]
        assignments = case_assignments(workspace, project, dict(case_strategies=ref["path"],
                                            case_strategies_sha256=ref["sha256"]), {})
        _require(set(assignments["cases"]) == set(generation["cases"]), "invalid case coverage")
        for row in assignments["cases"].values():
            _require(row["origins"] and all(c in candidates for c in row["origins"]), "invalid candidate origin")
        arts = []
        _require(isinstance(candidate["files"], dict) and candidate["files"], "empty candidate file set")
        files = {**candidate.get("source_dependencies", {}), **candidate["files"]}
        source_gaps = list(candidate.get("source_gaps", []))
        for name, sha in files.items():
            logical = PurePosixPath(name)
            _require(name and not logical.is_absolute() and ".." not in logical.parts and re.fullmatch("[0-9a-f]{64}", sha),
                     "invalid source identity")
            blob = snapshot_blob(project, sha)
            if blob is None:
                source_gaps.append(f"缺少源码快照：{name}")
                continue
            path = blob.relative_to(workspace).as_posix()
            art = store.reference_artifact(path, kind="code_snapshot", copy_if_small=True,
                                           max_copy_bytes=MAX_CODE_SNAPSHOT_BYTES)
            arts.append(dict(art, source_path=art["path"], path=name))
        artifacts[cid] = arts
        view[cid] = dict(candidate, candidate_id=cid, source=list(files), source_identity=candidate["files"], source_gaps=source_gaps,
                         source_snapshots={a["sha256"]: a["snapshot"] for a in arts if a.get("snapshot")},
                         description=candidate.get("summary") or candidate["title"],
                         assignments=assignments, bench_results=[])
    for cid, item in view.items():
        store.add_attempt(title=item["title"], hypothesis=nodes[item["search_node_id"]]["hypothesis"],
                          attempt_id=cid, capture_git=False, event_id=f"oh:cand:{cid}", ts_unknown=True)
        store.add_action(primitive="write_kernel", title=item["title"], attempt_id=cid,
                         artifacts=artifacts[cid], event_id=f"oh:light-source:{cid}", ts_unknown=True)
    for cid, item in view.items():
        for parent in item.get("parents", [item.get("parent_candidate")]):
            if parent is None:
                continue
            _require(parent in candidates and parent != cid, "invalid candidate parent")
            store.add_edge(source=parent, target=cid, edge_type="code_from",
                           event_id=f"oh:edge:code:{parent}->{cid}", ts_unknown=True)
    return view
