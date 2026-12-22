// The top two plots describe the benchmark. Kernel counters are independent
// diagnostic captures and must never supply timings or change the ranking.
const versionHistory = (function(){
  const tr=viewerText;
  const finite=Number.isFinite;
  const fmt=(n,u='')=>finite(n)?(n!==0&&Math.abs(n)<.01?Number(n.toPrecision(2)):n.toFixed(2))+u:'—';
  const natural=(a,b)=>a.localeCompare(b,'en',{numeric:true});
  const x=(i,n)=>100*(i+.5)/n;
  const share=(rate,peak)=>finite(rate)&&rate>=0&&finite(peak)&&peak>0?100*rate/peak:null;
  const label=v=>v.label.match(/^C\d+(?= |$)/)?.[0]||v.label;
  const initial=()=>({shape:'',kernel:'',mark:'',engine:'aic',pin:null});
  let ui=initial(),scope,context,model;

  function compatible(r,p) {
    if(!p || !p.series.id || r.candidate_id!==p.series.id || r.case!==p.shape.name) return false;
    if(['paired','observation','target','best'].includes(p.series.role)) return false;
    // A shortened diagnostic can reuse the full case name. Require a matching
    // input on every contributing trial, or its explicit evaluation ID.
    return p.samples.every(s=>{
      const row=s.item.row;
      const device=row?.device || s.p?.resolved_variant || s.p?.device;
      const lengths=row?.case_settings?.[r.case]?.lengths;
      if(r.device && device && r.device!==device) return false;
      if(r.evaluation_id && row?.evaluation_id!==r.evaluation_id) return false;
      if(r.lengths?.length && lengths?.length)
        return !!device && !!r.device && JSON.stringify(lengths)===JSON.stringify(r.lengths);
      return !!r.evaluation_id && row?.evaluation_id===r.evaluation_id;
    });
  }
  const kernelKey=r=>JSON.stringify([r.kernel,r.stage||'']);
  const markKey=r=>r.instrumented?'mark:'+(r.mark_group||r.id):'regular';
  function collect(ctx) {
    const versions=ctx.versions.filter(v=>!['target','best','paired'].includes(v.role));
    const byCase=new Map();
    for(const r of hardwareView.captures(ctx.oh)) {
      if(!r.candidate_id || !Object.values(r.ratios||{}).some(m=>finite(m.avg))) continue;
      if(!byCase.has(r.case)) byCase.set(r.case,[]);
      byCase.get(r.case).push(r);
    }
    const choices=ctx.shapes.map(shape=>{
      const columns=versions.map(v=>({v,p:shape.points.get(v.sid)}));
      const captures=byCase.get(shape.name)||[];
      const kernels=new Map();
      columns.forEach(({p},i)=>{
        for(const r of captures) {
          if(!compatible(r,p)) continue;
          const key=kernelKey(r);
          if(!kernels.has(key)) kernels.set(key,{key,name:r.stage||r.kernel,full:r.kernel,marks:new Map()});
          const marks=kernels.get(key).marks,mark=markKey(r);
          if(!marks.has(mark)) marks.set(mark,{key:mark,rows:new Map(),name:r.instrumented?
            tr('插桩','Instrumented')+' · '+(r.mark_group||r.id):tr('常规','Regular')});
          const rows=marks.get(mark).rows;
          if(!rows.has(i)) rows.set(i,[]);
          rows.get(i).push(r);
        }
      });
      const list=[...kernels.values()];
      const names=list.map(k=>k.name);
      for(const k of list) {
        if(names.indexOf(k.name)!==names.lastIndexOf(k.name)) k.name=k.full;
        k.options=[...k.marks.values()].sort((a,b)=>Number(b.key==='regular')-Number(a.key==='regular')||
          b.rows.size-a.rows.size||natural(a.name,b.name));
      }
      const score=k=>k.options[0].rows.size+(k.marks.has('regular')?versions.length:0);
      list.sort((a,b)=>score(b)-score(a)||natural(a.name,b.name));
      return {shape,columns,kernels:list,score:list.length?score(list[0]):0};
    });
    const current=choices.find(s=>s.shape.key===ui.shape) ||
      choices.reduce((best,s)=>!best||s.score>best.score?s:best,null);
    if(!current || !versions.length) return null;
    const {shape,columns,kernels}=current;
    const kernel=kernels.find(k=>k.key===ui.kernel)||kernels[0];
    const mark=kernel?.marks.get(ui.mark)||kernel?.options[0];
    ui.shape=shape.key;
    ui.kernel=kernel?.key||'';
    ui.mark=mark?.key||'';
    for(const [i,c] of columns.entries()) {
      const rows=mark?.rows.get(i)||[];
      // Keep different routes and builds separate. Ambiguous matches stay blank.
      const groups=hardwareView.grouped(rows);
      if(groups.length===1 && groups[0].repeats===rows.length) c.capture=groups[0];
      else if(rows.length) c.ambiguous=true;
    }
    return {choices,shape,columns,kernels,kernel,mark};
  }

  function metrics(m) {
    const line=(name,color,get,unit='%',dash=false)=>({name,color,unit,dash,values:m.columns.map(get)});
    const pipe=(label,color,key)=>line(label,color,c=>c.capture?.ratios[key]?.avg);
    const memory=(label,color,key,l2)=>line(label,color,c=>c.capture?.extras?.[ui.engine+'_'+key],l2?'%':' GB/s',l2);
    const cube=m.columns.some(c=>String(c.p?.p?.engine).toLowerCase()==='cube');
    return [
      [tr('实测时延','Latency'),'μs',[line(tr('时延','Latency'),'blue',c=>c.p?.duration,' μs')]],
      [tr('有效利用率','Effective utilization'),'%',[
        line('HBM MBU','teal',c=>share(c.p?.gbps,c.p?.bw)),
        line(cube?'Cube MFU':'MFU','amber',c=>share(c.p?.y,c.p?.peak),'%',true)]],
      [tr('计算流水线','Compute activity'),'%',[
        pipe('Cube','amber','aic_cube'),pipe('Vector','blue','aiv_vec')]],
      [tr('搬运流水线','Transfer activity'),'%',[
        pipe('AIC MTE2','blue','aic_mte2'),pipe('AIV MTE2','teal','aiv_mte2'),pipe('AIV MTE3','purple','aiv_mte3')]],
      [tr('存储系统','Memory')+' · '+ui.engine.toUpperCase(),'GB/s',[
        memory(tr('主存读','Read'),'blue','read_gbps'),memory(tr('主存写','Write'),'teal','write_gbps'),
        memory(tr('L2 读命中','L2 read hit'),'amber','read_l2',true),
        memory(tr('L2 写命中','L2 write hit'),'purple','write_l2',true)]]
    ];
  }
  function ceiling(value) {
    if(!(value>0)) return 1;
    const base=10**Math.floor(Math.log10(value));
    return base*([1,1.5,2,2.5,3,4,5,6,8,10].find(t=>t*base>=value)||10);
  }
  function chart([title,unit,lines],index,m) {
    const count=m.columns.length;
    const max=Math.max(0,...lines.filter(l=>l.unit.trim()===unit).flatMap(l=>l.values.filter(finite)));
    const limit=unit==='%'?Math.max(100,Math.ceil(max/10)*10):ceiling(max);
    const tick=v=>Number(v.toPrecision(3));
    const axis=(top,side)=>`<div class="vh-axis vh-${side}"><span>${tick(top)}</span><span>${tick(top/2)}</span><span>0</span></div>`;
    const legend=lines.map(l=>{
      l.idx=m.lines.push(l)-1;
      return `<span class="vh-legend vh-${l.color}${l.dash?' vh-dash':''}">${esc(l.name)}
        <b data-vh-read="${l.idx}">${fmt(l.values[m.index],l.unit)}</b></span>`;
    }).join('');
    let has=false;
    const traces=lines.map(l=>{
      const scale=l.unit==='%' && unit!=='%'?100:limit;
      let path='',dots='',connect=false;
      l.values.forEach((v,i)=>{
        if(!finite(v)) {connect=false;return;}
        has=true;
        const a=x(i,count), b=100-100*v/scale;
        path+=(connect?'L':'M')+a+' '+b;
        connect=true;
        dots+=`<i style="left:${a}%;top:${b}%"></i>`;
      });
      return `<div class="vh-trace vh-${l.color}${l.dash?' vh-dash':''}">
        <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none"><path d="${path}" vector-effect="non-scaling-stroke"/></svg>${dots}</div>`;
    }).join('');
    const right=unit==='GB/s';
    const msg=index<2?tr('暂无可计算的指标','Metric unavailable'):tr('该范围没有匹配的硬件计数器','No matching counters in this scope');
    return `<section class="vh-chart"><div class="vh-heading"><strong>${index+1}　${title}</strong>
      <span data-vh-current>${esc(label(m.columns[m.index].v))}</span><small>${right?tr('左轴 GB/s · 右轴 %','Left GB/s · right %'):unit}</small>${legend}</div>
      <div class="vh-row">${axis(limit,'left')}<div class="vh-track" data-vh-track>
      ${traces}${has?'':`<span class="vh-blank">${msg}</span>`}
      <div class="vh-rule"></div></div>${right?axis(100,'right'):''}</div></section>`;
  }

  function status(m) {
    const c=m.columns[m.index],r=c.capture;
    const info=r?(r.repeats>1?tr('中位数','Median')+' ×'+r.repeats:r.id):
      !c.p?tr('未评测','No evaluation'):c.ambiguous?tr('多组采集，无法合并','Incompatible captures'):
      tr('无匹配采集','No matching capture');
    return [c.v.label,info,ui.pin!=null?tr('已锁定 · 点击解锁','Pinned · click to release'):
      tr('悬停查看 · 点击锁定','Hover to inspect · click to pin')].filter(Boolean).join('  ·  ');
  }
  function render(ctx) {
    context=ctx;
    const key=JSON.stringify([ctx.oh.project?.project_id,ctx.set.key]);
    if(scope!==key) {scope=key;ui=initial();}
    const m=model=collect(ctx);
    if(!m) return `<div class="vh-note">${tr('暂无可比较版本','No comparable versions')}</div>`;
    m.lines=[];
    m.index=m.columns.findIndex(c=>c.v.sid===ui.pin);
    if(m.index<0) {
      ui.pin=null;
      m.index=m.columns.findLastIndex(c=>c.capture);
      if(m.index<0) m.index=Math.max(0,m.columns.findLastIndex(c=>c.p));
    }
    const n=m.columns.length;
    const select=(title,key,items)=>`<label>${title} <select data-vh="${key}" ${items.length<2?'disabled':''}>
      ${items.length?items.map(([id,name])=>`<option value="${esc(id)}" ${id===ui[key]?'selected':''}>${esc(name)}</option>`).join(''):'<option>—</option>'}</select></label>`;
    const choices=m.choices.map(({shape:s,columns,kernels})=>[s.key,
      (s.name||s.short)+(m.choices.some(o=>o.shape!==s&&o.shape.name===s.name)?' · '+s.short:'')+
      ' · '+columns.filter(c=>c.p).length+'/'+n+(kernels.length?' · PMU':'')]);
    const filters=select('Shape','shape',choices)+select('Kernel','kernel',m.kernels.map(k=>[k.key,k.name]))+
      select(tr('采集','Capture'),'mark',(m.kernel?.options||[]).map(o=>[o.key,o.name+' · '+o.rows.size+'/'+n]))+
      select(tr('存储','Memory'),'engine',[['aic','AIC'],['aiv','AIV']]);
    const ticks=m.columns.map(({v},i)=>`<button type="button" title="${esc(v.label)}" data-vh-index="${i}"
        aria-pressed="${ui.pin===v.sid}" class="${i===m.index?'current':''}">${esc(label(v))}</button>`).join('');
    const note=tr('前两图按所选范围计时。MBU（BWU）= 模型流量 ÷ 时延 ÷ 峰值带宽，MFU = 运算量 ÷ 时延 ÷ 峰值算力。后三图来自独立的 Kernel 采集。缺测处断线。',
      'MBU (BWU) = modeled bytes / time / peak bandwidth. MFU = operations / time / peak compute. The last three charts use independent kernel profiles. Gaps mean missing data.');
    return `<div class="vh-panel" style="--vh-x:${x(m.index,n)}%">
      <div class="vh-tools">${filters}</div><div class="vh-note">${note}</div>
      <div class="vh-status" data-vh-source>${esc(status(m))}</div>
      <div class="vh-scroll"><div style="min-width:${n*55+112}px">
        <div class="vh-ticks">${ticks}</div>
        ${metrics(m).map((series,i)=>chart(series,i,m)).join('')}
        <div class="vh-ticks">${ticks}</div>
      </div></div></div>`;
  }

  function bind(el) {
    el.addEventListener('change',e=>{
      const key=e.target.dataset.vh;
      if(!['shape','kernel','mark','engine'].includes(key)) return;
      const panel=e.target.closest('.vh-panel');
      const left=panel.querySelector('.vh-scroll').scrollLeft;
      ui[key]=e.target.value;
      panel.outerHTML=render(context);
      const next=el.querySelector('.vh-panel');
      next.querySelector('.vh-scroll').scrollLeft=left;
      next.querySelector(`[data-vh="${key}"]`).focus({preventScroll:true});
    });
    el.addEventListener('keydown',e=>{
      if(e.key!=='Escape' || ui.pin==null) return;
      el.querySelector('.vh-ticks .current')?.click();
    });
    function inspect(e) {
      const panel=e.target.closest('.vh-panel');
      if(!panel||!model) return;
      const button=e.target.closest('[data-vh-index]'),track=e.target.closest('[data-vh-track]');
      if(!button&&!track) return;
      const m=model,n=m.columns.length;
      let i;
      if(button) i=Number(button.dataset.vhIndex);
      else {
        const rect=track.getBoundingClientRect();
        if(!rect.width) return;
        i=Math.max(0,Math.min(n-1,Math.floor(n*(e.clientX-rect.left)/rect.width)));
      }
      if(e.type==='click') ui.pin=ui.pin===m.columns[i].v.sid?null:m.columns[i].v.sid;
      else if(ui.pin!=null || i===m.index) return;
      m.index=i;
      panel.style.setProperty('--vh-x',x(i,n)+'%');
      panel.querySelector('[data-vh-source]').textContent=status(m);
      for(const b of panel.querySelectorAll('[data-vh-current]')) b.textContent=label(m.columns[i].v);
      for(const b of panel.querySelectorAll('[data-vh-read]')) {
        const l=m.lines[b.dataset.vhRead];
        b.textContent=fmt(l.values[i],l.unit);
      }
      for(const b of panel.querySelectorAll('[data-vh-index]')) {
        const current=Number(b.dataset.vhIndex)===i;
        b.classList.toggle('current',current);
        b.setAttribute('aria-pressed',String(current&&ui.pin!=null));
      }
    }
    for(const type of ['pointermove','click','focusin']) el.addEventListener(type,inspect);
  }
  function locate(panel,p) {
    if(!panel || !p || !model.columns.some(c=>c.v.sid===p.series.sid)) return;
    ui.shape=p.shape.key;
    ui.pin=p.series.sid;
    const parent=panel.parentElement;
    panel.outerHTML=render(context);
    const tick=parent.querySelector('.vh-ticks .current');
    tick?.scrollIntoView?.({block:'nearest',inline:'center'});
  }
  return {render,bind,locate};
})();


const rooflineView = (function(){
  const tr=viewerText, {pos,text,compare,avg}=rooflineData;
  const defaults=()=>({key:'',base:'',active:'',modes:[],batches:[],hide:[],view:'physical',
    sort:'',desc:false,relative:false,labels:true,lines:true,gaps:true,fit:true,fitRange:null,zoom:null,pin:null,showAll:false});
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
  const basis=s=>s.basis==='calibrated'?tr('实测校准','Calibrated'):s.model.budget?tr('项目预算','Project model'):
    s.model.declared?tr('外部模型','Declared model'):s.model.nominal?tr('标称模型','Nominal model'):tr('目录模型','Catalog model');
  function configure(sets,oh,focus) {
    const set=sets.find(s=>s.key===ui.key) || sets.find(s=>focus && s.series.has('c:'+focus)) ||
      sets.find(s=>!s.kernel && s.status==='official') || sets.find(s=>!s.kernel && s.status==='diagnostic') || sets[0];
    if(ui.key!==set.key) {
      ui={...defaults(),view:ui.view,key:set.key};
    }
    const {cases}=set;
    cases.forEach((s,i)=>s.i=i);
    const on=v=>v.role==='observation'||!ui.hide.includes(v.sid);
    if(!set.versions.some(on)) ui.hide=[];
    const versions=set.versions.filter(on);
    const candidates=versions.filter(v=>!['best','target','observation'].includes(v.role));
    const complete=candidates.filter(v=>cases.every(s=>pos(s.points.get(v.sid)?.duration)));
    const ordinary=v=>!v.id || !controlRole(v.id,oh);
    const active=candidates.find(v=>v.sid===ui.active) || candidates.find(v=>v.id && v.id===focus) ||
      candidates.find(v=>v.role==='current') || complete.filter(ordinary).at(-1) || candidates.filter(ordinary).at(-1) || candidates.at(-1);
    const base=set.versions.find(v=>v.role==='baseline') || candidates.find(v=>v!==active) || active;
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
      const color=kind==='extra'?'var(--rf-history)':`var(--rf-${kind})`;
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
    return {sets,set,oh,shapes,modes,batches,base,active,candidates,versions,visible,canPlot,pointIndex,style,modeColor,selected,
      summary,fmt,pct,describe,bandwidth,keyOf,ui,width:940,height:482};
  }
  const glyph=v=>`<svg width="16" height="16" viewBox="-8 -8 16 16" aria-hidden="true">${rooflinePlot.marker(ctx.style(v).kind,ctx.style(v).color,4.7)}</svg>`;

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
  function controls() {
    const {set,versions}=ctx;
    const scopeName=s=>{
      const group=s.status==='probe'?tr('局部试验','Partial trials'):
        s.versions.every(v=>v.role==='baseline')?tr('冻结基线','Frozen baseline'):
        s.status==='official'?tr('完整评测','Full evaluations'):basis(s);
      return [group,s.kernel?'Kernel':'',s.cases.length+' Shape',s.versions.length+tr(' 版',' versions')].filter(Boolean).join(' · ');
    };
    const names=ctx.sets.map(scopeName);
    const scope=ctx.sets.length>1
      ?choose('scopeIndex',tr('范围','Scope'),names.map((name,i)=>[String(i),names.indexOf(name)===names.lastIndexOf(name)?name:name+' · #'+(i+1)]),String(ctx.sets.indexOf(set)))
      :set.status==='probe'?`<small>${esc(scopeName(set))}</small>`:'';
    const many=set.versions.length>12;
    const chips=set.versions.filter(v=>v.role!=='observation').map(v=>{
      const name=v.label.match(/^C[0-9]+(?= |$)/)?.[0] || v.label;
      const enabled=versions.includes(v);
      return button('variant',v.sid,esc(name),enabled,
        `title="${esc(v.label)}" style="color:${ctx.style(v).color}" ${enabled && versions.length===1?'disabled':''}`);
    }).join('');
    const legend=`<div class="rf-row rf-legend">${chips}</div>`;
    const picker=many?`<details class="rf-picker"><summary>${tr('版本','Versions')}　${versions.length} / ${set.versions.length} ▾</summary>
      <div class="rf-panel"><div class="rf-row"><input type="search" class="rf-filter" placeholder="${tr('编号或名称 · 回车定位','ID or name · Enter to pin')}">
      ${button('all','',tr('全部','All'))}${button('recent','',tr('基线 + 最近 5','Base + last 5'))}</div>${legend}</div></details>
      <span class="rf-key">${tr('历史','History')}</span>`:legend;
    const checks=[['lines',tr('连线','Lines')],['labels',tr('标注','Labels')]].map(([k,t])=>
      `<label><input type="checkbox" data-rf="${k}" ${ui[k]?'checked':''}>${t}</label>`).join('');
    return `<div class="rf-toolbar rf-compact"><div class="rf-row"><div class="rf-switch">
      ${button('view','physical','Roofline',ui.view==='physical',ctx.canPlot?'':'disabled')}
      ${button('view','latency',tr('延迟与达成率','Latency & attainment'),ui.view==='latency')}
      ${button('view','history',tr('版本演进','Version history'),ui.view==='history')}</div>
      ${scope}${picker}${ui.view==='physical'?`<div class="rf-checks">${checks}</div>`:''}
      ${button('export','',tr('导出 ↓','Export ↓'))}</div></div>`;
  }
  function chart() {
    const {set}=ctx;
    const mode=ui.view;
    const hasTarget=ctx.versions.some(v=>v.role==='target'),hasBest=ctx.versions.some(v=>v.role==='best');
    const hint=mode==='history'?tr('按版本顺序排列，断开处缺少同口径数据。','Ordered by version. Gaps mark missing data.'):
      mode==='latency'?tr('红线为模型下界，每个版本占一行。右侧数值取当前版。','Red tick marks the floor. One bar per version. Values show the current version.'):
      tr('拖框放大，双击恢复聚焦。悬停查看，单击锁定。','Drag to zoom, double-click to refocus. Hover to preview, click to pin.');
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
    const variant=(versions.length>12?[...versions].reverse():versions).map(a=>{
      const q=s.points.get(a.sid);
      if(!q) return '';
      const change=pos(b?.duration)&&pos(q.duration)&&q!==b?q.duration-b.duration:null;
      return `<button data-rf-p="${q.index}" class="${q===p?'current':''}" title="${esc(a.label)}">${glyph(a)}
        <span>${esc(a.label)}</span><b>${fmt(q.duration)}</b><span class="${mood(change)}">${delta(change)}</span><b>${pct(q.eff)}</b></button>`;
    }).join('');
    const options=ctx.shapes.map(shape=>{
      const q=shape.points.get(v.sid);
      return `<option value="${q?.index??''}"${shape===s?' selected':''}${q?'':' disabled'}>${esc(shape.short)}</option>`;
    }).join('');
    const costs=p.costs.map((c,i)=>bar(c.name,fmt(c.time_us,3),100*c.time_us/(p.floor||Math.max(1,...p.costs.map(c=>c.time_us))),
      p.floor===c.time_us?'var(--rf-red)':`var(--pa-${[1,5,6,7][i%4]})`,c.formula)).join('');
    const pmu=p.p.pmu,stats=counters(p);
    const meta=[pos(pmu?.frequency_mhz)?compact(pmu.frequency_mhz)+' MHz':'',pos(pmu?.min_us)?'min '+seconds(pmu.min_us):''].filter(Boolean);
    const pmuRows=stats.map(m=>bar(m.label,pct(m.value_pct),m.value_pct,'var(--rf-best)',m.source)).join('');
    const info=stats.length?`<div class="rf-mini"><strong>PMU</strong><span>${esc(meta.join(' · '))}</span></div><div class="rf-bars">${pmuRows}</div>`:'';
    const share=(value,peak)=>pos(value)&&pos(peak)?pct(100*value/peak,2):'—';
    const metrics=[
      [tr('延迟','Latency')+' μs',pos(p.duration)?fmt(p.duration):'—',tr('实测耗时','Duration')],
      ['MFU',share(p.y,p.peak),tr('等效算力 ÷ 峰值算力','Throughput / peak compute')],
      ['BWU',share(p.gbps,p.bw),tr('等效带宽 ÷ 峰值带宽','Bandwidth / peak bandwidth')],
      ['RF',pct(p.eff,2),tr('模型下界 ÷ 实测耗时','Modeled floor / duration')]
    ].map(([label,value,hint])=>`<div title="${esc(hint)}"><span>${label}</span><strong>${value}</strong></div>`).join('');
    const samples=p.samples.length;
    const source=v.role==='target'?tr('规划目标，未实测','Target, not measured'):samples>1?tr(`${samples} 轮延迟的中位数`, `Median across ${samples} trials`):
      p.p.series?.source || p.p.input_evidence?.duration_ms?.source || p.item.run;
    const id=v.role==='paired'?v.id:p.item.row?.candidate_id;
    const key=v.role!=='paired' && id ? measurementSelection(p.samples.map(s=>s.item.row)) : '';
    const code=esc(v.label.match(/^C[0-9]+(?= |$)/)?.[0] || v.label);
    const jumpTitle=esc(v.label+' · '+tr('打开演进图','Open DAG'));
    const version=id && ctx.oh.candidates?.[id]?
      `<button class="rf-version-link" data-jump-attempt="${esc(id)}" data-measurement-key="${esc(key)}" title="${jumpTitle}" aria-label="${jumpTitle}">${code} ↗</button>`:
      `<span class="rf-version-link" title="${esc(v.label)}">${code}</span>`;
    return `<div class="rf-detail-head" style="--version-color:${style(v).color}">
      <select data-rf="shape" aria-label="Shape" title="${esc(s.short)}"${ctx.shapes.length===1?' disabled':''}>${options}</select>
      ${version}${button('unpin','',ui.pin?tr('解锁','Unpin'):tr('锁定','Pin'),!!ui.pin)}</div>
      <div class="rf-metrics">${metrics}</div>
      ${coordinates(p)}
      <div class="rf-variants"><div><span>${tr('版本','Version')}</span><span>μs</span><span>Δ μs</span><span>${tr('达成率','Reach')}</span></div>${variant}</div>
      <div class="rf-mini"><strong>${tr('下界预算','Time budget')} · μs</strong><span>${pos(p.floor)?'max  '+compact(p.floor):tr('依据不全','Incomplete')}</span></div>${costs}
      ${p.eff>100?`<div class="rf-warning">${tr('超过下界模型，请核对流量、时钟与计时范围。','Above model ceiling. Check traffic, clocks and timing scope.')}</div>`:''}
      ${info}<div class="rf-source" title="${esc(source)}">${esc(source || tr('来源未注明','Source unavailable'))}</div>`;
  }
  // A paired trial's ratio is candidate / baseline. Invert the median
  // ratio, never divide independently aggregated candidate and baseline times.
  function speedups() {
    const {versions,shapes,set,base}=ctx;
    const paired=!set.kernel && set.status!=='unverified' && versions.some(v=>
      v.role==='version' && shapes.some(s=>s.points.get(v.sid)?.samples.some(q=>pos(q.item.row?.cases?.[q.item.name]?.ratio))));
    const values=new Map();
    for(const v of versions) {
      const entries=[];
      const reference=paired?['baseline','paired'].includes(v.role):v===base;
      for(const s of shapes) {
        const p=s.points.get(v.sid);
        if(!p) continue;
        let speed=null, hint='';
        if(paired && v.role==='version') {
          const ratios=p.samples.map(q=>q.item.row?.cases?.[q.item.name]?.ratio);
          const ratio=sampleMedian(ratios);
          if(pos(ratio)) {
            speed=1/ratio;
            hint='1 / median('+ratios.map(compact).join(', ')+')';
          }
        } else if(!paired && !reference && !['probe','unverified'].includes(set.status) &&
                  ['version','current'].includes(v.role)) {
          const ref=s.points.get(base?.sid);
          if(pos(ref?.duration)&&pos(p.duration)) {
            speed=ref.duration/p.duration;
            hint=base.label+' · '+seconds(ref.duration)+' / '+seconds(p.duration);
          }
        }
        const entry={speed,hint,reference};
        entries.push(entry);
        values.set(p,entry);
      }
      if(!['probe','unverified'].includes(set.status) && entries.length && entries.length===shapes.length &&
        entries.every(e=>pos(e.speed))) {
        const overall=Math.exp(entries.reduce((sum,e)=>sum+Math.log(e.speed),0)/entries.length);
        for(const e of entries) e.overall=overall;
      }
    }
    return {values,paired};
  }
  function fields(p,stats) {
    const {input,costs,shape:s}=p;
    const v=p.series;
    const row=(k,l,n,html,t='')=>({k,l,n,html:html??esc(n??'—'),t});
    const point=(q,l)=>q?`<button class="rf-cell" data-rf-p="${q.index}" style="color:${ctx.style(q.series).color}">${l}</button>`:'—';
    const shape=row('shape','Shape',s.name||s.short,point(p,esc(s.short)),s.name);
    const floor=row('floor',tr('下界 μs','Floor μs'),p.floor,fmt(p.floor,3),costs.map(c=>c.name+'  '+compact(c.time_us)+' μs').join('\n'));
    const trials=p.samples.map(q=>q.item.row).filter(Boolean);
    const jump=v.id && ctx.oh.candidates?.[v.id] && v.role!=='paired' && trials.length;
    const label=row('version',tr('版本','Version'),v.label,jump?
      `<button data-jump-attempt="${esc(v.id)}" data-measurement-key="${esc(measurementSelection(trials))}">${esc(v.label)}</button>`:point(p,esc(v.label)));
    const {speed,overall,hint,reference}=stats;
    const speedText=x=>pos(x)?`<span class="${Math.abs(x-1)<.0005?'':x>1?'rf-faster':'rf-slower'}">${fmt(x,3)}×</span>`:
      reference?tr('基线','Baseline'):'—';
    const written=p.budget?.written_bytes;
    const bandwidthShare=pos(input.bytes_moved)&&Number.isFinite(written)?100*written/input.bytes_moved:null;
    const terms=ctx.columns.map((name,i)=>{
      const c=costs.find(b=>b.name===name);
      const n=c?.time_us;
      return row('resource'+i,name+' μs',n,`<span class="${p.floor&&n===p.floor?'rf-warm':''}">${fmt(n,3)}</span>`,c?.formula);
    });
    const utilization=(key,name,rate,peak)=>{
      const value=pos(rate)&&pos(peak)?100*rate/peak:null;
      return row(key,name,value,value==null?'—':`<span class="rf-meter" style="--bar:${Math.min(100,value)}%">${pct(value,2)}</span>`);
    };
    return [label,shape,row('time',tr('耗时 μs','Latency μs'),p.duration,fmt(p.duration)),
      row('speed',tr('加速比','Speedup'),speed,speedText(speed),hint),
      row('overall',tr('综合加速比','Overall speedup'),overall,speedText(overall),tr('各 Shape 加速比的几何平均','Geometric mean of shape speedups')),floor,
      row('eff',tr('达成率','Attainment'),p.eff,pct(p.eff,2)),
      utilization('bwu','BWU',p.gbps,p.bw),utilization('mfu','MFU',p.y,p.peak),
      ...terms,row('limit',tr('限制项','Limit'),p.limit||'—'),row('ops','MFLOP',input.ops,inputValue(p,'ops',true)),row('traffic',tr('流量 MB','Traffic MB'),input.bytes_moved,inputValue(p,'bytes_moved',true)),
      ...(ctx.hasWrites?[row('writes',tr('写入 MB','Written MB'),written,fmt(Number.isFinite(written)?written/1e6:null)),row('share',tr('写占比','Write %'),bandwidthShare,pct(bandwidthShare))]:[]),
      row('ai','FLOP/B',p.x,fmt(p.x))];
  }
  function table() {
    const list=ctx.visible;
    ctx.columns=distinct(list.flatMap(p=>p.costs.map(m=>m.name)));
    ctx.hasWrites=list.some(p=>Number.isFinite(p.budget?.written_bytes));
    const {values,paired}=speedups();
    // Apply the table filters after computing speedups over the full scope.
    const facets=list.map(p=>({version:hardwareView.versionKey(ctx.oh,p.series.id,p.series.label),shape:p.shape.name||p.shape.short}));
    const lines=list.filter((p,i)=>hardwareView.matches(ctx.oh,facets[i].version,facets[i].shape))
      .map(p=>({p,cells:fields(p,values.get(p))}));
    const heads=lines[0]?.cells || [];
    const idx=heads.findIndex(c=>c.k===ui.sort);
    if(idx>=0) lines.sort((a,b)=>{
      const l=a.cells[idx].n,r=b.cells[idx].n;
      if(l==null || r==null) return Number(l==null)-Number(r==null);
      return (ui.desc?-1:1)*(Number.isFinite(l)&&Number.isFinite(r)?l-r:compare(l,r));
    });
    const titles=heads.map((h,i)=>`<th aria-sort="${i===idx?(ui.desc?'descending':'ascending'):'none'}">${button('sort',h.k,esc(h.l)+(i===idx?(ui.desc?' ↓':' ↑'):''))}</th>`).join('');
    const body=lines.map(({p,cells})=>`<tr data-rf-p="${p.index}" data-rf-shape="${p.shape.i}">`+cells.map(c=>`<td title="${esc(c.t||'')}">${c.html}</td>`).join('')+'</tr>').join('');
    const note=ctx.set.status==='probe'?tr('局部试验不计综合加速比','Partial trials have no overall speedup'):
      paired?tr('加速比按同轮配对基线计算，综合取几何平均','Paired speedup · Overall is the geometric mean'):
      tr('加速比按参照耗时计算，综合取几何平均','Reference speedup · Overall is the geometric mean');
    const grid=!lines.length?`<div class="pa-blank">${tr('当前分析范围内没有匹配记录，请更改范围或重置筛选。','No matches in this scope. Change scope or reset the filters.')}</div>`:
      `<div class="rf-scroll rf-table"><table><thead><tr>${titles}</tr></thead><tbody>${body}</tbody></table></div>`;
    return hardwareView.section(ctx.oh,grid,lines.length+'/'+list.length+' · '+note,facets);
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
    if(ui.view==='history') return `${controls()}${versionHistory.render(ctx)}<div class="rf-results">${table()}</div>`;
    const p=ctx.selected;
    return `${controls()}<div class="rf-stage">${chart()}<aside class="rf-detail">${inspector(p)}</aside></div>
      <div class="rf-results">${table()}</div>`;
  }
  function render(items,oh,focus) {
    const {sets,errors}=rooflineData.models(items,oh,true);
    // A single trial must not silently open the cross-trial median. Keep
    // the aggregate available as another scope when it actually differs.
    if(request && !items.some(i=>i.row?.candidate_id===request.id)) request=trial=null;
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
        for (const set of rooflineData.models(isolated,oh,true).sets) {
          const index=sets.findIndex(g=>g.key===set.key && repeated.includes(g));
          if (index<0 || !covers(set,trial)) continue;
          set.key+=trial.key;
          set.trial=label;
          set.trialRequest=trial;
          sets.splice(index,0,set);
        }
      }
    }
    const note='';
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
    versionHistory.bind(el);
    const root=()=>el.querySelector('.rf-root');
    const part=name=>root()?.querySelector('.rf-'+name);
    function nearest(event) {
      const node=event.target.closest('.rf-dot');
      if(node?.closest('.rf-history,.rf-latency')) return pointFor(node);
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
    const markIndex=new WeakMap();
    function highlight(p) {
      const plot=part('graph');
      const canvas=plot?.querySelector('.rf-plot');
      if(!canvas) return;
      // Index once per SVG. Only touch the previous and next series on hover.
      let index=markIndex.get(canvas);
      if(!index) {
        index={groups:new Map(),lit:[]};
        for(const e of canvas.querySelectorAll('[data-rf-shape]')) {
          const key=e.dataset.rfSeries ?? Number(e.dataset.rfShape);
          if(!index.groups.has(key)) index.groups.set(key,[]);
          index.groups.get(key).push(e);
        }
        markIndex.set(canvas,index);
      }
      for(const e of index.lit) e.classList.remove('rf-lit','rf-picked');
      index.lit=p?[...(index.groups.get(p.series.sid)||[]),...(index.groups.get(p.shape.i)||[])]:[];
      for(const e of index.lit) {
        e.classList.add('rf-lit');
        if(p.index===Number(e.dataset.rfP)) e.classList.add('rf-picked');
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
      if(ui.view==='history') versionHistory.locate(root().querySelector('.vh-panel'),p);
      else if(part('detail')) part('detail').innerHTML=inspector(ctx.selected);
      highlight(p);
    }
    let drawnGraph=null,drawnWidth=0;
    function draw() {
      if(!ctx || !root()) return;
      const area=part('graph');
      if(!area) return;
      drawnGraph=area;drawnWidth=area.clientWidth;
      const width=Math.max(780,Math.min(1450,Math.round(area.clientWidth||940)));
      ctx.width=width;
      ctx.height=Math.max(452,Math.min(605,Math.round(width*.535)));
      area.innerHTML=rooflinePlot.render(ctx);

      highlight(ui.pin && ctx.selected);
    }
    function refresh(key) {
      hideTip();
      // User choices should immediately refit. Only smooth automatic updates.
      if(['fit','variant','recent','all','labels'].includes(key)) ui.fitRange=null;
      if(key==='sort') {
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
      if(key==='scopeIndex') {
        const set=ctx.sets[Number(value)];
        if(!set || set===ctx.set) return;
        request=trial=null;
        ui={...defaults(),view:ui.view,key:set.key};
        return refresh(key);
      }
      if(key==='view' && value===ui.view) return;
      if(key==='recent'||key==='all') {
        const vs=ctx.set.versions;
        ui.hide=key==='all'?[]:vs.slice(0,-5).filter(v=>v!==ctx.base).map(v=>v.sid);
        ui.zoom=null;
        return refresh(key);
      }
      if(key==='shape') {
        const point=ctx.pointIndex.get(Number(value));
        if(point) {
          const scroll=part('variants').scrollTop;
          choosePoint(point);
          part('variants').scrollTop=scroll;
          part('detail').querySelector('select[data-rf=shape]').focus({preventScroll:true});
        }
        return;
      }
      if(key==='unpin') return choosePoint(ui.pin?null:ctx.selected);
      if(key==='export') return exportSelection();
      if(key==='sort') {
        ui.desc=ui.sort===value && !ui.desc;
        ui.sort=value;
      } else if(key==='variant') {
        const field='hide';
        ui[field]=ui[field].includes(value)?ui[field].filter(v=>v!==value):ui[field].concat(value);
        ui.zoom=null;
      } else if(key==='fit'||key==='resetZoom') {ui.fit=key==='fit';ui.zoom=null;}
      else if(e.type==='checkbox') ui[key]=e.checked;
      else {
        ui[key]=value;
      }
      refresh(key);
    }
    el.addEventListener('click',event=>{
      if(!ctx || !root()) return;
      const t=event.target,control=t.closest('button[data-rf]');
      if(control) return handle(control);
      if(t.closest('[data-jump-attempt]')) return;
      const p=nearest(event);
      if(p) choosePoint(p===ctx.selected && ui.pin?null:p);
      else if(t.closest('.rf-plot') && ui.pin && !brushed) choosePoint(null);
    });
    el.addEventListener('input',event=>{
      if(!event.target.matches('.rf-filter')) return;
      const term=event.target.value.trim().toLowerCase();
      for(const b of root().querySelectorAll('.rf-legend button')) b.hidden=!b.title.toLowerCase().includes(term);
    });
    document.addEventListener('pointerdown',e=>{
      const panel=part('picker');
      if(panel?.open && !panel.contains(e.target)) panel.open=false;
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
      if(e.key==='Enter' && e.target.matches('.rf-filter')) {
        const term=e.target.value.trim().toLowerCase();
        const matches=[...root().querySelectorAll('.rf-legend button:not([hidden])')];
        const hit=matches.find(b=>b.textContent.toLowerCase()===term) || matches[0];
        if(!hit || !term) return;
        e.preventDefault();
        const sid=hit.value;
        const p=ctx.selected?.shape.points.get(sid) || ctx.set.cases.map(s=>s.points.get(sid)).find(Boolean);
        if(!p) return;
        ui.hide=ui.hide.filter(id=>id!==sid);
        ui.zoom=null;
        ui.pin=ctx.keyOf(p);
        refresh('variant');
        if(ui.view==='history') versionHistory.locate(root().querySelector('.vh-panel'),p);
        part('variants')?.querySelector('.current')?.scrollIntoView({block:'nearest'});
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
        if(part('picker')?.open) part('picker').open=false;
        else if(brush) stop();
        else if(ui.pin) choosePoint(null);
        else if(ui.zoom) {ui.zoom=null;ui.fit=true;refresh('fit');}
      }
    });
    let hovered=null,leaveTimer;
    function hideTip() {
      clearTimeout(leaveTimer);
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
    el.addEventListener('scroll',()=>{if(part('tooltip')) hideTip();},true);
    function preview(event) {
      const work=event.target.closest('.rf-work');
      if(work && ctx && !brush && root()) {
        tipFor(null,event.target,work);
        return;
      }
      if(!ctx || brush || !event.target.closest('.rf-root')) return;
      const side=ctx.versions.length>12 && event.target.closest('.rf-variants button');
      if(!side && event.target.closest('.rf-detail')) return;
      const p=nearest(event);
      if(!p) return;
      clearTimeout(leaveTimer);
      if(hovered===p) return;
      if(side) hideTip();
      else if(ctx.versions.length>12 || ui.pin || event.target.closest('.rf-table') || innerWidth<=1010) tipFor(p,event.target);
      else hideTip();
      hovered=p;
      highlight(p);
      if(!side && !ui.pin && ctx.versions.length<=12 && part('detail')) part('detail').innerHTML=inspector(p);
    }
    function leave(event) {
      if(event.target.closest('.rf-work')) {
        hideTip();
        return;
      }
      if(!hovered || !ctx || !root() || !event.target.closest('[data-rf-p]')) return;
      if(event.relatedTarget?.closest?.('[data-rf-p]') && !event.relatedTarget.closest('.rf-detail')) return;
      // Cross small gaps between marks without flashing the default selection.
      clearTimeout(leaveTimer);
      const scope=ctx;
      leaveTimer=setTimeout(()=>{
        if(ctx!==scope || !root()) return;
        hideTip();
        highlight(ui.pin && ctx.selected);
        if(!ui.pin && ctx.versions.length<=12 && part('detail')) part('detail').innerHTML=inspector(ctx.selected);
      },85);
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
      if(!plot || e.target.closest('.rf-node-name') || e.button!==0 || e.pointerType==='touch'||!ctx.domain) return;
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
      ui.zoom=null;ui.fit=true;refresh('fit');
    });
    if(typeof ResizeObserver!=='undefined') {
      let observed=null;
      const observer=new ResizeObserver(()=>{
        const area=part('graph');
        if(area?.clientWidth && (area!==drawnGraph || drawnWidth!==area.clientWidth)) draw();
      });
      const observeGraph=()=>{
        const area=part('graph');
        if(area===observed) return;
        if(observed) observer.unobserve(observed);
        observed=area;
        if(area) observer.observe(area);
        else drawnGraph=null;
      };
      observeGraph();
      new MutationObserver(observeGraph).observe(el,{childList:true,subtree:true});
    }
  }
  return {render,reset,bind,basis,showPlot:view=>{ui.view=view;},follow:(id,reference,key)=>{request=id?{id,reference,key,group:measurementGroup(key)}:null;},showKernel:()=>{preferKernel=true;}};
})();
