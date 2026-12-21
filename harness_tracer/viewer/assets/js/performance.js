/* Read-only performance projections of the in-memory report. */
const performanceView = (function performanceModule(){
  const tr = viewerText;
  const defaults = {view:'matrix',group:'',shape:'',version:'',metric:'ratio',cohort:'',trials:null};
  const ui = {...defaults};
  const reset = () => { Object.assign(ui, defaults); rooflineView.reset(); };
  const positive = n => Number.isFinite(n) && n>0;
  const number = n => positive(n) ? String(+n.toPrecision(5)) : '—';
  const us = n => positive(n) ? number(n*1000)+' μs' : '—';
  const ratio = n => positive(n) ? number(n)+'×' : '—';
  const color = i => `var(--pa-${i%8})`;
  const sortNames = (a,b) => a.localeCompare(b,'en',{numeric:true});
  const label = (id,oh) => candidateVersionLabel(id,oh);
  const keyOf = measurementSelection;
  const link = (id,oh,rows) => id && oh.candidates?.[id]
    ? `<button class="mx-version-link" data-jump-attempt="${esc(id)}" data-measurement-key="${esc(keyOf(rows))}" title="${esc(label(id,oh))} · ${tr('在演进图定位','Locate in DAG')}">${esc(label(id,oh))}</button>` : '—';
  const select = (key, title, entries) => `<label>${esc(title)}<select data-pa="${key}">${entries.map(([v,t]) =>
    `<option value="${esc(v)}"${ui[key]===v?' selected':''}>${esc(t)}</option>`).join('')}</select></label>`;
  const blank = text => `<div class="pa-blank">${esc(text)}</div>`;
  const nav = (key,entries) => `<div class="pa-toggle">${entries.map(([v,t]) =>
    `<button data-pa="${key}" value="${v}" aria-pressed="${ui[key]===v}">${esc(t)}</button>`).join('')}</div>`;
  const badge = text => `<span class="pa-badge">${esc(text)}</span>`;
  const frame = (title,aside,body) => `<section class="pa-panel"><div class="pa-head"><strong>${title}</strong>${aside}</div>${body}</section>`;
  const table = (heads,rows) => `<div class="pa-scroll"><table class="pa-table"><thead><tr>${heads.map(t=>`<th>${esc(t)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
  const namesOf = row => [...new Set([...Object.keys({...row.case_settings,...row.cases,...row.case_status}),
    ...(row.frozen_cases||[]),...(row.missing_cases||[])])];
  const sample = (m,baseline) => baseline ? sampleMedian(m?.samples_ms) ?? m?.median_ms : sampleMedian(m?.candidate_ms);
  function groupOf(row,name) {
    return row.case_settings?.[name]?.group || row.cases?.[name]?.group || '';
  }
  function order(ids,oh) {
    const index = id => oh.candidates?.[id]?.version_number ?? Infinity;
    return [...ids].sort((a,b)=>index(a)-index(b));
  }
  // A cohort uses one frozen exam, timing protocol, device and eligibility class.
  // Keep all raw rows accessible in the matrix, including failures and partial runs.
  function cohorts(rows,oh) {
    const sets = new Map(), suites = new Map();
    for (const row of rows) {
      if (!row.generation || !oh.candidates?.[row.candidate_id] || controlRole(row.candidate_id,oh,row)
          || row.experiment_role==='diagnostic') continue;
      if (!suites.has(row.generation)) suites.set(row.generation,frozenCases(rows,row.generation));
      const status=measurementClass(row,suites.get(row.generation));
      if (status==='unverified') continue;
      const key = JSON.stringify([status,...measurementIdentity(row)]);
      if (!sets.has(key)) sets.set(key,{key,status,mode:row.timing_mode||'',official:status==='official',
        rows:[],generation:row.generation,target:row.target,device:row.device,environment:row.environment_id,
        objective:row.objective,comparison:row.comparison_identity});
      sets.get(key).rows.push(row);
    }
    const rank={official:0,diagnostic:1,probe:2};
    return [...sets.values()].sort((a,b)=>rank[a.status]-rank[b.status]);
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
  function trend(data,oh,names,focus) {
    const choices=cohorts(data.rows||[],oh).map(s=>({...s,rows:s.rows.filter(included)}))
      .filter(s=>s.rows.length && (!ui.version || s.rows.some(r=>r.candidate_id===ui.version)));
    const set=choices.find(s=>s.key===ui.cohort) || choices[0];
    if (!set) return blank(tr('暂无同代、通过精度检查且有终态的候选评测。原始记录见评测记录。','No completed verified candidates in a known generation. See the raw matrix.'));
    ui.cohort=set.key;
    const {ids,lines}=aggregate(set,names,oh);
    const field=ui.metric, format=field==='ms'?us:ratio;
    const value=p=>p?.[field];
    const columns=ids.map((_,i)=>i).filter(i=>!ui.version || ids[i]===ui.version);
    const plotted=lines.map(s=>({...s,points:columns.map(i=>s.points[i])}));
    const valid=plotted.flatMap(s=>s.points.map(value)).filter(positive);
    const controls=select('cohort',tr('口径','Cohort'),choices.map(s=>[s.key,
      [s.official?tr('正式','Official'):s.status==='probe'?tr('部分评测 / 探测','Partial / probe'):tr('完整诊断','Full diagnostic'),
        s.mode||tr('计时未注明','Timing unspecified'),s.target,s.device,s.environment?.slice(0,6),s.objective,String(s.generation).slice(0,8),s.comparison?.slice(0,8)].filter(Boolean).join(' · ')]))+
      nav('metric',[['ratio',tr('配对比','Ratio')],['ms',tr('延迟','Latency')]]);
    const note=tr('每个 C 取各轮中位数，逐项最佳跨版本统计。仅展示通过校验的评测，折线按版本排序，不表示代码继承。','Medians per C, best results per shape across versions. Verified cases only. Lines show version order, not ancestry.');
    const trials=id=>set.rows.filter(r=>r.candidate_id===id);
    const chart=valid.length ? trendPlot(plotted,columns.map(i=>ids[i]),oh,focus,valid,trials) : blank(tr('没有可用的测量值，切换口径或指标查看。','No usable points. Change the cohort or metric.'));
    const active=ids.includes(focus)?focus:ids.at(-1);
    const frozen=data.rows.find(r=>r.generation===set.generation && r.evaluation_kind==='freeze' && r.ok===true && r.complete!==false && !r.exam_modified);
    const summary=lines.map(s=>{
      const p=s.points[ids.indexOf(active)];
      const best=s.points.filter(p=>positive(value(p))).sort((a,b)=>value(a)-value(b))[0];
      const cfg=best?.runs[0]?.row.case_settings?.[s.name] || frozen?.case_settings?.[s.name];
      const dims=Object.entries(cfg||{}).filter(([k,v])=>!['weight','group','max_ratio','max_ms'].includes(k)&&['number','string'].includes(typeof v)).map(([k,v])=>k+'='+v).join('  ');
      const diff=positive(value(p)) && best ? 100*(value(p)/value(best)-1) : null;
      const target=field==='ms'?cfg?.max_ms:cfg?.max_ratio;
      const sameExam=frozen && !comparisonConflict(frozen) && (frozen.timing_mode||'')===set.mode &&
        frozen.target===set.target && frozen.device===set.device && frozen.environment_id===set.environment &&
        frozen.case_keys?.[s.name]===best?.runs[0]?.key;
      const base=sameExam ? sample(frozen?.cases?.[s.name],true):null;
      return `<tr><td><button class="pa-key" data-pa="shape" value="${esc(s.name)}" title="${esc(dims)}"><i style="background:${color(s.i)}"></i>${esc(s.name)}</button></td>
        <td>${us(base)}</td><td>${format(value(p))}</td><td>${format(target)}</td>
        <td>${s.conflict?tr('用例定义冲突','Case mismatch'):best?link(best.id,oh,best.runs.map(r=>r.row))+'　'+format(value(best)):'—'}</td>
        <td class="${diff>0?'pa-warm':'pa-cool'}">${diff==null?'—':diff>0?'+'+diff.toFixed(2)+'%':'◆'}</td></tr>`;
    });
    return frame(tr('版本演进','Version history'),controls,chart+`<footer>${note}</footer>`)+
      frame(tr('逐项最佳','Best by shape'),link(active,oh,trials(active)),table(['Shape',tr('冻结延迟','Frozen latency'),label(active,oh),tr('目标上限','Target cap'),tr('最佳记录','Best observed'),tr('高于最佳','Above best')],summary));
  }
  function trendPlot(lines,ids,oh,focus,values,trials) {
    const field=ui.metric, paired=field==='ratio';
    const left=91;
    const x=i=>left+(right-left)*(i+.5)/ids.length;
    const unit=paired?1:1000;
    const min=Math.min(...values,paired?1:Infinity)*unit, max=Math.max(...values,paired?1:0)*unit;
    const pad=(max-min)*.1 || max*.1, low=Math.max(0,min-pad),high=max+pad;
    const y=n=>286-(n*unit-low)/(high-low)*246;
    // Offset only within a categorical version column. Preserve exact vertical values.
    const offsets=ids.map((_,column)=>{
      const visible=lines.filter(s=>positive(s.points[column]?.[field]))
        .map(s=>({i:s.i,y:y(s.points[column][field])})).sort((a,b)=>a.y-b.y);
      const shift=new Map();
      for(let start=0;start<visible.length;){
        let end=start+1;
        while(end<visible.length && visible[end].y-visible[end-1].y<11) end++;
        for(let k=start;k<end;k++) shift.set(visible[k].i,(k-(start+end-1)/2)*11);
        start=end;
      }
      return shift;
    });
    const gap=Math.max(57,...offsets.map(m=>Math.max(0,...m.values())*2+20));
    const width=Math.max(1050,ids.length*gap+123),right=width-32;
    let svg=axes(left,right,paired?tr('候选 / 配对基线','Candidate / paired baseline'):'μs',tr('越低越好','Lower is better'));
    for(let i=0;i<=4;i++){
      const n=low+(high-low)*i/4;
      if(paired && Math.abs(n-1)<(high-low)*.065) continue;
      svg+=guide(left,right,y(n/unit),String(+n.toPrecision(4))+(paired?'×':''));
    }
    if(paired) svg+=`<path class="pa-ref" d="M${left} ${y(1)} H${right}"/><text x="${left-10}" y="${y(1)+4}" text-anchor="end">1×</text>`;
    ids.forEach((id,i)=>{
      const short=label(id,oh).split(' · ')[0];
      if (id===focus) svg+=`<rect x="${x(i)-gap*.46}" y="35" width="${gap*.92}" height="283" rx="5" fill="var(--accent)" opacity=".11"/>`;
      svg+=`<text class="pa-point" data-jump-attempt="${esc(id)}" data-measurement-key="${esc(keyOf(trials(id)))}" x="${x(i)}" y="309" text-anchor="middle"><title>${esc(label(id,oh))}</title>${esc(short.slice(0,7))}</text>`;
    });
    for(const s of lines) {
      let path='',dots='',move=true,prev;
      s.points.forEach((p,i)=>{
        if(!positive(p?.[field])) {move=true;return;}
        const px=x(i)+offsets[i].get(s.i),py=y(p[field]);
        const version=oh.candidates[p.id]?.version_number;
        if (version>prev+1) move=true;
        prev=version;
        path+=(move?'M':'L')+px+' '+py+' ';move=false;
        const tip=[label(p.id,oh),s.name,us(p.ms),ratio(p.ratio),...p.runs.map(r=>r.row.run+' · '+r.row.evaluation_id)].join('\n');
        const caption=p.runs.length>1?tr('跨轮中位数','Median across trials')+' · '+tip:tip;
        dots+=dot(px,py,color(s.i),caption,p.id,p.id===focus,keyOf(p.runs.map(r=>r.row)));
      });
      svg+=`<g data-series="${s.i}"><path d="${path}" pointer-events="none" fill="none" stroke="${color(s.i)}" stroke-width="1.7" stroke-linejoin="round"/>${dots}</g>`;
    }
    const legend=lines.map(s=>`<button class="pa-key" data-series="${s.i}" data-pa="shape" value="${esc(s.name)}"><i style="background:${color(s.i)}"></i>${esc(s.name)}</button>`).join('');
    return `<div class="pa-legend">${legend}</div>`+plot(svg,width);
  }
  function axes(l,r,title,hint) {
    return `<text x="${l}" y="20">${esc(title)}</text><text x="${r}" y="20" text-anchor="end">${esc(hint)}</text>`;
  }
  function guide(l,r,y,text) {
    return `<path class="pa-grid" d="M${l} ${y}H${r}"/><text x="${l-10}" y="${y+4}" text-anchor="end">${esc(text)}</text>`;
  }
  function plot(svg,width=1050) {
    return `<div class="pa-scroll"><svg class="pa-plot" viewBox="0 0 ${width} 332" style="min-width:${Math.round(width*.82)}px">${svg}</svg></div>`;
  }
  function dot(x,y,fill,tip,id,active,key) {
    const action=id?`class="pa-point" data-jump-attempt="${esc(id)}" data-measurement-key="${esc(key)}" role="button"`:'';
    const attrs=`tabindex="0" aria-label="${esc(tip)}" data-pa-tip="${esc(tip)}"`;
    return `<circle ${action} ${attrs} cx="${x}" cy="${y}" r="${active?6:4.3}" fill="${fill}" stroke="var(--surface)" stroke-width="1.4"/>`;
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
  function utilization(points,oh) {
    // Achieved throughput divided by the selected model's own ceilings, not PMU utilization.
    const percent=(n,d)=>positive(n)&&positive(d)?100*n/d:null;
    const values=points.map(p=>({
      point:p,compute:percent(p.y,p.peak),memory:percent(p.gbps,p.bw)
    }));
    const raw=values.flatMap(v=>[v.compute,v.memory]).filter(positive);
    if(!raw.length) return '';
    const scale=Math.max(...raw);
    const bar=(v,cls)=>`<div class="pa-util ${cls}"><span style="width:${positive(v)?v/scale*100:0}%"></span><b>${positive(v)?number(v)+'%':'—'}</b></div>`;
    const list=values.map(({point:p,compute,memory})=>`<div class="pa-usage">
        <div>${esc(p.name||p.run||'—')}<small>${p.row?.candidate_id?link(p.row.candidate_id,oh,p.samples.map(s=>s.item.row)):esc(p.run)}</small></div>
        <div>${bar(memory,'memory')}${bar(compute,'compute')}</div>
      </div>`).join('');
    return `<div class="pa-usage-key"><strong>${tr('吞吐率占模型上限','Throughput relative to ceilings')}</strong>
      <span><i style="background:var(--pa-0)"></i>BWU</span><span><i style="background:var(--pa-1)"></i>MFU</span>
      <span>${tr('横轴','Scale')}　0 – ${number(scale)}%</span></div>${list}`;
  }
  function hardware(items,oh,focus) {
    if (ui.view==='roof') return rooflineView.render(items,oh,focus);
    const {sets,errors}=rooflineData.models(items,oh);
    if(!sets.length) return blank(tr('当前筛选下没有 Roofline 记录。','No recorded Roofline for these filters.'))+errors.map(blank).join('');
    return sets.map(({title,basis,model,peak,bw,scope,layout,points})=>{
      const meta=badge(rooflineView.basis({basis,model}))+
        `<span>${number(peak)} GFLOP/s　${number(bw)} GB/s</span>`;
      const terms=[...new Set(points.flatMap(p=>p.costs.map(c=>c.name)))];
      const rows=points.map((p,i)=>{
        const {row,run,name}=p.item,id=row?.candidate_id;
        const who=`<td><i style="background:${color(i)}"></i>${esc(name||'—')}<small>${esc(p.samples.map(s=>s.item.run).join(', '))}</small></td>
          <td>${id?link(id,oh,p.samples.map(s=>s.item.row)):esc(p.series.label)}<small>${esc(p.status)}</small></td>`;
        const eff=`<td class="${p.eff>100?'pa-warm':''}">${p.eff?number(p.eff)+'%':'—'}</td>`;
        const bar=n=>positive(n)?`<td class="pa-bar"><span style="width:${100*n/Math.max(...p.costs.map(c=>c.time_us))}%"></span><b>${number(n)}</b></td>`:'<td>—</td>';
        const values=terms.map(t=>bar(p.costs.find(c=>c.name===t)?.time_us)).join('')+
          `<td>${esc(p.limit||'—')}</td><td>${number(p.floor)}</td><td>${number(p.duration)}</td>`;
        const facts=p.samples.map(s=>measurementFields({[tr('评测 ID','Evaluation ID')]:s.item.row?.evaluation_id,
          [tr('模型与来源','Model & sources')]:s.p})).join('');
        return `<tr class="${focus&&id===focus?'pa-current':''}">${who}${values}${eff}
          <td><details><summary>${tr('输入与来源','Provenance')}</summary>${facts}</details></td></tr>`;
      });
      const units=[...terms.map(t=>t+' μs'),tr('模型限制','Model limit'),tr('模型下界 μs','Floor μs')];
      const foot=tr('条形按行对比各项预算。达成率 = 最大预算 / 输入耗时。吞吐占比按模型推算，不能单独判定设备瓶颈。','Bars compare resource budgets within each row. Attainment = maximum budget / supplied time. Throughput fractions alone do not establish a hardware bottleneck.');
      return frame(esc([title,layout,scope].filter(Boolean).join(' · ')||'Roofline')+meta,`<span>${points.length} ${tr('个分析点','points')}</span>`,utilization(points.map(p=>({...p,...p.item})),oh)+
        table(['Shape',tr('版本','Version'),...units,tr('输入 μs','Input μs'),tr('达成率','Attainment'),tr('依据','Evidence')],rows)+`<footer>${foot}</footer>`);
    }).join('');
  }

  // A run can contain many evaluations. Select exact trials, never a
  // substring of a run name. Confirmation mode also covers future arrivals.
  function included(row) {
    return !ui.trials || (ui.trials==='confirmation' ? row.experiment_role==='confirmation' :
      ui.trials.has(measurementKey(row)));
  }
  function trialPicker(rows,oh) {
    if (!rows.length) return '';
    const count=rows.filter(included).length;
    const title=!ui.trials ? tr('全部轮次','All trials') : ui.trials==='confirmation' ?
      tr('仅确认轮','Confirmations') : tr('轮次','Trials')+' '+count+'/'+rows.length;
    const confirmed=rows.some(r=>r.experiment_role==='confirmation');
    const entries=rows.map(row=>{
      const id=row.evaluation_id || '', version=oh.candidates?.[row.candidate_id]?.version_number;
      const caption=label(row.candidate_id,oh);
      return `<label title="${esc(caption)} · ${esc(id)}"><input type="checkbox" data-trial value="${esc(measurementKey(row))}" ${included(row)?'checked':''}>
        <span>${Number.isInteger(version)?'C'+version:esc(caption)}</span><b>${esc(row.run || '—')}</b>
        <span>${esc(trialRole(row))}</span><code>${esc(id.slice(0,8))}</code></label>`;
    });
    return `<details class="pa-trials"><summary>${esc(title)}</summary><div>
      <div><button data-trials="all">${tr('全部','All')}</button>
      ${confirmed?`<button data-trials="confirmation">${tr('仅确认轮','Confirmations only')}</button>`:''}
      <button data-trials="none">${tr('清空','Clear')}</button><span>${count} / ${rows.length}</span></div>
      <section>${entries.join('')}</section></div></details>`;
  }

  function render(data,oh) {
    const all=data.rows || [], items=observations(data);
    const onlyRoof=!all.length && items.length && !oh.comparison_groups?.length;
    if(onlyRoof && (ui.view==='matrix'||ui.view==='trend')) ui.view='roof';
    const versions=order(new Set(all.map(r=>r.candidate_id).filter(Boolean)),oh);
    const groups=new Set(), names=new Set();
    for (const row of all) for(const name of namesOf(row)) {
      const g=groupOf(row,name);
      if(g) groups.add(g);
    }
    if(!groups.has(ui.group)) ui.group='';
    for (const row of all) for(const name of namesOf(row)) {
      if(!ui.group || groupOf(row,name)===ui.group) names.add(name);
    }
    if (!ui.group) for(const item of items) if(item.name) names.add(item.name);
    if(!names.has(ui.shape)) ui.shape='';
    if(!versions.includes(ui.version)) ui.version='';
    const sorted=[...names].sort(sortNames);
    const visible=ui.shape?[ui.shape]:sorted;
    const focus=ui.version || (state.selection?.kind==='attempt'?state.selection.id:null);
    const inScope=row=>!ui.version || row.candidate_id===ui.version;
    const matches=(row,name)=>(!ui.shape || name===ui.shape) && (!ui.group || (row && groupOf(row,name)===ui.group));
    // Roofline needs its reference and the selected C at the same time.
    const scoped=i=>matches(i.row,i.name) && (ui.view==='roof' || !ui.version || (i.row && inScope(i.row)));
    const selected=items.filter(i=>scoped(i) && (!ui.trials || (i.row && included(i.row))));
    const rows=all.filter(row=>inScope(row) && (!(ui.shape||ui.group) || namesOf(row).some(name=>matches(row,name))));
    const tabs=[['matrix',tr('评测记录','Evaluations')],['trend',tr('版本演进','History')],['roof','Roofline'],['resources',tr('资源分解','Resources')]];
    const choices=ui.view==='matrix'?[]:ui.view==='trend'?cohorts(all,oh).flatMap(s=>s.rows):
      [...new Set(items.filter(i=>scoped(i) && i.row).map(i=>i.row))];
    const filters=(groups.size?select('group',tr('分组','Group'),[['',tr('全部','All')],...[...groups].map(g=>[g,g])]):'')+
      (names.size?select('shape','Shape',[['',tr('全部','All')+' ('+names.size+')'],...sorted.map(s=>[s,s])]):'')+
      (versions.length && ui.view!=='roof'?select('version',tr('版本','Version'),[['',tr('全部','All')],...versions.map(id=>[id,label(id,oh)])]):'')+
      (ui.view==='matrix'?'':trialPicker(choices,oh));
    const warnings=data.warnings || [];
    const gaps=warnings.length ? `<details class="mx-banner"><summary>${tr('证据缺口','Evidence gaps')} · ${warnings.length} · ${esc(warnings[0])}</summary>${warnings.slice(1).map(w=>`<p>${esc(w)}</p>`).join('')}</details>` : '';
    const bar=`<div class="pa-tools">${nav('view',onlyRoof?tabs.slice(2):tabs)}<div class="pa-filters">${filters}<button data-pa="clear">${tr('重置','Reset')}</button></div></div>`+gaps;
    if (ui.view==='trend') return bar+trend(data,oh,visible,focus);
    if (ui.view!=='matrix') {
      const hidden=items.filter(i=>!i.row && !scoped(i)).length;
      const note=hidden && (ui.version || ui.group) ? `<div class="mx-banner">${tr('筛选已排除未绑定评测的独立分析','Standalone analyses excluded by filters')} · ${hidden}</div>` : '';
      return bar+note+hardware(selected,oh,focus);
    }
    const matrix=renderTilelangMeasurements({...data,rows,allRows:all,focusId:focus,rooflines:[],warnings:[],
      visibleCases:ui.shape||ui.group?new Set(visible):null,highlight:ui.version?null:data.highlight},oh);
    return bar+(matrix||blank(tr('没有匹配的评测。独立分析请查看 Roofline。','No matching evaluations. See Roofline for standalone analyses.')));
  }
  function bind(el) {
    rooflineView.bind(el);
    const hideTip=()=>el.querySelector('.pa-tip')?.remove();
    function showTip(event) {
      const dot=event.target.closest('[data-pa-tip]');
      if(!dot) return;
      hideTip();
      const rect=dot.getBoundingClientRect();
      const tip=document.createElement('div');
      tip.className='pa-tip';
      tip.textContent=dot.dataset.paTip;
      el.append(tip);
      tip.style.left=Math.max(8,Math.min(innerWidth-tip.offsetWidth-10,rect.left+16))+'px';
      tip.style.top=(rect.top>tip.offsetHeight+12?rect.top-tip.offsetHeight-6:rect.bottom+6)+'px';
    }
    el.addEventListener('pointerover',showTip);
    el.addEventListener('focusin',showTip);
    for(const type of ['pointerout','focusout','scroll']) el.addEventListener(type,hideTip,true);
    function changeTrials(control) {
      const panel=control.closest('.pa-trials'), list=panel.querySelector('section');
      const inputs=[...list.querySelectorAll('[data-trial]')];
      const mode=control.dataset.trials;
      ui.trials=mode==='all'?null:mode==='confirmation'?mode:new Set(
        mode==='none'?[]:inputs.filter(i=>i.checked).map(i=>i.value));
      const top=list.scrollTop, index=inputs.indexOf(control);
      rooflineView.reset();
      renderMatrix();
      const next=el.querySelector('.pa-trials');
      if(!next) return;
      next.open=index>=0 || mode==='none';
      next.querySelector('section').scrollTop=top;
      (next.querySelectorAll('[data-trial]')[index] || next.querySelector('summary')).focus({preventScroll:true});
    }
    el.ownerDocument?.addEventListener('pointerdown',event=>{
      const menu=el.querySelector('.pa-trials[open]');
      if(menu && !menu.contains(event.target)) menu.open=false;
    });
    function update(control) {
      const key=control.dataset.pa;
      if (key==='clear') { Object.assign(ui,defaults,{view:ui.view}); rooflineView.reset(); }
      else ui[key]=control.value;
      if (key==='group') ui.shape='';
      if (key==='version') rooflineView.follow(ui.version);
      renderMatrix();
      el.scrollTop=0;
      const target=el.querySelector(`[data-pa="${key}"][aria-pressed="true"],select[data-pa="${key}"]`);
      target?.focus({preventScroll:true});
    }
    el.addEventListener('click',event=>{
      if(event.target.dataset?.trials) return changeTrials(event.target);
      const button=event.target.closest('button[data-pa]');
      if(button) update(button);
    });
    el.addEventListener('change',event=>{
      if(event.target.dataset?.trial!==undefined) return changeTrials(event.target);
      if(event.target.matches('select[data-pa]')) update(event.target);
    });
    el.addEventListener('keydown',event=>{
      if(event.key==='Escape' && event.target.closest('.pa-trials[open]')) {
        const menu=event.target.closest('.pa-trials');
        menu.open=false;
        menu.querySelector('summary').focus();
        event.stopPropagation();
      }
      if(event.target.matches('svg [data-jump-attempt]') && ['Enter',' '].includes(event.key)){
        event.preventDefault();
        event.target.dispatchEvent(new MouseEvent('click',{bubbles:true}));
      }
    });
    for(const type of ['pointerover','pointerout']) el.addEventListener(type,event=>{
      const item=event.target.closest('[data-series]');
      if (!item || item.contains(event.relatedTarget)) return;
      for(const series of el.querySelectorAll('[data-series]')) {
        series.classList.toggle('pa-dim',type==='pointerover' && item.dataset.series!==series.dataset.series);
      }
    });
  }
  function follow(id,key) {
    if(ui.version && ui.version!==id) ui.version='';
    if(key) ui.trials=null;
    rooflineView.follow(id,typeof comparisonBase==='function'?comparisonBase(id)?.id:null,key);
  }
  function open(view,scope,trial) {
    if (!['matrix','trend','roof','resources'].includes(view)) return;
    reset();
    ui.view=view;
    if(view==='roof' && scope==='kernel') rooflineView.showKernel();
    switchView('matrix',trial);
  }
  return {render,bind,reset,follow,open,showGroups:()=>ui.view==='matrix',observations,resources,aggregate,cohorts,hasModel};

})();
