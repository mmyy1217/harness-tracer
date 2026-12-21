const rooflineView = (function(){
  const tr=viewerText, {pos,text,compare,avg}=rooflineData;
  const defaults=()=>({key:'',base:'',active:'',modes:[],batches:[],extras:[],hide:[],view:'physical',table:'compare',
    sort:'',desc:false,relative:false,labels:true,lines:true,gaps:true,fit:false,zoom:null,pin:null,showAll:false});
  let ui=defaults(), ctx=null;
  let preferKernel=false, request=null, trial=null;
  const reset=()=>{ui=defaults();ctx=null;preferKernel=false;request=null;trial=null;};
  const fmt=(v,d=2)=>Number.isFinite(v)?(Math.abs(v)>0 && Math.abs(v)<10**-d?String(+v.toPrecision(3)):v.toFixed(d)):'—';
  const pct=(v,d)=>Number.isFinite(v)?fmt(v,d??(v>0&&v<1?2:1))+'%':'—';
  const delta=v=>Number.isFinite(v)?(v>0?'+':'')+fmt(v):'—';
  const compact=v=>Number.isFinite(v)?String(+v.toPrecision(6)):'—';
  const bandwidth=v=>pos(v)?(v>=1000?compact(v/1000)+' TB/s':compact(v)+' GB/s'):'—';
  const rate=v=>pos(v)?(v>=1000?compact(v/1000)+' TFLOP/s':compact(v)+' GFLOP/s'):'—';
  const seconds=v=>pos(v)?fmt(v)+' μs':'—';
  const mood=v=>Number.isFinite(v)?(v>0?'rf-slower':v<0?'rf-faster':''):'';
  const distinct=arr=>[...new Set(arr)];
  const describe=p=>[p.shape.short,p.series.label,seconds(p.duration),pct(p.eff)].join('  ·  ');
  const button=(key,val,label,on,extra='')=>`<button type="button" data-rf="${key}" value="${esc(val)}"${on==null?'':` aria-pressed="${!!on}"`} ${extra}>${label}</button>`;
  const choose=(key,title,opts,value)=>`<label class="rf-choose">${esc(title)}<select data-rf="${key}">${opts.map(([v,l])=>`<option value="${esc(v)}"${v===value?' selected':''}>${esc(l)}</option>`).join('')}</select></label>`;
  const stateLabels=()=>({standalone:tr('独立分析','Standalone'),diagnostic:tr('诊断','Diagnostic'),probe:tr('探测','Probe'),official:tr('正式评测','Eligible'),unverified:tr('未验证','Unverified')});
  const basis=s=>s.basis==='calibrated'?tr('实测校准','Calibrated'):s.model.budget?tr('项目预算','Project model'):
    s.model.declared?tr('外部模型','Declared model'):s.model.nominal?tr('标称模型','Nominal model'):tr('目录模型','Catalog model');
  const tag=s=>[s.layout,s.kernel?(s.points.some(p=>p.p.pmu)?'Kernel + PMU':'Kernel'):s.scope,
    stateLabels()[s.status],basis(s),s.control && s.versions[0]?.label,s.trial].filter(Boolean).join(' · ');
  const kindName=k=>({base:tr('参照','Base'),active:tr('当前','Current'),target:tr('目标','Target'),best:tr('逐项最佳','Per-case best')})[k]||'';
  function configure(sets,oh,focus) {
    const set=sets.find(s=>s.key===ui.key) || sets.find(s=>focus && s.series.has('c:'+focus)) ||
      sets.find(s=>!s.kernel && s.status==='official') || sets.find(s=>!s.kernel && s.status==='diagnostic') || sets[0];
    if(ui.key!==set.key) {
      ui={...defaults(),view:ui.view,table:ui.table,key:set.key};
    }
    const {cases}=set;
    cases.forEach((s,i)=>s.i=i);
    const candidates=set.versions.filter(v=>!['best','target','observation'].includes(v.role));
    const complete=candidates.filter(v=>cases.every(s=>pos(s.points.get(v.sid)?.duration)));
    const ordinary=v=>!v.id || !controlRole(v.id,oh);
    const active=candidates.find(v=>v.sid===ui.active) || candidates.find(v=>v.id && v.id===focus) ||
      candidates.find(v=>v.role==='current') || complete.filter(ordinary).at(-1) || candidates.filter(ordinary).at(-1)
      || complete.at(-1) || candidates.at(-1);
    const paired=set.pairs?.get(active?.sid);
    const references=paired?[paired,...candidates]:candidates;
    const base=references.find(v=>v.sid===ui.base && v!==active) || paired ||
      candidates.find(v=>v.role==='baseline' && v!==active) || complete.find(v=>v!==active) || candidates.find(v=>v!==active) || active;
    ui.base=base?.sid;ui.active=active?.sid;
    const extras=candidates.filter(v=>v!==active && v!==base);
    const on=v=>v===base || v===active || v.role==='observation' ||
      (extras.includes(v)?ui.extras.includes(v.sid):!ui.hide.includes(v.sid));
    const versions=set.versions.filter(on);
    if(base?.role==='paired') versions.unshift(base);
    if(set.versions.length<2 && !paired && ui.view==='history') ui.view='physical';
    const available=cases.filter(s=>versions.some(v=>s.points.has(v.sid)));
    const modes=set.points.every(p=>p.shape.mode===p.item.row?.case_settings?.[p.item.name]?.group)?[]:distinct(available.map(s=>s.mode));
    const batches=distinct(available.map(s=>s.batch));
    for(const [key,options] of [['modes',modes],['batches',batches]]) ui[key]=ui[key].filter(v=>options.includes(v));
    const fits=(key,val)=>!ui[key].length || ui[key].includes(val);
    const shapes=available.filter(s=>fits('modes',s.mode)&&fits('batches',s.batch));
    const names=new Map();
    for(const s of shapes) {
      s.short=s.caption;
      if(!names.has(s.caption)) names.set(s.caption,[]);
      names.get(s.caption).push(s);
    }
    for(const same of names.values()) if(same.length>1) same.forEach((s,i)=>{
      const p=s.points.get(active?.sid) || s.points.values().next().value;
      s.short+=' · '+(p.series.role==='observation' && p.item.run || '#'+(i+1));
    });
    const visible=shapes.flatMap(s=>versions.map(v=>s.points.get(v.sid)).filter(Boolean));
    const canPlot=visible.some(p=>pos(p.x)&&pos(p.y));
    if(!canPlot && ui.view==='physical' && visible.some(p=>pos(p.duration))) ui.view='latency';
    const style=v=>{
      const kind=['target','best'].includes(v.role)?v.role:v===active?'active':v===base?'base':v.role==='observation'?'point':'extra';
      const color=kind==='extra'?`var(--pa-${(extras.indexOf(v)+3)%8})`:`var(--rf-${kind})`;
      return {color,kind};
    };
    const groups=distinct(cases.map(s=>s.mode || s.short));
    const modeColor=key=>`var(--pa-${groups.indexOf(key)%8})`;
    const summary=base && active && base!==active?rooflineData.summary(shapes,base.sid,active.sid):null;
    const keyOf=p=>JSON.stringify([p.shape.key,p.series.sid]);
    const pinned=ui.pin&&visible.find(p=>keyOf(p)===ui.pin);
    if(!pinned) ui.pin=null;
    const selected=pinned || visible.filter(p=>p.series===active && pos(p.duration))
      .sort((a,b)=>(b.duration-(b.floor||0))-(a.duration-(a.floor||0)))[0] || visible[0];
    const pointIndex=new Map(visible.map(p=>[p.index,p]));
    return {sets,set,oh,shapes,modes,batches,base,active,candidates,references,extras,versions,visible,canPlot,pointIndex,style,modeColor,selected,
      summary,fmt,pct,describe,bandwidth,keyOf,ui,width:940,height:482};
  }
  const glyph=v=>`<svg width="16" height="16" viewBox="-8 -8 16 16" aria-hidden="true">${rooflinePlot.marker(ctx.style(v).kind,ctx.style(v).color,4.7)}</svg>`;

  // Comparable case medians are distinct from medians of paired timing ratios.
  function timingEvidence(p) {
    const {base,active}=ctx, shape=p.shape;
    const b=shape.points.get(base?.sid),c=shape.points.get(active?.sid);
    const pair=rooflineData.pairedRatio(c,b);
    const ratio=b && c && b!==c && pos(b.duration)&&pos(c.duration)?c.duration/b.duration:null;
    const records=ctx.versions.map(v=>shape.points.get(v.sid)).filter(q=>q?.timings.length);
    const values=records.flatMap(q=>q.timings);
    if(!values.length) return '';
    const min=Math.min(...values),max=Math.max(...values);
    const X=n=>max>min?4+92*(n-min)/(max-min):50;
    const data=records.map(q=>{
      const sorted=[...q.timings].sort((a,b)=>a-b);
      const low=sorted[0],high=sorted.at(-1);
      const strip=q.timings.map((n,i)=>`<i title="${i+1} · ${compact(n)} μs" style="left:${X(n)}%"></i>`).join('');
      return `<div class="rf-dist" style="color:${ctx.style(q.series).color}"><span>${esc(q.series.label)}</span>
        <div><em style="left:${X(low)}%;width:${X(high)-X(low)}%"></em>${strip}<b style="left:${X(q.duration)}%"></b></div>
        <span>${fmt(low)}　/　${fmt(q.duration)}　/　${fmt(high)}</span><small>n = ${sorted.length}</small></div>`;
    }).join('');
    const info=ratio?tr('延迟比','Time ratio')+`　${compact(c.duration)} / ${compact(b.duration)} = ${fmt(ratio,4)}×`:'';
    const details=pair?tr('原始配对比','Recorded paired ratio')+`　${fmt(pair,4)}×`:'';
    return `<div class="rf-samples"><div><b>${tr('采样分布','Timing samples')}</b>
      <span>${tr('最小 / 中位 / 最大 · μs','Min / Median / Max · μs')}</span></div>${data}
      <small>${esc([info,details].filter(Boolean).join('　　 '))}</small></div>`;
  }
  function readout(p) {
    const pmu=counters(p);
    const b=p.shape.points.get(ctx.base?.sid);
    const head=p.shape.short+'　/　'+p.series.label;
    const subtitle=[seconds(p.duration),rate(p.y),pct(p.eff)+' RF'].join('　');
    const deltaUs=b && b!==p && pos(b.duration)&&pos(p.duration)?'Δ '+delta(p.duration-b.duration)+' μs':'';
    const stats=pmu.map(m=>`<div><span>${esc(m.label)}</span><b>${pct(m.value_pct)}</b></div>`).join('');
    const ref=p.series.role==='target'?tr('目标值，未实测','Target, unmeasured'):
      p.samples.length>1?tr(`${p.samples.length} 轮取中位数`, `Median of ${p.samples.length} trials`):text(p.p.series?.source) || p.item.run;
    return `<strong>${esc(head)}</strong><div>${esc(subtitle)}</div>
      <div><span>${esc(p.limit)}　${seconds(p.floor)}</span><b class="${mood(b&&p.duration-b.duration)}">${deltaUs}</b></div>
      ${stats?`<section>${stats}</section>`:''}<small>${esc(ref)}</small>`;
  }
  function globalKpis() {
    const {set,sets,active,base,versions}=ctx;
    if(ui.modes.length || ui.batches.length) return '';
    if(!active || !base || base===active || !set.layout || sets.length<2 || sets.length>4 || !text(set.model.comparison_id)) return '';
    if(!sets.every(g=>g.layout && g.model.comparison_id===set.model.comparison_id && g.scope===set.scope &&
        g.title===set.title && g.status===set.status && g.basis===set.basis && g.series.has(active.sid) && g.series.has(base.sid))) return '';
    const best=versions.find(v=>v.role==='best');
    const summaries=sets.map(g=>rooflineData.summary(g.cases,base.sid,active.sid));
    const total=summaries.reduce((n,s)=>n+s.count,0),wins=summaries.reduce((n,s)=>n+s.wins,0);
    const items=sets.map((g,i)=>{
      const s=summaries[i];
      const reach=best?avg(g.cases.map(shape=>shape.points.get(best.sid)?.eff)):null;
      const vals=[s.baseline,s.current,reach].filter(Number.isFinite).map(v=>pct(v));
      return button('set',i,`<small>${esc(g.layout)}　${tr('平均达成率','Mean attainment')}</small><strong>${vals.join(' → ')}</strong>
        <small>${esc([base.label,active.label,best?.label].filter(Boolean).join(' → '))}</small>`,g===set);
    });
    return `<div class="rf-overview">${items.join('')}</div><div class="rf-kpi"><small>${tr('延迟下降','Faster')}</small><strong>${wins} / ${total}</strong>
      <small>${sets.map((g,i)=>esc(g.layout)+' '+summaries[i].wins+'/'+summaries[i].count).join('　')}</small></div>`;
  }

  function contextBar() {
    const {set,sets,summary:s,active,base,shapes,visible,versions}=ctx;
    const peak=rate(set.peak),bw=bandwidth(set.bw);
    const avgOf=v=>avg(shapes.map(shape=>shape.points.get(v?.sid)?.eff));
    const best=versions.find(v=>v.role==='best');
    const entry=(label,main,aside='')=>`<div class="rf-kpi"><small>${esc(label)}</small><strong>${main}</strong><small>${esc(aside)}</small></div>`;
    const cur=s?.count?s.current:avgOf(active || versions[0]);
    const before=s?.count && Number.isFinite(s.baseline)?`<span class="rf-base">${pct(s.baseline)}</span> <i>→</i> `:'';
    const tail=best?` <i>→</i> <span class="rf-best">${pct(avgOf(best))}</span>`:'';
    const compareTitle=s?.count?[base.label,active.label,best?.label].filter(Boolean).join(' → '):active?.label || stateLabels()[set.status];
    const paired=s?.pairedGM?entry(tr('配对比','Paired ratio'),`<span class="${mood(s.pairedGM-1)}">${fmt(s.pairedGM,4)}×</span>`,
      tr(`${s.pairedCount} 例 · 逐例中位数的几何平均`,`${s.pairedCount} cases · geomean of medians`)):'';
    const pair=s?.count?entry(tr('延迟下降','Faster'),`${s.wins}<i> / </i>${s.count}`,tr('个可比用例','comparable cases'))+
      entry(tr('中位耗时之比','Ratio of medians'),`<span class="${mood(s.gm-1)}">${fmt(s.gm,4)}×</span>`,tr(`${s.count} 例 · 几何平均`,`${s.count} cases · geomean`))+paired:'';
    const exact=pos(set.peak)&&pos(set.bw)?tr('拐点 ','Ridge ')+compact(set.peak/set.bw)+' FLOP/B':'';
    const overall=globalKpis();
    const notes=[peak,bw,pos(set.model.bidirectional_gbps)?tr('双向 ','Bidirectional ')+bandwidth(set.model.bidirectional_gbps):null,exact].filter(Boolean);
    const headers=sets.map((v,i)=>{
      const common=sets.every(g=>g.title===sets[0].title);
      return [String(i),[common?null:v.title,tag(v),sets.some(o=>o!==v&&tag(o)===tag(v))?'#'+(i+1):null].filter(Boolean).join(' · ')];
    });
    const simple=sets.length>1 && sets.length<=4 && sets.every(g=>g.layout) && distinct(sets.map(g=>g.layout)).length===sets.length;
    const timing=sets.length===2 && sets.some(s=>s.kernel) && sets.some(s=>!s.kernel) && sets.every(s=>s.title===set.title && s.status===set.status);
    const picker=sets.length===1?'':simple || timing?`<div class="rf-switch">${sets.map((s,i)=>button('set',i,esc(simple?s.layout:s.kernel?tag(s).split(' · ')[0]:s.scope||tr('主计时','Main timing')),s===set)).join('')}</div>`:choose('set',tr('口径','Scope'),headers,String(sets.indexOf(set)));
    const detail=sets.length===1?tag(set):timing?stateLabels()[set.status]+' · '+basis(set):basis(set);
    const totals=active?entry(tr('平均达成率','Mean attainment'),before+`<span class="rf-active">${pct(cur)}</span>`+tail,compareTitle)+pair:'';
    const count=active?entry('Shape',shapes.length,tr(visible.length+' 个点',visible.length+' points')):
      entry(stateLabels()[set.status],visible.length,tr('各点独立展示','Individual points'));
    return `<div class="rf-context"><div class="rf-device"><div><strong>${esc(set.title || 'Roofline')}</strong>${picker}</div>
      <span>${esc(detail)}　·　${esc(notes.join('　/　'))}</span></div>
      <div class="rf-kpis">${overall || totals}${count}</div></div>`;
  }
  function trialSummary() {
    const {shapes,active}=ctx;
    if(!active) return '';
    const rows=new Map();
    let spread=null;
    for(const shape of shapes) {
      const samples=shape.points.get(active.sid)?.samples || [];
      for(const s of samples) if(s.item.row) rows.set(measurementKey(s.item.row),s.item.row);
      // Compare measured baseline medians across repeats of the SAME shape
      // and reference. No cross-shape extrema or unobserved clock causes.
      if(samples.length<2 || !samples.every(s=>pos(s.pairedUs) && s.referenceId &&
          s.referenceId===samples[0].referenceId)) continue;
      const values=samples.map(s=>s.pairedUs),lo=Math.min(...values),hi=Math.max(...values);
      if(!spread || hi/lo>spread.ratio) spread={name:shape.short,lo,hi,ratio:hi/lo};
    }
    if(!rows.size) return '';
    const titles=[...rows.values()].map(row=>[row.run,trialRole(row)].filter(Boolean).join(' · '));
    const runs=[...rows.values()].map((row,index)=>{
      const name=titles[index]+(titles.indexOf(titles[index])!==titles.lastIndexOf(titles[index])?' #'+row.evaluation_id?.slice(0,8):'');
      return `<span title="${esc(row.evaluation_id)}">${esc(name)}</span>`;
    });
    const range=spread?`<span>${tr('同一 Shape 基线最大波动','Largest within-shape baseline spread')}　
      ${esc(spread.name)}　<b>${fmt(spread.lo)} – ${seconds(spread.hi)}</b>　${fmt(spread.ratio)}×</span>`:'';
    return `<div class="rf-trials"><div>${tr('当前轮次','Current trials')}　${runs.join('　')}</div>${range}</div>`;
  }
  function controls() {
    const {modes,batches,base,active,candidates,references,versions,extras,set}=ctx;
    const tab=(id,label)=>button('view',id,label,ui.view===id);
    const chips=(key,name,vals)=>vals.length<2?'':`<div class="rf-chips"><span>${name}</span>${vals.map(v=>button(key,v,esc(v||'—'),!ui[key].length||ui[key].includes(v))).join('')}</div>`;
    const labels=['labels',tr('标注','Labels')];
    const options=ui.view==='physical'?[...(candidates.length && ctx.shapes.length>1?[['lines',tr('连线','Lines')]]:[]),
      ...(ctx.visible.some(p=>pos(p.floor))?[['gaps',tr('下界差','To floor')]]:[]),labels]:
      ui.view==='history'?[...(base?[['relative',tr('相对参照','Relative')]]:[]),labels]:[];
    const checks=options.map(([k,t])=>`<label><input type="checkbox" data-rf="${k}" ${ui[k]?'checked':''}>${t}</label>`).join('');
    const selectVersion=(key,v,items)=>`<div class="rf-version">${glyph(v)}${items.length>1?
      choose(key,kindName(key),items.map(v=>[v.sid,v.label]),v.sid):esc(v.label)}</div>`;
    const refOptions=base?.role==='paired'?references.filter(v=>v!==active):references;
    const control=references.length>1?selectVersion('base',base,refOptions)+selectVersion('active',active,candidates):'';
    const variants=set.versions.filter(v=>v.role!=='observation' && (!control || (v!==base&&v!==active)));
    const extra=variants.filter(v=>extras.includes(v)&&!versions.includes(v));
    const shown=variants.filter(v=>!extra.includes(v) || ui.showAll || extra.length<5);
    const version=v=>button('variant',v.sid,glyph(v)+esc(v.label)+(v.role==='target'?' · '+tr('目标','Target'):''),versions.includes(v),v===active||v===base?'disabled':'');
    const all=extra.length>=5?button('more','',ui.showAll?tr('收起','Less'):'＋'+extra.length+tr(' 版',' more'),ui.showAll):'';
    const filters=chips('modes',tr('模式','Mode'),modes)+chips('batches','Batch',batches);
    return `<div class="rf-toolbar"><div class="rf-row"><div class="rf-switch">
      ${ctx.canPlot || ui.view==='physical'?tab('physical',tr('硬件上限','Roofline')):''}${set.versions.length>1||references.length>1?tab('history',tr('版本轨迹','Evolution')):''}${tab('latency',tr('延迟与达成率','Latency & reach'))}</div>
      ${filters}<div class="rf-checks">${checks}</div>${button('export','',tr('导出数据 ↓','Export ↓'))}</div>
      ${control||shown.length?`<div class="rf-row rf-legend">${control}${shown.map(version).join('')}${all}</div>`:''}</div>`;
  }
  function chart() {
    const {set}=ctx;
    const mode=ui.view;
    const hasTarget=ctx.versions.some(v=>v.role==='target'),hasBest=ctx.versions.some(v=>v.role==='best');
    const hint=mode==='history'?tr('按版本顺序排列，断开处缺少同口径数据。','Ordered by version. Gaps mark missing data.'):
      mode==='latency'?tr('红线为模型下界，每个版本占一行。右侧数值取当前版。','Red tick marks the floor. One bar per version. Values show the current version.'):
      tr('拖框放大，双击还原。悬停查看，单击锁定。','Drag to zoom, double-click to reset. Hover to preview, click to pin.');
    const caveat=[set.kernel?tr('仅设备任务。','Device task only.'):'',
      hasBest?tr('逐项最佳可能来自不同版本。','Per-case best may mix builds.'):'',
      hasTarget?tr('目标为规划值。','Targets are planned values.'):
        set.model.input_evidence?.bytes_moved?.kind==='estimated'?tr('流量为模型估计。','Traffic is estimated.'):''].filter(Boolean).join(' ');
    const zoom=mode==='physical'?`<div class="rf-zoom">${button('fit','',tr('聚焦数据','Fit points'),ui.fit)}${button('resetZoom','',tr('全图','Full range'),!ui.fit&&!ui.zoom)}</div>`:'';
    const key=(cls,name)=>`<span class="rf-roof-key"><svg width="20" height="6" aria-hidden="true"><path d="M0 3h20" class="${cls}"/></svg>${name}</span>`;
    const guide=mode==='physical' && pos(set.bw)&&pos(set.peak)?key('rf-ceiling',tr('峰值上限','Peak envelope'))+
      (pos(set.model.bidirectional_gbps)?key('rf-bidir',tr('双向带宽','Bidirectional')):''):'';
    return `<div class="rf-chart"><div class="rf-caption">${guide}${zoom}</div>
      <div class="rf-scroll rf-graph">${rooflinePlot.render(ctx)}</div><div class="rf-help"><span>${hint}</span><span>${caveat}</span></div></div>`;
  }


  function counters(p) {
    // A median of medians cannot inherit one member's counter sample.
    const pmu=p.samples.length===1 && p.series.role!=='target'?p.p.pmu:null;
    return Array.isArray(pmu?.metrics)?pmu.metrics.filter(m=>text(m?.label) && Number.isFinite(m.value_pct) && m.value_pct>=0):[];
  }
  const bar=(label,value,width,color,title='')=>`<div class="rf-bar" title="${esc(title)}"><span>${esc(label)}</span><div><i style="width:${Math.min(100,Math.max(0,width))}%;background:${color}"></i></div><b>${esc(value)}</b></div>`;
  function inputValue(p,key,table=false) {
    const count=p.input[key];
    if(!Number.isFinite(count) || count<0) return '—';
    const value=table?fmt(count/1e6):compact(count/1e6);
    const hint=rooflineData.inputExplanation(p,ctx.oh,key,value);
    const unit=key==='ops'?'MFLOP':'MB';
    return `<span class="rf-work" data-metric="${key}" tabindex="0" title="" aria-description="${esc(hint)}">${value}${table?'':' '+unit}</span>`;
  }
  function coordinates(p) {
    const {ops,bytes_moved:bytes}=p.input;
    const row=(name,formula,values,result)=>`<div title="${esc(formula)}"><b>${esc(name)}</b><span>${values ? values+' ≈ ' : ''}<strong>${esc(result)}</strong></span></div>`;
    const work=inputValue(p,'ops');
    const ridge=pos(p.peak)&&pos(p.bw);
    return `<div class="rf-coordinates">`+
      row(tr('拐点','Ridge'),tr('峰值算力 ÷ 峰值带宽','Peak compute / peak bandwidth'),
        ridge ? rate(p.peak)+' ÷ '+bandwidth(p.bw) : '',ridge ? fmt(p.peak/p.bw)+' FLOP/B' : '—')+
      row(tr('横轴','X'),tr('计算量 ÷ 访存量','Work / traffic'),
        pos(ops)&&pos(bytes) ? work+' ÷ '+inputValue(p,'bytes_moved') : '',pos(p.x)?fmt(p.x)+' FLOP/B':'—')+
      row(tr('纵轴','Y'),tr('计算量 ÷ 耗时','Work / latency'),
        pos(ops)&&pos(p.duration) ? work+' ÷ '+compact(p.duration)+' μs' : '',rate(p.y))+'</div>';
  }
  function inspector(p) {
    if(!p) return `<div class="pa-blank">${tr('没有匹配的用例','No matching cases')}</div>`;
    const {shape:s,series:v}=p;
    const {versions,base,style}=ctx;
    const b=s.points.get(base?.sid);
    const variant=versions.map(a=>{
      const q=s.points.get(a.sid);
      if(!q) return '';
      const change=pos(b?.duration)&&pos(q.duration)&&q!==b?q.duration-b.duration:null;
      return `<button data-rf-p="${q.index}" class="${q===p?'current':''}" title="${esc(a.label)}">${glyph(a)}
        <span>${esc(a.label)}</span><b>${fmt(q.duration)}</b><span class="${mood(change)}">${delta(change)}</span><b>${pct(q.eff)}</b></button>`;
    }).join('');
    const near=ctx.positions.find(q=>q.p===p);
    const neighbors=near?ctx.positions.filter(q=>Math.hypot(q.x-near.x,q.y-near.y)<13):[];
    const picker=ui.pin && neighbors.length>1?choose('nearby',tr('邻近点','Nearby'),
      neighbors.map(q=>[String(q.p.index),q.p.shape.short+' · '+q.p.series.label+' · '+seconds(q.p.duration)]),String(p.index)):'';
    const costs=p.costs.map((c,i)=>bar(c.name,fmt(c.time_us,3),100*c.time_us/(p.floor||Math.max(1,...p.costs.map(c=>c.time_us))),
      p.floor===c.time_us?'var(--rf-red)':`var(--pa-${[1,5,6,7][i%4]})`,c.formula)).join('');
    const pmu=p.p.pmu,stats=counters(p);
    const meta=[pos(pmu?.frequency_mhz)?compact(pmu.frequency_mhz)+' MHz':'',pos(pmu?.min_us)?'min '+seconds(pmu.min_us):''].filter(Boolean);
    const pmuRows=stats.map(m=>bar(m.label,pct(m.value_pct),m.value_pct,'var(--rf-best)',m.source)).join('');
    const proxies=[[tr('访存','Memory'),p.gbps,p.bw],[tr('计算','Compute'),p.y,p.peak]]
      .filter(([,v,max])=>pos(max)&&pos(v)).map(([name,v,max],i)=>bar(name,pct(100*v/max),100*v/max,`var(--pa-${i})`)).join('');
    const info=stats.length?`<div class="rf-mini"><strong>PMU</strong><span>${esc(meta.join(' · '))}</span></div><div class="rf-bars">${pmuRows}</div>`:
      (proxies?`<div class="rf-mini"><strong>${tr('吞吐占上限','Relative throughput')}</strong><span>${tr('按模型计算','Modeled')}</span></div>${proxies}`:'');
    const samples=p.samples.length;
    const source=v.role==='target'?tr('规划目标，未实测','Target, not measured'):samples>1?tr(`${samples} 轮延迟的中位数`, `Median across ${samples} trials`):
      p.p.series?.source || p.p.input_evidence?.duration_ms?.source || p.item.run;
    const id=v.role==='paired'?v.id:p.item.row?.candidate_id;
    const key=v.role!=='paired' && id ? measurementSelection(p.samples.map(s=>s.item.row)) : '';
    const jump=id && ctx.oh.candidates?.[id]?`<button data-jump-attempt="${esc(id)}" data-measurement-key="${esc(key)}">${tr('演进图 ↗','DAG ↗')}</button>`:'';
    return `<div class="rf-detail-head"><strong>${esc(s.short)}</strong><div>${jump}
      ${button('unpin','',ui.pin?tr('取消锁定 ×','Unpin ×'):tr('锁定','Pin'),!!ui.pin)}</div></div>
      ${picker}<div class="rf-readout" style="color:${style(v).color}"><span>${glyph(v)}${esc(v.label)}</span><strong>${fmt(p.duration)}<small> μs</small></strong>
        <b class="${p.eff>100?'rf-slower':''}">${pct(p.eff)} RF</b></div>
      ${coordinates(p)}
      <div class="rf-variants"><div><span>${tr('版本','Version')}</span><span>μs</span><span>Δ μs</span><span>${tr('达成率','Reach')}</span></div>${variant}</div>
      <div class="rf-mini"><strong>${tr('下界预算','Time budget')} · μs</strong><span>${pos(p.floor)?'max  '+compact(p.floor):tr('依据不全','Incomplete')}</span></div>${costs}
      ${p.eff>100?`<div class="rf-warning">${tr('超过下界模型，请核对流量、时钟与计时范围。','Above model ceiling. Check traffic, clocks and timing scope.')}</div>`:''}
      ${info}<div class="rf-source" title="${esc(source)}">${esc(source || tr('来源未注明','Source unavailable'))}</div>`;
  }
  function fields(p) {
    const {input,costs,shape:s}=p;
    const v=p.series;
    const other=s.points.get(ctx.base?.sid);
    const rel=pos(other?.duration)&&pos(p.duration)&&other!==p?p.duration-other.duration:null;
    const row=(k,l,n,html,t='')=>({k,l,n,html:html??esc(n??'—'),t});
    const point=(q,l)=>q?`<button class="rf-cell" data-rf-p="${q.index}" style="color:${ctx.style(q.series).color}">${l}</button>`:'—';
    const shape=row('shape','Shape',s.i,point(p,esc(s.short)),s.name);
    const floor=row('floor',tr('下界 μs','Floor μs'),p.floor,fmt(p.floor,3),costs.map(c=>c.name+'  '+compact(c.time_us)+' μs').join('\n'));
    const label=row('version',tr('版本','Version'),v.label,point(p,esc(v.label)));
    if(ui.table==='budget') {
      const written=p.budget?.written_bytes;
      const bandwidthShare=pos(input.bytes_moved)&&Number.isFinite(written)?100*written/input.bytes_moved:null;
      const terms=ctx.columns.map((name,i)=>{
        const c=costs.find(b=>b.name===name);
        const n=c?.time_us;
        return row('resource'+i,name+' μs',n,`<span class="${p.floor&&n===p.floor?'rf-warm':''}">${fmt(n,3)}</span>`,c?.formula);
      });
      return [shape,row('ops','MFLOP',input.ops,inputValue(p,'ops',true)),row('traffic',tr('流量 MB','Traffic MB'),input.bytes_moved,inputValue(p,'bytes_moved',true)),
        ...(ctx.hasWrites?[row('writes',tr('写入 MB','Written MB'),written,fmt(Number.isFinite(written)?written/1e6:null)),row('share',tr('写占比','Write %'),bandwidthShare,pct(bandwidthShare))]:[]),
        row('ai','FLOP/B',p.x,fmt(p.x)),...terms,row('limit',tr('限制项','Limit'),p.limit||'—'),floor];
    }
    if(ui.table==='pmu') {
      const metrics=counters(p);
      return [shape,label,row('time','μs',p.duration,fmt(p.duration)),...ctx.columns.map((name,i)=>{
        const m=metrics.find(b=>b.label===name);
        return row('metric'+i,name,m?.value_pct,m?`<span class="rf-meter" style="--bar:${Math.min(100,m.value_pct)}%">${pct(m.value_pct)}</span>`:'—',m?.source);
      })];
    }
    const head=[shape,floor,...ctx.versions.map((a,i)=>{
      const q=s.points.get(a.sid);
      const title=a.role==='target'?a.label+' · '+tr('目标','target'):a.label;
      return row('v'+i,title+' μs',q?.duration,point(q,fmt(q?.duration)),q?describe(q):'');
    })];
    const current=s.points.get(ctx.active?.sid) || (!ctx.active?p:null);
    const change=current===p?rel:null;
    const diff=pos(current?.duration)&&pos(current.floor)?current.duration-current.floor:null;
    const reference=current?.pairedUs;
    const q=rooflineData.pairedRatio(current,other);
    const best=ctx.versions.find(v=>v.role==='best');
    const winner=best && s.points.get(best.sid);
    return [...head,...(ctx.active!==ctx.base?[row('change','Δ μs',change,`<span class="${mood(change)}">${delta(change)}</span>`)]:[]),
      row('eff',tr('达成率','Attainment'),current?.eff,`<span class="rf-meter ${current?.eff>100?'rf-slower':''}" style="--bar:${Math.min(100,current?.eff||0)}%">${pct(current?.eff)}</span>`),
      row('gap',tr('距下界 μs','Gap μs'),diff,fmt(diff)),row('limit',tr('限制项','Limit'),p.limit||'—'),
      ...(ctx.hasPair?[row('pair',tr('配对基线 μs','Paired μs'),reference,fmt(reference))]:[]),
      ...(ctx.hasRatio?[row('ratio',tr('配对比','Paired ratio'),q,pos(q)?`<span class="${mood(q-1)}">${fmt(q,4)}×</span>`:'—')]:[]),
      ...(best?[row('bestEff',tr('最佳达成率','Best RF'),winner?.eff,pct(winner?.eff)),
        row('winner',tr('最佳来源','Best source'),winner?.p.series?.source||'—',null,winner?.p.series?.source)]:
        [row('origin',tr('来源','Source'),p.samples.length>1?p.samples.map(q=>q.item.run).join(', '):p.p.series?.source||p.item.run||'—')])];
  }
  function table() {
    const body=detailsTable();
    return ctx.oh.hardware_profiles ? hardwareView.section(ctx.oh,body) : body;
  }
  function detailsTable() {
    const {visible,shapes,active}=ctx;
    const hasPMU=visible.some(p=>counters(p).length);
    if(!hasPMU && ui.table==='pmu') ui.table='compare';
    const pmu=ui.table==='pmu',budget=ui.table==='budget';
    ctx.columns=distinct(visible.flatMap(p=>(pmu?counters(p):p.costs).map(m=>pmu?m.label:m.name)));
    ctx.hasWrites=visible.some(p=>Number.isFinite(p.budget?.written_bytes));
    ctx.hasPair=ctx.base?.role!=='paired' && visible.some(p=>p.series===active && p.referenceId===ctx.base?.id && pos(p.pairedUs));
    ctx.hasRatio=!!ctx.summary?.pairedCount;
    const nav=[['compare',tr('版本对照','Comparison')],['budget',tr('下界复算','Model inputs')],...(hasPMU?[['pmu',tr('硬件计数器','Counters')]]:[])];
    const list=pmu?visible.filter(p=>counters(p).length):shapes.map(s=>s.points.get(active?.sid)||visible.find(p=>p.shape===s)).filter(Boolean);
    const lines=list.map(p=>({p,cells:fields(p)})),heads=lines[0]?.cells || [];
    const idx=heads.findIndex(c=>c.k===ui.sort);
    if(idx>=0) lines.sort((a,b)=>{
      const l=a.cells[idx].n,r=b.cells[idx].n;
      if(l==null || r==null) return Number(l==null)-Number(r==null);
      return (ui.desc?-1:1)*(Number.isFinite(l)&&Number.isFinite(r)?l-r:compare(l,r));
    });
    const titles=heads.map((h,i)=>`<th aria-sort="${i===idx?(ui.desc?'descending':'ascending'):'none'}">${button('sort',h.k,esc(h.l)+(i===idx?(ui.desc?' ↓':' ↑'):''))}</th>`).join('');
    const body=lines.map(({p,cells})=>`<tr data-rf-p="${p.index}" data-rf-shape="${p.shape.i}">`+cells.map(c=>`<td title="${esc(c.t||'')}">${c.html}</td>`).join('')+'</tr>').join('');
    const note=budget?tr('限制项取耗时最大的资源，点击行查看代入公式。','Largest modeled resource time. Click for working.'):
      pmu?tr('各计数器可能重叠，百分比不能相加。','Counters may overlap. Percentages are not additive.'):
      tr('Δ = 当前 − 参照。达成率 = 下界 / 当前耗时。','Δ = current − base. Reach = floor / current latency.');
    return `<div class="rf-section"><div class="rf-title"><div class="rf-switch">${nav.map(([id,l])=>button('table',id,l,ui.table===id)).join('')}</div>
      <span>${note}</span></div><div class="rf-scroll rf-table"><table><thead><tr>${titles}</tr></thead><tbody>${body}</tbody></table></div></div>`;
  }


  const sourceFor=(p,k)=>p.p.input_evidence?.[k] || p.input.input_evidence?.[k] || {};
  function evidence(p) {
    if(!p) return '';
    const {shape,series,costs,input,peak,bw,duration:t}=p;
    const {ops,bytes_moved:q}=input;
    const fact=(key,label,v,formula='')=>{
      const e=sourceFor(p,key);
      const title={observed:tr('实测','Measured'),measured:tr('实测','Measured'),estimated:tr('估算','Estimated'),derived:tr('推算','Derived'),target:tr('目标','Target'),declared:tr('声明','Declared')}[e.kind];
      const body=[formula,e.formula,e.scope,e.note,key!=='duration_ms' && e.source].filter(Boolean).join('\n');
      return `<div><b>${esc(label)}　${esc(v)}</b><small>${esc(title||text(e.kind))}</small><pre>${esc(body)}</pre></div>`;
    };
    const bytes=Object.entries(p.p.byte_breakdown||input.layer_bytes||{}).map(([k,v])=>k+'  '+compact(v)+' B').join('\n');
    const costsDetail=costs.map(b=>{
      const formula=b.formula || (p.budget?tr('仅提供耗时预算','Time budget only'):
        b.name===tr('计算','Compute')?`${compact(ops)} / (${compact(peak)} × 1,000)`:`${compact(q)} / (${compact(bw)} × 1,000)`);
      return `<div><b>${esc(b.name)}　${compact(b.time_us)} μs</b>${b.time_us===p.floor?`<small>${tr('限制项','Limit')}</small>`:''}
        <pre>${esc(formula)}</pre><span>${esc(b.source||'')}</span></div>`;
    }).join('');
    const equations=[pos(q)&&pos(ops)?`I = ${compact(ops)} / ${compact(q)} = ${compact(p.x)} FLOP/B`:'',
      pos(ops)&&pos(t)?`P = ${compact(ops)} / (${compact(t)} × 1,000) = ${compact(p.y)} GFLOP/s`:'',
      pos(p.floor)?`T = max(${costs.map(b=>compact(b.time_us)).join(', ')}) = ${compact(p.floor)} μs`:'',
      pos(p.eff)?`RF = ${compact(p.floor)} / ${compact(t)} = ${pct(p.eff,3)}`:''].filter(Boolean).join('\n');
    const calc=tr('计算与下界','Model working');
    const rows=p.samples.map(s=>{
      const {item}=s,e=sourceFor(s,'duration_ms');
      const n=e.sample_count;
      const title=[item.run,item.row?.evaluation_id,item.profile?.block_count?item.profile.block_count+' blocks':null].filter(Boolean).join(' · ');
      const from=e.source||s.p.series?.source||item.profile?.source||'';
      const pair=s.referenceId!==ctx.base?.id?[]:[s.pairedUs?tr('配对基线 ','Paired reference ')+seconds(s.pairedUs):'',
        pos(s.pairRatio)?tr('配对比 ','Paired ratio ')+fmt(s.pairRatio,4)+'×':''].filter(Boolean);
      return `<div><b>${seconds(s.duration)}</b> ${n?`<small>n = ${esc(n)}</small>`:''}
        <pre>${esc(title)}\n${esc(from)}</pre>${pair.length?`<span>${esc(pair.join('　'))}</span>`:''}</div>`;
    }).join('');
    const pmu=p.samples.length===1 && series.role!=='target'?p.p.pmu:null;
    const omissions=pmu?.omitted_metrics;
    const incomplete=Array.isArray(omissions)&&omissions.length?tr('计数器缺样 · ','Counter gaps · ')+omissions.map(m=>m.label).join(', '):'';
    const note=distinct([incomplete,...p.samples.flatMap(s=>[s.budget?.note,s.p.timing_method,s.p.scope_note,s.p.bandwidth_note,s.p.source]),
      pmu?.conditions,pmu?.aggregation,pmu?.source].filter(Boolean)).join('\n');
    const gap=p.p.missing_evidence;
    const missing=Array.isArray(gap)&&gap.length?tr('缺少依据 · ','Missing evidence · ')+gap.join(' / '):'';
    const dims=x=>Object.entries(x||{}).filter(([,v])=>Number.isFinite(v)).slice(0,3).map(([k,v])=>k+'='+v).join('  ');
    const dimensions=dims(p.p.logical_shape);
    const padding=p.p.padded_workload, padded=dims(padding);
    const sizes=[dimensions,padded && padded!==dimensions?tr('补齐后 ','Padded ')+padded+'  ·  '+compact(padding.ops)+' FLOP':'',
      pos(input.actual_ops)?'actual_ops  '+compact(input.actual_ops)+' FLOP':''].filter(Boolean).join('\n');
    const facts=[fact('ops',tr('计算量','Work'),compact(ops)+' FLOP',sizes),fact('bytes_moved',tr('流量','Traffic'),compact(q)+' B',bytes),
      fact('duration_ms',tr('延迟','Latency'),seconds(t),p.samples.length>1?'median('+p.samples.map(s=>compact(s.duration)).join(', ')+')':'')].join('');
    return `<div class="rf-title"><strong>${calc}　·　${esc(shape.name||shape.short)}　/　${esc(series.label)}</strong>
      <span>${esc(missing)}</span></div>${timingEvidence(p)}<div class="rf-audit"><section>${facts}</section><section>${costsDetail}<pre>${esc(equations)}</pre></section>
      <section>${rows}<pre>${esc(note)}</pre></section></div><details><summary>${tr('原始记录与来源','Raw inputs and provenance')} · ${p.samples.length}</summary>
      <pre>${esc(JSON.stringify(p.samples.map(raw),null,2))}</pre></details>`;
  }
  function raw(p) {
    const item=p.item;
    return {case:p.shape.name,series:p.series.label,run:item.run,evaluation_id:item.row?.evaluation_id,
      candidate_id:p.series.role==='paired'?p.series.id:item.row?.candidate_id,generation:item.row?.generation,arguments:item.args,
      samples_us:p.timings.length?p.timings:undefined,result:p.p};
  }
  function exportSelection() {
    const doc={model:ctx.set.basis,scope:ctx.set.scope,base:ctx.base?.label,current:ctx.active?.label,
      points:ctx.visible.map(p=>({shape:p.shape.short,version:p.series.label,role:p.series.role,duration_us:p.duration,
        floor_us:p.floor,attainment_pct:p.eff,resources:p.costs,records:p.samples.map(raw)}))};
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify(doc,null,2)],{type:'application/json'}));
    a.download='roofline-selection.json';a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  function body() {
    const p=ctx.selected;
    return `${ui.notice?`<div class="mx-banner">${esc(ui.notice)}</div>`:''}${contextBar()}${controls()}${trialSummary()}<div class="rf-stage">${chart()}<aside class="rf-detail">${inspector(p)}</aside></div>
      <div class="rf-results">${table()}</div><div class="rf-section rf-evidence">${evidence(p)}</div>`;
  }
  function render(items,oh,focus) {
    const {sets,errors}=rooflineData.models(items,oh);
    // A single trial must not silently open the cross-trial median. Keep
    // the aggregate available as another scope when it actually differs.
    if (request) trial=request.key ? request : null;
    const matches=(p,t)=>p.item.row?.candidate_id===t.id &&
      (!t.key || (t.group ? t.group.has(measurementKey(p.item.row)) : measurementKey(p.item.row)===t.key));
    // The initial view and the scope picker must agree. A timing cohort can
    // span models. At each point require one sample per selected evaluation.
    function covers(set,target) {
      const points=set.points.filter(p=>p.item.row?.candidate_id===target.id);
      if (!target.key) return points.length>0;
      const count=target.group?.size || 1;
      return points.length>0 && points.every(({samples})=>samples.length===count &&
        samples.every(s=>matches(s,target)) && new Set(samples.map(s=>measurementKey(s.item.row))).size===count);
    }
    const trialLabel=row=>trial.group ? tr('跨轮中位数','Median across trials')+' ×'+trial.group.size :
      [row.run,row.evaluation_id?.slice(0,8)].filter(Boolean).join(' · ');
    if (trial) {
      const row=items.find(item=>matches({item},trial))?.row;
      if (!row) {
        ctx=null;
        return `<div class="pa-blank">${tr('所选评测没有匹配的 Roofline 点。','No matching Roofline points for this evaluation.')}</div>`;
      }
      const label=trialLabel(row);
      const repeated=sets.filter(g=>g.points.some(p=>p.samples.some(s=>matches(s,trial))) &&
        g.points.some(p=>p.item.row?.candidate_id===trial.id && p.samples.some(s=>!matches(s,trial))));
      if (repeated.length) {
        const isolated=items.filter(item=>item.row?.candidate_id!==trial.id || matches({item},trial));
        for (const set of rooflineData.models(isolated,oh).sets) {
          const index=sets.findIndex(g=>g.key===set.key && repeated.includes(g));
          if (index<0 || !covers(set,trial)) continue;
          set.key+=trial.key;
          set.trial=label;
          set.trialRequest=trial;
          sets.splice(index,0,set);
        }
      }
    }
    const note=errors.length?`<details class="mx-banner"><summary>${tr('缺少分析结果','Unavailable results')} · ${errors.length}</summary>${errors.map(t=>`<p>${esc(t)}</p>`).join('')}</details>`:'';
    if(!sets.length) {
      ctx=null;
      return note+`<div class="pa-blank">${tr('当前筛选下没有 Roofline 记录。需要已有的计算量、访存量与耗时分析。','No recorded Roofline for these filters. Supply a recorded analysis with work, traffic and duration.')}</div>`;
    }
    if(preferKernel) {
      ui.key=sets.find(s=>s.kernel && s.points.some(p=>p.p.pmu))?.key || sets.find(s=>s.kernel)?.key || '';
      preferKernel=false;
    }
    const target=request || trial;
    const matching=target && sets.filter(g=>covers(g,target));
    if (target?.key && !matching.length) {
      ctx=null;
      return `<div class="pa-blank">${tr('所选轮次的模型或用例覆盖不一致，无法合并。请筛选同一 Shape、选择单轮或重置筛选。',
        'Cannot combine these trials across different models or case coverage. Filter by shape, select one trial or reset filters.')}</div>`;
    }
    if(request || (trial && !matching.some(g=>g.key===ui.key))) {
      const {id,reference}=target;
      request=null;
      const compatible=matching.filter(g=>g.cases.some(s=>s.points.has('c:'+id) && s.points.has('c:'+reference)));
      const options=compatible.length?compatible:matching;
      const chosen=options.find(g=>g.trial) || options.find(g=>g.key===ui.key) || options[0];
      if(chosen) {
        const sid='c:'+id, paired=chosen.pairs?.get(sid);
        const base=reference && reference===paired?.id?paired.sid:compatible.length?'c:'+reference:'';
        ui={...defaults(),view:ui.view,key:chosen.key,active:sid,base};
        if (trial) {
          const row=chosen.points.flatMap(p=>p.samples).find(s=>matches(s,trial)).item.row;
          ui.notice=tr('所选评测','Selected evaluation')+' · '+trialLabel(row);
        }
        if(reference && !base) ui.notice=tr('所选参照缺少同口径数据，已使用下方参照。','Requested reference unavailable in this scope. See the reference below.');
        if(!chosen.series.has(sid)) {
          const p=chosen.points.find(p=>p.item.row?.candidate_id===id);
          ui.pin=JSON.stringify([p.shape.key,p.series.sid]);
        }
      } else ui.notice=tr('当前筛选下没有所选候选的 Roofline，以下为其他可用记录。','No Roofline for the selected candidate under these filters. Showing other available records.');
    }
    ctx=configure(sets,oh,focus);
    return `<div class="rf-root">${body()}</div>${note}`;
  }
  function bind(el) {
    const root=()=>el.querySelector('.rf-root');
    const part=name=>root()?.querySelector('.rf-'+name);
    function nearest(event) {
      const node=event.target.closest('.rf-dot');
      if(!node || !Number.isFinite(event.clientX) || (event.type==='click' && !event.detail)) return pointFor(event.target);
      const svg=node.ownerSVGElement;
      const at=new DOMPoint(event.clientX,event.clientY).matrixTransform(svg.getScreenCTM().inverse());
      let best=Infinity,result=null;
      for(const {p,x,y} of ctx.positions) {
        const d=(x-at.x)**2+(y-at.y)**2;
        if(d<best) {best=d;result=p;}
      }
      return result;
    }
    const pointFor=target=>{
      const point=target.closest('[data-rf-p]');
      return point && ctx?.pointIndex.get(Number(point.dataset.rfP));
    };
    function highlight(p) {
      const plot=part('graph');
      if(!plot) return;
      for(const e of root().querySelectorAll('[data-rf-shape]')) {
        const match=p && Number(e.dataset.rfShape)===p.shape.i;
        e.classList.toggle('rf-lit',!!match);
        e.classList.toggle('rf-picked',!!(match && p.index===Number(e.dataset.rfP)));
      }
      plot.classList.toggle('rf-focused',!!p);
      const svg=plot.querySelector('.rf-plot');
      svg?.querySelector('.rf-halo')?.remove();
      const at=p && ctx.positions.find(q=>q.p===p);
      if(at && svg) {
        const ring=document.createElementNS('http://www.w3.org/2000/svg','circle');
        ring.setAttribute('class','rf-halo');
        ring.setAttribute('cx',at.x);ring.setAttribute('cy',at.y);
        ring.setAttribute('r',ui.view==='latency'?5.5:8);
        svg.append(ring);
      }
    }
    function choosePoint(p) {
      hideTip();
      ui.pin=p && ctx.keyOf(p);
      ctx.selected=p || configure(ctx.sets,ctx.oh).selected;
      part('detail').innerHTML=inspector(ctx.selected);
      part('evidence').innerHTML=evidence(ctx.selected);
      highlight(p);
    }
    function draw() {
      if(!ctx || !root()) return;
      const area=part('graph');
      const width=Math.max(780,Math.min(1450,Math.round(area.clientWidth||940)));
      ctx.width=width;
      ctx.height=Math.max(452,Math.min(605,Math.round(width*.535)));
      area.innerHTML=rooflinePlot.render(ctx);
      if(ui.pin) part('detail').innerHTML=inspector(ctx.selected);
      highlight(ui.pin && ctx.selected);
    }
    function refresh(key) {
      hideTip();
      if(key==='sort'||key==='table') {
        part('results').innerHTML=table();
        highlight(ui.pin && ctx.selected);
      } else {
        ctx=configure(ctx.sets,ctx.oh);
        root().innerHTML=body();
        draw();
      }
    }
    function handle(e) {
      const {rf:key}=e.dataset;
      const value=e.value;
      if(key==='nearby') return choosePoint(ctx.pointIndex.get(Number(value)));
      if(key==='unpin') return choosePoint(ui.pin?null:ctx.selected);
      if(key==='export') return exportSelection();
      if(key==='sort') {
        ui.desc=ui.sort===value && !ui.desc;
        ui.sort=value;
      } else if(key==='set') {
        const next=ctx.sets[Number(value)];
        trial=next.trialRequest || null;
        const same=next.model.comparison_id && next.model.comparison_id===ctx.set.model.comparison_id;
        const keep=ctx.active?.id || same;
        ui={...defaults(),view:ui.view,table:ui.table,key:next.key,
          pin:keep && next.series.has(ui.active)?ui.pin:null,
          modes:keep?ui.modes:[],batches:keep?ui.batches:[],
          active:keep && next.series.has(ui.active)?ui.active:'',
          base:keep && next.series.has(ui.base)?ui.base:''};
      } else if(key==='modes'||key==='batches') {
        const opts=ctx[key];
        const before=ui[key].length?ui[key]:opts;
        const enabled=before.includes(value)?before.filter(v=>v!==value):[...before,value];
        ui[key]=enabled.length===opts.length?[]:enabled;
        ui.zoom=null;
      } else if(key==='variant') {
        const field=ctx.extras.some(v=>v.sid===value)?'extras':'hide';
        ui[field]=ui[field].includes(value)?ui[field].filter(v=>v!==value):ui[field].concat(value);
        ui.zoom=null;
      } else if(key==='more') ui.showAll=!ui.showAll;
      else if(key==='fit'||key==='resetZoom') {ui.fit=key==='fit' && !ui.fit;ui.zoom=null;}
      else if(e.type==='checkbox') ui[key]=e.checked;
      else {
        if(key==='table') {ui.sort='';ui.desc=false;}
        if(key==='active' || (key==='base' && value===ui.active)) trial=null;
        if(key==='base'||key==='active') ui.notice='';
        if((key==='base' && value===ui.active) || (key==='active' && value===ui.base)) {
          if(ctx.base?.role==='paired') return refresh();
          [ui.active,ui.base]=[ui.base,ui.active];
        } else ui[key]=value;
        if(key==='active'||key==='base') {ui.pin=null;ui.zoom=null;}
      }
      refresh(key);
    }
    el.addEventListener('click',event=>{
      if(!ctx || !root()) return;
      const t=event.target,control=t.closest('button[data-rf]');
      if(control) return handle(control);
      const p=nearest(event);
      if(p) choosePoint(p===ctx.selected && ui.pin?null:p);
      else if(t.closest('.rf-plot') && ui.pin && !brushed) choosePoint(null);
    });
    el.addEventListener('change',event=>{
      if(event.target.matches('.rf-root [data-rf]')) handle(event.target);
    });
    el.addEventListener('keydown',e=>{
      if(e.key==='Escape' && part('work-tip')) {
        e.stopPropagation();
        hideTip();
        return;
      }
      if(e.key==='Enter'||e.key===' ') {
        const p=pointFor(e.target);
        if(p && e.target.closest('.rf-plot')) {e.preventDefault(); choosePoint(p);}
      }
    });
    if(typeof document==='undefined') return;
    document.addEventListener('keydown',e=>{
      if(e.key==='Escape' && ctx && root() && state.view==='matrix') {
        if(brush) stop();
        else if(ui.pin) choosePoint(null);
        else if(ui.zoom) {ui.zoom=null;refresh();}
      }
    });
    let hovered=null;
    function hideTip() {
      part('tooltip')?.remove();
      hovered=null;
    }
    function tipFor(p,target,work=null) {
      hideTip();
      const rect=(work || target.closest('td') || target.closest('[data-rf-p]')).getBoundingClientRect();
      const tip=document.createElement('div');
      tip.className='rf-tooltip';
      if(work) {
        tip.classList.add('rf-work-tip');
        tip.setAttribute('role','tooltip');
        tip.textContent=work.getAttribute('aria-description');
      } else tip.innerHTML=readout(p);
      root().append(tip);
      const x=Math.min(rect.right+12,innerWidth-tip.offsetWidth-9);
      const y=Math.max(7,Math.min(innerHeight-tip.offsetHeight-7,rect.top-tip.offsetHeight/2));
      if(work && x<rect.right && rect.left<tip.offsetWidth+19) {
        tip.style.left=Math.max(7,innerWidth-tip.offsetWidth-9)+'px';
        tip.style.top=Math.max(7,rect.bottom+tip.offsetHeight+15<innerHeight ? rect.bottom+8 : rect.top-tip.offsetHeight-8)+'px';
        return;
      }
      tip.style.left=Math.max(7,x<rect.right?rect.left-tip.offsetWidth-12:x)+'px';
      tip.style.top=y+'px';
    }
    el.addEventListener('scroll',hideTip,true);
    function preview(event) {
      const work=event.target.closest('.rf-work');
      if(work && ctx && !brush && root()) {
        tipFor(null,event.target,work);
        return;
      }
      if(!ctx || brush || !event.target.closest('.rf-root') || event.target.closest('.rf-detail')) return;
      const p=nearest(event);
      if(!p || hovered===p) return;
      if(ui.pin || event.target.closest('.rf-table') || innerWidth<=1010) tipFor(p,event.target);
      hovered=p;
      highlight(p);
      if(!ui.pin) part('detail').innerHTML=inspector(p);
    }
    function leave(event) {
      if(event.target.closest('.rf-work')) {
        hideTip();
        return;
      }
      if(!hovered || !ctx || !root() || !event.target.closest('[data-rf-p]')) return;
      if(event.relatedTarget?.closest?.('[data-rf-p]') && !event.relatedTarget.closest('.rf-detail')) return;
      hideTip();
      highlight(ui.pin && ctx.selected);
      if(!ui.pin) part('detail').innerHTML=inspector(ctx.selected);
    }
    el.addEventListener('pointerover',preview);
    el.addEventListener('pointermove',e=>{if(e.target.closest('.rf-dot')) preview(e);});
    el.addEventListener('pointerout',leave);
    el.addEventListener('focusin',preview);
    el.addEventListener('focusout',leave);
    let brush=null,brushed=false;
    function xy(e,plot) {
      const xy=new DOMPoint(e.clientX,e.clientY).matrixTransform(plot.getScreenCTM().inverse());
      const [,,,,l,r,t,b]=ctx.domain;
      return [Math.min(r,Math.max(l,xy.x)),Math.min(b,Math.max(t,xy.y))];
    }
    function stop() {
      if(brush) brush.rect.remove();
      brush=null;
    }
    el.addEventListener('pointerdown',e=>{
      const plot=e.target.closest('.rf-physical');
      if(!plot || e.button!==0 || e.pointerType==='touch'||!ctx.domain) return;
      hideTip();
      const [x,y]=xy(e,plot);
      const rect=document.createElementNS('http://www.w3.org/2000/svg','rect');
      rect.setAttribute('class','rf-brush');
      plot.append(rect);
      brush={plot,rect,x,y,pointerId:e.pointerId};
      brushed=false;
    });
    el.addEventListener('pointermove',e=>{
      if(!brush || e.pointerId!==brush.pointerId) return;
      const {x,y,plot,rect}=brush;
      const [a,b]=xy(e,plot);
      if(!brushed && Math.hypot(x-a,y-b)>6) {plot.setPointerCapture(e.pointerId);brushed=true;}
      if(!brushed) return;
      for(const [k,v] of Object.entries({x:Math.min(x,a),y:Math.min(y,b),width:Math.abs(x-a),height:Math.abs(y-b)})) rect.setAttribute(k,v);
    });
    document.addEventListener('pointerup',e=>{
      if(!brush || e.pointerId!==brush.pointerId) return;
      const {x,y,plot}=brush;
      stop();
      if(!brushed || !plot.isConnected) return;
      const [a,b]=xy(e,plot);
      const [x0,x1,y0,y1,l,r,t,h]=ctx.domain;
      if(Math.abs(x-a)<12 || Math.abs(y-b)<12) return;
      const X=u=>x0+(u-l)/(r-l)*(x1-x0),Y=u=>y0+(h-u)/(h-t)*(y1-y0);
      const box=[X(Math.min(x,a)),X(Math.max(x,a)),Y(Math.max(y,b)),Y(Math.min(y,b))];
      if(box[1]-box[0]<.00001 || box[3]-box[2]<.00001) return;
      ui.zoom=box;
      ui.fit=false;
      refresh();
    });
    document.addEventListener('pointercancel',stop);
    el.addEventListener('dblclick',e=>{
      if(!e.target.closest('.rf-physical')) return;
      ui.zoom=null;ui.fit=false;refresh();
    });
    if(typeof ResizeObserver!=='undefined') {
      let graph=null,width=0;
      const observer=new ResizeObserver(()=>{
        const area=part('graph');
        if(area?.clientWidth && (area!==graph || width!==area.clientWidth)) {
          graph=area;width=area.clientWidth;draw();
        }
      });
      observer.observe(el);
      new MutationObserver(()=>{
        const area=part('graph');
        if(graph && !graph.isConnected) observer.unobserve(graph);
        if(area && graph!==area) observer.observe(area);
      }).observe(el,{childList:true});
    }
  }
  return {render,reset,bind,basis,follow:(id,reference,key)=>{request=id?{id,reference,key,group:measurementGroup(key)}:null;},showKernel:()=>{preferKernel=true;}};
})();
