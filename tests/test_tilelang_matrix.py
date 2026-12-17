import json
import subprocess
from pathlib import Path

from harness_tracer.harness_sync import sync_harness_project


def test_native_matrix_shows_checkpoints_failures_scope_and_roofline(tmp_path):
    root = tmp_path.resolve() / ".tilelang-harness" / "matrix"
    path = root / "runs/test/history.jsonl"
    path.parent.mkdir(parents=True)
    good = dict(run="test", evaluation_id="a"*32, generation="g", candidate_files={"kernel.py": "1"*64})
    starting = dict(good, evaluation_kind="bench", case_status={"left": "not_measured", "right": "not_measured", "tail": "not_measured"})
    roofline = dict(ok=True, result=dict(achieved_gflops=10, arithmetic_intensity=2, peak_gflops=30, missing_evidence=["ops"],
                                         measured_ceilings=dict(peak_gflops=22, source="calibration.json")))
    metrics = dict(accuracy=True, candidate_ms=[3, 4], baseline_ms=[5, 6], ratio=.65, roofline=roofline)
    failed = dict(good, evaluation_id="b"*32, ok=False, cases={"left":dict(accuracy=False)},
                  case_status={"left":"failed", "right":"not_requested"})
    records = [("evaluation_start", starting), ("bench_case",dict(good, case="left", data=metrics)),
               ("bench_phase_end", dict(good, case="right", phase="accuracy", status="failed")),
               ("bench_phase_end", dict(good, case="left", phase="profile", status="interrupted")),
               ("bench",failed)]
    path.write_text("".join(json.dumps(dict(schema="tilelang-harness/history@1", arguments=dict(operation=op),
        response=data))+"\n" for op,data in records))
    result = sync_harness_project(root)
    dag = json.loads(Path(result["viewer_path"]).with_name("meta.json").read_text())["operator_harness"]
    data = dag["tilelang_measurements"]
    first, second = data["rows"]
    assert first["case_status"] == {"left":"measured","right":"failed","tail":"unknown"} and not first["complete"]
    assert second["case_status"] == {"left":"failed","right":"not_requested"}
    assets = Path(__file__).resolve().parents[1] / "harness_tracer/viewer/assets/js"
    # Exercise the bundled renderer against the actual sync payload without a browser or device.
    js = "const LIVE_API = null;\n" + (assets / "state.js").read_text() + (assets / "matrix.js").read_text() + """
const report=JSON.parse(require('fs').readFileSync(0));
const [first, second]=report.tilelang_measurements.rows;
const id='bench-example';
first.candidate_id=second.candidate_id=id;
report.candidates[id]={bench_results:[{run:'lookup'}], search_node_id:'N-example'};
const strategy = {id:'N-example',title:'FP8 查表',summary:'用查表替代解码。',
  translations:{en:{title:'FP8 lookup',summary:'Replace decoding with a lookup.'}}};
report.strategy_nodes=[strategy];
if (strategyText(strategy).summary !== '用查表替代解码。') throw new Error('Expected Chinese by default');
const chinese = renderTilelangMeasurements(report.tilelang_measurements, report);
state.language = 'en';
if (strategyText(strategy).summary !== 'Replace decoding with a lookup.') throw new Error('Expected translated summary');
if (strategyText({id:'N-old',hypothesis:'Original hypothesis'}).summary !== 'Original hypothesis') throw new Error('Expected legacy hypothesis fallback');
console.log(JSON.stringify([chinese, renderTilelangMeasurements(report.tilelang_measurements, report)]));
"""
    out, english = json.loads(subprocess.run(["node", "-e", js], input=json.dumps(dag), text=True, capture_output=True, check=True).stdout)
    for word in ("已测", "未知", "失败", "未请求", "3.5 ms", "目录上限", "实测上限", "calibration.json", "<polyline", "<circle", "<ellipse", "缺少输入依据 ops", "GFLOP/s · 结束状态未知"):
        assert word in out
    assert 'data-jump-attempt="bench-example"' in out and '>lookup</button>' in out and "FP8 查表" in out
    assert "FP8 lookup" in english and "Candidate version" in english


def test_managed_candidate_without_registered_run_binds_once_by_full_source(tmp_path):
    from harness_tracer.harness.tilelang_history import collect_native_runs, _collect_bench_result
    from unittest.mock import Mock
    root = tmp_path.resolve() / ".tilelang-harness" / "test"
    path = root / "runs/test/history.jsonl"
    path.parent.mkdir(parents=True)
    files = {"kernel.py": "a"*64, "helper.py": "b"*64}
    cid = "C3"
    candidates = {cid: dict(candidate_id=cid, manifest_path="C3.md", source_identity=files)}
    result = dict(run="test", candidate_id=cid, candidate_files=files, evaluation_id="e"*32,
                  cases={"one": dict(baseline_ms=[1], candidate_ms=[2], ratio=2)})
    record = dict(schema="tilelang-harness/history@1", arguments=dict(operation="bench"), response=result)
    path.write_text(json.dumps(record)+"\n")
    collect_native_runs(root, {}, candidates, {}, Mock())
    _collect_bench_result(record, dict(run_id="test", evaluated_candidate_id=cid), candidates)
    assert list(candidates) == [cid] and len(candidates[cid]["bench_results"]) == 1
    record["response"] = dict(result, evaluation_id="d"*32, candidate_files={"kernel.py": "a"*64})
    _collect_bench_result(record, dict(run_id="test", evaluated_candidate_id=cid), candidates)
    assert len(candidates[cid]["bench_results"]) == 1


def test_same_source_diagnostics_and_independent_event_control():
    assets = Path(__file__).resolve().parents[1] / "harness_tracer/viewer/assets/js"
    js = "const LIVE_API=null, DAG={};\n" + (assets / "state.js").read_text() + (assets / "matrix.js").read_text()
    drawer = (assets / "drawer.js").read_text()
    js += drawer[drawer.index("function priorExperimentCard"):drawer.index("function nativeCandidateCards")]
    js += """
function reportFieldTable(rows){return JSON.stringify(rows)}
const diag = {generation:'g', run:'test', evaluation_id:'d', experiment_role:'diagnostic',
  started_at:'2026-01-01T00:02:00Z',diagnostic:'<test>'};
const bench = {generation:'g',run:'suite',evaluation_kind:'bench',prior_diagnostic_ids:['d'],
  started_at:'2026-01-01T00:01:00Z',timing_mode:'profiler_task',objective:'kernel',
  cases:{x:{candidate_ms:[2,4],event_samples_ms:{candidate:[5,7]}}},case_status:{x:'measured'}};
const oh = {tilelang_measurements:{rows:[diag,bench,{...diag,generation:'other',diagnostic:'unrelated'}]}};
console.log(JSON.stringify([priorExperimentCard([bench],oh),renderTilelangMeasurements(oh.tilelang_measurements,oh)]));
"""
    card, matrix = json.loads(subprocess.check_output(["node", "-e", js], text=True))
    assert card.index("00:01:00") < card.index("00:02:00")
    assert "unrelated" not in card and "data-jump-run" not in card and "&lt;test&gt;" in card
    assert "Kernel 3 ms" in matrix and "Event 6 ms" in matrix
