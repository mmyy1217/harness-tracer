/* Read-only performance projections of the in-memory report. */
const performanceView = (function performanceModule(){
  const tr = viewerText;
  const defaults = {view:'matrix',plot:'latency',partial:false,matrixOrder:'newest',group:'',shape:'',version:'',metric:'ratio',cohort:'',trials:null};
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
  // Partial trials are isolated by measurementClass in rooflineData.models.
  // Never fill missing shapes from another evaluation or accept a control arm.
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
    for(const item of items) {
      const r=item.row;
      if(!r || allowed.has(r) || (generation && r.generation!==generation) ||
          r.terminal===false || controlRole(r.candidate_id,oh,r) ||
          measurementClass(r,required)!=='probe' || !validMeasuredCase(r,item.name) ||
          (required.length && !required.includes(item.name)) ||
          item.response?.ok===false || !item.response?.result) continue;
      ready.push(item);
    }
    if(ready.length) {
      ui.view='roof';
      return rooflineView.render(ready,oh,null);
    }
    ui.view='matrix';
    return renderLiveMeasurements(data,oh,complete,required,generation);
  }
  // Latency and target coverage do not require a hardware cost model.
  function renderLiveMeasurements(data,oh,complete,required,generation) {
    const reference=complete.find(r=>r.evaluation_kind==='freeze');
    const compatible=r=>!reference || ['generation','device','timing_mode','target','environment_id','objective']
      .every(k=>r[k]===reference[k]);
    const partial=data.rows.filter(r=>isProbe(r) && compatible(r) && (!generation || r.generation===generation)
      && r.ok && r.terminal!==false && !comparisonConflict(r) && !controlRole(r.candidate_id,oh,r)
      && Object.keys(r.cases||{}).some(n=>validMeasuredCase(r,n)));
    const rows=complete.filter(compatible);
    if(ui.partial) rows.push(...partial);
    const names=required.length?required:[...new Set(rows.flatMap(r=>Object.keys(r.cases||{})))];
    const versions=rows.map(row=>{
      const base=row.evaluation_kind==='freeze';
      const id=row.candidate_id;
      const num=oh.candidates?.[id]?.version_number;
      const label=base?'C0':Number.isInteger(num)?'C'+num:candidateVersionLabel(id,oh,row.run,row.evaluation_kind,row);
      const values=names.map(n=>{
        const c=row.cases?.[n];
        if(!c || !validMeasuredCase(row,n) || (reference?.case_keys?.[n] && row.case_keys?.[n]!==reference.case_keys[n])) return null;
        const ms=sampleMedian(base?c.samples_ms:c.candidate_ms) ?? c.median_ms;
        if(!positive(ms)) return null;
        return {us:ms*1000,ratio:!base && positive(c.ratio)?c.ratio:null};
      });
      const score=row.official_comparison && !isProbe(row) && values.length && values.every(v=>v?.ratio)
        ? Math.exp(values.reduce((s,v)=>s+Math.log(v.ratio),0)/values.length):null;
      return {row,base,id,label,values,score,time:Date.parse(row.recorded_at||row.started_at)||0};
    }).filter(v=>v.values.some(Boolean)).sort((a,b)=>a.time-b.time);
    const history=ui.plot==='history';
    const toggle=(k,label,on)=>`<button data-timing="${k}" aria-pressed="${on}">${label}</button>`;
    const tools=`<div class="pa-tools"><div class="pa-toggle">
      ${toggle('latency',tr('延迟与达成率','Latency & attainment'),!history)}
      ${toggle('history',tr('版本演进','Version history'),history)}</div>
      ${partial.length?toggle('partial',tr('含局部试验','Include partial trials')+' · '+partial.length,!!ui.partial):''}
      <small>${tr('暂无 Roofline 模型','No Roofline model')}</small></div>`;
    if(!versions.length) return tools+blank(tr('暂无完整评测','No completed evaluations'));
    const title=v=>esc([v.row.run,v.row.evaluation_id].filter(Boolean).join(' · '));
    const charts=names.map((name,i)=>{
      const limit=reference?.case_settings?.[name]?.max_ms ?? versions[0].row.case_settings?.[name]?.max_ms;
      const target=positive(limit)?limit*1000:null;
      const points=versions.filter(v=>v.values[i]);
      const max=points.reduce((m,v)=>Math.max(m,v.values[i].us),target||0);
      if(!max) return '';
      const mark=target?`<i class="lt-goal" style="left:${100*target/max}%"></i>`:'';
      const bars=points.map(v=>{
        const us=v.values[i].us;
        return `<div class="lt-row" title="${title(v)}"><b>${esc(v.label)}</b>
          <div class="lt-track"><div style="width:${100*us/max}%;background:var(--pa-${i%8})"></div>${mark}</div>
          <strong>${us.toFixed(2)} μs</strong><span>${target?(100*target/us).toFixed(1)+'%':''}</span></div>`;
      }).join('');
      const line=()=>{
        const w=Math.max(340,versions.length*76),step=w/versions.length;
        const y=us=>143-115*us/max;
        let last=null;
        const dots=versions.map((v,k)=>{
          const x=step*(k+.5),p=v.values[i];
          if(!p){last=null;return '';}
          const cy=y(p.us);
          const segment=last?`<line x1="${last.x}" y1="${last.cy}" x2="${x}" y2="${cy}" stroke-dasharray="4 3" stroke="currentColor"/>`:'';
          last={x,cy};
          return `${segment}<g><title>${title(v)}</title><circle cx="${x}" cy="${cy}" r="4" fill="currentColor"/>
            <text x="${x}" y="${cy-11}">${p.us.toFixed(2)}</text><text x="${x}" y="164">${esc(v.label)}</text></g>`;
        }).join('');
        return `<svg width="${w}" style="min-width:100%;color:var(--pa-${i%8})" height="175" viewBox="0 0 ${w} 175" preserveAspectRatio="xMidYMid meet">
          ${target?`<path stroke="var(--pa-2)" d="M0 ${y(target)}h${w}"/>`:''}${dots}</svg>`;
      };
      return `<section><header>${esc(name)} · μs <small>${target?tr('目标 ','Target ')+target.toFixed(2):''}</small></header>
        <div class="lt-scroll">${history?line():bars}</div></section>`;
    }).join('');
    const ordered=[...versions].reverse();
    if(ui.matrixOrder==='fastest') ordered.sort((a,b)=>(a.score??Infinity)-(b.score??Infinity));
    const cell=p=>!p?'<td>—</td>':`<td>${p.us.toFixed(2)}
      ${p.ratio?`<b class="${p.ratio<1?'lt-up':p.ratio>1?'lt-down':''}" title="${tr('配对加速比','Paired speedup')}">${(1/p.ratio).toFixed(4)}×</b>`:''}</td>`;
    const rowsHtml=ordered.map(v=>`<tr><th><button class="mx-version-link" data-jump-attempt="${esc(v.id)}"
      data-measurement-key="${esc(measurementKey(v.row))}" title="${title(v)}">${esc(v.label)}</button>
      <small>${esc(v.row.run||'')}${isProbe(v.row)?tr(' · 局部',' · partial'):''}</small></th>
      ${v.values.map(cell).join('')}<td>${v.base?tr('基线','Baseline'):v.score?(1/v.score).toFixed(4)+'×':'—'}</td></tr>`).join('');
    const details=`<div class="pa-tools">
      ${select('matrixOrder',tr('排序','Sort'),[['newest',tr('从新到旧','Newest first')],['fastest',tr('加速比从高到低','Speedup')]])}
      <small>${tr('达成率 = 目标 / 实测 · 加速比 = 配对耗时比的倒数 · 综合取几何平均','Attainment = target / measured · Speedup = inverse paired ratio · Overall = geometric mean')}</small></div>
      <div class="mx-scroll"><table class="mx-table lt-table"><thead><tr><th>${tr('版本','Version')}</th>
      ${names.map(n=>'<th>'+esc(n)+' · μs</th>').join('')}<th>${tr('综合加速比','Overall speedup')}</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
    return tools+`<div class="lt-charts">${charts}</div><div class="rf-root rf-results">${hardwareView.section(oh,details)}</div>`;
  }
  function bind(el) {
    rooflineView.bind(el);
    el.addEventListener('click',event=>{
      const action=event.target.closest('[data-timing]')?.dataset.timing;
      if(!action) return;
      if(action==='partial') ui.partial=!ui.partial;
      else ui.plot=action;
      renderMatrix();
    });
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
    if(view==='trend') ui.plot='history';
    const budget=view==='resources';
    ui.view='roof';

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
