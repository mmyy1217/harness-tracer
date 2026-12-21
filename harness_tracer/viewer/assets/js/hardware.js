// Independent diagnostics never participate in candidate timing or ranking.
const hardwareView = (function(){
  const tr=viewerText;
  const groups=[
    ['aic','AI Core', [['cube','Cube'],['mte1','MTE1'],['mte2','MTE2'],['mte3','MTE3'],['fixpipe','FixPipe'],['scalar','Scalar']]],
    ['aiv','AI Vector Core', [['vec','Vector'],['mte2','MTE2'],['mte3','MTE3'],['scalar','Scalar']]]
  ];
  const primary=[['aic_cube','Cube'],['aiv_vec','Vector'],['aic_mte2','AIC MTE2'],['aiv_mte2','AIV MTE2'],['aiv_mte3','AIV MTE3']];
  const pct=v=>Number.isFinite(v)?(v>0&&v<.01?'＜0.01':v.toFixed(2))+'%':'—';
  const missing=()=>tr('未采集','Not captured');
  const valid=v=>Number.isFinite(v)&&v>=0&&v<=100;
  const val=(r,k)=>valid(r?.ratios?.[k]?.avg)?r.ratios[k].avg:null;
  const hasData=r=>Object.keys(r.ratios||{}).some(k=>val(r,k)!=null);
  const short=r=>r.stage || r.kernel || '—';
  const kind=r=>r.source==='InstrTimeline'?'InstrTimeline':r.instrumented?tr('插桩','Instrumented'):tr('诊断','Diagnostic');
  const version=(r,oh)=>{
    const n=oh.candidates?.[r.candidate_id]?.version_number;
    return n!=null?'C'+n:tr('未关联','Unlinked')+(r.source_sha256?' · '+r.source_sha256.slice(0,8):'');
  };
  // Each observation stays independent, including replays and batched calls.
  function* observations(data) {
    for(const row of data?.rows||[]) {
      for(const [name,m] of Object.entries(row.cases||{})) {
        if(m?.roofline) yield {id:row.evaluation_id,case_name:name,candidate_id:row.candidate_id,response:m.roofline};
      }
    }
    for(const call of data?.rooflines||[]) {
      if(call.response?.ok===false) continue;
      const points=call.response?.result?.points;
      if(!Array.isArray(points)) {yield call;continue;}
      for(const [i,result] of points.entries()) {
        const args=call.arguments;
        yield {...call,id:(call.id||'PMU')+'['+i+']',arguments:{...args,...args?.batch?.[i]},response:{result}};
      }
    }
  }
  function captures(oh) {
    const rows=[...(oh.hardware_profiles||[])];
    for(const item of observations(oh.tilelang_measurements)) {
      const result=item.response?.result;
      if(!result||item.response.ok===false||result.series?.role==='target') continue;
      const kernel=result.kernel_profile;
      for(const [scope,p] of [['task',result],['kernel',kernel?.roofline?.result]]) {
        if(!Array.isArray(p?.pmu?.metrics)||p.ok===false||p.role==='target'||p.series?.role==='target') continue;
        if(scope==='kernel'&&kernel.roofline.ok===false) continue;
        const ids=new Set([p.candidate_id,result.candidate_id,item.candidate_id,item.arguments?.candidate_id].filter(Boolean));
        const names=new Set([p.case,result.case,item.case_name,item.arguments?.case].filter(Boolean));
        if(ids.size>1||names.size>1) continue;
        const ratios={};
        for(const m of p.pmu.metrics) {
          if(!valid(m?.value_pct)) continue;
          let k=String(m.key||m.label||'').toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/_ratio$/,'');
          k=({cube:'aic_cube',vec:'aiv_vec',vector:'aiv_vec',aiv_vector:'aiv_vec',fixpipe:'aic_fixpipe',mte1:'aic_mte1'})[k]||k;
          if(groups.some(([prefix,,keys])=>keys.some(([pipe])=>prefix+'_'+pipe===k))) ratios[k]={avg:m.value_pct};
        }
        if(!Object.keys(ratios).length) continue;
        const name=String([...names][0]||item.case_id||'—');
        rows.push({id:[item.id||item.run||'PMU',name,scope].join(' · '),candidate_id:[...ids][0],case:name,
          kernel:String(p.kernel_name||(scope==='kernel'&&kernel.name)||'—'),source:'Whitebox PMU',
          device:p.device||result.device||item.arguments?.device,ratios});
      }
    }
    return rows.filter(r=>!r.error).map(r=>({...r,version:version(r,oh),case:r.case||'—',kernel:r.kernel||'—'}))
      .sort((a,b)=>Number(hasData(b))-Number(hasData(a))||a.case.localeCompare(b.case,'en',{numeric:true})||
        Number(a.instrumented||false)-Number(b.instrumented||false)||a.version.localeCompare(b.version,'en',{numeric:true})||
        a.id.localeCompare(b.id));
  }
  function hint(r,k) {
    const m=r.ratios?.[k];
    if(val(r,k)==null) return missing();
    const stat=m.count?tr('有效块数 ','Valid blocks ')+m.count+' · min '+pct(m.low)+' · max '+pct(m.high):'';
    return [r.source,k+'  '+m.avg+'%',m.count?'mean('+k+'_ratio) × 100':null,stat].filter(Boolean).join('\n');
  }
  const pipes=[...primary,['aic_mte1','AIC MTE1'],['aic_mte3','AIC MTE3'],['aic_fixpipe','FixPipe'],
    ['aic_scalar','AIC Scalar'],['aiv_scalar','AIV Scalar']];
  let selected=false, sort='', desc=false;
  function render(oh) {
    const rows=captures(oh);
    const errors=(oh.hardware_profiles||[]).filter(r=>r.error);
    const count=rows.filter(hasData).length;
    const summary=tr('全部采集','All captures')+' · '+count+'/'+rows.length+' '+tr('含计数器，活跃率不等于 MFU','with counters. Activity differs from MFU');
    const failures=errors.length?`<span class="hw-warning" title="${esc(errors.map(r=>r.id).join('\n'))}">${tr('无法读取','Unreadable')} · ${errors.length}</span>`:'';
    const note=`<span>${summary} ${failures}</span>`;
    if(!rows.length) return {note,html:`<div class="pa-blank">${tr('暂无硬件计数器。可用 --profile-dir 指定采集目录。','No counters available. Supply a capture directory with --profile-dir.')}</div>`};
    const columns=[
      ['version',tr('版本','Version'),r=>r.version],['case','Shape',r=>r.case],['kernel','Kernel',short],
      ...pipes.map(([k,label])=>[k,label,r=>val(r,k),'%',r=>hint(r,k)]),
    ];
    for(const engine of ['aic','aiv']) for(const metric of ['gbps','l2']) for(const op of ['read','write']) {
      const key=[engine,op,metric].join('_');
      const what=op==='read'?tr('读','read'):tr('写','write');
      const l2=metric==='l2';
      const label=engine.toUpperCase()+(l2?' L2 '+what+tr('命中',' hit'):' '+what+' GB/s');
      columns.push([key,label,r=>r.extras?.[key],l2?'%':'GB/s',()=>l2?
        'L2Cache.csv · mean('+engine+'_'+op+'_hit_rate(%))':'Memory.csv · Σ '+engine+'_main_mem_'+op+'_bw(GB/s)']);
    }
    columns.push(['id',tr('采集记录','Capture'),r=>r.id]);
    const order=columns.find(([key])=>key===sort);
    if(order) rows.sort((a,b)=>{
      const x=order[2](a),y=order[2](b);
      if(x==null||y==null) return Number(x==null)-Number(y==null);
      return (desc?-1:1)*(typeof x==='number'?x-y:x.localeCompare(y,'en',{numeric:true}));
    });
    const head=columns.map(([key,label])=>`<th aria-sort="${key!==sort?'none':desc?'descending':'ascending'}">
      <button type="button" data-hw-sort="${key}">${esc(label)}${key===sort?(desc?' ↓':' ↑'):''}</button></th>`).join('');
    function cell(r,[key,,get,unit,explain]) {
      const v=get(r);
      if(unit) {
        if(!Number.isFinite(v)) return `<td title="${missing()}">—</td>`;
        const value=unit==='%'?`<span class="rf-meter" style="--bar:${v}%">${pct(v)}</span>`:v.toFixed(2);
        return `<td title="${esc(explain(r))}">${value}</td>`;
      }
      const meta=[r.id,r.device,r.kernel,r.route,r.lengths?.length?'T='+r.lengths.join(' + '):'',r.mark_group,
        r.source,kind(r),r.source_sha256,r.generated_sha256,r.timeline_loss?tr('时间线有丢包','Timeline data loss'):''].filter(Boolean);
      const tag=key==='kernel'&&(r.instrumented||!hasData(r))?` <small>${kind(r)}</small>`:'';
      return `<td title="${esc(meta.join('\n'))}">${esc(v)}${tag}</td>`;
    }
    const body=rows.map(r=>`<tr>${columns.map(c=>cell(r,c)).join('')}</tr>`).join('');
    return {note,html:`<div class="rf-scroll rf-table hw-table"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`};
  }
  function section(oh,details,note='') {
    const data=selected?render(oh):null;
    const tab=(id,label,active)=>`<button type="button" data-hw-tab="${id}" aria-pressed="${active}">${label}</button>`;
    return `<div class="rf-section hw-section"><div class="rf-title"><div class="rf-switch">
      ${tab('details',tr('性能明细','Performance details'),!selected)}
      ${tab('hardware',tr('硬件利用率','Hardware utilization'),selected)}</div>
      <span data-hw-details ${selected?'hidden':''}>${note}</span><span data-hw-note ${selected?'':'hidden'}>${data?.note||''}</span></div>
      <div data-hw-details ${selected?'hidden':''}>${details}</div>
      <div data-hw-counters ${selected?'':'hidden'}>${data?.html||''}</div></div>`;
  }
  function bind(host) {
    host.addEventListener('click',event=>{
      const control=event.target.closest('button[data-hw-tab],button[data-hw-sort]');
      if(!control) return;
      const box=control.closest('.hw-section');
      const {hwTab,hwSort}=control.dataset;
      if(hwTab) {
        selected=hwTab==='hardware';
        const hash=selected?'#performance/hardware':'#performance/roof';
        if(location.hash!==hash) history.replaceState(null,'',hash);
      } else {
        desc=sort===hwSort?!desc:!['version','case','kernel','id'].includes(hwSort);
        sort=hwSort;
      }
      for(const tab of box.querySelectorAll('[data-hw-tab]')) tab.setAttribute('aria-pressed',String((tab.dataset.hwTab==='hardware')===selected));
      for(const item of box.querySelectorAll('[data-hw-details]')) item.hidden=selected;
      const counters=box.querySelector('[data-hw-counters]'), note=box.querySelector('[data-hw-note]');
      counters.hidden=note.hidden=!selected;
      if(!selected) return;
      const data=render(ohData()), left=counters.firstElementChild?.scrollLeft||0;
      counters.innerHTML=data.html;
      note.innerHTML=data.note;
      counters.firstElementChild.scrollLeft=left;
      if(hwSort) counters.querySelector('[aria-sort]:not([aria-sort="none"]) button')?.focus({preventScroll:true});
    });
  }
  return {render,captures,section,bind,show:on=>{selected=on;}};
})();
