"""Viewer coverage is about frozen shapes, not request termination."""
from pathlib import Path
import shutil
import subprocess

import pytest


@pytest.mark.skipif(not shutil.which("node"), reason="Node required for viewer tests")
def test_coverage_and_control_labels():
    js = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js"
    checks = r"""
const assert = require('node:assert/strict');
const settings = {a:{}, b:{}, c:{}, d:{}};
const result = (...names) => ({ok:true, case_settings:settings,
  case_results:Object.fromEntries(names.map(n=>[n,{candidate_ms:[1],accuracy:true}]))});
const partial = result('a');
const status = (...rows) => recordedBenchStatus({bench_results:rows});
assert.equal(status(partial,partial),'精度通过 1/4');
assert.equal(resultTone(status(partial)),'flag-wait');
assert.equal(status(partial,result('b')),'精度通过 2/4');
assert.equal(status(partial,result('b','c','d')),'分次通过 4/4');
assert.equal(resultTone(status(result('a','b','c','d'),partial)),'flag-ok');
assert.equal(resultTone(status({...partial,ok:false})),'flag-fail');
assert.equal(resultTone(status({...partial,evaluation_terminal:'unknown'})),'flag-wait');
assert.equal(resultTone(status({...partial,case_settings:null})),'flag-wait');
assert.equal(status({...partial,case_settings:null,missing_cases:['b','c','d']}),'精度通过 1/4');
const oh={candidates:{id:{bench_results:['x','y'].map(evaluation_id=>({run:'aa',evaluation_id}))}},
  tilelang_measurements:{rows:['y','x'].map(evaluation_id=>({candidate_id:'id',run:'aa',
    evaluation_id,complete:true,evaluation_kind:evaluation_id==='x'?'probe':'bench'}))}};
oh.baseline_view = {aliases:{id:true}};
assert.equal(candidateVersionLabel('id',oh,'aa','probe'),'C0 · A/A 探测');
assert.equal(candidateVersionLabel('id',oh,'aa','bench'),'C0 · A/A 对照');
const labels = () => controlSummary(controlResults(oh,{controls:['id']}));
assert.equal(labels(),'A/A 对照 × 1 · A/A 探测 × 1');
assert.equal(resultTone(status(partial,result('b','c','d'))),'flag-covered');
assert.equal(resultTone(status({...partial,case_status:{b:'failed'}})),'flag-fail');
assert.match(controlSummary([{aaControl:'probe',case_results:{a:{accuracy:false}}}]),/有失败/);
state.language='en';
assert.equal(status(partial),'Passed 1/4');
assert.equal(resultTone(status(partial,result('b','c','d'))),'flag-covered');
assert.equal(labels(),'A/A control × 1 · A/A probe × 1');
assert.equal(resultTone(status(partial)),'flag-wait');
oh.tilelang_measurements.rows.pop();
oh.candidates.id.bench_results[0].evaluation_kind='probe';
assert.equal(labels(),'A/A control × 1 · A/A probe × 1');
delete oh.candidates.id.bench_results[0].evaluation_kind;
assert.equal(labels(),'A/A control × 1 · A/A unclassified × 1');
oh.candidates.id.bench_results[0] = {run:'aa',history_line:4};
oh.tilelang_measurements.rows.push({candidate_id:'id',run:'aa',evaluation_id:'history-line-4',evaluation_kind:'probe'});
assert.equal(labels(),'A/A control × 1 · A/A probe × 1');
oh.tilelang_measurements.rows.at(-1).evaluation_id='history-aa-line-4';
assert.equal(labels(),'A/A control × 1 · A/A probe × 1');
"""
    subprocess.run(["node"], input="const LIVE_API=null;\n" + (js / "state.js").read_text() + (js / "matrix.js").read_text()
                   + checks, text=True, check=True)


@pytest.mark.skipif(not shutil.which("node"), reason="Node required for viewer tests")
def test_knowledge_labels_clock_domains_and_initial_fit():
    js = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js"
    app = (js / "app.js").read_text()
    parts = [(js / name).read_text() for name in ("state.js", "matrix.js", "timeline.js", "trajectory.js")]
    parts.append((js / "knowledge_column.js").read_text().split("let knowledgeFrame")[0])
    parts.append(app[app.index("function fitGraph()"):app.index("function resetZoom()")])
    checks = r"""
const assert = require('node:assert/strict');
const at='2026-01-01T00:00:00Z', clock_domain='host:t';
const oh={strategy_nodes:[{id:'N6'}],candidates:{'bench-abc':{version_number:6,origin_run:'dot'}},
  execution_timeline:{knowledge_activity:[{kind:'created',card:'gemm',producer:'bench-abc',
    producer_node:'N6',reason:'reuse',at,clock_domain}]},
  tilelang_measurements:{rooflines:[{at,clock_domain,response:{ok:false}}]}};
const [card]=knowledgeCards(oh);
assert.equal(card.links.length,2);
const text=knowledgeReasons(card,oh);
assert.equal(text.split('reuse').length,2);
assert.match(text,/C6 · dot/);
assert.match(text,/N6/);
assert.doesNotMatch(text,/bench-/);
const [read] = knowledgeCards({execution_timeline:{knowledge_activity:[{id:'R',sha256:'a',card:'gemm',
  citations:['first','second','first'].map(contribution=>({contribution,node:'N6'}))}]}});
assert.equal(read.links.length,1);
assert.deepEqual([...read.links[0].reasons],['first','second']);
function ohData(){return oh;}
function fmtClock(t){return String(t);}
const [experiment]=trajectoryEvents({spans:[{id:'probe',at,clock_domain,possible_experiment:true,
  command_text:'python scratch/micro.py'}]},{});
assert.equal(experiment.lane,2);
assert.match(experiment.search,/疑似自主实验|possible experiment/);
assert.equal(experiment.label,'python scratch/micro.py');
const events=trajectoryEvents({markers:[{session_id:'s',at,clock_domain}]},oh.execution_timeline);
assert.equal(events.length,3);
assert.ok(events.every(e=>e.axis===clock_domain && Number.isFinite(e.start)));
assert.ok(events.find(e=>e.lane===6).failed);
oh.tilelang_measurements.rows=[{evaluation_id:'run1',parent_tool_id:'t1',complete:true,
  started_at:'2026-01-01T00:00:00.000101Z',recorded_at:'2026-01-01T00:00:00.010Z'}];
const related=trajectoryEvents({spans:[{id:'t1',at,clock_domain},{id:'t2',at,clock_domain}]},
  {runs:[{run_id:'r',phase_spans:[{evaluation_id:'run1',phase:'accuracy',clock_domain,
    started_at:'2026-01-01T00:00:00.000599Z'}]}]});
const tool=related.find(r=>r.e.id==='t1');
assert.deepEqual(tool.children.map(x=>x.lane),[8,4,9]);
assert.ok(tool.children.every(x=>x.parent===tool && x.section==='Harness'));
assert.equal(related.find(r=>r.e.id==='t2').children,undefined);
const mixed=trajectoryEvents({}, {runs:[{run_id:'r',evaluated_candidate_id:'bench-abc',search_node_id:'N6',
  phase_spans:[{evaluation_id:'unknown',phase:'accuracy',clock_domain,started_at:at}]}]});
const interrupted=mixed.find(r=>r.lane===4);
assert.ok(!interrupted.id && !interrupted.strategy);
const creation=events.find(e=>e.lane===3);
assert.match(creation.search,/c6/);
assert.match(creation.search,/n6/);
const viewport={clientWidth:1304,clientHeight:840,querySelector:()=>null};
const document={getElementById:()=>viewport};
function applyTransform(){}
state.bounds={minX:-200,maxX:1928,minY:0,maxY:900,mainCenter:300};
fitGraph();
assert.ok(state.tx-200*state.scale>=0 && state.tx+1928*state.scale<=1304);
state.bounds={minX:0,maxX:1240,minY:0,maxY:260};
for (const width of [890,460,320]) {
  viewport.clientWidth=width;
  fitGraph();
  assert.ok(state.tx>=0 && state.tx+1240*state.scale<=width);
  assert.ok(state.scale*1240>=width*.9);
}
"""
    subprocess.run(["node"], input="const LIVE_API=null;\n" + "\n".join(parts) + checks, text=True, check=True)


@pytest.mark.skipif(not shutil.which("node"), reason="Node required for viewer tests")
def test_live_knowledge_card_identity():
    js = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js/knowledge_column.js"
    checks = r"""
const assert = require('node:assert/strict');
let data, opened = [];
const column = {querySelectorAll:()=>opened.map(kbIndex=>({dataset:{kbIndex}}))};
const document = {getElementById:()=>column}, state = {view:'dag'};
const ohData=()=>data, viewerText=x=>x, esc=x=>x, materialDoc=x=>x;
function queueKnowledgeLines(){}
function refresh(project_id, hashes) {
  data = {project:{project_id}, execution_timeline:{knowledge_activity:
    hashes.map(sha256=>({id:sha256,card:'same.md',backend:'core',sha256}))}};
  renderKnowledgeColumn();
  opened = [...column.innerHTML.matchAll(/data-kb-index="(\d+)" open/g)].map(m=>m[1]);
  return opened;
}
refresh('a',['1','2']);
opened=['0'];
column.scrollTop=45;
assert.deepEqual(refresh('a',['2','1']),['1']);
assert.equal(column.scrollTop,45);
assert.deepEqual(refresh('a',['2','3']),[]);
opened=['1'];
assert.deepEqual(refresh('b',['2','3']),[]);
assert.equal(column.scrollTop,0);
"""
    subprocess.run(["node"], input=js.read_text().split("function queueKnowledgeLines")[0] + checks,
                   text=True, check=True)


@pytest.mark.skipif(not shutil.which("node"), reason="Node required for viewer tests")
def test_turn_bands_do_not_invent_timing_or_change_coverage():
    js = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js/trajectory.js"
    checks = r"""
const assert=require('node:assert/strict');
const point=(operation,start,session_id='a')=>({section:'Agent',axis:'local',clock:'local',
  e:{session_id,operation},start,end:start,lane:1});
const tool=(start,end)=>({...point('tool',start),lane:2,end,e:{session_id:'a',startMs:start,endMs:end}});
const start=point('turn_start',0), end=point('turn_end',10);
const rows=[start,tool(1,5),tool(3,7),point('message_received',8),end,point('turn_start',14)];
const spans=xs=>xs.map(x=>[x.start,x.end]);
const b=turnBands(rows);
assert.deepEqual(spans(b.model),[[0,1],[7,8],[8,10]]);
assert.deepEqual(spans(b.waits),[[10,14]]);
assert.equal(trajectoryCoverage(rows,0,14),6);
const legacy=turnBands([start,point('message_received',5),point('turn_start',15)]);
assert.deepEqual(spans(legacy.turns),[[0,5],[15,15]]);
assert.equal(legacy.waits.length,0);
assert.equal(turnBands([start,end,point('turn_start',14,'b')]).waits.length,0);
for (const op of ['turn_end','tool']) {
  const missing=point(op,NaN);missing.e.sequence=2;
  assert.deepEqual(turnBands([start,missing,end,point('turn_start',15)]).model,[]);
}
const open=tool(1,1);delete open.e.endMs;
assert.deepEqual(spans(turnBands([start,open,end]).model),[[0,1]]);
const orphan=tool(4,4);delete orphan.e.startMs;
assert.deepEqual(turnBands([start,orphan,end]).model,[]);
"""
    subprocess.run(["node"], input=js.read_text()+checks, text=True, check=True)
