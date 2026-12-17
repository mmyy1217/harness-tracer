"""Regression for compact rows where a crowded channel produced a false C8 loop."""

from pathlib import Path
import shutil
import subprocess

import pytest


@pytest.mark.skipif(not shutil.which("node"), reason="Node required for viewer tests")
def test_compact_candidate_routes():
    js = Path(__file__).parents[1] / "harness_tracer/viewer/assets/js"
    source = (js / "dag_unified.js").read_text()
    renderer = source[source.index("function estimatePillWidth"):source.index("function candidateDecision")]
    checks = r"""
const assert = require('node:assert/strict');
const state={}, document={getElementById:()=>({})}, TREE_V_GAP=56;
const edgeMarker=()=>'', sizeDagCanvas=()=>{}, esc=String;
const paths=[];
function roundedOrthogonalPath(points) { paths.push(points); return ''; }
const pos={}, subPos={}, candOwnerNode=new Map(), nodeById=new Map();
function card(id,x,y,h=79) {
  pos[id]={x,y,w:258,h};
  subPos[id]={x:x+8,y:y+h-35,w:240,h:27};
  candOwnerNode.set(id,String(id));
}
card(7,149,0); card(9,447,0);
card(8,149,115); card(10,447,115);
card(11,149,230,96); card(12,447,230); card(13,745,230);
card(14,0,362,96); card(15,298,362); card(16,596,362); card(17,894,362);
const edges=[[7,8],[9,10],[8,10],[10,11],[10,12],[10,13],[12,14],[12,15],[12,16],[12,17],[14,17]];
const codeEdges=edges.map(([source,target])=>({source,target,type:'code_from'}));
const stratEdges=codeEdges.filter(e=>pos[e.source].y!==pos[e.target].y);
for (const e of stratEdges) nodeById.set(String(e.target),{parent:String(e.source)});
state.unifiedRenderCtx={model:{compactNative:true,candOwnerNode,nodeById,codeEdges},
  pos,subPos,stratEdges,layerBands:[0,115,230,362].map(top=>({top,bottom:top+(top<230?79:96)}))};
renderUnifiedSvgEdges();
const lines=paths.slice(stratEdges.length).filter((_,i)=>i%2===0);
assert.equal(lines.length,edges.length);
const endpoint=([x,y])=>Number(Object.keys(subPos).find(id=>{
  const p=subPos[id];
  return (p.x===x || p.x+p.w===x) && p.y<y && y<p.y+p.h;
}));
const pairs=lines.map(pts=>[endpoint(pts[0]),endpoint(pts.at(-1))]);
assert.deepEqual(pairs.slice().sort(),edges.slice().sort());
const direct=lines[pairs.findIndex(([a,b])=>a===8 && b===10)];
assert.equal(direct[0][0],subPos[8].x+subPos[8].w);
assert.equal(direct.at(-1)[0],subPos[10].x);
for (const pts of lines) {
  for (let i=1;i<pts.length;i++) {
    const [x,y]=pts[i-1], [u,v]=pts[i];
    assert(x===u || y===v);
    for (const p of Object.values(subPos)) {
      assert(Math.max(x,u)<=p.x || Math.min(x,u)>=p.x+p.w ||
             Math.max(y,v)<=p.y || Math.min(y,v)>=p.y+p.h, JSON.stringify(pts));
    }
  }
}
"""
    subprocess.run(["node"], input=renderer + checks, text=True, check=True)
