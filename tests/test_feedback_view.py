import json

import pytest

from harness_tracer.harness.search_feedback import join_feedback
from harness_tracer.harness.whitebox import planned_groups


@pytest.mark.parametrize("version,link_version", [(1, 1), (1, 2), (2, 2)])
def test_feedback_join_requires_matching_generation_and_one_link_per_plan(tmp_path, version, link_version):
    policy = f"tilelang-harness/search-feedback@{version}"
    advice = dict(policy=policy, strategy_id="N1", evaluation_id="a", state="IMPROVING",
                  recommendation="CONTINUE", evidence=["a"])
    decision = dict(after="a", policy=policy, action="SWITCH_IDEA", followed=False,
                    reason="test a new mechanism", recommendation="CONTINUE", evidence=["a"])
    if version == 2:
        advice.pop("recommendation")
    if link_version == 2:
        decision = dict(after="a", policy="tilelang-harness/search-feedback@2", evidence=["a"])
    data = dict(schema="tilelang-harness/plans@1", nodes={}, runs={}, declarations={})
    from hashlib import sha256
    for n, run in (("N1", "one"), ("N2", "two")):
        node = dict(id=n, generation="g", hypothesis=n, references=[], parents=[])
        data["nodes"][n] = node
        digest = sha256(json.dumps(node, sort_keys=True).encode()).hexdigest()
        data["declarations"][n] = digest
        data["runs"][run] = dict(strategy_id=n, generation="g", declaration_sha256=digest)
    data["runs"]["two"]["search_decision"] = decision

    def batch(run, eid):
        return dict(run=run, evaluation_id=eid, plan=data["runs"][run], generation="g")

    path = tmp_path / "runs/one/feedback/a.json"
    path.parent.mkdir(parents=True)
    for generation in ("g", "wrong"):
        path.write_text(json.dumps(dict(schema="tilelang-harness/feedback-record@1",
                                        generation=generation, run="one", feedback=advice)))
        a = batch("one", "a")
        b = batch("two", "b")
        candidates = dict(C1=dict(bench_results=[a]), C2=dict(bench_results=[b, batch("two", "c")]))
        nodes = planned_groups(candidates, data)
        join_feedback(tmp_path, candidates, nodes)
        assert ("search_feedback" in a) == (generation == "g")
        assert len(a["search_responses"]) == 1
        assert a["search_responses"][0]["targets"] == ["C2"]
        assert b["responds_to"]["decision"] == {
            k: v for k, v in decision.items() if k not in ("followed", "recommendation")}
        assert "recommendation" not in a.get("search_feedback", {})
        assert not any("_response_bindings" in n for n in nodes)
