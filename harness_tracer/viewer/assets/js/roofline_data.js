const rooflineData = (function(){
  // Keeping model math here makes all chart modes, exports and tables agree.
  const tr=viewerText;
  const pos=n=>Number.isFinite(n) && n>0;
  const text=v=>typeof v==='string' || Number.isFinite(v) ? String(v) : '';
  const compare=(a,b)=>String(a).localeCompare(String(b),'en',{numeric:true});
  const group=(map,k,make)=>{
    if(!map.has(k)) map.set(k,make());
    return map.get(k);
  };
  const avg=values=>{
    const valid=values.filter(Number.isFinite);
    return valid.length ? valid.reduce((a,b)=>a+b,0)/valid.length : null;
  };
  function resources(item,model) {
    const p=item.response?.result || {};
    const input={...item.args,...p.inputs};
    const peak=model.peak_gflops, bw=model.memory_bandwidth_gbps;
    const compute=pos(peak)&&Number.isFinite(input.ops)&&input.ops>=0?input.ops/peak/1000:null;
    const memory=pos(bw)&&Number.isFinite(input.bytes_moved)&&input.bytes_moved>=0?input.bytes_moved/bw/1000:null;
    const supplied=model.budget;
    const parts=supplied ? supplied.resources : [
      {name:tr('访存','Memory'),time_us:memory}, {name:tr('计算','Compute'),time_us:compute}
    ];
    // Incomplete custom budgets must not silently fall back to different physics.
    const valid=Array.isArray(parts) && parts.length && new Set(parts.map(b=>text(b?.name))).size===parts.length
      && parts.every(b=>text(b?.name) && Number.isFinite(b.time_us) && b.time_us>=0);
    const costs=Array.isArray(parts)?parts.filter(b=>text(b?.name) && Number.isFinite(b.time_us) && b.time_us>=0):[];
    const floor=valid ? Math.max(...costs.map(b=>b.time_us)) || null : null;
    const duration=pos(input.duration_ms)?input.duration_ms*1000:null;
    const limit=costs.filter(b=>b.time_us===floor).map(b=>b.name).join(' / ');
    return {input,peak,bw,compute,memory,costs,limit,floor,budget:supplied,duration,eff:floor && duration?100*floor/duration:null};
  }
  // Use only the timing sample set that reproduces the published statistic.
  function samplesFor(item,duration,paired=false) {
    if(!pos(duration)) return [];
    const m=item.row?.cases?.[item.name];
    const values=item.profile ? item.profile.samples_us : paired ? m?.baseline_ms : (m?.candidate_ms || m?.samples_ms);
    const median=sampleMedian(values),factor=item.profile?1:1000;
    return median && Math.abs(median*factor-duration)<1e-7*duration?values.map(v=>v*factor):[];
  }
  // A paired baseline is an arm of this evaluation, never another run of C0.
  function pairedModel(item,scope) {
    const p=item.response.result, pair=p.paired_baseline, r=pair?.result;
    if(!pair || pair.ok===false || !r?.inputs || !pos(r.inputs.duration_ms) ||
        (r.timing_scope && scope!==r.timing_scope) || (r.case && r.case!==item.name) ||
        (r.evaluation_id && r.evaluation_id!==item.row?.evaluation_id) ||
        (p.paired_reference_id && p.paired_reference_id!==r.candidate_id) ||
        (r.candidate_id && r.candidate_id===item.row?.candidate_id) ||
        ['dtype','device','engine','peak_gflops','memory_bandwidth_gbps'].some(k=>r[k]!=null && r[k]!==p[k])) return null;
    return r;
  }
  // Only form a series when all trials share the workload and the same reference.
  function pairSeries(set) {
    set.pairs=new Map();
    const eligible=new Map();
    for(const p of set.points) if(p.series.role==='version') group(eligible,p.series,()=>[]).push(p);
    let index=set.points.length;
    for(const [v,points] of eligible) {
      const id=points[0]?.referenceId;
      if(!id || !points.every(p=>p.samples.every(s=>
          s.referenceId===id && s.pairedUs && pos(s.input.ops) && pos(s.input.bytes_moved) &&
          ['ops','bytes_moved','device','engine','dtype'].every(k=>
            s.input[k]===s.p.paired_baseline.result.inputs[k])))) continue;
      const series={sid:'paired:'+v.sid,id,role:'paired',label:id==='C0'?tr('C0 · 配对','C0 · Paired'):tr('配对基线','Paired baseline')};
      set.pairs.set(v.sid,series);
      for(const p of points) {
        function arm(s) {
          const duration=s.pairedUs, r=s.p.paired_baseline.result;
          return {...s,series,p:r,input:r.inputs,pairedUs:null,referenceId:null,pairRatio:null,duration,
            eff:s.floor?100*s.floor/duration:null,y:s.input.ops/duration/1000,gbps:s.input.bytes_moved/duration/1000,
            timings:s.samples?.length>1?[]:samplesFor(s.item,duration,true)};
        }
        p.shape.points.set(series.sid,{...arm(p),index:index++,samples:p.samples.map(arm)});
      }
    }
  }
  function models(items,oh,includeFrozen=false) {
    const groups=new Map(), suites=new Map();
    const rows=oh.tilelang_measurements?.rows || [];
    const errors=[];
    function add(item,index,kernel=false) {
      const p=item.response?.result;
      if(!p || item.response?.ok===false) {
        errors.push([item.name,item.run,item.response?.error || tr('缺少结果','Missing result')].filter(Boolean).join(' · '));
        return;
      }
      const {row,name}=item;
      if(row && ((p.evaluation_id && p.evaluation_id!==row.evaluation_id) ||
          (p.candidate_id && p.candidate_id!==row.candidate_id) || (p.case && p.case!==name))) {
        errors.push([name,item.run,tr('记录标识冲突','Conflicting identities')].join(' · '));
        return;
      }
      if (row && !suites.has(row.generation)) suites.set(row.generation,frozenCases(rows,row.generation));
      const status=row && !validMeasuredCase(row,name) ? 'unverified' : measurementClass(row,suites.get(row?.generation));
      // One source can be an A/A or reference in one trial, then an ordinary
      // candidate in another. Keep those controls out of its timing median.
      const roleInTrial=row && controlRole(row.candidate_id,oh,row);
      const control=roleInTrial && roleInTrial!=='baseline' && !controlRole(row.candidate_id,oh) ? roleInTrial : '';
      const dims=p.dimensions || {};
      const layout=text(dims.layout), mode=text(dims.mode) || text(row?.case_settings?.[name]?.group);
      const batch=text(dims.batch);
      const scope=text(p.timing_scope) || text(row?.timing_mode);
      for(const [basis,model] of [['catalog',p],['calibrated',p.measured_ceilings]]) {
        if(!model) continue;
        const res=resources(item,model);
        const {input,peak,bw,duration}=res;
        const title=[input.device||p.device,p.engine||input.engine,p.dtype||input.dtype].filter(Boolean).map(text).join(' / ');
        const modelKey=category=>JSON.stringify([title,p.device,basis,layout,peak,bw,model.bidirectional_gbps,model.source,p.peak_source,p.bandwidth_source,
          !!model.budget,kernel,scope,category,control,p.comparison_id,...measurementIdentity(row)]);
        const key=modelKey(status);
        const set=group(groups,key,()=>({key,family:modelKey(null),title,basis,scope,layout,model,peak,bw,kernel,status,control,points:[],series:new Map(),shapes:new Map()}));
        const declared=p.series || {};
        const comparable=row ? row.generation && row.candidate_id && row.case_keys?.[name] && status!=='unverified'
          : text(p.comparison_id) && text(declared.id) && name;
        // No cross-record alignment for ungrouped observations, including repeated names.
        const sid=!comparable?'observation':row?'c:'+row.candidate_id:'s:'+declared.id;
        const role=!comparable?'observation':row ? (row.evaluation_kind==='freeze'?'baseline':'version') :
          ['baseline','best','current','target'].includes(declared.role)?declared.role:'version';
        const label=!comparable?tr('独立点','Point'):row?candidateVersionLabel(row.candidate_id,oh,row.run,row.evaluation_kind,row):
          role==='best'?tr('逐项最佳','Best by case'):text(declared.label)||text(declared.id);
        const order=row?oh.candidates?.[row.candidate_id]?.version_number:declared.order;
        const existing=set.series.get(sid);
        if(existing && (existing.role!==role || existing.label!==label)) {
          errors.push([name,item.run,tr('版本标识或角色冲突','Conflicting version or role')].join(' · '));
          continue;
        }
        const series=group(set.series,sid,()=>({sid,role,label,order:Number.isFinite(order)?order:index,id:row?.candidate_id}));
        // Split same-name points when their work, traffic or custom floor differs.
        const shapeKey=comparable?JSON.stringify([name,row?.case_keys?.[name],input.ops,input.bytes_moved,mode,batch,model.budget && res.costs.map(c=>[c.name,c.time_us])]):'#'+index;
        const short=batch?['B'+batch,mode].filter(Boolean).join(' · '):name||text(item.run)||'#'+(index+1);
        const shape=group(set.shapes,shapeKey,()=>({key:shapeKey,name,short,caption:short,mode,batch,layout,buckets:new Map(),points:new Map()}));
        const x=pos(input.ops)&&pos(input.bytes_moved)?input.ops/input.bytes_moved:p.arithmetic_intensity;
        const y=pos(input.ops)&&duration?input.ops/duration/1000:p.achieved_gflops;
        const gbps=pos(input.bytes_moved)&&duration?input.bytes_moved/duration/1000:p.achieved_gbps;
        const pair=kernel?null:pairedModel(item,scope);
        const pairedUs=pair?pair.inputs.duration_ms*1000:null;
        const timings=samplesFor(item,duration);
        const pairRatio=p.paired_candidate_to_baseline_ratio;
        const referenceId=p.paired_baseline && !pair?'':text(p.paired_reference_id || pair?.candidate_id);
        const point={...res,x,y,gbps,pairedUs,shape,series,item,p,status,kernel,profile:item.profile,timings,
          pairRatio:referenceId && pos(pairRatio) && !kernel && comparable?pairRatio:null,referenceId};
        group(shape.buckets,sid,()=>[]).push(point);
      }
      const profile=p.kernel_profile;
      if(!kernel && profile?.roofline) add({...item,profile,response:profile.roofline,args:null},index,true);
    }
    items.forEach((item,i)=>add(item,i));
    const sets=[...groups.values()];
    for (const set of sets) {
      set.versions=[...set.series.values()].sort((a,b)=>a.order-b.order);
      set.cases=[...set.shapes.values()].sort((a,b)=>compare(a.batch,b.batch)||compare(a.mode,b.mode)||compare(a.name,b.name));
      for (const shape of set.cases) {
        for(const [sid,samples] of shape.buckets) {
          const first=samples[0];
          const p={...first,samples,index:set.points.length};
          if(samples.length>1) {
            p.duration=sampleMedian(samples.map(s=>s.duration));
            p.pairedUs=samples.every(s=>s.referenceId===p.referenceId)?sampleMedian(samples.map(s=>s.pairedUs)):null;
            p.timings=[];
            p.pairRatio=samples.every(s=>s.referenceId===p.referenceId)?sampleMedian(samples.map(s=>s.pairRatio)):null;
            p.eff=p.duration && p.floor ? 100*p.floor/p.duration:null;
            p.y=p.duration && pos(p.input.ops) ? p.input.ops/p.duration/1000:null;
            p.gbps=p.duration && pos(p.input.bytes_moved) ? p.input.bytes_moved/p.duration/1000:null;
          }
          shape.points.set(sid,p);
          set.points.push(p);
        }
      }
      if(!set.kernel && set.basis==='catalog' && !set.model.budget) pairSeries(set);
    }
    // A freeze has no official_comparison flag. Overlay its recorded points
    // only for the exact referenced evaluation and model, never as paired arms.
    if(includeFrozen) for(const set of sets) {
      if(set.status!=='official' || set.kernel || set.control || !set.points.length ||
         set.versions.some(v=>v.role!=='version')) continue;
      const ids=new Set(set.points.flatMap(p=>p.samples.map(s=>s.item.row?.baseline_evaluation_id)));
      const [id]=ids;
      if(!id || ids.size!==1) continue;
      const source=sets.find(g=>g.family===set.family && g.status==='diagnostic');
      if(!source) continue;
      const points=set.cases.map(shape=>source.shapes.get(shape.key)?.points);
      const frozen=source.versions.find(v=>v.role==='baseline' && !set.series.has(v.sid) &&
        points.every(bucket=>bucket?.get(v.sid)?.samples.every(s=>s.item.row.evaluation_id===id)));
      if(!frozen) continue;
      const version={...frozen,label:tr('C0 · 冻结基线','C0 · Frozen baseline')};
      set.series.set(version.sid,version);
      set.versions.unshift(version);
      let index=Math.max(...set.cases.flatMap(shape=>[...shape.points.values()].map(p=>p.index)))+1;
      set.cases.forEach((shape,i)=>{
        const point={...points[i].get(version.sid),shape,series:version,index:index++};
        shape.points.set(version.sid,point);
        set.points.push(point);
      });
    }
    // Preserve recorded order within each class. A preliminary bounds call
    // should not hide the candidate measurements added later in the export.
    const rank=s=>({official:0,diagnostic:1,probe:2,standalone:3,unverified:4})[s.status];
    sets.sort((a,b)=>rank(a)-rank(b)||!!a.control-!!b.control);
    return {sets,errors};
  }
  function pairedRatio(current,base) {
    if(!current || !base || !current.referenceId || current.referenceId!==base.series.id) return null;
    return current.pairRatio;
  }
  function summary(cases,base,active) {
    const pairs=cases.map(s=>[s.points.get(base),s.points.get(active)]).filter(([b,c])=>pos(b?.duration) && pos(c?.duration));
    const ratios=pairs.map(([b,c])=>c.duration/b.duration);
    const matched=pairs.map(([b,c])=>pairedRatio(c,b)).filter(pos);
    const covered=pairs.filter(([b,c])=>pos(b.eff)&&pos(c.eff));
    const baseline=avg(covered.map(([b])=>b.eff)),current=avg(covered.map(([,c])=>c.eff));
    const gm=ratios.length?Math.exp(avg(ratios.map(Math.log))):null;
    const pairedGM=matched.length?Math.exp(avg(matched.map(Math.log))):null;
    return {baseline,current,gm,pairedGM,pairedCount:matched.length,count:ratios.length,wins:ratios.filter(r=>r<1).length};
  }
  const formatCount=n=>Number.isSafeInteger(n)?n.toLocaleString('en-US'):String(n);

  // Compatibility with the H12 estimator, whose older exports cite the source
  // without the formula. Do not infer a workload from its numerical value.
  function h12Evidence(key,total,settings,source) {
    const lengths=settings?.lengths;
    if(!source.includes('perf/roofline.py') || !Array.isArray(lengths) || !lengths.length ||
        !lengths.every(n=>Number.isSafeInteger(n) && n>0 && n%32===0)) return;
    const T=lengths.reduce((a,b)=>a+b,0), B=lengths.length, H=12, D=128, C=32;
    const tokens=B>1 && lengths.every(n=>n===lengths[0]) ? B+' × '+lengths[0]+' = '+T : String(T);
    const common={source:'perf/roofline.py · estimate()  /  perf/spec.json',
      scope:tr('总 token 数','Total tokens')+' T = '+tokens+'\n'+
        tr('头数','Heads')+' H = '+H+' · '+tr('头维度','Head dim')+' D = '+D};
    if(key==='ops' && T*H*(6*D**2+10*C*D)===total) {
      return {...common,scope:common.scope+' · '+tr('块长','Chunk')+' C = '+C,
        formula:'T × H × (6D² + 10CD)',
        substitution:T+' × '+H+' × (6 × '+D+'² + 10 × '+C+' × '+D+')',
        note:tr('每次乘加计 2 FLOP。6D² 来自 3 次状态矩阵乘法，10CD 来自两次打分、W、U 和局部输出。未计求解器和调度额外开销。',
          '2 FLOP per multiply-add. 6D² counts three state products. 10CD counts two scores, W, U and local output. Excludes the solver and scheduling overhead.')};
    }
    const initial=Math.ceil(B/2);
    if(key!=='bytes_moved' || T*H*(10*D+2)+(initial+B)*H*D**2*4!==total) return;
    return {...common,kind:'estimated',scope:common.scope+' · '+tr('批量','Batch')+' B = '+B,
      formula:'T × H × (10D + 2) + (⌈B/2⌉ + B) × H × D² × 4',
      terms:[
        {label:tr('读 Q/K/V/G','Read Q/K/V/G'),factors:[4,T,H,D,2]},
        {label:tr('写 Y','Write Y'),factors:[T,H,D,2]},
        {label:tr('读 β','Read β'),factors:[T,H,2]},
        {label:tr('读初态','Initial state'),factors:[initial,H,D,D,4]},
        {label:tr('写末态','Final state'),factors:[B,H,D,D,4]}],
      note:tr('BF16 每元素 2 B，状态为 FP32，每元素 4 B。仅读取偶数序号的初态，写回全部末态。最低流量估算，未计元数据、参数、临时缓冲及重复访存。',
        'BF16 uses 2 B and FP32 states use 4 B per element. Read even-indexed initial states and write all final states. Minimum traffic excludes metadata, parameters, scratch and repeated access.')};
  }

  // Terms are sums of nonnegative integer products. Formula strings are
  // display-only and never evaluated. Require an exact total in base units.
  function explainTerms(terms,total,unit) {
    if(!Array.isArray(terms) || !terms.length || !Number.isSafeInteger(total)) return null;
    const rows=[];
    let sum=0;
    for(const term of terms) {
      const factors=term?.factors ?? [term?.value];
      if(!text(term?.label) || !Array.isArray(factors) || !factors.length ||
          !factors.every(n=>Number.isSafeInteger(n) && n>=0)) return null;
      const count=factors.reduce((a,b)=>a*b,1);
      if(!Number.isSafeInteger(count) || (term.value!=null && term.value!==count)) return null;
      sum+=count;
      const expression=factors.length>1 ? factors.join(' × ')+' = ' : '';
      rows.push(term.label+'　'+expression+formatCount(count)+' '+unit);
    }
    return sum===total ? rows : null;
  }

  function inputExplanation(p,oh,key,display) {
    const total=p.input[key], traffic=key==='bytes_moved';
    if(!Number.isFinite(total) || total<0) return '';
    const unit=traffic?'B':'FLOP', name=p.shape.name;
    const settings=p.item.row?.case_settings?.[name];
    const evidence=p.p.input_evidence?.[key] || p.input.input_evidence?.[key] || {};
    let ev=evidence;
    if(ev.terms==null) {
      const breakdown=traffic && (p.p.byte_breakdown || p.input.layer_bytes);
      const declared=!p.kernel && settings?.input_evidence?.[key];
      if(!ev.formula && declared?.terms) {
        ev={...ev,...declared};
      } else if(breakdown && typeof breakdown==='object' && Object.keys(breakdown).length) {
        ev={...ev,terms:Object.entries(breakdown).map(([label,value])=>({label,value}))};
      } else if(!ev.formula && !ev.substitution && !p.kernel && oh?.project?.project_id==='kda-prefill-h12' &&
                (!traffic || ev.kind==='estimated')) {
        ev=h12Evidence(key,total,settings,text(ev.source)) || ev;
      }
    }
    const heading=traffic ? (ev.kind==='estimated'?tr('估算流量','Estimated traffic'):tr('访存量','Traffic')) : tr('计算量','Work');
    const lines=[(name || p.shape.short)+' · '+heading];
    const parts=explainTerms(ev.terms,total,unit);
    if(ev.terms!=null && !parts) {
      lines.push(tr('分项无效或合计与记录不符，仅显示原始总量。','Invalid terms or mismatched sum. Showing the recorded total only.'));
    } else {
      if(text(ev.scope)) lines.push(text(ev.scope));
      if(text(ev.formula)) lines.push(text(ev.formula));
      if(text(ev.substitution)) lines.push('= '+text(ev.substitution));
      if(parts) lines.push(...parts);
      if(parts || ev.formula || ev.substitution) lines.push('= '+formatCount(total)+' '+unit);
    }
    lines.push(formatCount(total)+' ÷ 1,000,000 '+(Number(display)===total/1e6?'=':'≈')+' '+display+' M'+unit);
    if(text(ev.note) && (ev.terms==null || parts)) lines.push(text(ev.note));
    if(text(ev.source)) lines.push(tr('依据　','Source  ')+text(ev.source));
    return lines.join('\n');
  }
  return {models,resources,avg,summary,pairedRatio,compare,pos,text,inputExplanation};
})();
