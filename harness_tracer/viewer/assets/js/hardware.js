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
  const kind=r=>r.source==='InstrTimeline'?'InstrTimeline':!hasData(r)?missing():r.instrumented?tr('插桩','Instrumented'):tr('常规','Regular');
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
    if(m.samples) return k+' · '+tr('中位数','Median')+' · n='+m.samples+' · '+pct(m.avg);
    const stat=m.count?tr('有效块数 ','Valid blocks ')+m.count+' · min '+pct(m.low)+' · max '+pct(m.high):'';
    return [r.source,k+'  '+m.avg+'%',m.count?'mean('+k+'_ratio) × 100':null,stat].filter(Boolean).join('\n');
  }
  const pipes=[...primary,['aic_mte1','AIC MTE1'],['aic_mte3','AIC MTE3'],['aic_fixpipe','FixPipe'],
    ['aic_scalar','AIC Scalar'],['aiv_scalar','AIV Scalar']];
  const natural=(a,b)=>String(a).localeCompare(String(b),'en',{numeric:true});
  const fresh=()=>({version:[],shape:[],kernel:[],empty:false});
  let filters=fresh(), storageKey, panel='', selected=false, sort='', desc=false;
  const expanded=new Set();
  function restore(oh) {
    const key='tracer.tables.'+JSON.stringify([oh.project?.project_id,oh.tilelang_measurements?.rows?.[0]?.generation]);
    if(key===storageKey) return;
    filters=fresh();
    panel=sort='';
    expanded.clear();
    storageKey=key;
    try {
      const saved=JSON.parse(sessionStorage.getItem(key));
      for(const k of ['version','shape','kernel']) {
        if(Array.isArray(saved?.[k])) filters[k]=saved[k].filter(v=>typeof v==='string');
      }
      filters.empty=saved?.empty===true;
    } catch {} // Offline viewers may have no storage.
  }
  const includes=(field,value)=>!filters[field].length || filters[field].includes(value);
  function matches(oh,v,shape) {
    restore(oh);
    return includes('version',v)&&includes('shape',shape);
  }
  function versionKey(oh,id,label) {
    const n=oh.candidates?.[id]?.version_number;
    return n==null?label:'C'+n;
  }
  function toolbar(oh,rows,detailRows) {
    const fields=[['version',tr('版本','Version')],['shape','Shape']];
    if(selected) fields.push(['kernel','Kernel']);
    const all=tr('全部','All');
    const buttons=fields.map(([key,label])=>{
      const vals=filters[key], active=panel===key;
      const caption=vals.length>2?vals.slice(0,2).join(', ')+' +'+(vals.length-2):vals.join(', ')||all;
      return `<button type="button" data-hw-field="${key}" aria-expanded="${active}" class="${vals.length?'hw-on':''}"
        title="${esc(vals.join(', '))}">${label}　<b>${esc(caption)}</b> ▾</button>`;
    }).join('');
    let list='';
    if(fields.some(([key])=>key===panel)) {
      const choices=rows.map(r=>panel==='version'?r.version:panel==='shape'?r.case:short(r));
      if(panel!=='kernel') choices.push(...detailRows.map(row=>row[panel]));
      const values=[...new Set([...choices,...filters[panel]])].sort(natural);
      const option=v=>`<button type="button" data-hw-value="${esc(v)}" aria-pressed="${v?filters[panel].includes(v):!filters[panel].length}">${esc(v||all)}</button>`;
      list=`<div class="hw-options">${option('')}${values.map(option).join('')}
        <button type="button" data-hw-field="${panel}">${tr('完成','Done')}</button></div>`;
    }
    return `<div class="hw-filters">${buttons}
      ${selected?`<button type="button" data-hw-empty aria-pressed="${filters.empty}">${filters.empty?'✓ ':''}${tr('含无计数器记录','Include missing counters')}</button>`:''}
      <button type="button" data-hw-reset>${tr('重置','Reset')}</button></div>${list}`;
  }

  function median(values) {
    const nums=values.filter(Number.isFinite).sort((x,y)=>x-y);
    if(!nums.length) return null;
    return (nums[nums.length>>1]+nums[(nums.length-1)>>1])/2;
  }
  function lengthLabel(r) {
    const lengths=r.lengths;
    if(!lengths?.length) return '—';
    return lengths.length>1 && lengths.every(n=>n===lengths[0])?
      lengths.length+' × '+lengths[0]:lengths.join(' + ');
  }
  // Collapse related captures for navigation. Only pool repeated measurements
  // of the same build, marker group, source and block configuration.
  function grouped(rows) {
    const buckets=new Map();
    for(const r of rows) {
      const id=r.candidate_id||r.source_sha256||r.id;
      const key=JSON.stringify([id,r.case,r.kernel,r.stage,r.lengths,r.device,r.route]);
      if(!buckets.has(key)) buckets.set(key,[]);
      buckets.get(key).push(r);
    }
    return [...buckets].map(([key,records])=>{
      records.sort((a,b)=>Number(hasData(b))-Number(hasData(a))||
        Number(!!a.instrumented)-Number(!!b.instrumented)||natural(a.id,b.id));
      const first=records[0];
      const signature=r=>JSON.stringify([r.source,r.source_sha256,r.generated_sha256,r.counts,!!r.instrumented,r.mark_group]);
      const same=hasData(first)&&first.lengths?.length&&first.device&&first.kernel!=='—'&&
        (!first.instrumented||first.mark_group)?records.filter(r=>hasData(r)&&signature(r)===signature(first)):[first];
      const result={...first,records,key,repeats:same.length};
      if(same.length>1) {
        result.ratios={};
        result.extras={};
        for(const [k] of pipes) {
          const values=same.map(r=>val(r,k)).filter(Number.isFinite);
          if(values.length) result.ratios[k]={avg:median(values),samples:values.length};
        }
        for(const k of new Set(same.flatMap(r=>Object.keys(r.extras||{})))) {
          result.extras[k]=median(same.map(r=>r.extras?.[k]));
        }
      }
      return result;
    });
  }
  function render(oh,all=captures(oh)) {
    restore(oh);
    const errors=(oh.hardware_profiles||[]).filter(r=>r.error);
    const matched=all.filter(r=>matches(oh,r.version,r.case)&&includes('kernel',short(r)));
    const count=matched.filter(hasData).length;
    const rows=grouped(matched.filter(r=>filters.empty||hasData(r)));
    const summary=tr(`${rows.length} 组 · ${count}/${matched.length} 份含计数器 · 优先常规采集`,
      `${rows.length} groups · ${count}/${matched.length} with counters · Regular captures first`);
    const failures=errors.length?`<span class="hw-warning" title="${esc(errors.map(r=>r.id).join('\n'))}">${tr('无法读取','Unreadable')} · ${errors.length}</span>`:'';
    const note=`<span title="${tr('流水线活跃率不同于 MFU。同组优先显示常规采集，同口径多次测量显示中位数。','Pipeline activity differs from MFU. Medians use compatible repeats only.')}">${summary} ${failures}</span>`;
    if(!rows.length) {
      const msg=!all.length?tr('暂无硬件计数器。可用 --profile-dir 指定采集目录。','No counters available. Supply a capture directory with --profile-dir.'):
        matched.length?tr('仅有无计数器记录，勾选「含无计数器记录」查看。','Enable missing counters to see these captures.'):
        tr('没有匹配的采集，请调整筛选条件。','No matching captures. Adjust the filters.');
      return {note,html:`<div class="pa-blank">${msg}</div>`};
    }
    const columns=[
      ['version',tr('版本','Version'),r=>r.version],['case','Shape',r=>r.case],['kernel','Kernel',short],
      ['length',tr('实际长度','Lengths'),lengthLabel],['capture',tr('采集','Capture'),r=>kind(r)],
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
    rows.sort((a,b)=>natural(a.version,b.version)||natural(a.case,b.case)||natural(short(a),short(b))||natural(lengthLabel(a),lengthLabel(b)));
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
      let content=esc(v);
      if(key==='capture') {
        if(r.mark_group) content+=' · '+esc(r.mark_group);
        if(r.repeats>1) content+=` · ${tr('中位数','Median')} ×${r.repeats}`;
        if(r.records?.length>1) {
          const open=expanded.has(r.key);
          content=`<button type="button" data-hw-expand="${esc(r.key)}" aria-expanded="${open}">${open?'▾':'▸'} ${r.records.length}</button> ${content}`;
        }
      }
      if(key==='id'&&r.repeats>1) content=tr('展开查看原始记录','Expand for raw captures');
      return `<td title="${esc(meta.join('\n'))}">${content}</td>`;
    }
    const line=(r,raw)=>`<tr class="${raw?'hw-raw':''}">${columns.map(c=>cell(r,c)).join('')}</tr>`;
    const body=rows.map(r=>line(r,false)+(expanded.has(r.key)&&r.records.length>1?r.records.map(q=>line(q,true)).join(''):'')).join('');
    return {note,html:`<div class="rf-scroll rf-table hw-table"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`};
  }
  let facets=[];
  function section(oh,details,note='',detailRows=null) {
    restore(oh);
    facets=detailRows;
    const rows=captures(oh);
    const data=selected?render(oh,rows):null;
    const tab=(id,label,active)=>`<button type="button" data-hw-tab="${id}" aria-pressed="${active}">${label}</button>`;
    return `<div class="rf-section hw-section"><div class="rf-title"><div class="rf-switch">
      ${tab('details',tr('性能明细','Performance details'),!selected)}
      ${tab('hardware',tr('硬件利用率','Hardware utilization'),selected)}</div>
      <span data-hw-details ${selected?'hidden':''}>${note}</span><span data-hw-note ${selected?'':'hidden'}>${data?.note||''}</span></div>
      <div data-hw-bar>${selected||facets?toolbar(oh,rows,facets||[]):''}</div>
      <div data-hw-details ${selected?'hidden':''}>${details}</div>
      <div data-hw-counters ${selected?'':'hidden'}>${data?.html||''}</div></div>`;
  }
  function bind(host) {
    host.addEventListener('click',event=>{
      const control=event.target.closest('button[data-hw-tab],button[data-hw-sort],button[data-hw-expand],button[data-hw-field],button[data-hw-value],button[data-hw-empty],button[data-hw-reset]');
      if(!control) return;
      const box=control.closest('.hw-section');
      const {hwTab,hwSort,hwExpand,hwField,hwValue,hwEmpty,hwReset}=control.dataset;
      const oh=ohData();
      restore(oh);
      if(hwField || hwValue!==undefined || hwReset!==undefined || hwEmpty!==undefined) {
        if(hwField) panel=panel===hwField?'':hwField;
        else if(hwReset!==undefined) {
          filters=fresh(); panel=sort=''; expanded.clear();
        } else if(hwEmpty!==undefined) filters.empty=!filters.empty;
        else if(panel) {
          const current=filters[panel];
          filters[panel]=!hwValue?[]:current.includes(hwValue)?current.filter(v=>v!==hwValue):current.concat(hwValue);
        }
        try {sessionStorage.setItem(storageKey,JSON.stringify(filters));} catch {}
        if(hwField) {
          box.querySelector('[data-hw-bar]').innerHTML=toolbar(oh,captures(oh),facets||[]);
        } else renderMatrix();
        const selector=hwField?`[data-hw-field="${hwField}"]`:hwReset!==undefined?'[data-hw-reset]':hwEmpty!==undefined?'[data-hw-empty]':null;
        const target=selector?host.querySelector(selector):[...host.querySelectorAll('[data-hw-value]')].find(b=>b.dataset.hwValue===hwValue);
        target?.focus({preventScroll:true});
        return;
      }
      if(hwTab) {
        selected=hwTab==='hardware';
        panel='';
        const hash=selected?'#performance/hardware':'#performance/roof';
        if(location.hash!==hash) history.replaceState(null,'',hash);
        const bar=box.querySelector('[data-hw-bar]');
        if(bar) bar.innerHTML=selected||facets?toolbar(oh,captures(oh),facets||[]):'';
      } else if(hwExpand) {
        if(expanded.has(hwExpand)) expanded.delete(hwExpand);
        else expanded.add(hwExpand);
      } else {
        desc=sort===hwSort?!desc:!['version','case','kernel','length','capture','id'].includes(hwSort);
        sort=hwSort;
      }
      for(const tab of box.querySelectorAll('[data-hw-tab]')) tab.setAttribute('aria-pressed',String((tab.dataset.hwTab==='hardware')===selected));
      for(const item of box.querySelectorAll('[data-hw-details]')) item.hidden=selected;
      const counters=box.querySelector('[data-hw-counters]'), note=box.querySelector('[data-hw-note]');
      counters.hidden=note.hidden=!selected;
      if(!selected) return;
      const data=render(oh), left=counters.firstElementChild?.scrollLeft||0, top=counters.firstElementChild?.scrollTop||0;
      counters.innerHTML=data.html;
      note.innerHTML=data.note;
      counters.firstElementChild.scrollLeft=left;
      if(hwExpand) {
        counters.firstElementChild.scrollTop=top;
        [...counters.querySelectorAll('[data-hw-expand]')].find(b=>b.dataset.hwExpand===hwExpand)?.focus({preventScroll:true});
      }
      if(hwSort) counters.querySelector('[aria-sort]:not([aria-sort="none"]) button')?.focus({preventScroll:true});
    });
  }
  return {render,captures,section,bind,matches,versionKey,grouped,show:on=>{selected=on;}};
})();
