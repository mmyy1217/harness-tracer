import hashlib
import json
from pathlib import Path

from harness_tracer.harness.tilelang_history import add_tilelang_bench_phases
from harness_tracer.harness_sync import sync_harness_project


def _phase(span, *, evaluation="a", phase="accuracy", start="2020-01-01T00:00:10Z", end=None,
           duration=1, status="completed"):
    operation = "bench_phase_end" if end else "bench_phase_start"
    payload = dict(operation=operation, span_id=span * 32, evaluation_id=evaluation * 32,
                   evaluation_kind="bench", phase=phase, case="small", started_at=start)
    if end:
        payload.update(ended_at=end, duration_s=duration, status=status)
    return dict(schema="tilelang-harness/history@1", arguments=dict(operation=operation), response=payload)


def _history(project, run_id, *records, tail=""):
    path = project / "runs" / run_id / "history.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(record) + "\n" for record in records) + tail, encoding="utf-8")
    return path


def test_project_codex_host_session_keeps_activity_outside_bench(tmp_path):
    from harness_tracer.harness.native_activity import native_activity

    project = tmp_path.resolve() / ".tilelang-harness" / "demo"
    _history(project, "v1", dict(schema="tilelang-harness/history@1", arguments={},
        response=dict(operation="bench", phase_trace={"host_session_id": "attached"})))
    journal = project / "host-sessions/attached.jsonl"
    journal.parent.mkdir()
    records = [
        dict(operation="session_start", project="demo", source="codex_exec",
             clock_domain="host:local", time_basis="launcher_receive"),
        dict(operation="tool_start", span_id="item_1", tool="command_execution",
             activity="check", command=["pytest"], at="2026-01-01T00:00:01Z"),
        dict(operation="tool_end", span_id="item_1", status="failed", exit_code=1,
             duration_s=4, at="2026-01-01T00:00:05Z", aggregated_output="private"),
        dict(operation="tool_start", span_id="item_2", tool="file_change",
             activity="edit", at="2026-01-01T00:00:10Z"),
    ]
    journal.write_text("".join(json.dumps(dict(record, schema="tilelang-harness/host-session@1")) + "\n"
                               for record in records) + '{"incomplete":')

    view = native_activity(project)
    first, second = view["spans"]
    assert first["source"] == "codex_exec" and first["run"] is None and first["clock_domain"] == "host:local"
    assert first["command"] == ["pytest"] and first["exit_code"] == 1 and first["duration_s"] == 4
    assert second["activity"] == "edit" and "ended_at" not in second
    assert "private" not in json.dumps(view)
    assert not view["gaps"]


def test_local_phase_projection_preserves_incomplete_failed_and_unaligned_observations(tmp_path):
    project = tmp_path.resolve() / ".tilelang-harness" / "demo"
    ended = _phase("1", end="2020-01-01T00:00:11Z", status="failed")
    _history(project, "local", _phase("1"), ended, ended, _phase("2", evaluation="b", phase="profile"),
             _phase("3", phase="benchmark", start="2020-01-01T00:01:10Z", end="2020-01-01T00:01:11Z"),
             tail='{"unfinished')
    sibling = _history(project.with_name("sibling"), "linked", _phase("5"))
    linked = project / "runs" / "linked"
    linked.symlink_to(sibling.parent, target_is_directory=True)
    runs = [dict(run_id=run_id, open=False, admitted_at="2020-01-01T00:00:00Z",
                 ended_at="2020-01-01T00:00:30Z", phase_spans=[]) for run_id in ("local", "linked", "missing")]

    assert not add_tilelang_bench_phases(project, {"runs": runs}, checked_at="2020-01-01T00:02:00Z")
    phases = runs[0]["phase_spans"]
    assert [(row["status"], row["aligned"], row["duration_s"]) for row in phases] == [
        ("failed", False, 1), ("end_unknown", False, None), ("completed", False, 1),
    ]
    assert {row["source"] for row in phases} == {"tilelang_bench"}
    assert {row["source_path"] for row in phases} == {".tilelang-harness/demo/runs/local/history.jsonl"}
    assert phases[1]["evaluation_id"] == "b" * 32
    assert not runs[1]["phase_spans"] and not runs[2]["phase_spans"]


def test_sync_refreshes_view_from_native_phase_events_without_appending_trace_events(tmp_path):
    ws = tmp_path.resolve()
    project = ws / ".tilelang-harness" / "demo"
    task = project / "runs" / "r1" / "TASK.md"
    task.parent.mkdir(parents=True)
    task_data = ("<!-- harness-metadata -->\n- contract: operator-harness/node-task@4\n"
                 "- project_id: demo\n- run_id: r1\n<!-- /harness-metadata -->\n")
    task.write_text(task_data, encoding="utf-8")
    task_ref = dict(path=task.relative_to(ws).as_posix(), sha256=hashlib.sha256(task_data.encode()).hexdigest())
    (project / "project.json").write_text(json.dumps(dict(schema="operator-harness/project@1", id="demo")), encoding="utf-8")
    tree_file = project / "search" / "tree.json"
    tree_file.parent.mkdir()
    tree_file.write_text(json.dumps({
        "schema": "operator-harness/search@1", "project_id": "demo",
        "runs": {"r1": {"stage": "establish-baseline", "search_node_id": "N0", "task": task_ref}},
        "nodes": {"N0": {"parent": None}},
        "events": [{"at": "2020-01-01T00:00:00Z", "operation": {"op": "run", "id": "r1", "event_id": "admit"}}],
    }), encoding="utf-8")
    start = _phase("1")
    _history(project, "r1", start)
    first = sync_harness_project(project)
    metadata = Path(first["viewer_path"]).with_name("meta.json")

    def projected_phase():
        view = json.loads(metadata.read_text(encoding="utf-8"))["operator_harness"]
        phase, = view["execution_timeline"]["runs"][0]["phase_spans"]
        return phase

    assert projected_phase()["status"] == "end_unknown"
    finish = _phase("1", end="2020-01-01T00:00:11Z", status="failed")
    _history(project, "r1", start, finish)
    second = sync_harness_project(project)
    assert second["added_events"] == 0 and second["rendered"]
    assert projected_phase()["status"] == "failed"
    assert 'TileLang 本地 bench 阶段' in Path(second["viewer_path"]).read_text(encoding="utf-8")
    third = sync_harness_project(project)
    assert third["added_events"] == 0 and not third["rendered"]


def test_plain_bench_replay_groups_retests_without_strategy_edges(tmp_path):
    project = tmp_path.resolve() / ".tilelang-harness" / "plain"
    for rid in ("initial", "repeat"):
        payload = dict(run=rid, candidate_files={"candidate.py": "a" * 64},
                       cases={"short": dict(accuracy=True, baseline_ms=[2], candidate_ms=[1],
                                            ratio=0.5, observed_routes=["scalar"])})
        _history(project, rid, dict(schema="tilelang-harness/history@1",
                                    arguments={"operation": "bench"}, response=payload))
    first = sync_harness_project(project)
    view = json.loads(Path(first["viewer_path"]).with_name("meta.json").read_bytes())["operator_harness"]
    candidate, = view["candidates"].values()
    assert not view["strategy_nodes"]
    assert len(candidate["bench_results"]) == 2
    assert candidate["bench_results"][1]["observed_routes"] == {"short": ["scalar"]}
    assert candidate["bench_results"][0]["cases"]["short"] == [2, 1, 2]
    assert sync_harness_project(project)["added_events"] == 0


def test_reading_two_cards_only_links_the_explicit_citation(tmp_path):
    from harness_tracer.harness.tilelang_history import knowledge_activity

    project = tmp_path / "study"
    reads = []
    for card in ("A", "B"):
        receipt = dict(id=f"research/{card}", run="research", project="study", card=card,
                       backend="local", sha256=hashlib.sha256(card.encode()).hexdigest())
        result = dict(paths=[card], backend="local", content=card, receipt=receipt)
        reads.append(dict(schema="tilelang-harness/history@1", arguments={"read": card},
                          response=dict(operation="kb", ok=True, result=result)))
    _history(project, "research", *reads)
    ref = dict(kind="knowledge", read_id="research/B", contribution="column layout")
    evaluation = dict(run="measure", decision=dict(hypothesis="improve locality", references=[ref]))
    a, b = knowledge_activity(project, {"C1": {"bench_results": [evaluation]}})
    assert not a["citations"] and b["citations"][0]["candidate"] == "C1"
    assert ref["card"] == "B"


def test_lightweight_projection_and_live_history(tmp_path):
    from harness_tracer.harness.live import HarnessPreview
    from harness_tracer.store import TraceStore
    import pytest

    ws = tmp_path.resolve()
    project = ws / ".tilelang-harness/demo"
    index = project / "search/tree.json"
    index.parent.mkdir(parents=True)
    def blob(directory, raw, suffix=""):
        digest = hashlib.sha256(raw).hexdigest()
        path = project / directory / (digest + suffix)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
        return dict(path=path.relative_to(ws).as_posix(), sha256=digest)
    files = {name: blob("sources", name.encode())["sha256"] for name in ["kernel.py", "helper.py"]}
    nodes, candidates = {}, {}
    for i, gen in enumerate(["first", "first", "first", "second"]):
        cid, nid = f"C{i}", f"N{i}"
        nodes[nid] = dict(parent="N0" if i == 1 else None, hypothesis=nid)
        route = blob("candidates/routes", json.dumps(dict(schema="operator-harness/case-strategies@1",
                    cases={"small": dict(strategies=["reuse"], origins=[cid])})).encode(), ".json")
        candidates[cid] = dict(role="baseline" if i in (0, 3) else "candidate", title=cid,
                               search_node_id=nid, parent_candidate="C1" if i == 2 else None,
                               files=files, case_strategies=route, generation=gen)
    nodes["N2"].update(parent="N1", parents=["N1", "N0"])
    candidates["C2"]["parents"] = ["C1", "C0"]
    dep = blob("sources", b"local dependency")
    new_path = project / "snapshots" / dep["sha256"][:12] / dep["sha256"]
    new_path.parent.mkdir(parents=True)
    (ws / dep["path"]).rename(new_path)
    candidates["C2"]["source_dependencies"] = {"local.py": dep["sha256"]}
    nodes["N1"]["references"] = [dict(kind="knowledge", read_id="kb/R", contribution="tiling")]
    index.write_text(json.dumps(dict(schema="tilelang-harness/search@1", project_id="demo",
        nodes=nodes, candidates=candidates, generations={g: dict(baseline_candidate_id=c, cases=["small"])
                                                        for g, c in (("first", "C0"), ("second", "C3"))})))
    receipt = dict(id="kb/R", run="kb", project="demo", backend="local", card="card",
                   context={"search_node_id":"N1", "candidate_id":"C1", "reason":"choose tiles"},
                   sha256=hashlib.sha256(b"body").hexdigest())
    _history(project, "kb", dict(schema="tilelang-harness/history@1", arguments=dict(read="card"),
        response=dict(operation="kb", ok=True, result=dict(receipt=receipt, backend="local", content="body"))))
    def evaluation(cid, char, **fields):
        result = dict(run="same", candidate_files=files, generation="first", candidate_id=cid,
                      evaluation_id=char * 32, ok=True, cases={"small": dict(accuracy=True,
                      observed_routes=["r"], baseline_ms=[2], candidate_ms=[1], ratio=.5)})
        result.update(fields)
        return dict(schema="tilelang-harness/history@1", arguments=dict(operation="bench"), response=result)
    a = evaluation("C1", "a", profiles=["capture"])
    b = evaluation("C2", "b", ok=False, error="incorrect", cases={"small": {"accuracy": False}})
    c = evaluation("C1", "c")
    failed_freeze = dict(schema="tilelang-harness/history@1", arguments=dict(operation="freeze"),
                         response=dict(operation="freeze", ok=False, error="baseline failed", cases={"small": {"accuracy": False}}))
    pre_gate_fail = dict(schema="tilelang-harness/history@1", arguments=dict(operation="bench"),
                         response=dict(run="same", ok=False, error="select one or more declared cases", cases={}))
    history = _history(project, "same", _phase("1"), failed_freeze, pre_gate_fail, a, b, c, a)
    first = sync_harness_project(project)
    store = TraceStore(base_dir=project/"tracing", workspace_root=ws, trace_id=first["trace_id"])
    view = store.load_meta()["operator_harness"]
    assert set(view["candidates"]) == set(candidates)
    first_result, repeat = view["candidates"]["C1"]["bench_results"]
    assert first_result["profiles"] == ["capture"] and repeat["observed_routes"]["small"] == ["r"]
    assert view["candidates"]["C2"]["bench_results"][0]["error"] == "incorrect"
    assert view["candidates"]["C2"]["parent_candidate"] == "C1"
    assert view["strategy_nodes"][0]["id"] == "N0"
    n1 = next(node for node in view["strategy_nodes"] if node["id"] == "N1")
    assert n1["references"][0]["card"] == "card"
    assert next(n for n in view["strategy_nodes"] if n["id"] == "N2")["parents"] == ["N1", "N0"]
    assert view["candidates"]["C2"]["parents"] == ["C1", "C0"]
    assert "local.py" in view["candidates"]["C2"]["source"]
    assert view["execution_timeline"]["knowledge_activity"][0]["context"]["candidate_id"] == "C1"
    timeline = view["execution_timeline"]
    assert timeline["knowledge_activity"][0]["citations"][0]["node"] == "N1"
    assert timeline["runs"][0]["phase_spans"][0]["evaluation_id"] == first_result["evaluation_id"]
    assert sync_harness_project(project)["added_events"] == 0
    from harness_tracer.harness_sync import find_harness_managed_trace_conflict
    binding = find_harness_managed_trace_conflict(store.base_dir, store.trace_id)
    assert binding["project_dir"] == str(project)
    live = HarnessPreview(store, binding)
    (store.trace_dir / "live-preview.json").write_text('{"port": 123}')
    assert live.check(123)["state"] == "current"
    signature = live.inputs()
    with history.open("a") as output:
        output.write("\n")
    assert live.inputs() != signature
    for wrong in (dict(generation="second"), dict(candidate_files={"kernel.py": files["kernel.py"]})):
        _history(project, "same", evaluation("C2", "d", **wrong))
        with pytest.raises(ValueError, match="ledger identity"):
            sync_harness_project(project)


def test_native_live_view_before_first_case_finishes(tmp_path):
    from harness_tracer.harness.live import HarnessPreview
    from harness_tracer.harness_sync import find_harness_managed_trace_conflict
    from harness_tracer.store import TraceStore

    ws = tmp_path.resolve()
    project = ws / ".tilelang-harness/demo"
    begin = _phase("1", phase="environment")
    begin["response"]["clock_domain"] = "host:local"
    project.mkdir(parents=True)
    (project / "spec.json").write_text('{"cases":{"small":{}}}')
    store = TraceStore(base_dir=project / "tracing", workspace_root=ws, trace_id="harness-demo")
    binding = find_harness_managed_trace_conflict(store.base_dir, store.trace_id, workspace_root=ws)
    assert binding["project_dir"] == str(project)
    follower = HarnessPreview(store, binding)
    store.trace_dir.mkdir(parents=True, exist_ok=True)
    (store.trace_dir / "live-preview.json").write_text('{"port": 42}')
    assert follower.check(42)["state"] == "current"
    def projected():
        return json.loads(store.meta_path.read_bytes())["operator_harness"]["execution_timeline"]
    assert not projected()["runs"]
    path = _history(project, "first", begin)
    assert follower.check(42)["state"] == "current"
    run, = projected()["runs"]
    assert run["phase_spans"][0]["status"] == "end_unknown"
    assert run["phase_spans"][0]["clock_domain"] == "host:local"

    end = _phase("1", end="2020-01-01T00:00:11Z", phase="environment")
    end["response"]["clock_domain"] = "host:local"
    with path.open("a") as stream:
        stream.write(json.dumps(end) + "\n")
    assert follower.check(42)["state"] == "current"
    assert projected()["runs"][0]["phase_spans"][0]["duration_s"] == 1

    host = path.parent / "host-events/test.json"
    host.parent.mkdir()
    host.write_text(json.dumps({"calls": {"id": dict(span_id="id", clock_domain="codex:session",
        tool="exec_command", started_at="2020-01-01T00:00:10Z", command=["pytest"])},"gaps":[]}))
    assert follower.check(42)["state"] == "current"
    evidence = projected()["native_activity"]
    assert evidence["spans"][0]["command"] == ["pytest"] and not evidence["gaps"]


def test_conflicting_card_producer_does_not_create_knowledge_edges(tmp_path):
    from harness_tracer.harness.tilelang_history import knowledge_activity
    project = tmp_path / "demo"
    _history(project, "r", dict(schema="tilelang-harness/history@1",
        arguments={"distill": {"evaluation_id": "E", "search_node_id": "N1"}},
        response={"operation": "kb", "ok": True, "result": {"distilled": {"id": "old"}}}))
    event, = knowledge_activity(project, {"C0": {"search_node_id": "N0", "bench_results": [{"evaluation_id": "E"}]}})
    assert event["context_conflict"] and event["producer"] is None and event["producer_node"] is None
