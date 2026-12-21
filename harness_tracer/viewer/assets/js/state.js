const state = {
  view: 'dag',
  language: 'zh-CN',
  selection: { kind: null, id: null },
  drawerTab: 'flow',
  highlightBest: false,
  fullOverview: false,
  showRefEdges: true,
  collapsedStrategies: {},
  activeLoopIter: {},
  activeTreeBranch: {},
  activeSingleRun: {},
  codeFileMode: {},
  readerOpen: true,
  readerCandidates: new Map(),
  readerFiles: new Map(),
  drawerForcedInAltView: false,
  tlCompressGaps: null,
  tlZoom: 1,
  tlPlayheadMs: null,
  tlHoverMs: null,
  tlAxis: null,
  tlScrubbing: false,
  tlPanning: false,
  tlPanButton: 0,
  tlPanMoved: false,
  tlSuppressNextClick: false,
  tlPanStartX: 0,
  tlPanStartY: 0,
  tlPanOriginLeft: 0,
  tlPanOriginTop: 0,
  tlGestureLastScale: 1,
  tlPendingZoomFactor: 1,
  tlPendingZoomClientX: null,
  tlZoomRafId: null,
  scale: 1,
  tx: 40,
  ty: 40,
  bounds: { minX: 0, minY: 0, maxX: 800, maxY: 500 },
  nodePos: {},
  subPos: {},
  foldPos: {},
  panCandidate: false,
  dragging: false,
  dragMoved: false,
  dragStartClientX: 0,
  dragStartClientY: 0,
  dragOriginTx: 0,
  dragOriginTy: 0,
  spaceDown: false,
  resizingDrawer: false,
  liveEnabled: Boolean(LIVE_API),
  liveDisconnected: false,
};

function viewerText(zh, en) {
  return state.language === 'en' ? en : zh;
}

// Short labels belong to this report only. Links and selections always use the original ID.
const strategyNumbers = new WeakMap();
function strategyNumber(node,oh) {
  if (!node || node.synthetic) return '';
  if (!node.posthoc || !oh?.strategy_nodes) return node.id || '';
  const nodes=oh.strategy_nodes;
  if (!strategyNumbers.has(nodes)) {
    const reserved=new Set(nodes.filter(n=>!n.posthoc).map(n=>n.id));
    const numbers=new Map();
    let next=1;
    for (const n of nodes) {
      if (!n.posthoc) continue;
      while (reserved.has('N'+next)) next++;
      numbers.set(n.id,'N'+next++);
    }
    strategyNumbers.set(nodes,numbers);
  }
  return strategyNumbers.get(nodes).get(node.id) || node.id;
}

function strategyHeading(node,oh) {
  const id=strategyNumber(node,oh), title=strategyText(node).title;
  return id && title!==id ? id+' · '+title : title;
}

function strategyText(node) {
  if (node.is_baseline && (!node.hypothesis || node.hypothesis === '冻结基线')) {
    return {title: viewerText('冻结基线', 'Frozen baseline'), summary: '', basis: ''};
  }
  const copy = node.translations?.[state.language] || {};
  const title = String(copy.title || viewerText(node.display_caption, '') || node.title || node.display_caption || node.hypothesis || node.id);
  const benefit = copy.expected_benefit !== undefined ? copy.expected_benefit : node.expected_benefit;
  return {
    title: title.replace(/^(?:事后归纳|探索记录) · /, ''),
    summary: copy.summary || node.summary || node.hypothesis || '',
    basis: copy.basis || (node.posthoc ? node.hypothesis : '') || '',
    benefit: benefit === null ? viewerText('未记录', 'Not recorded') : benefit,
  };
}

const NODE_W = 256;
const COMPOUND_W = 316;
const NODE_H = 128;
const COL_GAP = 48;
const ROW_GAP = 28;
const TREE_H_GAP = 40;
const TREE_V_GAP = 56;

function isSelected(kind, id) {
  return Boolean(state.selection && state.selection.kind === kind && (id === undefined || state.selection.id === id));
}

function selectedAttemptId() {
  return state.selection && state.selection.kind === 'attempt' ? state.selection.id : null;
}

function selectedStrategyId() {
  return state.selection && state.selection.kind === 'strategy' ? state.selection.id : null;
}

function selectedRunId() {
  return state.selection && state.selection.kind === 'run' ? state.selection.id : null;
}

function hasActiveSelection() {
  return Boolean(state.selection && state.selection.kind);
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fmtShortIso(iso) {
  if (!iso) return '未知';
  const s = String(iso);
  return s.replace('T', ' ').replace(/\.\d+/, '').replace('+00:00', 'Z');
}

function fmtDur(sec) {
  const s = Number(sec || 0);
  if (s <= 0) return '0s';
  if (s < 1) return Math.round(s * 1000) + 'ms';
  if (s < 60) return s.toFixed(1) + 's';
  const totalSec = Math.round(s);
  const m = Math.floor(totalSec / 60);
  const r = totalSec % 60;
  return m + 'm' + r + 's';
}

function fmtVal(v) {
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : Number(v.toPrecision(4)).toString();
  return String(v);
}

function fmtTokens(n) {
  const v = Number(n || 0);
  if (v >= 1000000) return (v / 1000000).toFixed(2) + 'M';
  if (v >= 1000) return (v / 1000).toFixed(1) + 'k';
  return String(Math.round(v));
}

function statusClass(st) {
  return 'st-' + String(st || 'running').replace(/[^A-Za-z0-9_-]/g, '');
}

function phaseColor(phase) {
  return (DAG.global_profiling && DAG.global_profiling.phase_colors && DAG.global_profiling.phase_colors[phase]) || '#64748b';
}

const PHASE_LABELS = {
  analysis: '分析规划',
  edit: '编写修改',
  compile: '编译构建',
  wait_device: '等待设备',
  eval: '验证评测',
  eval_accuracy: '精度验证',
  eval_perf: '性能测速',
  simulate: '仿真模拟',
  profile: '性能剖析',
  preflight: '环境预检',
  unattributed: '未归类间隔',
};

function phaseLabel(phase) {
  return PHASE_LABELS[phase] || phase;
}

const JOB_OUTCOME_META = {
  used_device: { label: '已执行设备任务', color: '#0d9488' },
  guard_exited_no_worker: { label: '执行前退出，任务未启动', color: '#f59e0b' },
  env_or_launch_failed: { label: '环境/启动失败，任务未启动', color: '#ea580c' },
  unacquired: { label: '已结算 0 用量', color: '#d97706' },
  terminal_unsettled: { label: '已结束，资源待结算', color: 'var(--day-purple, #a78bfa)' },
  unknown: { label: '执行状态未知', color: '#64748b' },
  in_flight: { label: '等待终态回执', color: '#3b82f6' },
};

function jobOutcomeMeta(tag) {
  return JOB_OUTCOME_META[tag] || { label: tag || '未知', color: '#64748b' };
}

function describeJobOutcome(job, receiptSpans) {
  const tag = job && job.outcome_tag ? job.outcome_tag : 'unknown';
  const base = jobOutcomeMeta(tag);
  const obs = (job && job.observation) || {};
  const matchedRec = Array.isArray(receiptSpans) && job && job.job_id
    ? receiptSpans.find(r => r && r.matched_job_id === job.job_id)
    : null;
  const hasExplicitConflict = Boolean(
    obs.resource_conflict === true
    || (Array.isArray(obs.conflicts) && obs.conflicts.length > 0)
    || Number(obs.conflicts_count || 0) > 0
    || (matchedRec && matchedRec.identity_ok !== false && Number(matchedRec.device_conflicts || 0) > 0)
  );
  let label = base.label;
  if (tag === 'guard_exited_no_worker' && hasExplicitConflict) {
    label = '设备被占用，本次未启动';
  }
  let startedWorker = null;
  if (obs.device_worker_started === true) {
    startedWorker = true;
  } else if (
    obs.device_worker_started === false
    || ['guard_exited_no_worker', 'env_or_launch_failed'].includes(tag)
  ) {
    startedWorker = false;
  }
  return { tag, label, color: base.color, startedWorker, hasExplicitConflict };
}

function shortBackendLabel(backend) {
  const b = String(backend || '').toLowerCase();
  if (b === 'torch_npu' || b === 'ascend' || b === 'npu') return 'NPU';
  if (b === 'cuda' || b === 'gpu') return 'GPU';
  if (b === 'cpu') return 'CPU';
  return backend ? String(backend) : '';
}

function formatGroupMetricName(g) {
  const backend = String((g && g.backend) || '').toLowerCase();
  const metric = String((g && g.metric) || '');
  if ((backend === 'torch_npu' || backend === 'ascend') && metric === 'mean_device_busy_union_ms') {
    return 'NPU 设备耗时';
  }
  if (backend === 'cpu' && metric === 'cpu_wall_ms') {
    return 'CPU 墙钟';
  }
  const bLbl = shortBackendLabel(g && g.backend);
  if (bLbl && metric) return `${bLbl} ${metric}`;
  return metric || bLbl || (g && g.group_id) || '指标';
}

function formatGroupMetricValue(g, val) {
  if (val == null) return '-';
  // Comparison group aggregates are always computed from `performance.samples_ms`.
  return `${fmtVal(val)} ms`;
}

function describeGroupDiffReason(groups) {
  if (!Array.isArray(groups) || groups.length < 2) return '';
  const diffs = [];
  const uniq = fn => new Set(groups.map(fn).filter(v => v !== '' && v != null));
  const backends = uniq(g => g.backend || '');
  const metrics = uniq(g => g.metric || '');
  const stats = uniq(g => g.statistic || '');
  const caseSigs = uniq(g => (g.cases || []).map(c => c.id).join(','));
  if (backends.size > 1) diffs.push(`后端 (${[...backends].join(' vs ')})`);
  if (metrics.size > 1) diffs.push(`指标 (${[...metrics].join(' vs ')})`);
  if (stats.size > 1) diffs.push(`统计量 (${[...stats].join(' vs ')})`);
  if (caseSigs.size > 1) diffs.push(`用例集合 (${groups.map(g => `${g.group_id}:${(g.cases || []).length}用例`).join(' vs ')})`);
  const hasUnverifiedContract = groups.some(g =>
    g && (g.comparable_contract === false || g.comparison_source === 'unscoped' || g.comparison_source === 'declared')
  );
  if (!diffs.length) {
    if (hasUnverifiedContract) {
      return '缺少可验证的冻结评测契约（evaluation-plan@1），无法确认同口径，已按独立评测组隔离';
    }
    return '冻结评测契约或输入快照不同，分属独立评测组，不可直接互比';
  }
  if (hasUnverifiedContract) {
    return `${diffs.join('、')}不同（且存在未声明冻结契约的记录），分属独立评测组，不可直接互比`;
  }
  return `${diffs.join('、')}不同，分属独立评测组，不可直接互比`;
}

const TIMING_STATUS_LABELS = {
  timed: '已计时',
  open: '尚未收尾',
  missing_start: '未记录准入',
  reversed_clock: '时钟异常',
  untimed: '未计时',
};

function timingStatusLabel(st) {
  return TIMING_STATUS_LABELS[st] || st || '未计时';
}

function harnessTimelineData() {
  const oh = (typeof ohData === 'function') ? ohData() : (DAG && DAG.operator_harness);
  const tl = oh && oh.execution_timeline;
  // Whitebox can carry evaluation receipts without any phase spans.
  const timedRows = tl?.native_activity && !DAG.attempts?.some(a=>a.timeline?.length) &&
    oh.tilelang_measurements?.rows?.some(r=>Number.isFinite(Date.parse(r.started_at || r.recorded_at)));
  if (tl && tl.schema === 'agent-tracing/harness-timeline@1' && Array.isArray(tl.runs) && (timedRows || tl.runs.length > 0 || tl.knowledge_activity?.length || tl.lifecycle_events?.length || tl.missing_timeline_runs?.length || tl.native_activity?.spans?.length || tl.native_activity?.markers?.length || tl.session_evidence?.spans?.length)) {
    return tl;
  }
  return null;
}

function catStyle(cat) {
  const raw = (DAG.categories && DAG.categories[cat]) || { label: cat, color: 'var(--day-secondary, #94a3b8)', bg: 'var(--day-subtle, #1e293b)', border: '#475569' };
  return {
    label: raw.label || cat,
    color: raw.color || 'var(--day-secondary, #94a3b8)',
    bg: 'rgba(148, 163, 184, 0.12)',
    border: raw.color || '#475569',
  };
}

function displayTitle(att) {
  const oh = (typeof ohData === 'function') ? ohData() : (DAG && DAG.operator_harness);
  const ohCand = oh && oh.candidates && att && att.id ? oh.candidates[att.id] : null;
  if (ohCand && ohCand.description) {
    const firstLine = String(ohCand.description).split('\n').map(s => s.trim()).find(Boolean);
    if (firstLine) return firstLine.slice(0, 72);
  }
  const title = String((att && att.title) || '').trim();
  if (!att || !att.id || !title.startsWith(att.id)) return title;
  const suffix = title.slice(att.id.length).trimStart();
  return /^[:：]/.test(suffix) ? suffix.slice(1).trimStart() : title;
}

function measurementHighlight(oh) {
  const rank = oh?.live_candidates && oh.tilelang_measurements?.highlight;
  if (!rank?.targets?.length || (rank.kind !== 'official' && DAG.promoted_attempt_id)) return null;
  const ids = new Set(rank.targets.map(t => t.candidate_id));
  const label = rank.kind === 'official' ? viewerText('正式最优', 'Official best')
    : rank.kind === 'local' ? viewerText('局部最优', 'Per-shape best')
    : viewerText('诊断最优', 'Diagnostic best');
  const median = rank.targets.every(t => Number.isFinite(t.median_ratio));
  const byShape = rank.aggregation === 'geomean_of_case_medians';
  const rule = byShape ? viewerText('仅计有效全量评测。先取各用例耗时比中位数，再取等权几何平均，越低越好。未晋升',
                                    'Valid full runs only. Equal-weight geometric mean of per-shape median latency ratios. Lower is better. Not promoted')
    : rank.kind === 'diagnostic'
    ? median ? viewerText(`完整候选 ${rank.candidate_count} 个。每轮对各用例耗时比取几何平均，再按各轮中位数排名，未晋升`,
                          `${rank.candidate_count} full candidates. Median of per-evaluation geometric mean latency ratios, not promoted`)
             : viewerText('按全量耗时比几何平均排序，未晋升','Ranked by geometric mean latency ratio, not promoted')
    : rank.kind === 'local' ? (median ? viewerText('按各 shape 的耗时比中位数排名，未晋升','Median latency ratio per shape, not promoted')
                                    : viewerText('仅比较已测 shape，未晋升', 'Measured shapes only, not promoted')) : '';
  const names = [...ids].map(id => candidateVersionLabel(id, oh));
  const details = byShape ? rank.targets.map(t => [
    candidateVersionLabel(t.candidate_id, oh),
    viewerText(`${t.sample_count} 轮综合耗时比`, `Aggregate ratio over ${t.sample_count} runs`) + ' ' + t.score_ratio.toPrecision(6),
    ...t.cases.map(name => name + ' ' + t.case_medians[name].median_ratio.toPrecision(6))
  ].join(' · ')) : rank.targets.map(t => [candidateVersionLabel(t.candidate_id, oh),
    t.cases.join(', '), median && viewerText(`${t.sample_count} 轮中位数 ${t.median_ratio.toPrecision(6)}`,
      `Median of ${t.sample_count} runs: ${t.median_ratio.toPrecision(6)}`),
    t.median_sources?.map(r=>r.evaluation_id).join(' / ') || t.evaluation_id].filter(Boolean).join(' · '));
  return {ids, label, names, title: [label, rule, ...details].filter(Boolean).join('\n')};
}

function hasBestHighlightTarget() {
  const oh = (typeof ohData === 'function') ? ohData() : (DAG && DAG.operator_harness);
  if (oh) {
    if (measurementHighlight(oh) || DAG.promoted_attempt_id || DAG.selected_attempt_id) return true;
    const cmpGroups = Array.isArray(oh.comparison_groups) ? oh.comparison_groups : [];
    if (cmpGroups.length > 0) {
      return cmpGroups.some(g => Boolean(g && g.fastest_verified_candidate_id));
    }
    return Boolean(DAG.best_attempt_id);
  }
  return Array.isArray(DAG.best_path) && DAG.best_path.length > 0;
}

function terminalLeaves() {
  const parents = new Set((DAG.edges || []).map(e => e.source));
  return new Set((DAG.attempts || []).filter(a =>
    ['abandoned', 'failed'].includes(a.status) && !parents.has(a.id)
  ).map(a => a.id));
}

function toggleLeaves() {
  state.foldLeaves = !state.foldLeaves;
  if (state.foldLeaves) {
    if (typeof ohData === 'function' && ohData() && typeof foldableStrategyLeaves === 'function') {
      const fl = foldableStrategyLeaves();
      if (state.selection && state.selection.kind === 'strategy' && fl.has(state.selection.id)) {
        state.selection = { kind: null, id: null };
      }
    } else if (state.selection && state.selection.kind === 'attempt' && terminalLeaves().has(state.selection.id)) {
      state.selection = { kind: null, id: null };
    }
  }
  renderAll();
  fitToView();
}

function timingCoverage(attempts) {
  const spans = attempts.flatMap(a => a.timeline || []);
  const items = attempts.flatMap(a => a.items || []);
  const timedItems = spans.filter(s => s.source === 'item').length;
  return `已计时步骤 ${timedItems}/${items.length} · ${spans.length ? spans.length + ' 个计时区间' : '实验耗时未知'}`;
}

function measuredAttemptDur(att) {
  if (!att || !(att.timeline || []).length) return 0;
  const st = att.stats || {};
  if (st.measured_duration_s != null) return Number(st.measured_duration_s || 0);
  if (att.measured_phase_summary != null) {
    return Object.values(att.measured_phase_summary).reduce((s, v) => s + Number(v || 0), 0);
  }
  const ps = att.phase_summary || {};
  const psEntries = Object.entries(ps);
  if (psEntries.length) {
    return psEntries.filter(([k]) => k !== 'unattributed').reduce((s, [, v]) => s + Number(v || 0), 0);
  }
  return Number(st.total_duration_s || 0);
}

function visibleAttempts() {
  const actorSel = document.getElementById('actor-filter').value;
  return (DAG.attempts || []).filter(a => !actorSel || a.actor === actorSel);
}

function visibleEdges(attIds) {
  const set = new Set(attIds);
  const raw = (DAG.edges || []).filter(e => set.has(e.source) && set.has(e.target));
  const merged = mergeParallelEdges(raw);
  return merged.filter(e => state.showRefEdges || e.inherited);
}

function computeHighlightSet(edges) {
  if (state.highlightBest) {
    const ohCur = ohData();
    const cmpGroups = (ohCur && Array.isArray(ohCur.comparison_groups)) ? ohCur.comparison_groups : [];
    if (cmpGroups.length > 1) {
      const targets = [];
      if (DAG.promoted_attempt_id) {
        targets.push(DAG.promoted_attempt_id);
      } else {
        for (const g of cmpGroups) {
          const w = g.fastest_verified_candidate_id || g.fastest_candidate_id;
          if (w) targets.push(w);
        }
      }
      if (targets.length) {
        const edgeList = edges || DAG.edges || [];
        const set = new Set(targets);
        const stack = [...targets];
        while (stack.length) {
          const cur = stack.pop();
          for (const e of edgeList) {
            if (e.target === cur && !set.has(e.source)) {
              set.add(e.source);
              stack.push(e.source);
            }
          }
        }
        return set;
      }
    }
    if (DAG.best_path && DAG.best_path.length) {
      return new Set(DAG.best_path);
    }
  }
  const selId = selectedAttemptId();
  if (!selId) return null;
  const set = new Set([selId]);
  const edgeList = edges || DAG.edges || [];
  const up = [selId];
  while (up.length) {
    const cur = up.pop();
    for (const e of edgeList) {
      if (e.target === cur && !set.has(e.source)) { set.add(e.source); up.push(e.source); }
    }
  }
  const down = [selId];
  while (down.length) {
    const cur = down.pop();
    for (const e of edgeList) {
      if (e.source === cur && !set.has(e.target)) { set.add(e.target); down.push(e.target); }
    }
  }
  return set;
}


function harnessCandidateStatus(status) {
  if (state.language === 'en') {
    return ({running:'Evaluation open', missing_run:'No evaluation record', awaiting_validation:'Awaiting validation',
      producer_finished:'Finished', open:'Open', closed:'Closed', parked:'Parked', passed:'Passed', failed:'Failed',
      pending:'Pending', registered:'Registered', regressed:'Performance target missed', promoted:'Promoted'})[status] || status;
  }
  if (status === 'running') return '评测尚未收尾';
  if (status === 'missing_run') return '缺少评测记录';
  if (status === 'awaiting_validation') return '已登记 · 待验收';
  if (status === 'producer_finished') return '本轮已结束';
  return ({open:'进行中', closed:'已结束', parked:'已搁置', passed:'已通过', failed:'失败',
    pending:'待处理', registered:'已登记', regressed:'性能未达标', promoted:'已晋升'})[status] || status;
}

// Keep an explicit negative outcome ahead of a mixed success/failure summary.
function resultTone(status) {
  const label = String(status || '');
  if (/失败|错误|未通过|问题|中断|未达标|target missed|regressed|\b(fail(ed|ures?)?|error|interrupted)\b/i.test(label)) return 'flag-fail';
  if (/^(精度通过|Passed) \d+\/\d+$/i.test(label)) return 'flag-wait';
  if (/^(分次通过|Across runs) \d+\/\d+$/i.test(label)) return 'flag-covered';
  if (/待终态|awaiting final|未知|未见|尚无|未晋升|unknown|unresolved|no final/i.test(label)) return 'flag-wait';
  if (/晋升|最终|交付|\b(promoted|selected|final)\b/i.test(label)) return 'flag-win';
  if (/通过|精度正常|\b(pass(ed)?|ok)\b/i.test(label)) return 'flag-ok';
  return '';
}
