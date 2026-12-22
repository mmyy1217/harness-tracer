// A shared wall-time ruler is visual only. Preserve the calibrated axis on
// each event for coverage, provenance and per-clock inspection.
const trajectory = {query:'', selected:null, top:0, left:0, zoom:1, mode:'wall', fold:true, recent:null, grouping:'activity', collapsed:new Set(), range:null};

// Fold only the display coordinate. Keep events, selection and coverage in
// real milliseconds. Windows are sorted by start time and can overlap.
function trajectoryScale(min,max,windows,fold) {
  const gaps=[];
  let end=min, saved=0;
  if(fold) for(const r of windows) {
    if(!Number.isFinite(r.x0)) continue;
    if(r.x0-end>300000) {
      const from=end, to=r.x0, x=from-min-saved;
      // Retain a minute of display space and a reversible mapping inside it.
      saved+=to-from-60000;
      gaps.push({from,to,x,right:x+60000,saved});
    }
    end=Math.max(end,r.x1);
  }
  function convert(value,inverse) {
    let a=0,b=gaps.length;
    while(a<b) {
      const m=(a+b)>>>1,g=gaps[m];
      if((inverse?g.right:g.to)<=value) a=m+1;
      else b=m;
    }
    const g=gaps[a];
    if(g && value>(inverse?g.x:g.from)) {
      return inverse ? g.from+(value-g.x)*(g.to-g.from)/60000 :
        g.x+(value-g.from)*60000/(g.to-g.from);
    }
    const offset=min+(a?gaps[a-1].saved:0);
    return inverse ? value+offset : value-offset;
  }
  return {gaps,span:max-min-saved,project:ms=>convert(ms,false),invert:x=>convert(x,true)};
}

function trajectoryGapLabel(gap) {
  const seconds=Math.round((gap.to-gap.from)/1000);
  const hours=Math.floor(seconds/3600);
  return (hours?hours+'h':'')+Math.floor(seconds/60)%60+'m'+seconds%60+'s';
}

// A start receipt alone does not establish liveness. A heartbeat is optional
// and scoped to this evaluation. Never turn it into a terminal receipt.
function evaluationIsLive(e,now) {
  const beat=Date.parse(e.heartbeat_at);
  return e.pending && beat>=Date.parse(e.started_at) && beat<=now && now-beat<=60000;
}

// Input rows are ordered by start time. Clip before unioning overlapping intervals.
function trajectoryCoverage(rows, lo, hi, lane, includeWindows=false) {
  let end=lo, total=0;
  for (const r of rows) {
    if ((lane!=null && r.lane!==lane) || (r.e.evaluationWindow && (!includeWindows || !r.e.ended_at)) || r.e.admitted_at || r.e.reserved_at || r.e.intent_at) continue;
    const a=Math.max(end,r.start), b=Math.min(hi,r.end);
    if (b>a) { total+=b-a; end=b; }
  }
  return total;
}
// These bands are context for the chart, never additional events or measured time.
// Stop at the last receipt on legacy streams. An open tool has no known idle boundary.
function turnBands(events) {
  const sessions=new Map(), turns=[], model=[], waits=[];
  for(const r of events) {
    if(!r.e.session_id || r.section!=='Agent')continue;
    const key=JSON.stringify([r.e.session_id,r.clock,r.axis]);
    if(!sessions.has(key))sessions.set(key,[]);
    sessions.get(key).push(r);
  }
  for(const records of sessions.values()) {
    // A missing timestamp without an ordering key can fall anywhere in this session.
    if(records.some(r=>!Number.isFinite(r.start) && r.e.sequence==null))continue;
    let turn, cursor, previousEnd, uncertain=false;
    for(const r of records) {
      const op=r.e.operation;
      if(!Number.isFinite(r.start)){
        previousEnd=null;
        uncertain=true;
        if(op==='turn_start'||op==='turn_end')turn=null;
        continue;
      }
      if(op==='turn_start') {
        if(previousEnd!=null && r.start>previousEnd)
          waits.push({axis:r.axis,start:previousEnd,end:r.start});
        previousEnd=null;
        turn={axis:r.axis,start:r.start,end:r.start};
        turns.push(turn);
        cursor=r.start;
        uncertain=false;
        continue;
      }
      if(!turn) {
        // A stray activity after a terminal invalidates the idle assumption.
        previousEnd=null;
        continue;
      }
      if(r.lane===2 && !Number.isFinite(r.e.startMs) && !Number.isFinite(Date.parse(r.e.started_at)))
        uncertain=true;
      if(!uncertain && r.start>cursor)model.push({axis:r.axis,start:cursor,end:r.start});
      if(r.lane===2 && !Number.isFinite(r.e.endMs) && !Number.isFinite(Date.parse(r.e.ended_at)))
        uncertain=true;
      // Overlapping calls cover their union, including calls nested in a longer one.
      cursor=Math.max(cursor,r.end);
      turn.end=cursor;
      if(op==='turn_end') {
        if(!uncertain && cursor===r.start)previousEnd=r.start;
        turn=null;
      }
    }
  }
  return {turns,model,waits};
}

function trajectoryEvents(evidence, tl) {
  const tr = viewerText, oh = ohData() || {};
  const events = [], versions = new Map();
  const names = [tr('输入','Input'),tr('助手','Assistant'),tr('工具','Tool'),tr('知识','Knowledge'),
    tr('精度','Accuracy'),tr('测速','Timing'),tr('分析','Profile'),tr('环境','Setup'),tr('任务','Task'),
    tr('结果','Result'),tr('缺口','Gap')];
  const colors = ['#50ac83','#a18ace','#e99a42','#43b6c9','#49bd94','#659dff','#c39ce7','#96a6bb','#98b8d2','#d4bc65','#df7774'];
  const strategies = new Map();
  for (const node of oh.strategy_nodes || []) {
    for (const id of node.candidate_ids || []) strategies.set(id,node);
  }
  const measurements = oh.tilelang_measurements || {};
  const clocks = new Map();
  const parents = new Map((measurements.rows || []).map(e=>[e.evaluation_id,e.parent_tool_id]));
  for (const run of tl.runs || []) {
    for (const s of run.phase_spans || []) if (s.clock_domain) clocks.set(s.evaluation_id,s.clock_domain);
  }
  const agents = [...(evidence.markers || []),...(evidence.spans || [])];
  const reference = agents.find(e=>e.session_id && e.clock_domain)?.clock_domain ||
    evidence.alignments?.[0]?.target_clock || agents.find(e=>e.clock_domain)?.clock_domain;
  function add(e,lane,label,run,domain) {
    const fallback=e.evaluation_id ? null : run;
    const id = e.candidate_id || e.producer || fallback?.evaluated_candidate_id || fallback?.input_candidate_id;
    const runId = run?.run_id || e.run;
    const versionKey = id + '/' + (runId || '') + '/' + (e.evaluation_kind || '');
    if (id && !versions.has(versionKey)) versions.set(versionKey,candidateVersionLabel(id,oh,runId,e.evaluation_kind));
    const owner = e.producer_node || fallback?.search_node_id;
    const strategy = strategies.get(id) || (owner && (oh.strategy_nodes || []).find(n=>n.id===owner));
    const version = versions.get(versionKey);
    const task = run?.run_id || e.run;
    const turnEnd = e.operation === 'turn_end';
    const group = turnEnd ? tr('轮次','Turn') : lane >= 4 && lane <= 9 && (version || task)
      ? [version || task,strategy?.title?.replace(/^事后归纳 · /,'')].filter(Boolean).join('  ') : names[lane];
    const host = ({pi_exec:'Pi',claude_exec:'Claude Code', agy_exec:'Agy',codex_exec:'Codex'})[e.source];
    const description = lane===2 && e.possible_experiment ? tr('疑似自主实验','Possible experiment') :
      e.message_phase==='final_answer' ? tr('最终回复','Final answer') :
      e.message_phase==='commentary' ? tr('进度更新','Progress') : version || task || e.activity || host || e.source || (e.session_id ? 'Agent' : '');
    const start = e.startMs ?? Date.parse(e.at || e.started_at || e.recorded_at || e.admitted_at || e.reserved_at || e.intent_at);
    // Date.parse rounds to milliseconds. Preserve ordering of sub-ms phase boundaries.
    const fraction = /\.(\d{4,9})(?:Z|[+-]\d\d:\d\d)$/.exec(e.at || e.started_at || e.recorded_at || '');
    const ns = fraction ? Number(fraction[1].slice(3).padEnd(6,'0')) : 0;
    const end = e.endMs ?? Date.parse(e.ended_at || e.settled_at || e.terminal_at);
    const at = Number.isFinite(start) ? start : end;
    const clock = e.clock_domain || domain || (lane < 3 && e.session_id ? 'session:'+e.session_id : 'unknown');
    let axis = clock, delta = 0, uncertainty;
    if (clock !== reference && Number.isFinite(at)) {
      // Never extrapolate an old sample onto an unrelated historical run.
      let distance = 300000;
      for (const sample of evidence.alignments || []) {
        if (sample?.source_clock !== clock || sample.target_clock !== reference) continue;
        if (!Array.isArray(sample.timestamps_ns) || sample.timestamps_ns.length!==4 ||
            ![sample.timestamps_ns[1],sample.offset_ns,sample.uncertainty_ns].every(
              n=>/^-?\d+$/.test(String(n)) && Number.isFinite(Number(n))) || Number(sample.uncertainty_ns)<0) continue;
        const age = Math.abs(at - Number(sample.timestamps_ns[1])/1e6);
        if (age > distance) continue;
        distance = age;
        axis = reference;
        delta = Number(sample.offset_ns)/1e6;
        uncertainty = Number(sample.uncertainty_ns)/1e6;
      }
    }
    const failed = !!e.inferred_launch_error || e.status === 'failed' || e.exit_code != null && e.exit_code !== 0;
    const status = e.status || e.outcome_tag || e.lifecycle_status || '';
    const result = e.inferred_launch_error ? tr('疑似启动失败','Launch?') : e.exit_code != null ? 'exit '+e.exit_code : ({
      completed:tr('完成','Completed'),failed:tr('失败','Failed'),interrupted:tr('中断','Interrupted'),
      end_unknown:tr('结束未知','End unknown'),returned:tr('已返回','Returned')
    })[status] || status;
    const key = e.evaluationWindow && e.evaluation_id ? JSON.stringify(['evaluation',task,e.evaluation_id]) :
      JSON.stringify([clock,e.session_id,task,e.span_id || e.id || e.sequence || e.evaluation_id || e.job_id || label,lane, e.span_id ? null : at]);
    const row = {e,lane,group,clock,axis,delta,uncertainty,key,description,label:label || '—',failed,result,
      color:failed ? '#e66f71' : colors[lane],name:turnEnd ? group : e.operation==='evaluation_start' ? tr('开始','Start') : names[lane],start:at+delta,
      end:(Number.isFinite(end) && end>=at ? end : at)+delta,task,id,version,strategy:strategy?.id || owner,
      strategyTitle:strategy && strategyHeading(strategy,oh), strategyNumber:strategy && strategyNumber(strategy,oh),
      time:fmtClock(at+delta) || '—',ns,index:events.length};
    row.search = [host,row.name,label,task,group,description,id,row.strategy,row.strategyNumber,row.strategyTitle,e.tool,e.activity,e.phase,e.span_id,
      e.evaluation_id,e.session_id,e.case_id,e.planned_run,e.inferred_launch_run,e.inferred_launch_error,result,row.time,clock,e.cwd,e.combined_output,e.stdout,e.stderr].join(' ').toLowerCase();
    row.section = lane<3 ? 'Agent' : 'Harness';
    if(lane>=3) row.parentTool = e.parent_tool_id || (lane>=4 && parents.get(e.evaluation_id));
    events.push(row);
  }
  for (const e of agents) {
    if (e.operation === 'turn_start') add(e,0,e.public_text || tr('轮次开始','Turn started'));
    else if (e.operation === 'turn_end') add(e,1,tr('轮次结束','Turn ended'));
    else if (e.operation === 'message_received') add(e,1,e.public_text || tr('收到助手消息','Assistant message received'));
    else add(e,2,e.command_text || e.command?.join(' ') || e.public_summary || e.tool || e.activity || e.phase);
  }
  for (const e of tl.session_evidence?.spans || []) add(e,2,e.label,null,'session');
  for (const e of tl.knowledge_activity || []) add(e,3,e.title || e.card || e.query || e.kind,null,'legacy-utc');
  for (const e of tl.lifecycle_events || []) {
    const label=e.operation==='promote' ? (e.promoted ? tr('版本晋升','Promoted') : tr('晋升检查','Promotion check'))+' · '+e.run :
      e.operation==='artifact' ? tr('文件修改时间','File mtime')+' · '+e.run+' · '+e.label : e.label;
    add(e,8,label,null,'coordinator');
  }
  for (const r of tl.runs || []) {
    const domain = r.coordinator_clock_domain || 'coordinator';
    if (r.admitted_at || r.ended_at || !r.phase_spans?.length) add(r,8,r.run_id,r,domain);
    for (const e of r.phase_spans || []) {
      const lane = {accuracy:4,benchmark:5,profile:6,environment:7}[e.phase] ?? 8;
      add(e,lane,[observedPhaseLabel(e),e.case_id,e.evaluation_kind,r.run_id].filter(Boolean).join(' · '),r,
        e.aligned ? domain : 'worker:'+r.run_id);
    }
    for (const field of ['jobs','reservations','receipt_spans','coordinator_activities','live_phases']) {
      for (const e of r[field] || []) add(e,8,e.label || e.phase || e.job_id || e.reservation_id || field,r,domain);
    }
  }
  for (const e of measurements.rows || []) {
    const domain=clocks.get(e.evaluation_id) || e.phase_trace?.clock_domain || 'legacy-utc';
    const label=[e.diagnostic && tr("诊断","Diagnostic"),e.diagnostic,e.evaluation_kind,e.run,e.timing_mode].filter(Boolean).join(' · ');
    const identity={run:e.run,evaluation_kind:e.evaluation_kind,evaluation_id:e.evaluation_id,candidate_id:e.candidate_id};
    const start=e.started_at || (e.evaluation_kind==='evaluation_start' && !e.complete ? e.recorded_at : null);
    const a=Date.parse(start), b=Date.parse(e.recorded_at);
    const finished=e.complete && Number.isFinite(b) && b>=a;
    const pending=!e.complete && Number.isFinite(a);
    if (Number.isFinite(a)) {
      const interval=finished ? {ended_at:e.recorded_at,duration_s:(b-a)/1000} : {};
      add({...identity,...interval,started_at:start,evaluationWindow:true,
        pending,heartbeat_at:e.heartbeat_at,operation:finished?'evaluation_window':'evaluation_start',
        status:finished?(e.ok===false?'failed':e.evaluation_terminal==='interrupted'?'interrupted':'completed'):'end_unknown'},
        8,(finished?tr('评测墙钟耗时','Evaluation wall time'):tr('评测开始','Evaluation started'))+' · '+label,null,domain);
    }
    for (const point of e.case_checkpoints || []) {
      add({...identity,at:point.at,case_id:point.case,operation:'case_checkpoint',line:point.line,id:e.evaluation_id+':case:'+point.line},
        9,tr('用例记录','Case checkpoint')+' · '+point.case+' · '+e.run,null,domain);
    }
    if (e.complete || (!Number.isFinite(a) && Number.isFinite(b))) add({...e,at:e.recorded_at,started_at:undefined,
      status:e.ok===false?'failed':e.ok===true?'completed':''},9,label,null,domain);
  }
  for (const e of measurements.rooflines || []) {
    // Model projections have no independent event timestamp.
    if (!e.at && !e.recorded_at && !e.started_at && e.response?.result?.declared) continue;
    const status = e.response?.ok === false ? 'failed' : e.response?.ok === true ? 'completed' : e.status;
    add({...e,status},6,'Roofline · '+(e.arguments?.case || e.run),null,'legacy-utc');
  }
  for (const e of evidence.gaps || []) add(e,10,e.message);
  for (const run of tl.missing_timeline_runs || []) add({run},10,tr('缺少任务记录','Missing run'));
  // Place untimed receipts next to their session neighbours in the list only.
  const sessions = new Map();
  for (const r of events) {
    if (!r.e.session_id || r.e.sequence == null) continue;
    if (!sessions.has(r.e.session_id)) sessions.set(r.e.session_id,[]);
    sessions.get(r.e.session_id).push(r);
  }
  for (const rows of sessions.values()) {
    let previous = -Infinity;
    for (const r of rows.sort((a,b)=>a.e.sequence-b.e.sequence)) {
      if (Number.isFinite(r.start)) previous = r.start;
      r.order = previous;
    }
  }
  const order = r=>r.order ?? (Number.isFinite(r.start) ? r.start : Infinity);
  events.sort((a,b)=>order(a)-order(b) || (a.e.session_id && a.e.session_id===b.e.session_id && a.e.sequence-b.e.sequence) || a.ns-b.ns || a.index-b.index);
  const tools = new Map(events.filter(r=>r.lane===2 && r.e.id).map(r=>[r.e.id,r]));
  events.forEach((r,i)=>{
    r.n=i+1;
    const parent=tools.get(r.parentTool);
    if(parent) {
      r.parent=parent;
      (parent.children ||= []).push(r);
    }
  });
  return events;
}

function toolTranscript(detail,r) {
  const e=r.e, tr=viewerText;
  detail.replaceChildren();
  const head=document.createElement('div');
  head.className='traj-tool-head';
  head.textContent=[e.possible_experiment && tr('疑似自主实验 · 根据工具记录推断，不计入排名','Possible experiment · inferred from tool evidence, unranked'),
    e.span_id, e.cwd, e.started_at, e.ended_at, r.result,
    e.inferred_launch_error && (e.inferred_launch_run+' · '+e.inferred_launch_error+' · Shell exit '+e.exit_code),
    e.duration_s!=null ? fmtDur(e.duration_s) : '', e.details_redacted ? tr('已遮盖部分内容，分享前请核对','Partly masked, review before sharing') :
      tr('分享前请核对敏感内容','Review before sharing'),
    e.details_truncated ? tr('详情已截断','Details truncated') : '',
    e.recovery_verified===false ? tr('旧版补录未核实','Unverified legacy import') : ''].filter(Boolean).join('  ·  ');
  detail.append(head);
  function block(title,text,open) {
    const section=document.createElement('details');
    const caption=document.createElement('summary');
    const pre=document.createElement('pre');
    section.open=open;
    caption.textContent=title;
    pre.textContent=text;
    section.append(caption,pre);
    detail.append(section);
  }
  block(e.command_text ? tr('完整命令','Full command') : tr('命令摘要','Command summary'), r.label,true);
  let found=false;
  for(const [name,label] of [['combined_output',tr('合并输出','Combined output')],['stdout','stdout'],['stderr','stderr']]) {
    if(typeof e[name]!=='string')continue;
    found=true;
    const value=e[name], lines=value ? value.split('\n').length - Number(value.endsWith('\n')) : 0;
    block(label+' · '+lines+tr(' 行',' lines'),value || tr('（空）','(empty)'),lines<=40 && value.length<=4000);
  }
  if(!found) detail.append(document.createTextNode(tr('未记录输出','Output not recorded')));
}

function showTrajectory(el, evidence, tl={}) {
  const t = trajectory, tr = viewerText, lang = state.language;
  if (t.source === evidence && t.lang === lang && el.querySelector('.traj-list') && !t.clock) return;
  const editing = document.activeElement === el.querySelector('.traj-nav input');
  const cursor = editing && document.activeElement.selectionStart;
  t.source = evidence;
  t.lang = lang;
  t.observer?.disconnect();
  state.tlAxis = null;
  clearInterval(t.clock);
  t.clock=null;
  const events = trajectoryEvents(evidence,tl);
  const windows=events.filter(r=>r.e.evaluationWindow);
  const pending=windows.filter(r=>r.e.pending);
  const hasAgent=events.some(r=>r.section==='Agent');
  const live=()=>LIVE_API && state.liveEnabled && !state.liveDisconnected;
  const initial=t.recent==null && events.some(r=>Number.isFinite(r.start));
  if(initial)t.recent=!!LIVE_API && !t.selected && !t.range;
  function advance() {
    const now=Date.now();
    for (const r of pending) {
      const running=live() && evaluationIsLive(r.e,now);
      r.end=running ? Math.max(r.start,now) : r.start;
      r.e.status=running ? 'running' : 'end_unknown';
      r.result=running ? tr('运行中','Running') : tr('结束未知','End unknown');
      r.color=running ? '#49bd94' : '#d39a47';
      r.elapsed=running ? fmtDur((r.end-r.start)/1000) : '';
    }
  }
  advance();
  const bands=turnBands(events);
  const modes = {wall:tr('统一时间','Wall time'),duration:tr('分时钟域','By clock'),calls:tr('顺序','Order')};
  const groups = {activity:tr('活动类型','Activity'),strategy:tr('策略 N','Strategy N'),candidate:tr('候选 C','Candidate C')};
  el.innerHTML = `<div class="traj-nav"><div class="traj-modes">${Object.entries(modes).map(([key,name])=>
    `<button data-mode="${key}">${name}</button>`).join('')}</div>
    <label>${tr('分组','Group')} <select data-group>${Object.entries(groups).map(([key,name])=>
      `<option value="${key}">${name}</option>`).join('')}</select></label><span class="traj-count"></span>
    <button data-recent>${tr('最近 30 分钟','Latest 30 min')}</button>
    <button data-fold></button>
    <button data-zoom="0.5">−</button><button data-zoom="0">${tr('全览','Fit')}</button><button data-zoom="2">+</button>
    <small></small><input type="search" placeholder="${tr('搜索策略、版本、指令或用例','Search strategy, version, command or case')}"></div>
    ${!hasAgent && events.length ? `<div class="traj-nav traj-notice"><span>${tr('未采集 Agent 活动，当前仅有 Harness 记录。空白不代表空闲。','No Agent activity captured. Harness records only. Blank time does not imply idle time.')}</span></div>` : ''}
    <div class="traj-map"><div><canvas></canvas></div></div>
    <div class="traj-range"><span></span><button data-focus>${tr('放大选区','Zoom to range')}</button><button data-clear>${tr('清除','Clear')}</button></div>
    <div class="traj-list" tabindex="0"><div></div></div><div class="traj-split" role="separator" tabindex="0" aria-orientation="horizontal" hidden></div>
    <div class="traj-detail" hidden></div>`;
  const nav = el.querySelector('.traj-nav'), input = nav.querySelector('input');
  const canvas = el.querySelector('canvas'), map = el.querySelector('.traj-map');
  const list = el.querySelector('.traj-list'), space = list.firstElementChild;
  const detail = el.querySelector('.traj-detail');
  const splitter=el.querySelector('.traj-split');
  splitter.title=tr('拖动调整详情高度 · 双击恢复默认','Drag to resize details · Double-click to reset');
  splitter.setAttribute('aria-label',splitter.title);
  function resizeDetail(value) {
    const max=Math.max(64,list.clientHeight+detail.offsetHeight-84);
    t.detailHeight=value==null ? null : Math.round(Math.max(64,Math.min(value,max)));
    detail.style.height=t.detailHeight==null ? '' : t.detailHeight+'px';
    splitter.setAttribute('aria-valuenow',Math.round(detail.offsetHeight));
    splitter.setAttribute('aria-valuemin',64);
    splitter.setAttribute('aria-valuemax',max);
  }
  let sizing;
  splitter.onpointerdown=e=>{
    if(e.button!==0)return;
    sizing={y:e.clientY,height:detail.offsetHeight};
    splitter.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  splitter.onpointermove=e=>{
    if(sizing && splitter.hasPointerCapture(e.pointerId))resizeDetail(sizing.height+sizing.y-e.clientY);
  };
  splitter.onlostpointercapture=()=>{sizing=null;};
  splitter.ondblclick=()=>resizeDetail(null);
  splitter.onkeydown=e=>{
    if(!['ArrowUp','ArrowDown','Home'].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    resizeDetail(e.key==='Home'?null:detail.offsetHeight+(e.key==='ArrowUp'?16:-16));
  };
  const height = 28, left = 190, pitch = 20;
  const summary=el.querySelector('.traj-range');
  let rows, plot, axes, first, last, frame, active, lanes, hits=[], drawFrame;
  const ordered=()=>t.mode==='calls';
  const shared=()=>t.mode==='wall';
  let domainCount=0;
  function groupName(r) {
    if (r.lane===3) return tr('知识访问','Knowledge');
    if (r.lane<4 || r.lane===10) return r.name;
    if (t.grouping==='strategy') return r.strategy ? (r.strategyTitle || r.strategy) : tr('未关联策略','No linked strategy');
    if (t.grouping==='candidate') return r.version || r.task || tr('未关联候选','No linked candidate');
    if (r.e.operation==='artifact') return tr('诊断文件','Artifacts');
    if (r.e.operation==='promote') return tr('版本晋升','Promotion');
    if (r.e.operation==='case_checkpoint') return tr('用例','Cases');
    if (r.lane===4) return tr('精度检查','Accuracy');
    if (r.lane===5) return tr('性能测试','Benchmark');
    if (r.lane===6) return r.e.phase==='profile' ? tr('硬件采集','Hardware profile') : r.name;
    if (r.lane===8 || r.lane===9) return tr('评测任务','Evaluation');
    return r.name;
  }
  // Section headers keep the same height when their child lanes toggle.
  function laneIndex(y) {
    let lo=0, hi=lanes.length;
    while(lo<hi) {
      const mid=(lo+hi)>>>1;
      if(lanes[mid].top<=y)lo=mid+1;
      else hi=mid;
    }
    return Math.max(0,lo-1);
  }
  function layout() {
    axes = new Map();
    domainCount=new Set(plot.filter(r=>Number.isFinite(r.start)).map(r=>r.axis)).size;
    for (const [i,r] of plot.entries()) {
      r.scale=null;
      if (!ordered() && !Number.isFinite(r.start)) { r.x0=r.x1=NaN; continue; }
      const key=ordered() ? 'sequence' : shared() ? 'wall-time' : r.axis;
      r.x0=ordered()? i : r.start;
      r.x1=ordered()? i+1 : r.end;
      if (!axes.has(key)) axes.set(key,{axis:key,min:r.x0,max:r.x1,groups:new Map()});
      const axis=axes.get(key);
      axis.min=Math.min(axis.min,r.x0);
      axis.max=Math.max(axis.max,r.x1);
      const label=groupName(r);
      const group=r.section+':'+(t.grouping==='strategy' && r.strategy && r.lane>=4 && r.lane<10 ? 'N:'+r.strategy : label);
      if (!axis.groups.has(group)) axis.groups.set(group,{label,indices:[]});
      axis.groups.get(group).indices.push(i);
    }
    // Historical receipts lack a machine ID. Share the UTC scale, never
    // fabricate a clock binding or include them in calibrated selections.
    const legacy = axes.get('legacy-utc');
    const anchor = plot.find(r => r.e.session_id && r.e.clock_domain) ||
      plot.find(r => r.e.clock_domain && r.lane >= 4);
    const host = axes.get(anchor?.axis);
    if (legacy && host) {
      host.min = legacy.min = Math.min(host.min, legacy.min);
      host.max = legacy.max = Math.max(host.max, legacy.max);
    }
    lanes = [];
    let extra=0;
    const nextY=()=>lanes.length*pitch+extra;
    // Keep uncalibrated clocks separate. Put evaluation tracks ahead of
    // isolated KB and Roofline receipts, without reordering the event list.
    const priority = axis => {
      const groups = [...axis.groups.values()];
      if (groups.some(g=>plot[g.indices[0]].section==='Agent')) return 0;
      return groups.some(g=>g.indices.some(i=>plot[i].e.evaluation_id)) ? 1 : 2;
    };
    let previousSection;
    for (const axis of [...axes.values()].sort((a,b)=>priority(a)-priority(b))) {
      // Keep separate clock rulers and sequence order linear.
      Object.assign(axis,trajectoryScale(axis.min,axis.max,plot,shared() && t.fold));
      axis.span=Math.max(ordered()?1:1000,axis.span);
      axis.top=nextY();
      lanes.push({axis});
      const groups = [...axis.groups.values()].sort((a,b)=>Math.min(4,plot[a.indices[0]].lane)-Math.min(4,plot[b.indices[0]].lane));
      const onAxis=b=>shared() || b.axis===axis.axis;
      const showBands=!ordered() && !t.query.trim();
      const turns=showBands ? bands.turns.filter(onAxis) : [];
      const model=showBands ? bands.model.filter(onAxis) : [];
      const waits=showBands ? bands.waits.filter(onAxis) : [];
      let section, header, modelAdded;
      for (const {label:name,indices} of groups) {
        const owner=plot[indices[0]].section;
        if(section!==owner) {
          section=owner;
          // One heading for adjacent sections. Collapsed summaries still
          // require a separate projection on each independent ruler.
          const continuation=previousSection===owner;
          previousSection=owner;
          if (!continuation || t.collapsed.has(owner)) {
            const size=28;
            header={axis,section,continuation,y:nextY(),size,tracks:[],turns:owner==='Agent'?turns:[]};
            extra+=size-pitch;
            lanes.push(header);
          }
        }
        const collapsed=t.collapsed.has(section);
        if(owner==='Agent' && !modelAdded && plot[indices[0]].lane!==0 && (model.length || waits.length)) {
          const band={axis,model,waits};
          if(collapsed)header.tracks.push(band);
          else lanes.push(band);
          modelAdded=true;
        }
        const tracks = [];
        for (const index of indices) {
          const r = plot[index];
          let slot = tracks.findIndex(track=>track.end<=r.x0);
          if (slot<0) {
            slot = tracks.length;
            tracks.push({axis,name,indices:[]});
          }
          tracks[slot].indices.push(index);
          tracks[slot].end = r.x1;
          r.y = collapsed ? header.y : nextY()+Math.floor(slot/(r.lane===2 ? 2 : 1))*pitch;
          r.scale = axis;
        }
        if(collapsed) {
          for(const track of tracks)header.tracks.push(track);
          continue;
        }
        if (plot[indices[0]].lane===2) {
          // Pack two simultaneous calls per 20px row, with one shared group label.
          const top = nextY();
          const size = Math.ceil(tracks.length/2)*pitch;
          for (let k=0;k<tracks.length;k+=2) {
            lanes.push({axis,name,indices:tracks[k].indices,second:tracks[k+1]?.indices,
              tools:{top,size,count:tracks.length}});
          }
        } else {
          tracks.forEach((track,i)=>{track.continuation=i>0;});
          lanes.push(...tracks);
        }
      }
    }
    let bottom=0;
    for(const lane of lanes) {
      lane.top=bottom;
      bottom+=lane.size || pitch;
      lane.axis.bottom=bottom;
    }
    map.style.height = Math.max(45,bottom+16)+'px';
    map.firstChild.style.height = Math.max(pitch,bottom)+'px';
    nav.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===t.mode)));
    const wall=axes.get('wall-time');
    const fold=nav.querySelector('[data-fold]'), recent=nav.querySelector('[data-recent]');
    fold.hidden=recent.hidden=!wall;
    const gaps=wall?.gaps || [];
    fold.textContent=tr('折叠空档','Fold gaps')+(gaps.length?' · '+gaps.length:'');
    fold.setAttribute('aria-pressed',String(t.fold));
    fold.title=[tr('折叠超过 5 分钟的无记录区间，点击切换','Toggle gaps longer than 5 minutes'),
      ...gaps.map(g=>fmtClock(g.from)+' – '+fmtClock(g.to)+' · '+trajectoryGapLabel(g))].join('\n');
    nav.querySelector('small').textContent = [shared() && domainCount>1 ? domainCount+tr(' 个时钟域 · 跨域未校准',' clocks · uncalibrated across clocks') : axes.size>1 ? axes.size+tr(' 个独立时钟域',' independent clocks') : '',
      ordered()?tr('等宽 · 按列表顺序','Equal spacing · list order'):!shared() && plot.some(r=>r.uncertainty!=null) ? tr('已校准','Calibrated') : '',
      plot.some(r=>r.lane===2) ? tr('工具','Tools')+' '+plot.filter(r=>r.lane===2).length :
        plot.some(r=>r.e.evaluationWindow) ? tr('评测墙钟时间','Evaluation wall time') :
        plot.length && plot.every(r=>r.start===r.end) ? tr('仅有时间点','Timestamps only') : ''].filter(Boolean).join(' · ');
  }
  const width = ()=>Math.max(1,(map.clientWidth-left-18)*t.zoom);
  const xPos = (ms,axis)=>left+6+axis.project(ms)/axis.span*width()-map.scrollLeft;
  let bandHits=[];
  function draw() {
    nav.querySelector('[data-recent]').setAttribute('aria-pressed',String(!!t.recent && shared()));
    const w=map.clientWidth,h=map.clientHeight,d=window.devicePixelRatio||1;
    if (!w || !h) return;
    const full = Math.ceil(left+width()+18)+'px';
    if (canvas.parentElement.style.width !== full) canvas.parentElement.style.width=full;
    if (canvas.width!==Math.round(w*d) || canvas.height!==Math.round(h*d)) {
      canvas.width=Math.round(w*d); canvas.height=Math.round(h*d);
      canvas.style.width=w+'px'; canvas.style.height=h+'px';
    }
    const ctx=canvas.getContext('2d');
    ctx.setTransform(d,0,0,d,0,0);
    ctx.clearRect(0,0,w,h);
    const style=getComputedStyle(map);
    const ink=style.getPropertyValue('--text').trim(), muted=style.color;
    hits=[];bandHits=[];
    const selected=rows[active];
    const related=new Set(selected?.children || []);
    if(selected?.parent)related.add(selected.parent);
    const firstLane=laneIndex(map.scrollTop);
    function ruler(axis,y,gridBottom) {
      ctx.fillStyle=getComputedStyle(el).backgroundColor;
      ctx.fillRect(0,y,w,pitch);
      ctx.fillStyle=muted;
      ctx.font='11px monospace';
      ctx.fillText(ordered()?tr('事件序号','Event #'):shared()?tr('记录时间 · 本地时区','Wall time · local'):axis.axis==='legacy-utc'?tr('旧记录 · 未校准','Legacy · uncalibrated'):axis.axis,10,y+14,left-15);
      if (!ordered() && axis.min===axis.max) {
        ctx.fillText(fmtClock(axis.min),left+6,y+14);
        return;
      }
      const minStep=100*axis.span/width();
      const step=ordered()?Math.max(1,Math.ceil(minStep)):[1,2,5,10,20,50,100,200,500,1000,2000,5000,10000,15000,30000,60000,120000,300000,600000,1800000,3600000].find(n=>n>=minStep) || Math.ceil(minStep/3600000)*3600000;
      // Jump over compressed intervals even when zoomed to millisecond ticks.
      const start=axis.invert(map.scrollLeft/width()*axis.span);
      let gapIndex=0;
      for(let tick=Math.ceil(start/step)*step;tick<=axis.max;tick+=step){
        while(gapIndex<axis.gaps.length && axis.gaps[gapIndex].to<=tick) gapIndex++;
        const next=axis.gaps[gapIndex];
        if(next && tick>=next.from) {
          tick=Math.ceil(next.to/step)*step-step;
          continue;
        }
        const x=xPos(tick,axis);
        if(x>w)break;
        const stamp=ordered() ? '#'+(tick+1) : fmtClock(tick)+(step<1000 ? '.'+String(new Date(tick).getMilliseconds()).padStart(3,'0') : '');
        if(!ordered() || tick<axis.max) ctx.fillText(stamp,x,y+14);
        ctx.fillStyle='#8a97ac28';
        ctx.fillRect(x,y+pitch,1,Math.max(0,gridBottom-y-pitch));
        ctx.fillStyle=muted;
      }
      let lastLabel=left;
      for(const gap of axis.gaps) {
        const a=Math.max(left,xPos(gap.from,axis)),b=Math.min(w,xPos(gap.to,axis));
        if(b<=a)continue;
        const size=Math.max(3,b-a);
        ctx.fillStyle='#d19a4126';
        ctx.fillRect(a,y,size,Math.max(0,gridBottom-y));
        const duration=trajectoryGapLabel(gap);
        const caption='// '+duration, labelWidth=caption.length*7+6;
        const x=Math.max(left,Math.min(w-labelWidth,(a+b-labelWidth)/2));
        if(x>=lastLabel) {
          ctx.fillStyle=getComputedStyle(el).backgroundColor;
          ctx.fillRect(x,y,labelWidth,pitch);
          ctx.fillStyle=ink;
          ctx.fillText(caption,x+3,y+14);
          lastLabel=x+labelWidth;
        }
        bandHits.push({x:a,right:a+size,y,height:gridBottom-y,title:
          tr('已折叠无记录区间 ','Folded gap ')+fmtClock(gap.from)+' – '+fmtClock(gap.to)+' · '+duration});
      }
    }
    function drawBands(track,top,size,mini) {
      const {axis,model,waits}=track;
      for(const [intervals,waiting] of [[model,false],[waits,true]]) {
        for(const interval of intervals) {
          const x=Math.max(left,xPos(interval.start,axis)),right=Math.min(w,xPos(interval.end,axis));
          if(right<=x)continue;
          ctx.fillStyle=waiting?'#96a6bb88':'#ae89ef58';
          ctx.fillRect(x,top,right-x,size);
          if(!mini) {
            const duration=fmtDur((interval.end-interval.start)/1000);
            const title=waiting?tr('轮间等待 · 推断','Between turns · inferred'):
              tr('推断处理区间，可能包含生成、调度或请求等待','Inferred processing, including possible generation, scheduling or request latency');
            bandHits.push({x,right,y:top,height:size,title:title+' · '+duration});
            if(right-x>64) {
              ctx.fillStyle=ink;
              ctx.fillText(waiting?tr('轮间等待','Between turns'):duration,x+4,top+10,right-x-8);
            }
          }
        }
      }
    }
    function projection(header,y) {
      const {tracks,axis,turns}=header;
      const size=(header.size-4)/Math.max(1,tracks.length);
      ctx.save();ctx.beginPath();ctx.rect(left,y,w-left,header.size);ctx.clip();
      for(const turn of turns) {
        const a=xPos(turn.start,axis),b=xPos(turn.end,axis);
        ctx.fillStyle='#a18ace22';ctx.fillRect(a,y,b-a,header.size);
        ctx.fillStyle='#a18aceaa';ctx.fillRect(a,y,b-a,1);
      }
      tracks.forEach((track,k)=>{
        const top=y+2+k*size;
        if(track.model){drawBands(track,top,size,true);return;}
        for(const i of track.indices) {
          const r=plot[i],x=xPos(r.x0,axis),right=Math.max(x+2,xPos(r.x1,axis));
          if(x>w)break;
          if(right<left)continue;
          ctx.fillStyle=r.color;
          ctx.fillRect(x,top,right-x,Math.max(1,size-.5));
          if(r===selected || related.has(r)) {
            ctx.strokeStyle=r===selected?'#529dff':'#37cfbb';ctx.lineWidth=1.5;
            ctx.strokeRect(x-1,top,right-x+2,Math.max(2,size));
          }
          hits.push({x,right,y:top,height:size,i});
        }
      });
      ctx.restore();
    }
    for(let j=firstLane;j<lanes.length && lanes[j].top-map.scrollTop<h;j++){
      const {axis,name,indices,second,tools}=lanes[j],y=lanes[j].top-map.scrollTop;
      const section=lanes[j].section;
      if(section) {
        ctx.fillStyle=section==='Agent'?'#a18ace18':'#43b6c915';
        ctx.fillRect(0,y,w,lanes[j].size);
        ctx.font='600 12px system-ui';
        ctx.fillStyle=ink;
        ctx.fillText((t.collapsed.has(section)?'▸  ':'▾  ')+(lanes[j].continuation ? tr('分时钟概览','Clock summary') : section),10,y+lanes[j].size/2+4);
        if(t.collapsed.has(section))projection(lanes[j],y);
        continue;
      }
      if(lanes[j].model) {
        ctx.font='11px system-ui';ctx.fillStyle=ink;
        ctx.fillText(tr('模型 · 推断','Model · inferred'),24,y+14);
        drawBands(lanes[j],y+3,pitch-6,false);
        continue;
      }
      if(!indices){if(j!==firstLane) ruler(axis,y,axis.bottom-map.scrollTop);continue;}
      if(!tools || tools.top+tools.size===lanes[j].top+pitch) {
        ctx.fillStyle='#8998ac17';ctx.fillRect(0,y+pitch-1,w,1);
      }
      ctx.fillStyle=ink;ctx.font='11px system-ui';
      if (!tools) ctx.fillText(lanes[j].continuation && j>firstLane+1 ? '  ↳' : name,24,y+14,left-30);
      else if (tools.top===lanes[j].top || (j===firstLane+1 && tools.top<=lanes[firstLane].top)) {
        const top=Math.max(pitch,tools.top-map.scrollTop), bottom=tools.top+tools.size-map.scrollTop;
        ctx.fillStyle='#e99a42';
        ctx.fillRect(left-7,top+2,2,Math.max(0,bottom-top-4));
        ctx.fillText(name,24,(top+bottom)/2+4);
        ctx.fillStyle=muted;
        ctx.fillText(tr('峰值并发 ','Peak ')+tools.count,left-92,(top+bottom)/2+4,80);
      }
      const compact=tools && tools.count>1;
      const lineHeight=compact ? pitch/2 : pitch;
      for (const [slot,track] of (second ? [indices,second] : [indices]).entries()) {
        const top=y+slot*lineHeight, pad=compact ? 1 : 4;
        ctx.save();ctx.beginPath();ctx.rect(left,top,w-left,lineHeight);ctx.clip();
        for(const i of track) {
          const r=plot[i], x=xPos(r.x0,axis), right=Math.max(x+(ordered()?1:4),xPos(r.x1,axis));
          if(x>w)break;
          if(right<left)continue;
          ctx.fillStyle=r.color;
          if ((r.lane===8 || r.lane===9) && r.x0===r.x1) {
            ctx.beginPath();ctx.moveTo(x,top+4);ctx.lineTo(x+4,top+10);
            ctx.lineTo(x,top+16);ctx.lineTo(x-4,top+10);ctx.fill();
          } else ctx.fillRect(x,top+pad,Math.max(ordered()?1:4,right-x-1),lineHeight-2*pad);
          if(!tools && right-x>66){
            const caption=r.e.evaluationWindow && !ordered() ? [r.task,r.e.pending ? r.result : fmtDur(r.e.duration_s)].join(' · ') : r.name+' '+(r.e.case_id||'');
            ctx.fillStyle='#162331';ctx.fillText(caption,x+4,top+14,right-x-8);
          }
          if(r===selected || related.has(r)){ctx.strokeStyle=r===selected?'#529dff':'#37cfbb';ctx.lineWidth=2;ctx.strokeRect(x-1,top+1,right-x+1,lineHeight-2);}
          hits.push({x,right,y:top,height:lineHeight,i});
        }
        ctx.restore();
      }
    }
    if(lanes[firstLane]) ruler(lanes[firstLane].axis,0,lanes[firstLane].axis.bottom-map.scrollTop);
    else {ctx.fillStyle=muted;ctx.fillText(tr('无可定位的时间戳','No timestamps'),10,17);}
    const axis=axes.get(t.range?.axis);
    if(axis) {
      const a=xPos(t.range.lo,axis), b=xPos(t.range.hi,axis);
      const y=Math.max(pitch,axis.top+pitch-map.scrollTop), bottom=Math.min(h,axis.bottom-map.scrollTop);
      if(bottom<=y)return;
      ctx.save();ctx.beginPath();ctx.rect(left,y,w-left,bottom-y);ctx.clip();
      ctx.fillStyle='#69a5ff30';ctx.fillRect(a,y,b-a,bottom-y);
      ctx.fillStyle='#87baff';
      for(const x of [a,b])ctx.fillRect(x-1.5,y,3,bottom-y);
      ctx.restore();
    }
  }
  map.onscroll=()=>{
    if(t.recent && map.scrollLeft<t.left-2)t.recent=false;
    t.left=map.scrollLeft;t.scrollY=map.scrollTop;
    if(!drawFrame)drawFrame=requestAnimationFrame(()=>{drawFrame=null;draw();});};
  let highlighted = null;
  function updateRange(top) {
    const range=t.range, axis=axes.get(range?.axis);
    if(!axis)t.range=null;
    // A brush only marks rows. Search alone determines the list and chart domain.
    rows=plot;
    const matches=axis ? rows.filter(r=>r.scale===axis && r.x0<range.hi &&
      (r.x1>range.lo || (r.x0===r.x1 && r.x0===range.lo))) : rows;
    highlighted=axis ? new Set(matches) : null;
    active=rows.findIndex(r=>r.key===t.selected);
    if(active<0)splitter.hidden=detail.hidden=true;
    nav.querySelector('.traj-count').textContent=rows.length+' / '+events.length;
    summary.querySelectorAll('button').forEach(b=>b.hidden=!axis);
    summary.classList.toggle('selected',Boolean(axis));
    const info=summary.querySelector('span');
    if(!axis) {
      const unknown=plot.filter(r=>r.e.evaluationWindow && r.e.status==='end_unknown').length;
      info.textContent=(unknown ? unknown+tr(' 条评测结束未知 · ',' evaluations with unknown end · ') : '')+
        tr('拖动框选 · 点击空白取消 · 双击选区放大 · Shift 拖动平移 · 滚轮缩放 · Esc 全览',
        'Drag to select · Click empty space to clear · Double-click to zoom · Shift-drag to pan · Wheel to zoom · Esc to fit');
    } else {
      const {lo,hi}=range;
      const parts=ordered() ? ['#'+(Math.floor(lo)+1)+' – #'+Math.ceil(hi)] :
        [fmtClock(lo)+' – '+fmtClock(hi),fmtDur((hi-lo)/1000)];
      parts.push(matches.length+tr(' 条命中',' matches'));
      const toolCount=matches.filter(r=>r.lane===2).length;
      const separateTools=!ordered() && plot.some(r=>r.lane===2 && r.scale!==axis);
      if(toolCount || !separateTools)parts.push(tr('工具 ','Tools ')+toolCount);
      if(separateTools)parts.push(tr('工具时间未对齐','Separate tool clock'));
      if(shared() && domainCount>1){
        parts.push(tr('跨域未校准 · 分域查看覆盖时长','Uncalibrated · use By clock for coverage'));
      } else if(!ordered()){
        for(const [lane,name] of [[4,tr('精度','Accuracy')],[5,tr('测速','Timing')],[7,tr('环境','Setup')]]) {
          const ms=trajectoryCoverage(matches,lo,hi,lane);
          if(ms>0)parts.push(name+' '+fmtDur(ms/1000));
        }
        // Inferred context never changes measured coverage.
        const covered=trajectoryCoverage(matches,lo,hi,null,true);
        const wall=trajectoryCoverage(matches.filter(r=>r.e.evaluationWindow),lo,hi,null,true);
        if(wall>0)parts.push(tr('评测覆盖 ','Evaluation coverage ')+fmtDur(wall/1000));
        const gaps=Math.max(0,hi-lo-covered);
        parts.push(tr('未直接观测 ','Not directly observed ')+fmtDur(gaps/1000));
      }
      const ids=[...new Set(matches.map(r=>r.version?.split(' · ')[0]).filter(Boolean))];
      if(ids.length)parts.push(ids.join('、'));
      info.textContent=parts.join('    ·    ');
    }
    info.title=info.textContent;
    space.style.height=rows.length*height+'px';
    if(top!=null) list.scrollTop=top;
    else if(axis && matches.length) {
      const firstIndex=rows.indexOf(matches[0]), lastIndex=rows.indexOf(matches.at(-1));
      const middle=rows.indexOf(matches[Math.floor((matches.length-1)/2)]);
      const target=(lastIndex-firstIndex+1)*height>list.clientHeight
        ? firstIndex*height : (middle+0.5)*height-list.clientHeight/2;
      list.scrollTo({top:target,behavior:drag && !drag.finished ? 'instant' : 'smooth'});
    }
    paint(true);
    draw();
  }
  function zoomTo(zoom,fraction,anchor) {
    t.zoom=Math.max(1,Math.min(512,zoom));
    canvas.parentElement.style.width=Math.ceil(left+width()+18)+'px';
    map.scrollLeft=fraction*width()-anchor;
    t.left=map.scrollLeft;
    draw();
  }
  // End at the latest observation, even when inspecting a historical run.
  function recent(scrollList=false) {
    const axis=axes.get('wall-time');
    if(!axis)return;
    t.recent=true;
    const start=Math.max(axis.min,axis.max-30*60000);
    const span=axis.project(axis.max)-axis.project(start);
    zoomTo(axis.span/Math.max(1000,span),1,map.clientWidth-left-18);
    if(scrollList) {
      const last=rows.findLastIndex(r=>Number.isFinite(r.start));
      t.top=list.scrollTop=Math.max(0,(last+1)*height-list.clientHeight);
      paint(true);
    }
  }
  function zoomByFactor(factor,anchor=(map.clientWidth-left-18)/2) {
    t.recent=false;
    zoomTo(t.zoom*factor,(map.scrollLeft+anchor)/width(),anchor);
  }
  function focusInterval(axis,lo,hi,minimum) {
    t.recent=false;
    const a=axis.project(lo),b=axis.project(hi);
    zoomTo(axis.span/Math.max(minimum,(b-a)*1.5),(a+b)/2/axis.span,(map.clientWidth-left-18)/2);
  }
  function reset() {
    drag=null;
    t.recent=false;
    map.scrollTop=0;
    t.range=null;
    t.selected=null;
    zoomTo(1,0,0);
    updateRange();
  }
  t.reset=reset;
  t.zoomBy=zoomByFactor;
  const grouping=nav.querySelector('[data-group]');
  grouping.value=t.grouping;
  grouping.onchange=()=>{
    t.grouping=grouping.value;
    layout();
    updateRange(list.scrollTop);
    if(active>=0)select(active,false,false);
  };
  nav.onclick=e=>{
    if(e.target.hasAttribute('data-recent')) {
      t.range=null;
      updateRange(list.scrollTop);
      recent(true);
      return;
    }
    if(e.target.hasAttribute('data-fold')) {
      const before=axes.get('wall-time');
      const center=before.invert((map.scrollLeft+(map.clientWidth-left-18)/2)/width()*before.span);
      t.fold=!t.fold;
      layout();
      const after=axes.get('wall-time');
      if(t.recent)recent();
      else if(t.zoom>1)zoomTo(t.zoom,after.project(center)/after.span,(map.clientWidth-left-18)/2);
      updateRange(list.scrollTop);
      return;
    }
    const mode=e.target.dataset.mode;
    if(mode && mode!==t.mode){
      t.mode=mode;
      t.recent=false;
      t.zoom=1;
      t.range=null;
      map.scrollTop=map.scrollLeft=0;
      layout();
      updateRange();
      if(active>=0)select(active,false,false);
    }
    const factor=e.target.dataset.zoom;
    if(factor!=null) +factor ? zoomByFactor(+factor) : reset();
  };
  function focusRange(){
    const a=axes.get(t.range?.axis);
    if(a)focusInterval(a,t.range.lo,t.range.hi,1);
  }
  summary.querySelector('[data-focus]').onclick=focusRange;
  summary.querySelector('[data-clear]').onclick=()=>{t.range=null;updateRange();};
  function paint(force=false) {
    const a = Math.max(0,Math.floor(list.scrollTop/height)-6);
    const b = Math.min(rows.length,Math.ceil((list.scrollTop+list.clientHeight)/height)+6);
    if (!force && first === a && last === b) return;
    first = a;
    last = b;
    space.innerHTML = rows.slice(a,b).map((r,k)=>{
      const i = a+k;
      const linked=rows[active] && (r.parent===rows[active] || rows[active].parent===r);
      return `<button class="traj-row" data-linked="${!!linked}" data-timeline-focus="${highlighted ? (highlighted.has(r)?'inside':'outside') : 'none'}" data-index="${i}" aria-pressed="${i===active}" style="top:${i*height}px;--lane:${r.color}">
        <span>${r.n}</span><time>${r.time}</time><b>${esc(r.name)}</b><span>${esc(r.description)}</span>
        <code>${esc(r.label.slice(0,512).replace(/\s+/g,' '))}</code><span class="${r.failed?'traj-failed':r.e.status==='completed'||r.e.exit_code===0?'traj-ok':''}">${esc(r.result)}</span>
        <span>${r.e.duration_s != null ? esc(fmtDur(r.e.duration_s)) : esc(r.elapsed || '')}</span></button>`;
    }).join('') || '<p>'+viewerText('没有匹配事件','No matching events')+'</p>';
  }
  function showLinks(r) {
    const targets=r.parent ? [r.parent] : r.children;
    if(!targets?.length)return;
    const bar=document.createElement('div');
    bar.className='traj-links';
    bar.textContent=r.parent ? tr('上级工具 · 推断','Parent tool · inferred') :
      tr('关联活动 · 推断','Linked events · inferred')+' ('+targets.length+')';
    for(const target of targets) {
      const button=document.createElement('button');
      button.textContent='#'+target.n+' '+target.name+' '+(target.e.case_id || target.version || target.e.span_id || '');
      button.title=target.label.slice(0,256);
      button.onclick=()=>{
        if(!rows.includes(target)){input.value='';filter(0);}
        select(rows.indexOf(target),true);
      };
      bar.append(button);
    }
    detail.prepend(bar);
  }
  function select(i, center=false, reveal=true) {
    const r = rows[i];
    active = r ? i : -1;
    t.selected = r?.key;
    const opening=detail.hidden && r;
    splitter.hidden=detail.hidden=!r;
    if(opening)resizeDetail(t.detailHeight);
    if (r) {
      const e = r.e;
      detail.scrollTop=0;
      if (e.operation==='message_received' || (e.operation==='turn_start' && e.public_text)) {
        const head=document.createElement('div');
        head.className='traj-message-head';
        head.textContent=[r.name,r.description,r.time,
          e.details_redacted ? tr('部分内容已遮盖','Partly masked') : '',
          e.truncated ? tr('正文已截断','Text truncated') : ''].filter(Boolean).join(' · ');
        const body=document.createElement('div');
        body.className='traj-message-body';
        body.textContent=e.public_text || tr('本次会话仅记录了回复时间，未收录正文。',
          'Only the reply timestamp was recorded for this session.');
        detail.replaceChildren(head,body);
      } else if (r.lane===2 && (e.command_text || e.command)) toolTranscript(detail,r);
      else detail.textContent = [r.group,r.label,r.clock,r.uncertainty!=null ?
        tr('时差','Offset')+' '+r.delta.toFixed(3)+' ms ± '+r.uncertainty.toFixed(3)+' ms' : '',
        r.time==='—' ? tr('未记录时间','Untimed') : ''].filter(Boolean).join(' · ')+'\n'+JSON.stringify(e,null,2);
      showLinks(r);
      if(reveal && r.scale) {
        t.recent=false;
        const x=xPos(r.x0,r.scale);
        if(x<left || x>map.clientWidth-10) map.scrollLeft+=x-(map.clientWidth+left)/2;
        if(r.y<map.scrollTop+pitch || r.y>map.scrollTop+map.clientHeight-pitch) map.scrollTop=r.y-map.clientHeight/2;
      }
      if (center) list.scrollTop = (i+.5)*height-list.clientHeight/2;
    }
    draw();
    paint(true);
  }
  function filter(top) {
    t.query = input.value;
    const q = t.query.toLowerCase().trim();
    plot = q ? events.filter(r=>/^c\d+$/.test(q) ? r.description.toLowerCase().split(' ')[0]===q : /^n\d+$/.test(q) ? r.strategyNumber?.toLowerCase()===q : r.search.includes(q)) : events;
    layout();
    updateRange(top);
    select(rows.findIndex(r=>r.key===t.selected),false,false);
  }
  function hit(e) {
    if(e.offsetY<pitch || e.offsetX<left)return;
    return hits.findLast(h=>e.offsetY>=h.y && e.offsetY<h.y+h.height && e.offsetX>=h.x-1 && e.offsetX<=h.right+1);
  }
  let drag, moved=false, clearedRange;
  const sectionAt=y=>y>=pitch && lanes[laneIndex(map.scrollTop+y)]?.section;
  const axisAt=y=>lanes[laneIndex(map.scrollTop+(y<pitch?0:y))]?.axis;
  const valueAt=(x,a)=>a.invert(a.span*Math.max(0,Math.min(1,(x-left-6+map.scrollLeft)/width())));
  function edgeAt(x,axis) {
    if(!axis || t.range?.axis!==axis.axis)return;
    return ['lo','hi'].find(side=>Math.abs(xPos(t.range[side],axis)-x)<=6);
  }
  canvas.onpointerdown=e=>{
    if(e.pointerType==='touch' || e.button>1)return;
    moved=false;
    if(sectionAt(e.offsetY) && e.offsetX<left)return;
    const axis=axisAt(e.offsetY);
    if(!axis || e.offsetX<left)return;
    const edge=edgeAt(e.offsetX,axis);
    drag={axis,x:e.clientX,left:map.scrollLeft,pan:e.shiftKey || state.spaceDown || e.button===1,
      start:edge ? t.range[edge==='lo'?'hi':'lo'] : valueAt(e.offsetX,axis)};
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  canvas.onpointermove=e=>{
    if(!drag || !canvas.hasPointerCapture(e.pointerId)){
      canvas.style.cursor=sectionAt(e.offsetY) && e.offsetX<left?'pointer':edgeAt(e.offsetX,axisAt(e.offsetY))?'ew-resize':e.shiftKey?'grab':'crosshair';
      return;
    }
    const dx=e.clientX-drag.x;
    if(Math.abs(dx)<4 && !moved)return;
    moved=true;
    t.recent=false;
    if(drag.pan){map.scrollLeft=drag.left-dx;return;}
    const {axis,start}=drag;
    const end=valueAt(e.offsetX,axis);
    if(end===start)return;
    t.range={axis:axis.axis,lo:Math.min(start,end),hi:Math.max(start,end)};
    if(ordered()){t.range.lo=Math.floor(t.range.lo);t.range.hi=Math.ceil(t.range.hi);}
    t.selected=null;
    if(!drawFrame)drawFrame=requestAnimationFrame(()=>{drawFrame=null;if(drag)updateRange();});
  };
  canvas.onpointerup=canvas.onpointercancel=()=>{
    if(moved && drag && !drag.pan){drag.finished=true;updateRange();}
    drag=null;
  };
  canvas.onmousemove=e=>{
    const r=plot[hit(e)?.i];
    const band=bandHits.find(b=>b.x<=e.offsetX && e.offsetX<=b.right && b.y<=e.offsetY && e.offsetY<=b.y+b.height);
    canvas.title=band ? band.title : r ? [r.time,r.group,r.label.slice(0,256),r.result,shared()?r.clock:'',r.e.duration_s!=null?fmtDur(r.e.duration_s):''].join(' · ') : '';
  };
  canvas.onclick=e=>{
    if(moved)return;
    const section=sectionAt(e.offsetY);
    if(section && e.offsetX<left) {
      if(!t.collapsed.delete(section))t.collapsed.add(section);
      layout();
      updateRange(list.scrollTop);
      return;
    }
    const h=hit(e);
    if(!h){
      if(e.detail!==2)clearedRange=t.range;
      if(t.range){t.range=null;updateRange(list.scrollTop);}
      return;
    }
    clearedRange=null;
    const r=plot[h.i];
    if(highlighted && !highlighted.has(r)){t.range=null;updateRange();}
    select(rows.indexOf(r),true);
  };
  canvas.ondblclick=e=>{
    const axis=axisAt(e.offsetY);
    const range=t.range || clearedRange;
    clearedRange=null;
    if(!axis || axis.axis!==range?.axis || e.offsetX<left)return;
    const at=valueAt(e.offsetX,axis);
    if(at>=range.lo && at<=range.hi){
      t.range=range;
      updateRange(list.scrollTop);
      focusRange();
    }
  };
  canvas.addEventListener('wheel',e=>{
    if(e.shiftKey || Math.abs(e.deltaX)>Math.abs(e.deltaY)) {t.recent=false;return;}
    if (!e.deltaY)return;
    // Scroll long lane lists over the names, zoom over the plot.
    if(e.offsetX<left && !e.ctrlKey && !e.metaKey)return;
    e.preventDefault();
    e.stopPropagation();
    zoomByFactor(Math.exp(Math.max(-1,Math.min(1,-e.deltaY*(e.deltaMode?0.12:0.004)))),Math.max(0,e.offsetX-left-6));
  },{passive:false});
  map.onclick = e => {
    if((e.target===map || e.target===canvas.parentElement) && t.range && !moved){
      t.range=null;
      updateRange(list.scrollTop);
    }
  };
  list.onclick = e => {
    const button = e.target.closest('.traj-row');
    if (!button) {if(t.range){t.range=null;updateRange(list.scrollTop);}return;}
    const index=Number(button.dataset.index);
    if(highlighted && !highlighted.has(rows[index])){t.range=null;updateRange();}
    select(index);
  };
  list.onkeydown = e => {
    if (!['ArrowDown','ArrowUp'].includes(e.key) || !rows.length) return;
    e.preventDefault();
    list.focus({preventScroll:true});
    select(Math.max(0,Math.min(rows.length-1,active+(e.key==='ArrowDown'?1:-1))),true);
  };
  list.onscroll = () => {
    t.top = list.scrollTop;
    if (!frame) frame = requestAnimationFrame(()=>{ frame = null; paint(); });
  };
  input.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();input.blur();reset();}};
  input.oninput = () => { t.range=null; t.recent=false; t.zoom=1; t.left=map.scrollLeft=0; filter(0); };
  input.value = t.query;
  const savedLeft=t.left,savedY=t.scrollY || 0;
  filter(t.top);
  if(t.recent && shared() && axes.size) {
    recent(initial);
  } else map.scrollLeft=savedLeft;
  if (pending.some(r=>r.end>r.start)) t.clock=setInterval(()=>{
    if (!map.isConnected || state.view!=='timeline') {
      clearInterval(t.clock);
      return;
    }
    if (drag) return;
    advance();
    layout();
    if(t.recent)recent();
    updateRange(list.scrollTop);
    if(!pending.some(r=>r.end>r.start)) { clearInterval(t.clock); t.clock=null; }
  },1000);
  map.scrollTop=savedY;draw();
  if (editing) {
    input.focus({preventScroll:true});
    input.setSelectionRange(cursor,cursor);
  }
  t.observer = new ResizeObserver(()=>{
    if(!detail.hidden && list.clientHeight<83 && detail.offsetHeight>65)
      resizeDetail(detail.offsetHeight+list.clientHeight-84);
    if(t.recent && map.clientWidth>left+18)recent();
    draw();paint();
  });
  t.observer.observe(list);
  t.observer.observe(map);
}
