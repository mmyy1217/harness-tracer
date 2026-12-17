"""The public reader works with no producer, project tree or source files."""
import json

import pytest

from harness_tracer.cli import main
from harness_tracer.whitebox import build


def document():
    return dict(schema="tilelang-harness/whitebox@1", project="demo", generation="g", revision=1,
                lineage=[dict(kind="strategy", id="N1", candidate_ids=["C1"], hypothesis="reuse"),
                         dict(kind="candidate", id="C1", strategy_id="N1", files={"x.py": "abc"},
                              sources={"x.py": "sample = 7"}, version_number=1)],
                performance=[dict(kind="evaluation", id="E", candidate_id="C1", evaluation_terminal="unknown",
                                  promotion="blocked", run="first"),
                             dict(kind="result", id="R", evaluation_id="E", case_id="decode", case_status="failed")],
                knowledge=[], timeline=[], evidence=[], future_field=True)


def test_portable_document(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    data = document()
    dag = build(data)
    assert dag["attempts"][0]["code_changes"]["files"][0]["content"] == "sample = 7"
    row = dag["operator_harness"]["tilelang_measurements"]["rows"][0]
    assert not row["complete"] and row["case_status"] == {"decode": "failed"}
    assert dag["promoted_attempt_id"] is None
    (tmp_path / "data.json").write_text(json.dumps(data))
    assert main(["whitebox", "data.json"]) == 0
    assert "sample = 7" in (tmp_path / "index.html").read_text()
    assert not (tmp_path / ".agent-tracing").exists()


def test_reject_wrong_schema_and_ambiguous_ids():
    data = document()
    with pytest.raises(ValueError):
        build(dict(data, schema="tilelang-harness/whitebox@2"))
    data["timeline"].append(dict(kind="span", id="N1"))
    with pytest.raises(ValueError):
        build(data)


def test_strategy_edges_with_no_inline_parents():
    data = document()
    for name in ("N2", "N3"):
        data["lineage"].append(dict(kind="strategy", id=name, mode="registered", candidate_ids=[], hypothesis=name))
    for name in ("N1", "N2"):
        data["lineage"].append(dict(kind="edge", id="edge" + name, relation="strategy_from",
                                   parent_id=name, child_id="N3", primary=name == "N2"))
    nodes = build(data)["operator_harness"]["strategy_nodes"]
    assert nodes[-1]["parents"] == ["N2", "N1"]
    assert nodes[-1]["parent"] == "N2"
    data["lineage"].append(dict(kind="edge", id="cycle", relation="strategy_from",
                                parent_id="N3", child_id="N2", primary=True))
    with pytest.raises(ValueError):
        build(data)


def test_portable_transcript_rechecks_secrets_and_preserves_provenance():
    from harness_tracer.renderer import render_html
    data = document()
    data["timeline"].append(dict(kind="span", id="tool", stdout="password=synthetic_test_marker",
                                  command_text="cli --password x,synthetic_test_marker",
                                  command=["exec", "--token", "x synthetic_test_marker", "--password=x,synthetic_test_marker"]))
    data["evidence"].append(dict(record_id="tool", field="/stdout", provenance="observed", source="tool/output"))
    dag = build(data)
    assert dag["operator_harness"]["evidence"] == data["evidence"]
    assert "synthetic_test_marker" not in render_html(dag)
    assert "synthetic_test_marker" not in json.dumps(dag)


def test_legacy_missing_generation_parent_is_reported():
    from harness_tracer.harness.whitebox import project_strategy_report
    codes = {"A": dict(bench_results=[dict(evaluation_id="E1", generation="g")]),
             "B": dict(bench_results=[dict(evaluation_id="E2", parents=["E1"])])}
    project_strategy_report(codes, None, groups=[])
    assert not codes["B"]["parents"]
    assert "unresolved_parent_evaluation: E1" in codes["B"]["gaps"]


def test_portable_paired_ratio_and_route():
    data = document()
    data["performance"][1].update(case_name="small", metrics=dict(
        baseline_ms=[1, 10, 100], candidate_ms=[1, 20, 30], ratio=1))
    data["lineage"].append(dict(kind="route", id="branch", evaluation_id="E", candidate_id="C1",
                                case_id="decode", declared_route="A", observed_route=["B"]))
    data["timeline"].append(dict(kind="message", id="M", public_text="password=secret_marker"))
    dag = build(data)
    assert "secret_marker" not in json.dumps(dag)
    code = dag["operator_harness"]["candidates"]["C1"]
    assert code["assignments"]["cases"]["small"]["route"] == "A"
    result, = code["bench_results"]
    assert result["observed_routes"]["small"] == ["B"]
    assert result["cases"]["small"] == [10, 20, 1]


def test_legacy_reader_skips_inactive_registration_tree(tmp_path):
    from harness_tracer.harness.tilelang_history import native_project
    root = tmp_path.resolve() / ".tilelang-harness" / "demo"
    (root / "search").mkdir(parents=True)
    (root / "spec.json").write_text('{"cases":{"small":{}}}')
    (root / "search/tree.json").write_text('{"schema":"tilelang-harness/search@1","generations":{"old":{}}}')
    for generation in ("old", "new"):
        (root / "baseline.json").write_text(json.dumps(dict(generation=generation)))
        assert native_project(root) == (generation == "new")


def test_attached_credentials():
    from harness_tracer.harness.transcript import safe_span
    for args in (["curl", "-uuser:secret_marker"], ["mysql", "-psecret_marker"]):
        assert "secret_marker" not in json.dumps(safe_span(dict(command=args, command_text=" ".join(args))))
    for command in ("python3 -u -m tilelang_harness.observe.clock_sync", "/bin/python3.13 -B -u run.py"):
        args = command.split()
        assert safe_span(dict(command=args)) == {"command": args}
        assert safe_span(dict(combined_output="111: " + command)) == {"combined_output": "111: " + command}
        mixed = safe_span(dict(command_text=command + " --token hidden1 && curl -u hidden2:pw"))
        assert mixed["command_text"] == command + " --token <redacted> && curl -u <redacted>"
    assert safe_span(dict(command=["pytest", "-p", "plugin"]))["command"] == ["pytest", "-p", "plugin"]


def test_created_knowledge_keeps_text_time_and_both_links():
    data = document()
    data["knowledge"].append(dict(kind="distillation", id="D", card={"id": "gemm.md"},
        title="GEMM", summary="Decode once", body="Loop details", at="2026-01-01T00:00:00Z",
        clock_domain="host:t", context=dict(candidate_id="C1", search_node_id="N1", reason="reuse")))
    event, = build(data)["operator_harness"]["execution_timeline"]["knowledge_activity"]
    assert event["title"] == "GEMM" and event["body"] == "Decode once\n\nLoop details"
    assert event["producer"] == "C1" and event["producer_node"] == "N1"
    assert event["clock_domain"] == "host:t" and event["at"] == data["knowledge"][0]["at"]


def test_parent_tool_must_resolve_to_agent_span():
    data = document()
    data["performance"][0]["parent_tool_id"] = "tool"
    with pytest.raises(ValueError, match="Invalid parent tool"):
        build(data)
    data["timeline"].append(dict(kind="span", id="tool", side="operator", source="bench"))
    with pytest.raises(ValueError, match="Invalid parent tool"):
        build(data)
    data["timeline"][0].update(side="agent", source="codex_exec")
    assert build(data)["operator_harness"]["tilelang_measurements"]["rows"][0]["parent_tool_id"] == "tool"


def test_string_and_object_gaps_survive_without_a_timed_span():
    data = document()
    data["gaps"] = ["bad line #2", {"message": "no timing", "run": "trial"}, {"reason": "unknown scope"}]
    view = build(data)["operator_harness"]
    gaps = view["execution_timeline"]["native_activity"]["gaps"]
    assert [g["message"] for g in gaps] == ["bad line #2", "no timing", "unknown scope"]
    assert gaps[1]["run"] == "trial"
    assert view["tilelang_measurements"]["warnings"] == [g["message"] for g in gaps]
    assert view["knowledge"]["warnings"] == gaps
    assert data["gaps"][0] == "bad line #2"
