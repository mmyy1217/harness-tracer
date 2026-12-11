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
    assert inferred["parents"]
    assert inferred["parent_reasons"]
    assert owners[canceled] not in inferred["candidate_ids"]
    independent = next(node for node in final["strategy_nodes"] if node["candidate_ids"] == [owners[canceled]])
    assert independent["origin"] == "independent" and not independent["parents"]
    assert final["candidates"][owners[canceled]]["parents"] == [owners[first]]
    decision = final["candidates"][owners[first]]["bench_results"][0]["decision"]
    assert decision == dict(note, references=[dict(reference, card="tile-reuse")])
    assert history.read_bytes() == original_history
    assert not (root / "search/tree.json").exists()
