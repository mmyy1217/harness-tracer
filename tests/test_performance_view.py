"""Offline performance analysis uses the public snapshot, without runtime imports."""
import json
import subprocess
from pathlib import Path

from harness_tracer.whitebox import build

ASSETS = Path(__file__).resolve().parents[1] / 'harness_tracer/viewer/assets/js'


def js_test(src):
    code = 'const LIVE_API=null, DAG={}, assert=require("node:assert/strict");\n'
    code += '\n'.join((ASSETS / name).read_text() for name in ('state.js', 'matrix.js', 'roofline_data.js', 'roofline_plot.js', 'roofline.js', 'performance.js'))
    subprocess.run(['node'], input=code + '\n' + src, text=True, check=True)


def test_case_identity_and_declared_targets():
    doc = dict(schema='tilelang-harness/whitebox@1', revision=0, generation='gen', project='demo',
               evidence=[], lineage=[], timeline=[], knowledge=[], performance=[
                   dict(id='e', kind='evaluation', run='r', evaluation_terminal='completed'),
                   dict(id='s', kind='case', name='x', shape=dict(group='test', max_ms=2)),
                   dict(id='r', kind='result', evaluation_id='e', case_name='x', case_id='s',
                        case_status='measured', metrics=dict(candidate_ms=[1], accuracy=True))])
    before = json.dumps(doc)
    row, = build(doc)['operator_harness']['tilelang_measurements']['rows']
    assert row['case_keys'] == {'x': 's'}
    assert row['case_settings'] == {'x': {'group': 'test', 'max_ms': 2}}
    assert json.dumps(doc) == before


def test_aggregation_uses_medians_and_isolates_measurement_conditions():
    js_test("""
const oh={candidates:{C1:{version_number:1},C2:{version_number:2}}};
const trial=(duration,ratio,other={})=>({candidate_id:'C1',generation:'g',timing_mode:'event',
  complete:true,official_comparison:true,ok:true,case_keys:{x:'name-x'},
  cases:{x:{accuracy:true,candidate_ms:duration,ratio}},...other});
const trials=[trial([1,3],.5),trial([10],.7),trial([4],.9),trial([2],.1,{ok:false}),
  trial([1],.02,{complete:false}),trial([1],.01,{exam_modified:true}),trial([1],.01,{generation:null}),
  trial([1],.01,{case_status:{x:'interrupted'}}),trial([2],.1,{timing_mode:'profiler_task'}),
  trial([2],.1,{generation:'next'}),trial([2],.1,{official_comparison:false}),
  trial([1],.1,{candidate_id:'C2',cases:{x:{accuracy:false,candidate_ms:[1]}}})];
const cohorts=performanceView.cohorts(trials,oh);
assert.equal(cohorts.length,4);
const {ids,lines}=performanceView.aggregate(cohorts[0],['x','missing'],oh);
assert.deepEqual(ids,['C1','C2']);
assert.equal(lines[0].points[0].ms,4);
assert.equal(lines[0].points[0].ratio,.7);
assert.equal(lines[0].points[1],null);
assert.deepEqual(lines[1].points,[null,null]);
const mismatch=performanceView.aggregate({rows:[trials[0],trial([1],.1,{case_keys:{x:'other'}})]},['x'],oh);
assert.equal(mismatch.lines[0].conflict,true);
assert.equal(mismatch.lines[0].points[0],null);
""")


def test_no_implicit_roofline_joins_and_correct_units():
    js_test("""
const row={evaluation_id:'A',run:'run',candidate_id:'C1',case_keys:{x:'k'},cases:{x:{roofline:{ok:true}}}};
const args={case:'x',ops:5e6,bytes_moved:1e6,duration_ms:.1};
const data={rows:[row],rooflines:[{}, {evaluation_id:'A'}, {evaluation_id:'A',candidate_id:'C2'},
  {evaluation_id:'A',case_id:'other'}, {evaluation_id:'A',generation:'other'}].map(fields=>({
  ...fields,arguments:args,run:'run',response:{ok:true,result:{}}}))};
const points=performanceView.observations(data);
assert.deepEqual(points.map(p=>p.row?.candidate_id || null),['C1',null,'C1',null,null,null]);
const model={peak_gflops:100,memory_bandwidth_gbps:10};
const p=performanceView.resources(points[1],model);
assert.equal(p.compute,50);assert.equal(p.memory,100);assert.equal(p.duration,100);
assert.equal(p.floor,100);assert.equal(p.eff,100);
const partial=performanceView.resources(points[1],{peak_gflops:100});
assert.equal(partial.floor,null);assert.equal(partial.eff,null);
assert.equal(performanceView.resources(points[0],model).memory,null);
assert.equal(performanceView.observations({...data,rows:[row,row]}).at(3).row,null);
""")


def test_all_views_offline_and_untrusted_labels():
    js_test("""
const handlers={};
const el={addEventListener:(type,cb)=>handlers[type]=cb,querySelector:()=>null};
performanceView.bind(el);
function renderMatrix(){}
function change(key,value){handlers.click({target:{closest:()=>({dataset:{pa:key},value})}});}
const name='<svg onload=bad()>';
const oh={candidates:{C1:{version_number:1}}};
const data={rows:[{candidate_id:'C1',generation:'g',ok:true,complete:true,official_comparison:true,
  cases:{[name]:{candidate_ms:[1],accuracy:true,ratio:.5}},case_settings:{[name]:{max_ratio:.6}}}],
  rooflines:[{run:'test',arguments:{case:name},response:{ok:true,result:{device:name,engine:'cube',
  arithmetic_intensity:5,achieved_gflops:10,peak_gflops:80,memory_bandwidth_gbps:2,
  measured_ceilings:{peak_gflops:60,memory_bandwidth_gbps:1}}}}]};
const before=JSON.stringify(data);
for (const view of ['matrix','trend','roof','resources']){
  change('view',view);
  const html=performanceView.render(data,oh);
  assert.ok(!html.includes(name));assert.ok(!/NaN|Infinity/.test(html));
  if(view==='trend'){assert.ok(html.includes('0.6×'));assert.ok(html.includes('data-jump-attempt="C1"'));}
  if(view==='roof'){assert.equal(html.split('class="pa-roof"').length,2);assert.ok(html.includes('独立分析'));assert.ok(html.includes('实测校准'));}
  if(view==='resources')assert.ok(html.includes('MFU'));
}
assert.equal(JSON.stringify(data),before);
change('version','C1');
assert.ok(performanceView.render(data,oh).includes('没有 Roofline'));
state.language='en';
assert.ok(performanceView.render(data,oh).includes('No recorded Roofline'));
""")


def test_roofline_budget_domains_pairing_and_replayed_kernel_samples():
    js_test("""
const model=(duration,more={})=>({ok:true,result:{peak_gflops:400,memory_bandwidth_gbps:100,
  inputs:{ops:8e6,bytes_moved:3e6,duration_ms:duration},...more}});
const item=(id,trial,more={},args={})=>({name:'x',row:{candidate_id:id,generation:'g',evaluation_id:trial,
  ok:true,evaluation_terminal:'completed',timing_mode:'event',case_keys:{x:'case'},
  cases:{x:{accuracy:true,candidate_ms:[.03,.05,.07]}},...args},response:model(.05,more)});
const inputs=[
 item('C0','a'),
 item('C1','b',{paired_reference_id:'C0',paired_candidate_to_baseline_ratio:1.02,
   kernel_profile:{samples_us:[4,6,5],roofline:model(.005,{timing_scope:'task',pmu:{metrics:[{label:'pipe',value_pct:37}]}})}}),
 item('C1','other',{},{generation:'g2'}),
 item('C1','bad',{},{ok:false}),
 item('C2','probe',{},{evaluation_kind:'probe'}),
 item('C3','ambiguous',{evaluation_id:'wrong'}),
];
const {sets,errors}=rooflineData.models(inputs,{});
assert.equal(sets.length,5);
assert.equal(errors.length,1);
const event=sets[0], task=sets.find(g=>g.kernel);
assert.equal(event.points.length,2);
assert.equal(task.points.length,1);
assert.equal(task.points[0].duration,5);
assert.deepEqual(task.points[0].timings,[4,6,5]);
assert.deepEqual(event.points[1].timings,[30,50,70]);
assert.equal(task.points[0].pairRatio,null);
assert.equal(event.points[0].x,8/3);
assert.equal(event.points[0].y,160);
assert.equal(event.points[0].eff,60);
const rollup=rooflineData.summary(event.cases,'c:C0','c:C1');
assert.equal(rollup.pairedGM,1.02);
assert.equal(rollup.gm,1);
assert.equal(rooflineData.summary(event.cases,'c:C1','c:C0').pairedGM,null);
assert.equal(sets.find(g=>g.status==='unverified').versions[0].role,'observation');
const custom=parts=>rooflineData.resources(inputs[0],{...inputs[0].response.result,budget:{resources:parts}});
const terms=[{name:'traffic',time_us:31},{name:'math',time_us:21},{name:'third',time_us:39}];
assert.equal(custom(terms).eff,78);
assert.equal(custom(terms).limit,'third');
assert.equal(custom([...terms,null]).floor,null);
assert.equal(custom([...terms,terms[0]]).floor,null);
assert.equal(custom([]).floor,null);
assert.equal(rooflineData.resources({args:{ops:0,bytes_moved:3e6}},model(.1).result).floor,30);
""")


def test_standalone_shape_alignment_explicit_roles_and_untrusted_metadata():
    js_test("""
const payload='<img src=x onerror=BAD()>';
const entry=(id,role,t,more={})=>({name:'x',run:id,response:{ok:true,result:{
  inputs:{ops:3e8,bytes_moved:3e6,duration_ms:t},peak_gflops:9000,memory_bandwidth_gbps:200,
  bidirectional_gbps:120,series:{id,role,label:id,source:payload},dimensions:{mode:'m',batch:4,layout:'l'},
  comparison_id:'trial',budget:{resources:[{name:payload,time_us:50,formula:payload}]},...more}}});
const items=[entry('old','baseline',.2),entry('new','current',.1),entry('win','best',.08),
  entry('target','target',.07,{pmu:{metrics:[{label:'bogus-PMU',value_pct:100}]}})];
const serialized=JSON.stringify(items);
const {sets}=rooflineData.models(items,{});
assert.equal(sets.length,1);assert.equal(sets[0].cases.length,1);
const {count,gm,wins,current}=rooflineData.summary(sets[0].cases,'s:old','s:new');
assert.deepEqual([count,gm,wins,current],[1,.5,1,50]);
const html=rooflineView.render(items,{},null);
assert.ok(html.includes('0.5000×'));
assert.ok(html.includes('逐项最佳'));
assert.ok(!html.includes(payload));
assert.ok(!html.includes('data-rf="table" value="pmu"'));
assert.equal(JSON.stringify(items),serialized);
const conflict=rooflineData.models([...items,entry('new','target',.009)],{});
assert.equal(conflict.errors.length,1);
assert.equal(conflict.sets[0].points.length,4);
const split=rooflineData.models([items[0],entry('new','current',.1,{inputs:{ops:3e8,bytes_moved:4e6,duration_ms:.1}})],{});
assert.equal(split.sets[0].cases.length,2);
assert.equal(rooflineData.summary(split.sets[0].cases,'s:old','s:new').count,0);
const old=rooflineData.models(items.map(i=>({...i,response:{result:{...i.response.result,comparison_id:null}}})),{});
assert.equal(old.sets[0].cases.length,4);
assert.equal(old.sets[0].versions.length,1);
""")


def test_repeated_trials_cannot_borrow_an_individual_pmu_measurement():
    js_test("""
const make=(t,id)=>({name:'case',row:{candidate_id:'C',generation:'g',evaluation_id:id,ok:true,case_keys:{case:'k'},
  cases:{case:{accuracy:true,candidate_ms:[.02]}}},response:{ok:true,result:{
    inputs:{ops:5e6,bytes_moved:1e6,duration_ms:t},peak_gflops:200,memory_bandwidth_gbps:50,
    pmu:{metrics:[{label:'queue',value_pct:40}]}}}});
const items=[make(.04,'a'),make(.08,'b')];
const q=rooflineData.models(items,{}).sets[0].points[0];
assert.equal(q.duration,60);assert.equal(q.y,5000/60);
assert.equal(q.samples.length,2);
assert.deepEqual(q.timings,[]);
assert.deepEqual(q.samples[0].timings,[]);
const page=rooflineView.render(items,{},null);
assert.ok(!page.includes('data-rf="table" value="pmu"'));
assert.ok(page.includes('2 轮延迟的中位数'));
assert.ok(!/NaN|Infinity/.test(page));
""")


def test_candidate_navigation_respects_scope_and_declared_comparison():
    js_test("""
const oh={candidates:{C0:{version_number:0},C1:{version_number:1},C2:{version_number:2},C3:{version_number:3}}};
const result=(id,t,eid)=>({candidate_id:id,case:'test',evaluation_id:eid,inputs:{ops:1e6,bytes_moved:2e6,duration_ms:t},
  peak_gflops:100,memory_bandwidth_gbps:15,timing_scope:'event'});
const item=(id,ms,eid,kind='bench')=>({name:'test',row:{candidate_id:id,generation:'g',evaluation_id:eid,
  ok:true,complete:true,timing_mode:'event',evaluation_kind:kind,case_keys:{test:'k'},cases:{
    test:{accuracy:true,candidate_ms:[ms],baseline_ms:[.4,.6]}}},
  response:{result:{...result(id,ms,eid),...(kind==='freeze'?{}:{paired_candidate_to_baseline_ratio:.75,
    paired_baseline:{ok:true,result:result('C0',.5,eid)}})}}});
const items=[item('C0',.1,'a','freeze'),item('C1',.4,'b'),item('C1',.2,'c'),item('C2',.5,'d'),item('C3',.9,'e','probe')];
const {sets}=rooflineData.models(items,oh);
const event=sets[0], paired=event.pairs.get('c:C1');
assert.equal(paired.id,'C0');
const baseline=event.cases[0].points.get(paired.sid);
assert.equal(baseline.duration,500);
assert.deepEqual(baseline.samples[0].timings,[400,600]);
assert.equal(baseline.samples.length,2);
assert.equal(event.cases[0].points.get('c:C0').duration,100);
const s=rooflineData.summary(event.cases,paired.sid,'c:C1');
assert.equal(s.gm,.6);assert.equal(s.pairedGM,.75);
rooflineView.follow('C1');
let page=rooflineView.render(items,oh,'C1');
assert.ok(page.includes('C0 · 配对'));assert.ok(page.includes('0.6000×'));
rooflineView.follow('C1','C2');
page=rooflineView.render(items,oh,'C1');
assert.ok(page.includes('value="c:C2" selected'));assert.ok(!page.includes('0.7500×'));
rooflineView.follow('C3','C1');
page=rooflineView.render(items,oh,'C3');
assert.ok(page.includes('所选参照缺少同口径数据'));assert.ok(page.includes('1.8000×'));
assert.ok(page.includes('data-jump-attempt="C3"'));
const bad=item('C2',.4,'m');
bad.response.result.paired_baseline.result.evaluation_id='other';
const invalid=rooflineData.models([bad],oh).sets[0];
assert.equal(invalid.pairs.size,0);
assert.equal(invalid.points[0].pairRatio,null);
assert.equal(invalid.points[0].pairedUs,null);
""")


def test_declared_projection_standalone_and_unknown_resource_formulas():
    js_test("""
const data={rows:[{evaluation_id:'a',candidate_id:'C1',generation:'g',ok:true,case_keys:{x:'k'},cases:{x:{accuracy:true}}}],
  rooflines:[{case_id:'k',candidate_id:'C1',evaluation_id:'a',generation:'g',response:{result:{
    case:'x',inputs:{ops:2e6,bytes_moved:3e6,duration_ms:.1},declared:true,
    budget:{resources:[{name:'vector lane',time_us:17}]},source:'my project'}}}]};
assert.ok(performanceView.hasModel(data,'C1'));
assert.ok(!performanceView.hasModel(data,'other'));
const items=performanceView.observations(data);
let page=rooflineView.render(items,{candidates:{C1:{}}},'C1');
assert.ok(page.includes('仅提供耗时预算'));assert.ok(page.includes('my project'));
assert.ok(!page.includes('data-rf="view" value="history"'));
data.rooflines[0].evaluation_id='orphan';
const other={...data};
assert.ok(!performanceView.hasModel(other,'C1'));
const standalone={rooflines:[{run:'anonymous',arguments:{layer_bytes:{left:40,right:80},ops:200,bytes_moved:120,
 actual_ops:400,duration_ms:.01},response:{result:{peak_gflops:20,memory_bandwidth_gbps:30}}}]};
page=performanceView.render(standalone,{});
assert.ok(!page.includes('data-pa="shape"'));assert.ok(!page.includes('data-rf="lines"'));
assert.ok(page.includes('actual_ops  400'));assert.ok(page.includes('right  80 B'));
""")


def test_scope_priority_hidden_cases_and_pure_memory_model():
    js_test("""
const sample=(id,name,t,extra={})=>({name,run:id,
  row:{candidate_id:id,generation:'g',ok:true,evaluation_id:id,case_keys:{[name]:name},
  cases:{[name]:{accuracy:true,candidate_ms:[t]}}},
  response:{result:{declared:true,inputs:{ops:1e6,bytes_moved:100,duration_ms:t},
    peak_gflops:100,memory_bandwidth_gbps:30,...extra}}});
const bound=[sample('C0','one',.02),sample('C1','two',.01),sample('C2','one',.03)];
const independent={...bound[0],row:null};
const sets=rooflineData.models([independent,...bound],{}).sets;
assert.equal(sets[0].status,'diagnostic');
rooflineView.follow('C2','C0');
let page=rooflineView.render([independent,...bound],{});
assert.ok(page.includes('<small>Shape</small><strong>1</strong><small>2 个点</small>'));
const zero=sample('C4','copy',.1,{inputs:{ops:0,bytes_moved:1e6,duration_ms:.1}});
page=rooflineView.render([zero],{});
assert.ok(page.includes('rf-latency'));assert.ok(!page.includes('rf-physical'));
assert.ok(!/NaN|Infinity/.test(page));
""")


def test_comparison_scopes_keep_real_run_names_and_exclude_incompatible_rows():
    js_test("""
const candidates={'bench-a':{version_number:1,origin_run:'aa'},
  'bench-b':{version_number:2,origin_run:'torch-reference'},alias:{},ref:{}};
const oh={candidates,baseline_view:{aliases:{alias:'C0'}}};
const trial=(run,ratio,extra={})=>({run,evaluation_id:run,generation:'g',target:'cpu',device:'test',
  timing_mode:'event',complete:true,candidate_id:'bench-a',ok:true,official_comparison:false,
  cases:{a:{accuracy:true,ratio,candidate_ms:[ratio]},b:{accuracy:true,ratio,candidate_ms:[ratio]}},
  case_keys:{a:'a',b:'b'},...extra});
const rows=[trial('probe',.1,{evaluation_kind:'probe'}),trial('actual',.4),trial('missing',.2,{cases:{a:{accuracy:true,ratio:.2,candidate_ms:[.2]}},missing_cases:['b']}),
  trial('wrong',9,{ineligible_reasons:['target_mismatch']}),trial('conflict',9,{comparison_conflicts:['timing_mode_mismatch']}),
  trial('aa',.7,{official_comparison:true}),trial('final',.8,{official_comparison:true}),
  trial('torch-reference',.9,{candidate_id:'bench-b',official_comparison:true}),
  trial('alias',.9,{candidate_id:'alias'}),trial('external',1,{candidate_id:'ref',experiment_role:'reference'})];
const sets=performanceView.cohorts(rows,oh);
assert.deepEqual(sets.map(s=>s.status),['official','diagnostic','probe']);
assert.deepEqual(sets[0].rows.map(r=>r.run),['aa','final','torch-reference']);
assert.equal(performanceView.aggregate(sets[1],['a'],oh).lines[0].points[0].ratio,.4);
assert.deepEqual(sets[2].rows.map(r=>r.run),['probe','missing']);
assert.equal(candidateVersionLabel('bench-a',oh),'C1 · aa');
assert.equal(candidateVersionLabel('bench-b',oh),'C2 · torch-reference');
const items=rows.slice(0,5).map(row=>({name:'a',row,response:{result:{inputs:{duration_ms:1}}}}));
const unverified=rooflineData.models(items,oh).sets.filter(g=>g.status==='unverified');
assert.equal(unverified.flatMap(g=>g.points).length,2);
assert.ok(unverified.every(g=>g.versions.every(v=>v.role==='observation')));
const other=trial('other',.2,{environment_id:'other'});
assert.equal(performanceView.cohorts([rows[1],other],oh).length,2);
""")


def test_version_filter_keeps_frozen_denominator_and_raw_evaluation_key():
    js_test(r"""
const handlers={},el={addEventListener:(t,cb)=>handlers[t]=cb,querySelector:()=>null};
function renderMatrix(){}
performanceView.bind(el);
const m={accuracy:true,candidate_ms:[1],ratio:.7};
const trial=(id,change)=>({candidate_id:'C1',generation:'g',run:'trial',evaluation_id:id,ok:true,complete:true,
  evaluation_kind:'bench',cases:{a:m,b:m},case_status:{a:'measured',b:'measured'},...change});
const data={rows:[trial('freeze',{candidate_id:'C0',evaluation_kind:'freeze',frozen_cases:['a','b']}),
  trial('partial',{cases:{a:m},case_status:{a:'measured'},missing_cases:['b']}),
  trial('failed',{ok:false}),trial('unknown',{evaluation_terminal:'unknown'}),
  trial('invalid',{cases:{a:m,b:{...m,fallback:{ok:false}}}}),trial('full',{})]};
const oh={candidates:{C0:{},C1:{}}};
handlers.change({target:{matches:()=>true,dataset:{pa:'version'},value:'C1'}});
const html=performanceView.render(data,oh);
assert.ok(html.includes('>b</th>'));
assert.ok(html.includes('data-measurement-key="'+esc(measurementKey(data.rows[1]))+'"'));
const values=Array.from(html.matchAll(/<td class="mx-number mx-native-value">([^<]*)<\/td>/g),m=>m[1]);
assert.deepEqual(values,['—','—','—','—','0.7×']);
""")


def test_specific_roofline_trial_and_median_are_individually_addressable():
    js_test("""
const item=(run,id,ms,extra={})=>({name:'x',run,
  row:{run,evaluation_id:id,candidate_id:'C1',generation:'g',ok:true,complete:true,timing_mode:'event',
    cases:{x:{accuracy:true,candidate_ms:[ms]}},case_keys:{x:'x'},...extra},
  response:{result:{inputs:{ops:1000,bytes_moved:100,duration_ms:ms},peak_gflops:100,memory_bandwidth_gbps:20}}});
const full=item('same','full',.2), repeat=item('same','repeat',.4);
const probe=item('probe','one',.1,{evaluation_kind:'probe'});
const items=[full,repeat,probe];
const oh={candidates:{C1:{version_number:1}}};
const show=row=>{
  rooflineView.reset();
  rooflineView.follow('C1',null,measurementKey(row));
  return rooflineView.render(items,oh,'C1');
};
const one=show(probe.row);
assert.ok(one.includes('probe · one') && one.includes('100.00') && !one.includes('300.00'));
const second=show(repeat.row);
assert.ok(second.includes('same · repeat') && second.includes('400.00') && !second.includes('300.00'));
assert.ok(second.includes('data-measurement-key="'+esc(measurementKey(repeat.row))+'"'));
assert.ok(show({...full.row,run:'wrong'}).includes('没有匹配'));
rooflineView.reset();
const summary=rooflineView.render(items,oh,'C1');
assert.ok(summary.includes('2 轮延迟的中位数') && summary.includes('300.00'));
const data={rows:[{...full.row,cases:{x:{roofline:full.response}}},repeat.row]};
assert.ok(performanceView.hasModel(data,'C1',measurementKey(full.row)));
assert.ok(!performanceView.hasModel(data,'C1',measurementKey(repeat.row)));
assert.ok(!performanceView.hasModel(data,'C1',measurementSelection([full.row,repeat.row])));
const third=item('third','other',.1);
const groupKey=measurementSelection([full.row,repeat.row]);
rooflineView.reset();
rooflineView.follow('C1',null,groupKey);
const selected=rooflineView.render([...items,third],oh,'C1');
assert.match(selected,/跨轮中位数 ×2/);
assert.ok(selected.includes('300.00') && !selected.includes('3 轮延迟的中位数'));
// Every point in the displayed scope must represent the selected group.
const otherModel=item('same','repeat',.4);
otherModel.response.result.peak_gflops=80;
const extraShape=item('same','full',.1);
extraShape.name='y';
extraShape.row.cases.y=extraShape.row.cases.x;
extraShape.row.case_keys.y='y';
for(const split of [[full,otherModel],[full,repeat,extraShape],[full,full,repeat]]) {
  rooflineView.reset();
  rooflineView.follow('C1',null,groupKey);
  const mismatch=rooflineView.render(split,oh,'C1');
  assert.ok(!mismatch.includes('跨轮中位数 ×2'));
  assert.match(mismatch,/无法合并/);
  const restored=rooflineView.render([full,repeat],oh,'C1');
  assert.match(restored,/跨轮中位数 ×2/);
  assert.ok(restored.includes('300.00'));
}
// Model X covers [full,repeat]. Model Y covers [full,other]. Do not
// advertise a second [full,repeat] scope that really only holds [full].
const alternate=id=>{
  const point=item('same',id,.1);
  point.response.result.peak_gflops=80;
  return point;
};
rooflineView.reset();
rooflineView.follow('C1',null,groupKey);
const menu=rooflineView.render([full,repeat,alternate('full'),alternate('other')],oh,'C1');
assert.ok(menu.includes('300.00'));
assert.doesNotMatch(menu,/<option[^>]*>[^<]*跨轮中位数/);
// Keep a manually reselected trial on the next outer (e.g. shape) redraw.
global.document={addEventListener(){}};
const events={}, root={querySelector:()=>null};
root.querySelector=selector=>selector==='.rf-graph'?{querySelector:()=>null,classList:{toggle(){}}}:null;
root.querySelectorAll=()=>[];
rooflineView.bind({addEventListener:(type,fn)=>events[type]=fn,querySelector:()=>root});
const scope=value=>events.change({target:{matches:()=>true,dataset:{rf:'set'},value}});
show(repeat.row);
scope('1');
assert.ok(rooflineView.render(items,oh,'C1').includes('300.00'));
show(repeat.row);
scope('1');scope('0');
const after=rooflineView.render(items,oh,'C1');
assert.ok(after.includes('same · repeat') && after.includes('400.00') && !after.includes('300.00'));
""")


def test_trial_selection_keeps_raw_matrix_and_uses_exact_confirmation_evaluations():
    js_test("""
const handlers={},root={addEventListener:(type,callback)=>handlers[type]=callback,querySelector:()=>null};
performanceView.bind(root);
function renderMatrix(){}
const change=view=>handlers.click({target:{closest:()=>({dataset:{pa:'view'},value:view})}});
const pick=(mode,choices=[])=>handlers.click({target:{dataset:{trials:mode},closest:()=>({
  querySelector:()=>({scrollTop:0,querySelectorAll:()=>choices})})}});
const record=(eid,role,ratio,b,run='same')=>{
  const ms=b*ratio;
  const model=(candidate_id,duration_ms)=>({ok:true,result:{candidate_id,evaluation_id:eid,case:'x',
    inputs:{ops:1000,bytes_moved:100,duration_ms},peak_gflops:100,memory_bandwidth_gbps:20}});
  const rf=model('C1',ms);
  rf.result.paired_baseline=model('C0',b);
  rf.result.paired_candidate_to_baseline_ratio=ratio;
  return {run,candidate_id:'C1',generation:'g',evaluation_id:eid,experiment_role:role,
    complete:true,ok:true,case_keys:{x:'s'},cases:{x:{accuracy:true,ratio,
    baseline_ms:[b],candidate_ms:[ms],roofline:rf}}};
};
const rows=[record('screen','screening',.4,.1,'confirm1'),record('repeat-a','confirmation',.9,.2),
  record('repeat-b','confirmation',1.3,2)];
const data={rows},oh={tilelang_measurements:data,candidates:{C1:{version_number:1}}};
const render=()=>performanceView.render(data,oh);
change('roof');
assert.ok(render().includes('0.9000×'));
pick('confirmation');
const two=render();
assert.ok(two.includes('1.1000×') && two.includes('10.00×'));
assert.ok(two.includes('200.00 – 2000.00 μs'));
assert.ok(two.includes('same · 确认 #repeat-a') && two.includes('same · 确认 #repeat-b'));
change('trend');
assert.ok(render().includes('1.1×'));
change('matrix');
assert.equal(render().match(/class="mx-row/g).length,3);
change('roof');
pick('custom',[{checked:true,value:measurementKey(rows[2])}]);
assert.ok(render().includes('1.3000×'));
const sameVersion=[record('ref1','reference',2,.1,'ref-1'),record('ref2','reference',3,.1,'ref-2'),...rows];
const mixed=rooflineData.models(sameVersion.map(row=>({row,name:'x',response:row.cases.x.roofline})),oh);
assert.deepEqual(mixed.errors,[]);
assert.deepEqual(mixed.sets.map(s=>[s.control,s.points[0].samples.length]),[['',3],['reference',2]]);
assert.equal(mixed.sets[0].points[0].pairRatio,.9);
rows.push(record('repeat-c','confirmation',1.6,1));
assert.ok(render().includes('1.3000×')); // Exact selection stays pinned on a live update.
pick('confirmation');
assert.ok(render().includes('1.3000×') && render().includes('repeat-c'));
pick('none');
assert.ok(render().includes('没有 Roofline'));
pick('all');
assert.ok(render().includes('1.1000×'));
""")


def test_control_labels_and_unnumbered_legacy_candidates_are_unambiguous():
    js_test("""
const oh={candidates:{'bench-one':{version_number:1,origin_run:'first'},'bench-legacy':{origin_run:'legacy'},
  'bench-control':{version_number:3,bench_results:[{experiment_role:'aa'},{experiment_role:'diagnostic'}]}}};
DAG.attempts=[{id:'bench-legacy'},{id:'bench-one'}];
assert.equal(candidateVersionLabel('bench-legacy',oh),'legacy');
assert.equal(candidateVersionLabel('bench-one',oh),'C1 · first');
assert.equal(candidateVersionLabel('bench-control',oh),'C3 · A/A 对照');
assert.equal(controlRole('bench-one',oh,{run:'aa'}),null);
""")


def test_work_tooltip_recomputes_h12_and_checks_provenance():
    js_test(r"""
const oh={project:{project_id:'kda-prefill-h12'}};
const name='bs1_4k', ev={source:'perf/roofline.py'};
const p={input:{ops:6845104128},shape:{name},p:{input_evidence:{ops:ev}},
  item:{row:{case_settings:{[name]:{lengths:[4096]}}}}};
const hint=()=>rooflineData.inputExplanation(p,oh,'ops','6845.1');
assert.match(hint(),/4096 × 12 × \(6 × 128² \+ 10 × 32 × 128\)/);
assert.match(hint(),/6,845,104,128 ÷ 1,000,000 ≈ 6845.1 MFLOP/);
assert.match(hint(),/perf\/roofline.py/);
p.item.row.case_settings[name].lengths=[2048,2048];
assert.match(hint(),/2 × 2048 = 4096/);
p.item.row.case_settings[name].lengths=[1,4095];
assert.doesNotMatch(hint(),/10CD/);
p.item.row.case_settings[name].lengths=[4096];
p.input.ops++;
assert.doesNotMatch(hint(),/10CD/);
p.input.ops--;
assert.doesNotMatch(rooflineData.inputExplanation(p,{},'ops','6845.1'),/10CD/);
ev.source='another estimator';
assert.doesNotMatch(hint(),/10CD/);
ev.formula='custom model';
assert.match(hint(),/custom model/);
assert.doesNotMatch(hint(),/10CD/);
""")


def test_work_mouse_and_keyboard_hints_are_plain_text():
    js_test(r"""
const payload='<img src=x onerror=BAD()>';
const item={name:'a',run:'r',response:{ok:true,result:{
  inputs:{ops:6845104128,bytes_moved:64585728,duration_ms:.3},
  input_evidence:{ops:{formula:payload}},peak_gflops:432000,memory_bandwidth_gbps:4000}}};
const page=rooflineView.render([item],{},null);
assert.equal((page.match(/data-metric="ops"/g)||[]).length,2);
assert.equal((page.match(/data-metric="bytes_moved"/g)||[]).length,1);
assert.ok(page.includes('64.5857 MB'));
assert.ok(page.includes('6845.1 MFLOP'));
assert.ok(!page.includes(payload));
const innerWidth=1200, innerHeight=800, handlers={};
let tip;
const document={addEventListener(){}, createElement:()=>({
  classList:{add(){}},setAttribute(){},style:{},remove(){tip=null},offsetWidth:386,offsetHeight:250})};
const root={querySelector:()=>tip,append:t=>tip=t};
const work={closest:s=>s==='.rf-work'?work:null,getAttribute:()=>payload,
  getBoundingClientRect:()=>({left:1080,right:1160,top:300,bottom:320})};
rooflineView.bind({querySelector:()=>root,addEventListener:(event,f)=>handlers[event]=f});
handlers.pointerover({target:work});
assert.equal(tip.textContent,payload);
assert.ok(parseFloat(tip.style.left)+tip.offsetWidth<=1080);
handlers.pointerout({target:work});
assert.ok(!tip);
handlers.focusin({target:work});
assert.equal(tip.textContent,payload);
handlers.keydown({key:'Escape',stopPropagation(){}});
assert.ok(!tip);
""")


def test_traffic_explanation_for_frozen_h12_shapes():
    js_test(r"""
const oh={project:{project_id:'kda-prefill-h12'}};
const ev={kind:'estimated',source:'perf/roofline.py'};
function point(b,n) {
  const bytes_moved=b*n*12*1282+(b+Math.ceil(b/2))*12*128*128*4;
  const name='bs'+b+'_'+n/1024+'k';
  return {input:{bytes_moved},shape:{name},p:{input_evidence:{bytes_moved:ev}},
    item:{row:{case_settings:{[name]:{lengths:Array(b).fill(n)}}}}};
}
const describe=p=>rooflineData.inputExplanation(p,oh,'bytes_moved',String(+(p.input.bytes_moved/1e6).toPrecision(6)));
for(const b of [1,2,4]) for(const k of [4,8,16,32,64,128]) {
  const hint=describe(point(b,1024*k));
  assert.match(hint,/10D/);
  assert.match(hint,/读初态/);
  assert.ok(!hint.includes('分项无效'));
}
const p=point(4,131072), hint=describe(p);
assert.match(hint,/4 × 524288 × 12 × 128 × 2 = 6,442,450,944 B/);
assert.match(hint,/1,610,612,736 B/);
assert.match(hint,/12,582,912 B/);
assert.match(hint,/1,572,864 B/);
assert.match(hint,/3,145,728 B/);
assert.match(hint,/8,070,365,184 ÷ 1,000,000 ≈ 8070.37 MB/);
assert.doesNotMatch(describe({...p,kernel:true}),/10D/);
ev.kind='measured';
assert.doesNotMatch(describe(p),/10D/);
ev.kind='estimated';
p.input.bytes_moved++;
assert.doesNotMatch(describe(p),/10D/);
""")


def test_shared_formula_terms_for_other_projects_and_invalid_totals():
    js_test(r"""
const oh={project:{project_id:'example-gemm'}};
const ev={formula:'2MNK',substitution:'2 × 4 × 5 × 6',terms:[{label:'GEMM',factors:[2,4,5,6]}]};
const p={input:{ops:240,bytes_moved:148},p:{input_evidence:{ops:ev}},
  shape:{name:'test'},item:{row:{case_settings:{test:{}}}}};
const hint=key=>rooflineData.inputExplanation(p,oh,key,String(p.input[key]/1e6));
assert.match(hint('ops'),/2 × 4 × 5 × 6 = 240 FLOP/);
assert.doesNotMatch(hint('ops'),/10CD/);
const terms=[{label:'A',factors:[4,6,2]},{label:'B',factors:[6,5,2]},{label:'C',value:40}];
p.item.row.case_settings.test.input_evidence={bytes_moved:{formula:'2(MK + KN + MN)',terms}};
assert.match(hint('bytes_moved'),/4 × 6 × 2 = 48 B/);
assert.match(hint('bytes_moved'),/6 × 5 × 2 = 60 B/);
assert.match(hint('bytes_moved'),/148 ÷ 1,000,000 = 0.000148 MB/);
for(const bad of [true,-1,39.5,42,'40',Number.MAX_SAFE_INTEGER]) {
  terms[2].value=bad;
  assert.match(hint('bytes_moved'),/分项无效/);
  assert.doesNotMatch(hint('bytes_moved'),/4 × 6/);
}
delete p.item.row.case_settings.test.input_evidence;
p.p.byte_breakdown={input:108,output:40};
assert.match(hint('bytes_moved'),/input　108 B/);
delete p.p.byte_breakdown;
assert.doesNotMatch(hint('bytes_moved'),/10D|初态|Q\/K/);
""")
