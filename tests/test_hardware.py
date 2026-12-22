import io
import json
import shutil
import subprocess
import tarfile
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path
from threading import Thread

import pytest

from harness_tracer import whitebox
from harness_tracer.harness.hardware import ProfileStore, attach_profiles


def test_pipes_and_memory_from_archive(tmp_path):
    tables = {
        "OpBasicInfo": "Op Name,Block Dim,Mix Block Dim\nadd,1,2\n",
        "PipeUtilization": ("aic_cube_ratio,aic_mte2_ratio,aiv_mte2_ratio,aiv_vec_ratio,aiv_mte3_ratio\n"
                            "0.4,0.21,NA,NA,NA\nNA,NA,0.5,0,0.1\nNA,NA,0.75,0,NA\n"),
        "Memory": "aiv_main_mem_read_bw(GB/s)\n3\n4\n",
        "L2Cache": "aiv_read_hit_rate(%)\n73\n83\n",
    }
    (tmp_path / "summary.json").write_text('{"cores":1,"active_pct":{"aiv_mte3":99}}')
    with tarfile.open(tmp_path / "profile.tar.gz", "w:gz") as arc:
        for name, text in tables.items():
            entry = tarfile.TarInfo("reports/" + name + ".csv")
            entry.size = len(text)
            arc.addfile(entry, io.BytesIO(text.encode()))
    store = ProfileStore(tmp_path)
    row, = store.scan()
    assert store.scan()[0] is row
    assert row["archive"] and row["kernel"] == "add"
    assert row["ratios"]["aic_cube"]["avg"] == 40
    assert row["ratios"]["aic_mte2"]["avg"] == 21
    assert row["ratios"]["aiv_mte2"] == dict(avg=62.5, low=50, high=75, count=2)
    assert row["ratios"]["aiv_vec"]["avg"] == 0
    assert "aiv_mte3" not in row["ratios"]
    assert row["extras"] == dict(aiv_read_gbps=7, aiv_read_l2=78)
    assert not (tmp_path / "reports").exists()
    (tmp_path / "profile.tar.gz").write_bytes(b"partial")
    assert store.scan()[0]["error"]


def test_summary_only_and_skipped_symlink(tmp_path):
    assert ProfileStore(None).scan() is None
    store = ProfileStore(tmp_path)
    summary = tmp_path / "summary.json"
    summary.write_text('{"active_pct":{"aic_cube":0,"aiv_vec":101},"command":"private"}')
    (tmp_path / "probe.json").symlink_to(summary)
    (tmp_path / "PipeUtilization.csv").symlink_to(summary)
    row, = store.scan()
    assert row["ratios"] == {"aic_cube": {"avg": 0}} and "command" not in row
    summary.write_text('{"metrics":"InstrTimeline","lengths":[1024]}')
    row, = store.scan()
    assert row["source"] == "InstrTimeline" and not row["ratios"] and row["lengths"] == [1024]
    summary.unlink()
    assert store.scan() == []


def test_profiles_require_unique_identity_and_matching_project():
    sha = "1" * 64
    data = dict(source_identity={"kernel.py": sha})
    oh = dict(candidates={"c1": data}, project=dict(project_id="demo"))
    dag = dict(operator_harness=oh, meta=dict(operator_harness_sig="a"))
    record = dict(id="first", source_sha256=sha)
    attach_profiles(dag, [record, dict(record, generation="other"), dict(record, project="other")], "g")
    assert oh["hardware_profiles"] == [dict(record, candidate_id="c1")]
    oh["candidates"]["c2"] = data
    attach_profiles(dag, [record], "g")
    assert oh["hardware_profiles"] == [record] and "candidate_id" not in record


def test_late_capture_refreshes_live_etag_without_new_revision(tmp_path, monkeypatch):
    snapshot = tmp_path / "snapshot.json"
    snapshot.write_text(json.dumps(dict(schema="tilelang-harness/whitebox@1", project="demo", generation="g",
        revision=1, lineage=[], performance=[], knowledge=[], timeline=[], evidence=[])))
    profiles = tmp_path / "captures"
    profiles.mkdir()
    def check(server):
        def get(etag=""):
            with closing(HTTPConnection("127.0.0.1", server.server_port, timeout=3)) as conn:
                conn.request("GET", "/api/dag", headers={"If-None-Match": etag})
                res = conn.getresponse()
                return res.status, res.getheader("ETag"), res.read()
        thread = Thread(target=server_loop, args=(server,), daemon=True)
        thread.start()
        try:
            status, tag, body = get()
            assert status == 200 and json.loads(body)["operator_harness"]["hardware_profiles"] == []
            assert get(tag)[0] == 304
            (profiles / "PipeUtilization.csv").write_text("aiv_vec_ratio\n0.55\n")
            status, new_tag, body = get(tag)
            assert status == 200 and new_tag != tag
            row, = json.loads(body)["operator_harness"]["hardware_profiles"]
            assert row["ratios"]["aiv_vec"]["avg"] == 55
            assert get(new_tag)[0] == 304
        finally:
            server.shutdown()
            thread.join()
    server_loop = whitebox.ThreadingHTTPServer.serve_forever
    monkeypatch.setattr(whitebox.ThreadingHTTPServer, "serve_forever", check)
    whitebox.serve(snapshot, 0, profile_dir=profiles)


@pytest.mark.skipif(not shutil.which("node"), reason="requires Node")
def test_hardware_table_embedded_metrics_and_sorting():
    js = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js/hardware.js"
    subprocess.run(["node"], check=True, text=True, input="""
const assert=require('node:assert/strict');

const esc=String, viewerText=(zh,en)=>en;
""" + js.read_text() + """
const item={id:'p',response:{result:{case:'A',device:'D',pmu:{metrics:[
  {label:'Cube',value_pct:22},{key:'aiv_mte2_ratio',value_pct:0},{key:'mte2',value_pct:88}]}}}};
const oh={tilelang_measurements:{rooflines:[item]},hardware_profiles:[
  {id:'a',case:'A',device:'D',ratios:{aic_cube:{avg:42}}},
  {id:'b',case:'B',device:'D',ratios:{aic_cube:{avg:57}}}]};
const pmu=hardwareView.captures(oh).find(r=>r.source==='Whitebox PMU');
assert.deepEqual(pmu.ratios,{aic_cube:{avg:22},aiv_mte2:{avg:0}});
const result=item.response.result;
const batch={id:'batch',response:{result:{points:[result,{...result,case:'B'}]}}};
const row={evaluation_id:'e',candidate_id:'x',cases:{A:{roofline:{result:{kernel_profile:{name:'k',roofline:{result}}}}}}};
const linked=hardwareView.captures({tilelang_measurements:{rows:[row],rooflines:[
 batch,{...item,case_name:'different'},{response:{ok:false,result}}]}});
assert.equal(linked.length,3);
assert.equal(linked.find(r=>r.kernel==='k').candidate_id,'x');
assert.equal(new Set(linked.map(r=>r.id)).size,3);
const details={},note={},counters={querySelector:()=>null,firstElementChild:{scrollLeft:17}};
const box={querySelectorAll:s=>s==='[data-hw-details]'?[details]:[],
  querySelector:s=>s==='[data-hw-counters]'?counters:s==='[data-hw-note]'?note:null};
const ohData=()=>oh,location={hash:''},history={replaceState:(a,b,h)=>location.hash=h};
let listener;
hardwareView.bind({addEventListener:(k,fn)=>listener=fn});
const click=dataset=>listener({target:{closest:()=>({dataset,closest:()=>box})}});
click({hwTab:'hardware'});
assert.equal(location.hash,'#performance/hardware');
assert.equal(details.hidden,true);
assert.equal(counters.hidden,false);
assert.match(counters.innerHTML,/0.00%/);
assert.match(counters.innerHTML,/AIC MTE2/);
assert.match(counters.innerHTML,/AIV MTE2/);
assert.ok(!counters.innerHTML.includes('Reference'));
click({hwSort:'aic_cube'});
assert.ok(counters.innerHTML.indexOf('57.00%')<counters.innerHTML.indexOf('42.00%'));
click({hwSort:'aic_cube'});
assert.ok(counters.innerHTML.indexOf('57.00%')>counters.innerHTML.indexOf('42.00%'));
assert.equal(counters.firstElementChild.scrollLeft,17);
click({hwTab:'details'});
assert.equal(details.hidden,false);
assert.equal(counters.hidden,true);
""")


@pytest.mark.skipif(not shutil.which("node"), reason="requires Node")
def test_live_performance_tables():
    root = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js"
    sources = ("state", "matrix", "roofline_data", "roofline_plot", "roofline_live", "performance_live", "hardware")
    code = "\n".join((root / (name + ".js")).read_text() for name in sources)
    subprocess.run(["node"], check=True, text=True, input="""
const assert=require('node:assert/strict'), LIVE_API='/api/dag', DAG={};
""" + code + """
const row={candidate_id:'a',generation:'g',evaluation_id:'r',run:'trial',
  official_comparison:true,ok:true,complete:true,case_keys:{x:'a',y:'b'},
  cases:{x:{accuracy:true,ratio:.5,candidate_ms:[.1]},y:{accuracy:true,ratio:.125,candidate_ms:[.2]}}};
const items=['x','y'].map(name=>({name,row,response:{ok:true,result:{case:name,
  peak_gflops:400,memory_bandwidth_gbps:100,inputs:{ops:8e6,bytes_moved:3e6,duration_ms:.1}}}}));
const oh={candidates:{a:{version_number:1}},hardware_profiles:[{id:'snapshot',ratios:{aic_cube:{avg:61.3}}}],
  tilelang_measurements:{rows:[row]}};
const html=()=>rooflineView.render(items,oh);
const page=html();
rooflineView.showPlot('history');
const profile={id:'first',candidate_id:'a',case:'x',kernel:'k',stage:'full',
  device:'NPU',lengths:[4096],ratios:{aic_cube:{avg:0}},extras:{aic_read_gbps:14.2}};
const trial={...row,device:'NPU',case_settings:{x:{lengths:[4096]}}};
const perf={...oh,hardware_profiles:[profile,
  {...profile,id:'short',lengths:[128],ratios:{aic_cube:{avg:63}}},
  {...profile,id:'different',device:'B',ratios:{aic_cube:{avg:71}}},
  {...profile,id:'marked',instrumented:true,mark_group:'split',ratios:{aic_cube:{avg:79}}}]};
const trend=rooflineView.render(items.map(i=>({...i,row:trial})),perf);
assert.equal(trend.split('class="vh-chart"').length-1,5);
for(const reading of ['100.00 μs','30.00%','20.00%','>0.00%<','14.20 GB/s','split'])
  assert.ok(trend.includes(reading),reading);
for(const reading of ['63.00%','71.00%','79.00%','NaN','Infinity'])
  assert.ok(!trend.includes(reading),reading);
rooflineView.showPlot('physical');
for(const label of ['性能明细','硬件利用率','综合加速比','2.000×','8.000×','4.000×','MFU','BWU',
    'data-metric="ops"','data-metric="bytes_moved"','data-jump-attempt="a"']) assert.ok(page.includes(label),label);
for(const label of ['资源与耗时下界','性能矩阵','同用例参考']) assert.ok(!page.includes(label));
hardwareView.show(true);
assert.ok(html().includes('61.30%'));
assert.ok(performanceView.render(oh.tilelang_measurements,oh).includes('61.30%'));
row.quick=true;
assert.ok(!html().includes('4.000×'));
row.quick=false;
delete row.cases.y.ratio;
assert.ok(!html().includes('4.000×'));
""")


@pytest.mark.skipif(not shutil.which("node"), reason="requires Node")
def test_capture_groups_and_shared_table_filters():
    js = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js/hardware.js"
    subprocess.run(["node"], check=True, text=True, input="""
const assert=require('node:assert/strict'), esc=String, viewerText=(zh,en)=>en;
const saved=new Map(),sessionStorage={getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)};
""" + js.read_text() + """
const raw=(id,avg,more={})=>({id,candidate_id:'a',case:'bs2_4k',lengths:[4096,4096],
  device:'A',kernel:'k',stage:'full',source:'PipeUtilization.csv',generated_sha256:'build',
  ratios:{aic_cube:{avg}},extras:{aic_read_gbps:avg*2},...more});
const oh={project:{project_id:'p'},candidates:{a:{version_number:2},b:{version_number:10}},
  hardware_profiles:[raw('mark',98,{instrumented:true,mark_group:'prepare'}),
    raw('r1',0),raw('r2',40),raw('r3',14),raw('x',88,{generated_sha256:'other'}),
    raw('short',55,{lengths:[1024,1024]}),raw('second',22,{kernel:'k2',stage:'coop'}),
    raw('other',44,{candidate_id:'b'}),raw('instr',null,{ratios:{},source:'InstrTimeline'}),
    raw('marked-only',2,{instrumented:true,case:'bs2_16k',mark_group:'wait'})]};
const before=JSON.stringify(oh);
const rows=hardwareView.captures(oh);
const groups=hardwareView.grouped(rows);
assert.equal(groups.length,5);
const full=groups.find(r=>r.id==='r1');
assert.equal(full.records.length,6);
assert.equal(full.repeats,3);
assert.equal(full.ratios.aic_cube.avg,14);
assert.equal(full.extras.aic_read_gbps,28);
assert.equal(JSON.stringify(oh),before);
const page=hardwareView.render(oh).html;
assert.ok(page.indexOf('>C2<')<page.indexOf('>C10<'));
assert.ok(page.includes('Median ×3') && page.includes('Instrumented · wait'));
assert.ok(!page.includes('InstrTimeline'));
const box={querySelector:()=>({})}, host={addEventListener:(key,fn)=>host.click=fn,
  querySelector:()=>null,querySelectorAll:()=>[]};
const renderMatrix=()=>{},ohData=()=>oh;
hardwareView.bind(host);
const click=dataset=>host.click({target:{closest:()=>({dataset,closest:()=>box})}});
click({hwField:'version'});click({hwValue:'C2'});
assert.ok(!hardwareView.matches(oh,'C10','bs2_4k'));
click({hwValue:'C10'});click({hwField:'shape'});click({hwValue:'bs2_4k'});
assert.ok(hardwareView.matches(oh,'C10','bs2_4k'));
assert.ok(hardwareView.matches(oh,'C2','bs2_4k'));
assert.ok(!hardwareView.matches(oh,'C2','bs2_16k'));
click({hwField:'kernel'});click({hwValue:'coop'});
assert.ok(hardwareView.matches(oh,'C2','bs2_4k'));
assert.ok(!hardwareView.render(oh).html.includes('>full<'));
assert.ok(hardwareView.matches({project:{project_id:'q'}},'C1','x'));
assert.ok(!hardwareView.matches(oh,'C2','bs2_16k'));
click({hwReset:''});
assert.ok(hardwareView.matches(oh,'C2','bs2_16k'));
""")


@pytest.mark.skipif(not shutil.which("node"), reason="requires Node")
def test_live_roofline_fit_keeps_the_visible_ceiling():
    root = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js"
    sources = ("state", "matrix", "roofline_data", "roofline_plot", "roofline_live", "performance_live", "hardware")
    code = "\n".join((root / (name + ".js")).read_text() for name in sources)
    subprocess.run(["node"], check=True, text=True, input="""
const assert=require('node:assert/strict'), LIVE_API='/api/dag', DAG={};
""" + code + """
const row={candidate_id:'a',generation:'g',evaluation_id:'r',run:'trial',official_comparison:true,
  ok:true,complete:true,case_keys:{x:'x',y:'y'},cases:{x:{accuracy:true,candidate_ms:[1]},y:{accuracy:true,candidate_ms:[2]}}};
const oh={candidates:{a:{version_number:1}},tilelang_measurements:{rows:[row]}};
const items=['x','y'].map((name,i)=>({name,row,response:{ok:true,result:{case:name,
  peak_gflops:432000,memory_bandwidth_gbps:4000,
  inputs:{ops:[106,108.5][i]*1e9,bytes_moved:1e9,duration_ms:i+1}}}}));
let chart;
const render=rooflinePlot.render;
rooflinePlot.render=c=>{chart=c;return render(c);};
rooflineView.render(items,oh);
assert.equal(chart.ui.fit,true);
const domain=()=>chart.domain.slice(0,4);
const focused=domain();
const [lo,hi,bottom,top]=focused;
const fraction=Math.log10(108.5/106)/(hi-lo);
assert.ok(fraction>.8 && fraction<.85);
assert.ok(lo<Math.log10(108) && hi>Math.log10(108));
assert.ok(bottom<Math.log10(54250) && top>Math.log10(432000));
assert.equal(chart.positions.length,2);
// Small live changes stay still. A new extreme must be included immediately.
const p=chart.visible[0];
p.x=105.99;
render(chart);
assert.deepEqual(domain(),focused);
p.x=90;
render(chart);
assert.ok(domain()[0]<Math.log10(90));
assert.equal(chart.positions.length,2);
p.x=106;
chart.ui.fit=false;
render(chart);
assert.ok(domain()[1]-domain()[0]>.15);
chart.ui.zoom=focused;
render(chart);
assert.deepEqual(domain(),focused);
chart.ui.zoom=null;
chart.ui.fit=true;
// One intensity, far below the ridge. Cover both local bandwidth slopes.
chart.set.model.bidirectional_gbps=5000;
for(const point of chart.visible) {point.x=1;point.y=2000;}
const svg=render(chart);
const [a,b,c,d]=domain();
assert.ok(a<0 && b>0 && b<1);
assert.ok(c<Math.log10(2000) && d>b+Math.log10(5000) && d<Math.log10(432000));
assert.ok(!svg.includes('NaN') && !svg.includes('Infinity'));
""")
