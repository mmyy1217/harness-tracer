import json
import subprocess
import sys
from hashlib import sha256
from pathlib import Path

import pytest

from harness_tracer.harness.whitebox import STRATEGY_REPORT_SCHEMA, _groups


def test_structured_strategy_expects_a_benefit_in_both_languages():
    cid = "bench-tile"
    candidates = {cid: {"bench_results": []}}
    english = dict(title="Larger tile", summary="Increase the K tile.", basis="Source diff.")
    entry = dict(title="扩大分块", summary="增大 K 分块。", basis="源码差异。", expected_benefit=None,
                 candidate_ids=[cid], translations={"en": english})
    report = dict(schema=STRATEGY_REPORT_SCHEMA, strategies=[entry])

    with pytest.raises(ValueError, match=r"en\.expected_benefit is required"):
        _groups(candidates, report)
    english["expected_benefit"] = "Reduce input loads."
    with pytest.raises(ValueError, match="known or unknown in both languages"):
        _groups(candidates, report)
    english["expected_benefit"] = None
    node, = _groups(candidates, report)
    assert node["expected_benefit"] is None and node["translations"]["en"]["expected_benefit"] is None


def test_whitebox_sync_groups_recorded_versions_and_keeps_provenance(tmp_path):
    root = tmp_path / ".tilelang-harness/decode"
    history = root / "runs/main/history.jsonl"
    history.parent.mkdir(parents=True)
    baseline, first, repeat, second, canceled = (digit * 32 for digit in "abcde")
    reference = {"kind": "knowledge", "read_id": "main/read-one", "contribution": "Reuse the input tile."}
    note = {"hypothesis": "Double the K tile.", "origin": "referenced", "references": [reference]}
    metrics = dict(accuracy=True, candidate_ms=[3, 4], baseline_ms=[5, 6], ratio=.65)
    def row(eid, sha, **kwargs):
        return dict(run="main", evaluation_id=eid, generation="g",
                    candidate_files={"kernel.py": sha * 64}, **kwargs)

    content = "Reuse reduces loads"
    records = [
        ("freeze", dict(run="main", evaluation_id=baseline, generation="g",
                        frozen_files={"exam.py": "0" * 64}, cases={})),
        ("kb", dict(read="tile-reuse"), dict(ok=True, result={
            "content": content, "backend": "local", "receipt": dict(
                id="main/read-one", project="decode", run="main", card="tile-reuse",
                backend="local", sha256=sha256(content.encode()).hexdigest())})),
        ("bench", row(first, "1", decision=note, parents=[baseline], cases={"q6": metrics})),
        ("probe", row(repeat, "1", cases={"q6": metrics})),
        ("bench", row(second, "2", parents=[first], cases={"q6": metrics})),
        ("evaluation_start", row(canceled, "3", evaluation_kind="bench", cases={}, ok=False, parents=[first],
                                 decision=dict(hypothesis="Try an independent idea", origin="independent"))),
        ("bench_phase_end", row(canceled, "3", case="q6", phase="accuracy", status="failed")),
    ]
    with history.open("w") as stream:
        for op, *fields in records:
            args, data = ({}, fields[0]) if len(fields) == 1 else fields
            stream.write(json.dumps(dict(schema="tilelang-harness/history@1", arguments=dict(args, operation=op),
                                         response=dict(data, operation=op))) + "\n")
    original_history = history.read_bytes()

    def sync(*args):
        result = subprocess.run([sys.executable, "-m", "harness_tracer", "sync-harness", "--project-dir", str(root),
                                 "--whitebox", "--json", *args], check=True, capture_output=True, text=True)
        viewer = Path(json.loads(result.stdout)["viewer_path"])
        assert viewer.is_file()
        return json.loads(viewer.with_name("meta.json").read_text())["operator_harness"]

    preliminary = sync()
    candidates = preliminary["candidates"]
    owners = {attempt["evaluation_id"]: cid for cid, item in candidates.items()
              for attempt in item["bench_results"]}
    assert owners[first] == owners[repeat]
    assert candidates[owners[second]]["parents"] == [owners[first]]
    interrupted = next(row for row in preliminary["tilelang_measurements"]["rows"]
                       if row.get("evaluation_id") == canceled)
    assert interrupted["candidate_id"] == owners[canceled]
    assert interrupted["case_status"]["q6"] == "failed" and not interrupted["complete"]
    citations = preliminary["execution_timeline"]["knowledge_activity"]
    assert next(entry for entry in citations if entry.get("id") == "main/read-one")["citations"][0]["candidate"] == owners[first]

    report = root / "tracing/strategy-report.json"
    report.write_text(json.dumps({"schema": STRATEGY_REPORT_SCHEMA, "strategies": [
        dict(title="调整 K 分块", basis=f"评测 {first} 和 {second} 的源码差异",
             summary="增大 K 分块。", expected_benefit="复用输入，减少重复加载。",
             translations={"en": {"title": "Increase the K tile", "summary": "Use a larger K tile.",
                 "expected_benefit": "Reuse inputs to reduce repeated loads.", "basis": f"Source diff from {first} and {second}."}},
             candidate_ids=[owners[first], owners[second]])
    ]}))
    final = sync("--strategy-report", str(report))
    inferred = next(node for node in final["strategy_nodes"] if node["title"] == "事后归纳 · 调整 K 分块")
    assert inferred["candidate_ids"] == [owners[first], owners[second]]
    assert inferred["summary"] == "增大 K 分块。" and inferred["expected_benefit"] == "复用输入，减少重复加载。"
    assert inferred["translations"]["en"]["expected_benefit"] == "Reuse inputs to reduce repeated loads."
    assert inferred["posthoc"] is True
    assert not inferred["parents"] and not inferred["parent_reasons"]
    assert owners[canceled] not in inferred["candidate_ids"]
    assert preliminary["strategy_nodes"] == []
    assert final["strategy_nodes"] == [inferred]
    assert not final["candidates"][owners[canceled]].get("search_node_id")
    assert final["candidates"][owners[canceled]]["parents"] == [owners[first]]
    decision = final["candidates"][owners[first]]["bench_results"][0]["decision"]
    assert decision == dict(note, references=[dict(reference, card="tile-reuse")])
    assert history.read_bytes() == original_history
    assert not (root / "search/tree.json").exists()


def test_plan_members_follow_versions_even_if_runs_sort_backwards():
    from harness_tracer.harness.whitebox import project_strategy_report
    candidates = {"expand": dict(version_number=2, bench_results=[]),
                  "table": dict(version_number=1, bench_results=[])}
    group = dict(id="N1", mode="registered", candidate_ids=list(candidates))
    node, = project_strategy_report(candidates, None, groups=[group])
    assert node["candidate_ids"] == ["table", "expand"]


def test_full_native_code_and_diff_beyond_attachment_limit(tmp_path):
    project = tmp_path / ".tilelang-harness/long-source"
    history = project / "runs/main/history.jsonl"
    history.parent.mkdir(parents=True)
    rows = []
    for index, label in enumerate(("old", "new")):
        text = "".join(f"{label}_{i} = {i}  # large kernel fixture\n" for i in range(15000))
        assert len(text) > 512 * 1024
        sha = sha256(text.encode()).hexdigest()
        blob = project / "snapshots" / sha[:12] / sha
        blob.parent.mkdir(parents=True)
        blob.write_text(text)
        data = dict(operation="bench", run="main", generation="g", evaluation_id="ab"[index]*32,
                    candidate_files={"kernel.py": sha}, cases={}, parents=["a"*32] if index else [])
        rows.append(json.dumps(dict(schema="tilelang-harness/history@1",
                                    arguments={"operation": "bench"}, response=data)))
    history.write_text("\n".join(rows) + "\n")
    result = subprocess.run([sys.executable, "-m", "harness_tracer", "sync-harness", "--project-dir",
                             str(project), "--whitebox", "--json"], check=True, capture_output=True, text=True)
    html = Path(json.loads(result.stdout)["viewer_path"]).read_text()
    assert text.rstrip().splitlines()[-1] in html
    assert "-old_14999 = 14999" in html and "+new_14999 = 14999" in html


def test_registered_declaration_digest_guards_original_text():
    from harness_tracer.harness.whitebox import planned_groups
    entry = dict(id="N1", generation="g", hypothesis="reuse", parents=[], references=[])
    digest = sha256(json.dumps(entry, sort_keys=True).encode()).hexdigest()
    data = dict(schema="tilelang-harness/plans@1", nodes={"N1": entry}, declarations={"N1": digest})
    assert planned_groups({}, data)[0]["title"] == "reuse"
    entry["hypothesis"] = "other"
    with pytest.raises(ValueError, match="changed declaration"):
        planned_groups({}, data)


def test_native_rollback_uses_distinct_version_regardless_of_order():
    from harness_tracer.harness.versions import version_ids
    rows = [dict(evaluation_id=eid, generation="g", candidate_files={"op.py": sha}, parents=parents)
            for eid, sha, parents in [("z", "A", []), ("b", "B", ["z"]), ("a", "A", ["b"])]]
    versions = version_ids(rows)
    assert versions == version_ids(reversed(rows))
    assert len(set(versions.values())) == 3


def test_reference_to_rollback_repeat_keeps_version():
    from harness_tracer.harness.versions import version_ids
    rows = [dict(evaluation_id=eid, generation="g", candidate_files={"op.py": sha}, parents=parents, run=run)
            for eid, sha, parents, run in [("1","A",[],"first"), ("2","B",["1"],"other"),
                                           ("3","A",["2"],"undo"), ("4","A",[],"undo"), ("5","C",["4"],"new")]]
    before = version_ids(rows[:-1])
    after = version_ids(rows)
    assert after["4"] == before["4"] == after["3"] != after["1"]


def test_failed_launcher_binding_and_ordered_parents():
    from types import SimpleNamespace
    from harness_tracer.harness.whitebox import attach_launch_failures, project_strategy_report
    candidates = {cid: dict(bench_results=[dict(evaluation_id=cid, generation="g")]) for cid in ("a", "z", "c")}
    candidates["c"]["bench_results"][0]["parents"] = ["z", "a", "z"]
    project_strategy_report(candidates, SimpleNamespace(add_edge=lambda **kw: None), groups=[])
    assert candidates["c"]["parents"] == ["z", "a"]
    nodes = {"N1": dict(id="N1", planned_runs={"retry": "digest"}, planned_at={"retry": "2026-01-01T00:00:00Z"})}
    failed = dict(activity="benchmark_command", status="failed", exit_code=1, started_at="2026-01-02T00:00:00Z")
    attach_launch_failures(nodes, [
        dict(failed, planned_run="retry", declaration_sha256="wrong", strategy_id="N1"),
        dict(failed, planned_run="retry", declaration_sha256="digest", strategy_id="N1"),
        dict(failed, command_text="python3 run.py bench --run retry", combined_output="SyntaxError: invalid"),
        dict(failed, command_text="python3 run.py bench --run retry", combined_output="SyntaxError: invalid", binding_checked=True),
        dict(failed, command_text="python3 run.py bench --run retry", combined_output="SyntaxError: invalid", started_at="2025-01-01T00:00:00Z"),
        dict(failed, command_text="false && python3 run.py bench --run retry", combined_output="SyntaxError: invalid"),
    ])
    direct, inferred = nodes["N1"]["launch_failures"]
    assert not direct["binding_inferred"] and inferred["binding_inferred"]


def test_multi_parent_diff_uses_primary_for_entire_tree(tmp_path):
    from harness_tracer.graph import build_dag
    from harness_tracer.store import TraceStore
    project = tmp_path / ".tilelang-harness/demo"
    history = project / "runs/main/history.jsonl"
    history.parent.mkdir(parents=True)
    with history.open("w") as out:
        for i, names in enumerate([["a", "old"], ["b"], ["a", "b"]]):
            files = {}
            for name in names:
                digest = sha256(name.encode()).hexdigest()
                blob = project / "snapshots" / digest[:12] / digest
                blob.parent.mkdir(parents=True, exist_ok=True)
                blob.write_text(name)
                files[name + ".py"] = digest
            row = dict(operation="bench", run="main", generation="g", evaluation_id="abc"[i]*32,
                       candidate_files=files, cases={}, parents=["a"*32, "b"*32] if i == 2 else [])
            print(json.dumps(dict(schema="tilelang-harness/history@1", arguments={"operation": "bench"},
                                  response=row)), file=out)
    result = subprocess.check_output([sys.executable, "-m", "harness_tracer", "sync-harness",
                                      "--project-dir", str(project), "--whitebox", "--json"])
    root = Path(json.loads(result)["viewer_path"]).parent
    dag = build_dag(TraceStore(root.parent.parent, root.name, tmp_path))
    child, = [a for a in dag["attempts"] if len(dag["operator_harness"]["candidates"][a["id"]]["parents"]) == 2]
    assert {f["path"]: f["status"] for f in child["code_changes"]["files"]} == {
        "a.py": "unchanged", "b.py": "added", "old.py": "removed"}


def test_invalid_batch_does_not_drop_other_strategies():
    from harness_tracer.harness.whitebox import planned_groups
    entry = dict(id="N1", generation="g", hypothesis="tile", parents=[], references=[])
    binding = {"strategy_id": "N1", "generation": "g"}
    data = dict(schema="tilelang-harness/plans@1", nodes={"N1": entry}, runs={"bad": binding, "good": binding})
    bad = dict(plan=binding, run="bad")
    group, = planned_groups({"a": dict(bench_results=[bad]),
                             "b": dict(bench_results=[dict(plan=binding, run="good", generation="g")])}, data)
    assert group["candidate_ids"] == ["b"] and bad["plan_gap"] == "unverified_plan_binding"


def test_masked_launch_preserves_shell_status_and_checks_plan_time():
    from harness_tracer.harness.whitebox import attach_launch_failures
    nodes = {"N1": dict(id="N1", planned_runs={"lut": "d"}, planned_at={"lut": "2026-01-01T00:00:00Z"})}
    script = "cat >candidate.py <<'PY'\ndef broken()\nPY\npython3 run.py bench --run lut --case square 2>logs/startup.err; tail -5 logs/startup.err"
    span = dict(activity="benchmark_command", status="returned", exit_code=0, binding_checked=True,
                command_text=f'/bin/zsh -lc "{script}"', started_at="2026-01-02T00:00:00Z",
                combined_output='  File "/tmp/candidate.py", line 7\nSyntaxError: expected colon\n')
    others = [
        dict(span, started_at="2025-01-01T00:00:00Z"),
        dict(span, command_text=script.replace("tail -5 logs/startup.err", "tail -5 stale.err")),
        dict(span, command_text="false && " + script),
        dict(span, command_text=script.replace("2>", "2>>")),
        dict(span, command_text=script.replace("--case", "--run")),
        dict(span, combined_output="SyntaxError: example"),
    ]
    attach_launch_failures(nodes, [span, *others])
    failure, = nodes["N1"]["launch_failures"]
    assert failure["binding_inferred"] and failure["inferred_launch_error"] == "SyntaxError"
    assert span["exit_code"] == 0 and span["status"] == "returned"
    assert others[0]["inferred_launch_error"] == "SyntaxError" and "strategy_id" not in others[0]
    assert all("inferred_launch_error" not in other for other in others[1:])
    explicit = dict(span, declaration_sha256="d", binding_inferred=False)
    mismatch = dict(explicit, planned_run="unrelated")
    for _ in range(2):
        attach_launch_failures(nodes, [explicit, mismatch, dict(explicit, declaration_sha256="wrong")])
        recorded, = nodes["N1"]["launch_failures"]
        assert not recorded["binding_inferred"] and recorded["planned_run"] == "lut"


def test_later_rollback_does_not_relabel_an_earlier_unparented_repeat():
    from harness_tracer.harness.versions import version_ids
    rows = [dict(evaluation_id=e, candidate_files={"x.py": src}, run=run, parents=parents)
            for e, src, run, parents in [("a", "A", "a", []), ("b", "B", "b", ["a"]),
                                          ("r1", "A", "retry", []), ("r2", "A", "retry", ["b"]),
                                          ("r3", "A", "retry", [])]]
    before = version_ids(rows[:3])
    after = version_ids(rows)
    assert before["r1"] == after["r1"] == after["a"]
    assert after["r3"] == after["r2"] != after["r1"]
