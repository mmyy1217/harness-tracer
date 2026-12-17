"""Exercise the offline reader's comparison logic without a browser dependency."""

from pathlib import Path
import shutil
import subprocess

import pytest


@pytest.mark.skipif(not shutil.which("node"), reason="Node required for viewer tests")
def test_compare_versions():
    module = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js/compare.js"
    checks = r"""
const assert = require('node:assert/strict');
const viewerText = (_,en) => en;
const att = (id,files) => ({id,code_changes:{files}});
const base = att('C1',[{path:'a/x.py',content:'old\n'}, {path:'b/x.py',content:'keep\n'}]);
const current = att('C5',[{path:'a/x.py',content:'new\n'}, {path:'c/x.py',content:'keep\n'}]);
const DAG = {attempts:[base,current]};
const oh = {candidates:{C1:{}, C5:{}}};
comparisonChoices.set('C5','C1');
const changes = comparisonFiles(current,oh);
assert.deepEqual(changes.map(f=>f.status),['modified','added','removed']);
assert.match(changes[0].diff,/-old\n\+new/);
assert.equal(comparisonFiles(base,oh),base.code_changes.files);
comparisonChoices.delete('C5');
assert.equal(comparisonFiles(current,oh),current.code_changes.files);
oh.candidates.C5.diff_base_id = 'C1';
assert.match(comparisonFiles(current,oh)[0].diff,/-old\n\+new/);
delete oh.candidates.C5.diff_base_id;
const body='1\n2\n3\n4\n5\n6\n7\n8\n9\n';
const patch=comparisonPatch(body+'end\n','start\n'+body+'new\n','a','b');
assert.match(patch.diff,/@@ -7,4 \+8,4 @@/);
assert.equal(patch.added,2);
assert.equal(patch.removed,1);
assert.equal(comparisonPatch(body,body,'a','b').diff,'');
const original=att('C0',[{path:'baseline.py',content:'starter\n'}]);
DAG.attempts.push(original);
oh.candidates.C0={};
oh.baseline_view={originals:{C0:{entry:{source:'baseline.py',path:'a/x.py'}}}};
comparisonChoices.set('C5','C0');
const againstZero=comparisonFiles(current,oh);
assert.deepEqual(againstZero.map(f=>f.status),['modified','added']);
assert.match(againstZero[1].diff,/--- \/dev\/null/);
comparisonChoices.delete('C5');
const row=(id,ms)=>({candidate_id:id,evaluation_id:id,run:id,generation:'g',baseline_evaluation_id:'b',
  device:'cpu',timing_mode:'event',environment:{arch:'cpu'},complete:true,ok:true,
  case_settings:{q:{m:3,n:5}},case_status:{q:'measured'},cases:{q:{accuracy:true,candidate_ms:ms}}});
const a=row('C1',[12,8,1]), b=row('C5',[1,3]);
oh.tilelang_measurements={rows:[a,b]};
const compare=()=>comparisonTimings(oh,'C5',b,'C1')('q');
assert.equal(compare().speedup,4);
oh.tilelang_measurements.rows=[a,{...b,evaluation_id:'history-C5-line-9'}];
const legacy={run:'C5',history_line:9};
assert.equal(comparisonTimings(oh,'C5',legacy,'C1')('q').speedup,4);
assert.equal(comparisonTimings(oh,'C5',{...legacy,history_line:8},'C1')('q').speedup,undefined);
for (const overrides of [{device:'other'},{generation:'old'},{ok:false},{complete:false},
    {timing_mode:'wall'}, {case_settings:{q:{m:4,n:5}}}, {cases:{}}, {environment:{arch:'other'}},
    {target:'other'}, {evaluation_kind:'probe'}, {comparison_conflicts:['target_mismatch']}]) {
  oh.tilelang_measurements.rows=[{...a,...overrides},b];
  assert.equal(compare().speedup,undefined);
}
oh.tilelang_measurements.rows=[a,b];
b.cases.q.accuracy=false;
assert.equal(compare().speedup,undefined);
"""
    matrix = (module.parent / "matrix.js").read_text()
    subprocess.run(["node"], input=matrix + module.read_text() + checks, text=True, check=True)


@pytest.mark.skipif(not shutil.which("node"), reason="Node required for viewer tests")
def test_implicit_baseline_arrives_last_and_manual_zoom_survives_relayout():
    js = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js"
    app = (js / "app.js").read_text()
    reader = app[app.index("function syncCodePanel()"):app.index("function showCode(")]
    viewport = app[app.index("function selectedCanvasCard()"):app.index("const deck = document.getElementById('drawer-body')")]
    checks = r"""
const assert = require('node:assert/strict');
const LIVE_API = true;
const base = {id:'C0',code_changes:{token:'a'.repeat(64)}};
const att = {id:'C1',code_changes:{files:[{path:'candidate.py',content:'new'}]}};
const DAG = {attempts:[att,base],edges:[]};
const state = {view:'dag',readerOpen:true,readerFiles:new Map(),selection:{kind:'attempt',id:'C1'},
               scale:1.3,tx:0,ty:0};
const ohData = () => ({baseline_view:{paired:{C1:'C0'}},candidates:{C0:{},C1:{}}});
const panel = {classList:{toggle(){}}};
let x=150, y=100, resolve;
const card = {getBoundingClientRect:()=>({left:x+state.tx,top:y+state.ty,width:150,height:40,
    right:x+state.tx+150,bottom:y+state.ty+40})};
const vp = {querySelector:()=>card,getBoundingClientRect:()=>({left:0,right:800,top:0,bottom:500,height:500})};
const document = {getElementById:id=>({'code-reader':panel,'dag-viewport':vp})[id],querySelector:()=>null};
const viewerText = (_,en)=>en;
const candidateVersionLabel = id=>id;
const fetch = () => new Promise(done=>{resolve=done});
function renderDrawer() {}
function showCode(a,file) {
  const reference=effectiveCodeBase(a,ohData());
  Object.assign(panel,{file,reference,baseRecord:reference?.code_changes,record:a.code_changes,
    owner:JSON.stringify(state.selection),cid:a.id,compared:comparisonBase(a.id)});
}
function followingLayout(){return false}
let _transformRafId=1;
function applyTransform(){_transformRafId=0}
syncCodePanel();
assert.equal(panel.file,undefined);
assert.equal(comparisonLoading(att,ohData()),true);
resolve({ok:true,json:()=>({files:[{path:'candidate.py',content:'old'}]})});
setImmediate(()=>{
  assert.equal(comparisonLoading(att,ohData()),false);
  assert.equal(panel.file.content,'new');
  assert.match(panel.file.diff,/-old/);
  assert.equal(panel.reference,base);
  DAG.edges.push({type:'code_from',target:'C1'});
  syncCodePanel();
  assert.equal(panel.file,att.code_changes.files[0]);
  const anchor=visibleSelectionAnchor();
  assert.equal(_transformRafId,0);
  x+=1100; y+=700;
  restoreSelectionAnchor(anchor);
  assert.deepEqual(visibleSelectionAnchor(),anchor);
  assert.equal(state.scale,1.3);
  state.tx+=1000;
  assert.equal(visibleSelectionAnchor(),null);
  state.tx-=1000; state.dragging=true;
  assert.equal(visibleSelectionAnchor(),null);
});
"""
    subprocess.run(["node"], input=(js / "compare.js").read_text() + reader + viewport + checks,
                   text=True, check=True)


@pytest.mark.skipif(not shutil.which("node"), reason="Node required for viewer tests")
def test_measurement_picker_pins_raw_run_and_keeps_probes_out_of_summary():
    drawer = (Path(__file__).parents[1] / "harness_tracer/viewer/assets/js/drawer.js").read_text()
    picker = drawer[drawer.index("const measurementChoices"):drawer.index("function measurementSummary")]
    checks = r"""
const assert = require('node:assert/strict');
const viewerText = (_,en)=>en, esc=String;
let ref=null;
const comparisonBase=()=>ref;
const full={run:'r',evaluation_id:'1',evaluation_kind:'bench'};
const probe={...full,evaluation_id:'2',evaluation_kind:'probe'};
const bad={...full,evaluation_id:'3',ok:false};
const att={id:'c'};
const entry={candidate_id:'c',rounds:[full]};
const oh={tilelang_measurements:{highlight:{standings:[entry]}}};
const view=()=>measurementView(att,oh,[bad,probe,full]);
assert.equal(view().summary,entry);
assert.match(view().picker,/Full ×1 · Probe ×1/);
assert.match(view().picker,/Failed/);
measurementChoices.set('c',JSON.stringify(['r','2']));
assert.deepEqual(view().items,[probe]);
measurementChoices.clear();
ref={id:'other'};
assert.deepEqual(view().items,[bad]);
ref=null;
assert.deepEqual(measurementView(att,{},[probe]).items,[probe]);
const old={run:'old',history_line:7};
const legacy={run:'old',evaluation_id:'history-old-line-7'};
assert.equal(measurementKey(old),measurementKey(legacy));
measurementChoices.set('c',measurementKey(legacy));
assert.deepEqual(measurementView(att,{},[bad,old]).items,[old]);
const trial=(id,ms)=>({candidate_id:'c',generation:'g',evaluation_id:id,run:'same',ok:true,missing_cases:[],
  cases:{x:{accuracy:true,candidate_ms:[ms]}},case_results:{x:{accuracy:true,candidate_ms:[ms]}}});
const rows=[trial('one',1),trial('two',3)];
const matrix={tilelang_measurements:{rows,highlight:{standings:[{...entry,rounds:rows.slice(0,1)}]}}};
measurementChoices.set('c',measurementSelection(rows));
const group=measurementView(att,matrix,rows);
assert.deepEqual(group.median,rows);
assert.deepEqual(group.items,[]);
assert.match(group.picker,/Full ×2 · Ranked ×1/);
assert.match(group.picker,/Median across trials/);
"""
    matrix = (Path(__file__).parents[1] / "harness_tracer/viewer/assets/js/matrix.js").read_text()
    subprocess.run(["node"], input=matrix + picker + checks, text=True, check=True)
