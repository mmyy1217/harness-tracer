"""Whitebox timelines built from legacy evaluation receipts."""
import json
from pathlib import Path
import shutil
import subprocess

import pytest

from harness_tracer.whitebox import build


START = "2026-12-21T07:50:05.729275Z"
CASE = "2026-12-21T07:51:48.942342Z"
END = "2026-12-21T07:51:53.914737Z"


def snapshot(**fields):
    row = dict(kind="evaluation", id="E", run="aa-pair", generation="g",
               evaluation_kind="bench", terminal=True, recorded_at=END)
    row.update(fields)
    return dict(schema="tilelang-harness/whitebox@1", generation="g", project="demo", revision=1,
                lineage=[], timeline=[], evidence=[], knowledge=[], performance=[
                    row, dict(kind="result", id="R", evaluation_id="E", case_id="pair")])


def receipt(op, at, **fields):
    return json.dumps(dict(schema="tilelang-harness/history@1", timestamp=at, arguments=dict(operation=op),
                           response={"generation": "g", "evaluation_id": "E", **fields})) + "\n"


@pytest.fixture
def history(tmp_path):
    file = tmp_path / "demo/runs/aa-pair/history.jsonl"
    file.parent.mkdir(parents=True)
    file.write_text(receipt("evaluation_start", START) + receipt("bench_case", CASE, case="pair")
                    + receipt("bench", END) + '{"partial":')
    return file


def row(doc, path=None):
    return build(doc, history_dir=path)["operator_harness"]["tilelang_measurements"]["rows"][0]


def test_opt_in_timing(history):
    doc = snapshot()
    timed = row(doc, history.parents[2])
    assert timed["started_at"] == START
    assert timed["case_checkpoints"] == [dict(at=CASE, case="pair", line=2)]
    assert "started_at" not in row(doc)
    assert "started_at" not in row(snapshot(recorded_at=CASE), history.parents[2])
    with pytest.raises(ValueError):
        row(doc, history.parent)


@pytest.mark.parametrize("bad", [
    receipt("evaluation_start", START, generation="other"),
    receipt("evaluation_start", START, evaluation_id="other"),
    receipt("evaluation_start", START, project="other"),
    receipt("evaluation_start", START) * 2,
    receipt("evaluation_start", "2026-12-21T07:53:00Z"),
    receipt("evaluation_start", "2026-12-21T07:50:00"),
])
def test_unverified_start(history, bad):
    history.write_text(bad + receipt("bench", END))
    assert "started_at" not in row(snapshot(), history.parents[2])


def test_freeze_points_only(history):
    history.write_text(receipt("freeze_case", CASE, evaluation_id=None, case="pair")
                       + receipt("freeze", END, evaluation_id=None))
    frozen = row(snapshot(evaluation_kind="freeze"), history.parents[2])
    assert "started_at" not in frozen
    assert frozen["case_checkpoints"] == [dict(at=CASE, case="pair", line=1)]


@pytest.mark.skipif(not shutil.which("node"), reason="Node required")
def test_timeline_dispatch_and_wall_time(history):
    js = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js"
    dag = build(snapshot(), history_dir=history.parents[2])
    src = "const LIVE_API=null, DAG=" + json.dumps(dag) + ";\n"
    src += "\n".join((js / f).read_text() for f in ("state.js", "timeline.js", "trajectory.js"))
    src += """
    const assert=require('node:assert/strict');
    function ohData(){return DAG.operator_harness;}
    const tl=harnessTimelineData();
    const rows=()=>trajectoryEvents(tl.native_activity,tl);
    const [windowEvent,point,result]=rows();
    assert.equal(windowEvent.e.duration_s,108.185);
    assert.equal(windowEvent.end,result.start);
    assert.equal(point.e.case_id,'pair');
    assert.equal(point.start,point.end);
    assert.equal(trajectoryCoverage(rows(),0,Infinity),0);
    const overlapping=[windowEvent,{...windowEvent,start:windowEvent.start+1}];
    assert.equal(trajectoryCoverage(overlapping,0,Infinity,null,true),108185);
    assert.equal(trajectoryCoverage(overlapping,windowEvent.start,windowEvent.start+500,null,true),500);
    const [row]=ohData().tilelang_measurements.rows;
    delete row.started_at;
    delete row.case_checkpoints;
    assert.ok(harnessTimelineData());
    assert.equal(rows().length,1);
    assert.equal(rows()[0].start,rows()[0].end);
    row.complete=false;
    row.evaluation_kind='evaluation_start';
    assert.equal(rows().length,1);
    assert.equal(rows()[0].e.pending,true);
    assert.equal(rows()[0].e.ended_at,undefined);
    """
    subprocess.run(["node"], input=src, text=True, check=True)


def test_verified_sources_and_comparisons_are_not_parents(history):
    from hashlib import sha256

    root = history.parents[2]
    (root / "sources").mkdir()
    content = "a = 1\nb = 2\nc = 3\nd = 4\n"
    files = []
    for body in (content, content + "e = 5\n"):
        digest = sha256(body.encode()).hexdigest()
        files.append(digest)
        (root / "sources" / digest).write_text(body)
    (root / "baseline.json").write_text(json.dumps(dict(
        generation="g", frozen_files={"src/original/kernel.py": files[0]})))
    doc = snapshot(candidate_id="C2")
    doc["lineage"] = [dict(kind="candidate", id="C0"),
                      dict(kind="candidate", id="C1", files={"src/kernel.py": files[0]}),
                      dict(kind="candidate", id="C2", files={"src/kernel.py": files[1]})]
    for cid, kind, at in [("C0", "freeze", "2026-12-21T07:45:00Z"), ("C1", "bench", "2026-12-21T07:46:00Z")]:
        doc["performance"].append(dict(kind="evaluation", id="e"+cid, candidate_id=cid,
            terminal=True, run=cid, evaluation_kind=kind, recorded_at=at,
            experiment_role="aa" if cid=="C1" else None))
    dag = build(doc, history_dir=root)
    assert not dag["edges"]
    assert dag["attempts"][0]["code_changes"]["files"][0]["content"] == content
    links = dag["operator_harness"]["comparison_edges"]
    assert [(e["source"], e["target"], e["match"]) for e in links] == [
        ("C0", "C1", "identical"), ("C0", "C2", "similar")]
    assert not build(doc)["attempts"][0]["code_changes"]["files"]
    doc["lineage"].append(dict(kind="edge", id="edge", relation="code_from", parent_id="C1", child_id="C2"))
    assert "comparison_edges" not in build(doc, history_dir=root)["operator_harness"]
    (root / "sources" / files[1]).write_text("unverified")
    assert row(doc, root)["candidate_id"] == "C2"
    assert build(doc, history_dir=root)["attempts"][2]["code_changes"]["files"][0]["content"] is None


def test_promotion_and_artifact_have_distinct_time_bases(history):
    import os
    from datetime import datetime
    history.write_text(receipt("evaluation_start", START) + receipt("bench", END) +
                       receipt("promote", END, ok=True, promoted=True))
    artifact = history.parent / "pipe/summary.json"
    artifact.parent.mkdir()
    artifact.write_text("{}")
    stamp = datetime.fromisoformat(CASE.replace("Z", "+00:00")).timestamp()
    os.utime(artifact, (stamp, stamp))
    timeline = build(snapshot(), history_dir=history.parents[2])["operator_harness"]["execution_timeline"]
    promo, point = timeline["lifecycle_events"]
    assert promo["promoted"] and promo["operation"] == "promote"
    assert point["time_basis"] == "local_file_mtime"
    assert point["label"] == "pipe/summary.json"


@pytest.mark.skipif(not shutil.which("node"), reason="requires Node")
def test_timeline_folding_roundtrip_and_live_evidence():
    js = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js"
    src = "const LIVE_API='/api/dag', DAG={};\n"
    src += "\n".join((js / f).read_text() for f in ("state.js", "timeline.js", "trajectory.js"))
    src += """
    const assert=require('node:assert/strict');
    const at=Date.parse('2026-12-22T00:00:00Z');
    const ms=minutes=>at+60000*minutes;
    const windows=[[0,20],[1,2],[25,25],[565,568],[590,590]].map(([a,b])=>
      ({x0:ms(a),x1:ms(b),start:ms(a),end:ms(b),e:{}}));
    const axis=trajectoryScale(at,ms(590),windows,true);
    assert.equal(axis.gaps.length,2);
    assert.equal(axis.gaps[0].from,ms(25));
    assert.equal(trajectoryGapLabel(axis.gaps[0]),'9h0m0s');
    assert.equal(axis.span,30*60000);
    for (const i of [0,1,20,25,26,180,564,565,566,568,570,589,590])
      assert.ok(Math.abs(axis.invert(axis.project(ms(i)))-ms(i))<.01);
    const plain=trajectoryScale(at,ms(590),windows,false);
    assert.equal(plain.span,590*60000);
    assert.equal(plain.gaps.length,0);
    assert.equal(trajectoryCoverage(windows,at,ms(590)),23*60000);

    const item={run:'start-only',evaluation_id:'test',evaluation_kind:'evaluation_start',
      recorded_at:new Date(at).toISOString(),complete:false};
    const ohData=()=>({tilelang_measurements:{rows:[item]}});
    const [start]=trajectoryEvents({},{});
    assert.equal(start.start,start.end);
    assert.equal(start.e.status,'end_unknown');
    assert.ok(!evaluationIsLive(start.e,at+1000));
    item.heartbeat_at=new Date(ms(2)).toISOString();
    const [open]=trajectoryEvents({},{});
    assert.ok(evaluationIsLive(open.e,ms(2)+500));
    assert.ok(!evaluationIsLive(open.e,ms(1)));
    assert.ok(!evaluationIsLive(open.e,ms(4)));
    assert.equal(trajectoryCoverage([{...open,end:ms(2)}],at,ms(3),null,true),0);

    Object.assign(item,{complete:true,evaluation_kind:'bench',started_at:new Date(at).toISOString(),
      recorded_at:new Date(ms(3)).toISOString(),ok:true});
    const [done]=trajectoryEvents({},{});
    assert.equal(done.key,start.key);
    assert.equal(done.e.status,'completed');
    assert.equal(done.e.duration_s,180);
    assert.ok(!evaluationIsLive(done.e,ms(2)+500));
    """
    subprocess.run(["node"], input=src, text=True, check=True)
