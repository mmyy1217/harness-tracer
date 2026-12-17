/* Read-only performance projections of the in-memory report. */
const performanceView = (function performanceModule(){
  const tr = viewerText;
  const defaults = {view:'matrix',matrixOrder:'newest',group:'',shape:'',version:'',metric:'ratio',cohort:'',trials:null};
  const ui = {...defaults};
  const reset = () => { Object.assign(ui, defaults); rooflineView.reset(); };
  const positive = n => Number.isFinite(n) && n>0;
  const select = (key, title, entries) => `<label>${esc(title)}<select data-pa="${key}">${entries.map(([v,t]) =>
    `<option value="${esc(v)}"${ui[key]===v?' selected':''}>${esc(t)}</option>`).join('')}</select></label>`;
  const blank = text => `<div class="pa-blank">${esc(text)}</div>`;
  const sample = (m,baseline) => baseline ? sampleMedian(m?.samples_ms) ?? m?.median_ms : sampleMedian(m?.candidate_ms);
  function groupOf(row,name) {
    return row.case_settings?.[name]?.group || row.cases?.[name]?.group || '';
  }
  function order(ids,oh) {
    const index = id => oh.candidates?.[id]?.version_number ?? Infinity;
    return [...ids].sort((a,b)=>index(a)-index(b));
  }
  function aggregate(set, names, oh, group=ui.group) {
    const buckets = new Map();
    for (const row of set.rows) {
      const id = row.candidate_id;
      if (!buckets.has(id)) buckets.set(id,new Map());
      const series=buckets.get(id);
      for (const name of names) {
        const m=row.cases?.[name];
        if ((group && groupOf(row,name)!==group) || !validMeasuredCase(row,name)) continue;
        const ms=sample(m,false);
        if (!positive(ms)) continue;
        if (!series.has(name)) series.set(name,[]);
        series.get(name).push({ms,ratio:m.ratio,key:row.case_keys?.[name],row});
      }
    }
    const ids=order(buckets.keys(),oh);
    const lines=names.map((name,i)=>{
      const cells=ids.map(id=>buckets.get(id).get(name) || []);
      const keys=new Set(cells.flat().map(c=>c.key));
      const points=cells.map((runs,j)=>!runs.length || keys.size>1 ? null : ({
        id:ids[j],ms:sampleMedian(runs.map(r=>r.ms)),ratio:sampleMedian(runs.map(r=>r.ratio)),runs
      }));
      return {name,i,points,conflict:keys.size>1};
    });
    return {ids,lines};
  }
  // A matching shape name or run alone is never a join key.
  function observations(data) {
    const out=[], byId=new Map();
    for (const row of data.rows || []) {
      if (row.evaluation_id) byId.set(row.evaluation_id,byId.has(row.evaluation_id)?null:row);
      for (const [name,m] of Object.entries(row.cases || {})) {
        if (m?.roofline) out.push({name,row,run:row.run,response:m.roofline});
      }
    }
    for (const call of data.rooflines || []) {
      const args=call.arguments || {}, result=call.response?.result || {};
      const eid=call.evaluation_id || args.evaluation_id || result.evaluation_id;
      const row=byId.get(eid);
      const name=args.case || call.case_name || result.case ||
        (call.case_id && Object.keys(row?.case_keys || {}).find(k=>row.case_keys[k]===call.case_id));
      const linked=row && name && Object.hasOwn(row.cases || {},name) &&
        [call.candidate_id,args.candidate_id,result.candidate_id].every(id=>!id || id===row.candidate_id) &&
        [call.evaluation_id,args.evaluation_id,result.evaluation_id].every(id=>!id || id===eid) &&
        [args.case,call.case_name,result.case].every(n=>!n || n===name) &&
        (!call.case_id || row.case_keys?.[name]===call.case_id) &&
        (!call.generation || call.generation===row.generation);
      out.push({name:String(name||''),run:call.run,row:linked?row:null,args,response:call.response});
    }
    return out;
  }
  const resources=rooflineData.resources;
  const modeledCandidates=new WeakMap();
  function hasModel(data,id,key) {
    if(!data) return false;
    if(!modeledCandidates.has(data)) {
      const trials=new Map();
      for(const item of observations(data)) {
        const row=item.row;
        if (!row || item.response?.ok===false || !item.response?.result) continue;
        if (!trials.has(row.candidate_id)) trials.set(row.candidate_id,new Set());
        trials.get(row.candidate_id).add(measurementKey(row));
      }
      modeledCandidates.set(data,trials);
    }
    const trials=modeledCandidates.get(data).get(id);
    const group=measurementGroup(key);
    return !!trials && (!key || (group ? [...group].every(k=>trials.has(k)) : trials.has(key)));
  }
  // Keep the global plot on one frozen exam. A partial, failed or A/A
  // evaluation stays in the trace but cannot contribute a point or median.
  function render(data,oh) {
    const rows=data.rows || [], items=observations(data);
    const generation=data.highlight?.generation || rows.find(r=>r.evaluation_kind==='freeze' && r.ok)?.generation;
    const required=frozenCases(rows,generation);
    const complete=rows.filter(r=>{
      if(generation && r.generation!==generation) return false;
      if(r.terminal===false || r.complete===false || r.ok!==true || r.experiment_role==='diagnostic') return false;
      const role=controlRole(r.candidate_id,oh,r);
      if(role && role!=='baseline') return false;
      const status=measurementClass(r,required);
      return (status==='official'||status==='diagnostic') && required.every(n=>validMeasuredCase(r,n));
    });
    const allowed=new Set(complete);
    const selected=items.filter(i=>i.row?allowed.has(i.row):!rows.length);
    const coverage=new Map();
    for(const item of selected) if(item.response?.result && item.response.ok!==false) {
      if(!coverage.has(item.row)) coverage.set(item.row,new Set());
      coverage.get(item.row).add(item.name);
    }
    const ready=selected.filter(i=>coverage.has(i.row) && (!i.row || required.every(n=>coverage.get(i.row).has(n))));
    if(ready.length) {
      ui.view='roof';
      return rooflineView.render(ready,oh,null);
    }
    ui.view='matrix';
    if(!complete.length) return blank(tr('暂无完整评测','No completed evaluations'));
    return select('matrixOrder',tr('排序','Sort'),[['newest',tr('从新到旧','Newest first')],['fastest',tr('性能从高到低','Fastest first')]])+
      renderLiveMeasurements({...data,rows:complete},oh,ui.matrixOrder);
  }
  function bind(el) {
    rooflineView.bind(el);
    el.addEventListener('change',event=>{
      if(event.target.dataset.pa==='matrixOrder') {
        ui.matrixOrder=event.target.value;
        renderMatrix();
      }
    });
  }
  function follow(id,key) {
    rooflineView.follow(id,null,key);
  }
  function open(view,scope,trial) {
    if (!['matrix','trend','roof','resources','latency'].includes(view)) return;
    reset();
    const budget=view==='resources';
    ui.view='roof';
    if (budget) rooflineView.showBudget();
    if(view==='trend' || view==='latency') rooflineView.showPlot(view==='trend'?'history':'latency');
    if(view==='roof' && scope==='kernel') rooflineView.showKernel();
    switchView('matrix',trial);
    if(view==='trend' || view==='latency') document.getElementById('matrix-view').scrollTop=0;
    if(budget || view==='matrix') requestAnimationFrame(()=>{
      const host=document.getElementById('matrix-view');
      const section=host.querySelector('.rf-results');
      if(section && ui.view==='roof') {
        section.style.scrollMarginTop=((host.querySelector('.pa-tools')?.offsetHeight || 0)+12)+'px';
        section.scrollIntoView({block:'start'});
      }
    });
  }
  return {render,bind,reset,follow,open,showGroups:()=>ui.view==='matrix',observations,resources,aggregate,hasModel};

})();

function renderLiveMeasurements(data,oh,order='newest') {
  const tr=viewerText, rank=data.highlight, rows=data.rows || [];
  const scores=new Map((rank?.aggregation==='geomean_of_case_medians' ? rank.standings || [] : [])
    .map(entry=>[entry.candidate_id,entry]));
  const time=r=>Date.parse(r.recorded_at || r.started_at || r.observed_at) || 0;
  const byVersion=new Map();
  for(const r of rows) {
    const id=r.candidate_id;
    if(!id || controlRole(id,oh,r)==='aa' || r.experiment_role==='diagnostic') continue;
    if(!byVersion.has(id)) byVersion.set(id,[]);
    byVersion.get(id).push(r);
  }
  if(!byVersion.size) return '';
  const versions=Array.from(byVersion,([id,runs])=>{
    runs.sort((a,b)=>time(b)-time(a));
    const latest=runs[0];
    const entry=latest.generation===rank?.generation ? scores.get(id) : null;
    // Use only complete trials selected by the exported ranking. A probe or
    // a new pending repeat must not contribute to the score or its timings.
    const selected=entry?.rounds?.map(t=>runs.find(r=>t.evaluation_id && r.evaluation_id===t.evaluation_id && r.generation===rank.generation));
    const ranked=selected?.length && selected.length===entry.sample_count && selected.every(Boolean)
      && Number.isFinite(entry.score_ratio) && entry.score_ratio>0;
    return {id,latest,entry:ranked?entry:null,trials:ranked?selected:[latest],
      score:ranked?entry.score_ratio:Infinity};
  });
  versions.sort((a,b)=>(order==='fastest' && a.score-b.score) || time(b.latest)-time(a.latest));
  const names=[...new Set(versions.flatMap(v=>v.trials.flatMap(r=>Object.keys({
    ...r.case_settings,...r.case_status,...r.cases}))))].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  const statuses=measurementStatusLabels();
  const modes=new Set(versions.map(v=>timingLabel(v.trials[0])));
  const head=names.map(n=>`<th class="mx-number" scope="col">${esc(n)} · μs</th>`).join('');
  const body=versions.map(({id,latest,entry,trials,score})=>{
    const row=trials[0], baseline=controlRole(id,oh,row)==='baseline';
    const name=candidateVersionLabel(id,oh,row.run,row.evaluation_kind,row);
    const state=latest.terminal===false?tr('待完成','Pending'):evaluationFailed(latest)?tr('失败','Failed'):
      !entry&&!baseline&&isProbe(row)?tr('部分评测','Partial'):'';
    const link=`<button class="mx-version-link" data-jump-attempt="${esc(id)}" data-measurement-key="${esc(measurementSelection(trials))}" title="${esc(trials.map(r=>r.run+' · '+r.evaluation_id).join(' / '))}">${esc(name)}</button>`;
    const cells=names.map(n=>{
      const m=row.cases?.[n], point=entry?.case_medians?.[n];
      const ms=point?.candidate_ms ?? sampleMedian(trials.map(r=>{
        const c=r.cases?.[n];
        return sampleMedian(baseline?c?.samples_ms:c?.candidate_ms) ?? c?.median_ms;
      }));
      const failed=m?.accuracy===false || m?.fallback?.ok===false || m?.failure || row.case_status?.[n]==='failed';
      const ratio=point?.median_ratio ?? m?.ratio;
      const value=failed?tr('失败','Failed'):Number.isFinite(ms)?(ms*1000).toFixed(2):
        row.terminal===false?tr('待完成','Pending'):statuses[row.case_status?.[n]] || '—';
      const hint=Number.isFinite(ratio)?ratio.toFixed(4)+'×':'';
      return `<td class="mx-number${failed?' bad':''}" title="${esc(hint)}">${esc(value)}</td>`;
    }).join('');
    const ratio=entry?score.toFixed(3)+'×':baseline?tr('基线','Baseline'):'—';
    return `<tr><th scope="row">${link} ${state?`<small>${state}</small>`:''}${modes.size>1?esc(timingLabel(row)):''}</th>${cells}<td class="mx-number">${ratio}</td></tr>`;
  }).join('');
  const tip=tr('各 Shape 的候选与配对基线耗时比取中位数，再取几何平均。越低越快。','Geometric mean of median paired time ratios. Lower is faster.');
  return `<div class="mx-group"><div class="mx-scroll"><table class="mx-table mx-native mx-compact"><thead><tr>
    <th scope="col">${tr('版本','Version')}</th>${head}<th scope="col" class="mx-number" title="${tip}">${tr('综合耗时比','Time ratio')}</th>
    </tr></thead><tbody>${body}</tbody></table></div></div>`;
}
