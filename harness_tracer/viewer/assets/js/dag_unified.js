/* Unified Operator Harness Compound Strategy + Candidate Graph */

// The graph and the case matrix share these implementation edges. Reference-only
// links never establish adoption. Explicit case origins may name a sibling branch.
function candidateLineageEdges(oh) {
  const aliases = oh?.baseline_view?.aliases || {};
  const edges = (DAG.edges || []).filter(e => e.type === 'code_from' || e.type === 'absorbed')
    .map(e => aliases[e.source] ? {...e,source:aliases[e.source]} : e)
    .filter(e => e.source !== e.target);
  const parents = new Map();
  function index(e) {
    if (!parents.has(e.target)) parents.set(e.target, []);
    parents.get(e.target).push(e.source);
  }
  edges.forEach(index);
  function reaches(start, ancestor) {
    const stack = [start], seen = new Set();
    while (stack.length) {
      const cur = stack.pop();
      if (cur === ancestor) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const source of parents.get(cur) || []) stack.push(source);
    }
    return false;
  }
  for (const {id} of DAG.attempts || []) {
    const snapshot = oh.candidates?.[id]?.assignments;
    if (!snapshot) continue;
    const sources = new Set();
    for (const [key, row] of Object.entries(snapshot.cases || {})) {
      for (const source of row?.origins || snapshot.reviewed_origins?.[key] || []) sources.add(source);
    }
    for (const source of sources) {
      if (!Object.hasOwn(oh.candidates, source) || reaches(id, source) || reaches(source, id)) continue;
      const edge = {source, target:id, type:'absorbed', reason:'逐用例策略记录明确引用此候选'};
      edges.push(edge);
      index(edge);
    }
  }
  return edges;
}

function buildUnifiedStrategyModel(oh) {
  const rawNodes = (oh && Array.isArray(oh.strategy_nodes)) ? oh.strategy_nodes : [];
  const allAttempts = DAG.attempts || [];
  const visAttempts = visibleAttempts().filter(a => !oh?.baseline_view?.aliases?.[a.id]);
  const visById = new Map(visAttempts.map(a => [a.id, a]));
  const attRegIdx = new Map(allAttempts.map((a, i) => [a.id, i]));

  const assignedCandIds = new Set();
  const nodes = rawNodes.map(sn => {
    const cands = [];
    for (const cid of (sn.candidate_ids || [])) {
      if (visById.has(cid)) {
        cands.push(visById.get(cid));
        assignedCandIds.add(cid);
      }
    }
    return {
      ...sn,
      synthetic: false,
      candidates: cands,
    };
  });

  // Collision-free synthetic bucket for orphan/legacy candidates not listed in any strategy_node.
  const orphans = visAttempts.filter(a => !assignedCandIds.has(a.id));
  const singleCards = Boolean(oh?.live_candidates);
  for (const batch of singleCards ? orphans.map(a => [a]) : (orphans.length ? [orphans] : [])) {
    nodes.push({
      id: singleCards ? '__oh_c_' + batch[0].id : '__oh_unassigned__',
      synthetic: true,
      is_baseline: Boolean(oh?.baseline_view?.originals?.[batch[0].id]),
      control: singleCards && controlRole(batch[0].id, oh),
      parent: null,
      status: 'open',
      is_current: false,
      hypothesis: '未归属策略的候选版本',
      scope: '',
      mechanism_id: null,
      plan: null,
      candidate_ids: batch.map(a => a.id),
      standalone_run_ids: [],
      hot_ids: [],
      cooled_keys: [],
      candidates: batch,
    });
  }

  const nodeById = new Map(nodes.map(n => [n.id, n]));
  const candOwnerNode = new Map();
  for (const n of nodes) {
    for (const c of n.candidates) candOwnerNode.set(c.id, n.id);
  }

  // Group metadata & protected winner sets
  const cmpGroups = (oh && Array.isArray(oh.comparison_groups)) ? oh.comparison_groups : [];
  const candGroupTags = new Map();
  const candGroupEntries = new Map();
  const groupWinnerCands = new Set();
  for (const g of cmpGroups) {
    for (const c of (g.candidates || [])) {
      const arr = candGroupTags.get(c.candidate_id) || [];
      arr.push(g.group_id);
      candGroupTags.set(c.candidate_id, arr);
      const earr = candGroupEntries.get(c.candidate_id) || [];
      earr.push({ group: g, entry: c });
      candGroupEntries.set(c.candidate_id, earr);
    }
    if (g.fastest_verified_candidate_id) groupWinnerCands.add(g.fastest_verified_candidate_id);
  }
  const hasCmpGroups = cmpGroups.length > 0;
  const multiCmpGroups = cmpGroups.length > 1;
  const rank = measurementHighlight(oh);
  const protectedCands = new Set(rank?.ids);
  if (DAG.promoted_attempt_id) protectedCands.add(DAG.promoted_attempt_id);
  if (DAG.selected_attempt_id) protectedCands.add(DAG.selected_attempt_id);
  for (const w of groupWinnerCands) protectedCands.add(w);
  if (!hasCmpGroups && DAG.best_attempt_id) protectedCands.add(DAG.best_attempt_id);
  const selAtt = selectedAttemptId();
  if (selAtt) protectedCands.add(selAtt);

  // Extract authoritative `code_from` edges from full DAG.edges for parentage metadata
  // (so actor filtering never mislabels a derived candidate as root `首版`), while
  // restricting canvas-drawn `codeEdges` to visible endpoints.
  const allCodeEdges = candidateLineageEdges(oh);
  const displayEdges = allCodeEdges.length || nodes.some(n=>!n.synthetic) ? allCodeEdges :
    (oh.comparison_edges || []).filter(e=>e.type==='snapshot_compare');
  const codeEdges = displayEdges.filter(e => visById.has(e.source) && visById.has(e.target));
  const pivotEdges = (DAG.edges || []).filter(e => e.type === 'pivoted_from' && visById.has(e.source) && visById.has(e.target));
  const intraCodeEdgesByOwner = new Map();
  for (const e of codeEdges) {
    if (e.source === e.target) continue;
    const o1 = candOwnerNode.get(e.source);
    if (o1 && o1 === candOwnerNode.get(e.target)) {
      const arr = intraCodeEdgesByOwner.get(o1) || [];
      arr.push(e);
      intraCodeEdgesByOwner.set(o1, arr);
    }
  }
  const intraPivotEdgesByOwner = new Map();
  for (const e of pivotEdges) {
    if (e.source === e.target) continue;
    const o1 = candOwnerNode.get(e.source);
    if (o1 && o1 === candOwnerNode.get(e.target)) {
      const arr = intraPivotEdgesByOwner.get(o1) || [];
      arr.push(e);
      intraPivotEdgesByOwner.set(o1, arr);
    }
  }
  const codeParentsByCand = new Map();
  for (const e of allCodeEdges) {
    if (e.type !== 'code_from') continue;
    const arr = codeParentsByCand.get(e.target) || [];
    arr.push(e);
    codeParentsByCand.set(e.target, arr);
  }

  // Non-retrospective "ordinary parent" rule computed on the FULL unfiltered candidate sequence
  // (so actor filtering never turns an ordinary inheritance into a false cross-branch edge):
  // - Subsequent candidate in same strategy: immediately preceding candidate in that strategy.
  // - First candidate in strategy N: last candidate p in N.parent already registered BEFORE C.
  const allById = new Map(allAttempts.map(a => [a.id, a]));
  const fullCandsByNode = new Map();
  for (const n of nodes) {
    const fullList = (n.candidate_ids || []).filter(cid => allById.has(cid));
    fullCandsByNode.set(n.id, fullList);
  }
  const impliedParentByCand = new Map();
  for (const n of nodes) {
    const fullCands = fullCandsByNode.get(n.id) || [];
    const pFullCands = (!n.synthetic && n.parent && fullCandsByNode.has(n.parent))
      ? fullCandsByNode.get(n.parent)
      : null;
    for (let i = 0; i < fullCands.length; i++) {
      const cid = fullCands[i];
      if (i > 0) {
        impliedParentByCand.set(cid, fullCands[i - 1]);
      } else if (pFullCands && pFullCands.length && attRegIdx.has(cid)) {
        const curIdx = attRegIdx.get(cid);
        let bestPrior = null;
        let bestPriorIdx = -1;
        for (const pcid of pFullCands) {
          const pIdx = attRegIdx.get(pcid);
          if (pIdx != null && pIdx < curIdx && pIdx > bestPriorIdx) {
            bestPrior = pcid;
            bestPriorIdx = pIdx;
          }
        }
        impliedParentByCand.set(cid, bestPrior);
      } else {
        impliedParentByCand.set(cid, null);
      }
    }
  }

  // Foldable closed/parked leaf strategy nodes (never folds current, selected, or nodes holding protected candidates)
  const parentSet = new Set(nodes.filter(n => !n.synthetic && n.parent && nodeById.has(n.parent)).map(n => n.parent));
  const selStrat = selectedStrategyId();
  const foldableLeaves = new Set();
  for (const n of nodes) {
    if (n.synthetic) continue;
    if (parentSet.has(n.id)) continue;
    if (n.is_current || n.id === selStrat) continue;
    if (n.status !== 'closed' && n.status !== 'parked') continue;
    if (n.candidates.some(c => protectedCands.has(c.id))) continue;
    foldableLeaves.add(n.id);
  }

  return {
    nodes,
    nodeById,
    candOwnerNode,
    cmpGroups,
    hasCmpGroups,
    compactNative: singleCards || Boolean(oh?.tilelang_measurements?.rows?.length && !hasCmpGroups),
    multiCmpGroups,
    candGroupTags,
    candGroupEntries,
    rank, groupWinnerCands,
    protectedCands,
    codeEdges,
    pivotEdges,
    intraCodeEdgesByOwner,
    intraPivotEdgesByOwner,
    codeParentsByCand,
    impliedParentByCand,
    foldableLeaves,
  };
}

function foldableStrategyLeaves() {
  const oh = ohData();
  if (!oh) return new Set();
  return buildUnifiedStrategyModel(oh).foldableLeaves;
}

function computeUnifiedFocus(model) {
  const oh = ohData();
  const selAtt = selectedAttemptId();
  const selStrat = selectedStrategyId();

  // Build O(V+E) visible code_from adjacency once for focus walks.
  const visParentsByTarget = new Map();
  for (const e of (model.codeEdges || [])) {
    const pArr = visParentsByTarget.get(e.target) || [];
    pArr.push(e);
    visParentsByTarget.set(e.target, pArr);
  }

  function traceStratAncestors(seedSet, stratsOut, stratEdgesOut) {
    const stack = [...seedSet];
    const seen = new Set();
    while (stack.length) {
      const nid = stack.pop();
      if (!nid || seen.has(nid)) continue;
      seen.add(nid);
      stratsOut.add(nid);
      const sn = model.nodeById.get(nid);
      for (const parent of sn?.parents || [sn?.parent]) {
        if (!parent || !model.nodeById.has(parent)) continue;
        stratEdgesOut.add(`strat:${parent}->${nid}`);
        if (!seen.has(parent)) stack.push(parent);
      }
    }
  }

  // Start from a single C, all the Cs in the selected N, or the winner set.
  // Only actual inheritance and adopted origins count. A pivot is not inheritance.
  const seeds = new Set();
  const owners = new Set();
  let mode;
  if (selAtt && model.candOwnerNode.has(selAtt)) {
    mode = 'attempt';
    seeds.add(selAtt);
  } else if (selStrat && model.nodeById.has(selStrat)) {
    mode = 'strategy';
    owners.add(selStrat);
    for (const c of model.nodeById.get(selStrat).candidates || []) seeds.add(c.id);
  } else if (state.highlightBest) {
    mode = 'best';
    if (model.rank) {
      for (const id of model.rank.ids) seeds.add(id);
    } else {
      if (DAG.promoted_attempt_id) seeds.add(DAG.promoted_attempt_id);
      if (DAG.selected_attempt_id) seeds.add(DAG.selected_attempt_id);
      for (const w of model.groupWinnerCands) seeds.add(w);
      if (!model.hasCmpGroups && DAG.best_attempt_id) seeds.add(DAG.best_attempt_id);
    }
    if (!seeds.size) return null;
  } else return null;

  const cands = new Set(seeds), ancestorCands = new Set(), codeEdges = new Set();
  const pending = [...seeds];
  while (pending.length) {
    const cid = pending.pop();
    const owner = model.candOwnerNode.get(cid);
    if (owner) owners.add(owner);
    for (const e of visParentsByTarget.get(cid) || []) {
      codeEdges.add(`${e.type}:${e.source}->${e.target}`);
      if (cands.has(e.source)) continue;
      ancestorCands.add(e.source);
      cands.add(e.source);
      pending.push(e.source);
    }
  }
  if (mode === 'best' && !owners.size && oh?.project?.current_node) owners.add(oh.project.current_node);
  const strats = new Set(), stratEdges = new Set();
  traceStratAncestors(owners, strats, stratEdges);

  // Focus only changes emphasis. All other cards and routes remain interactive.
  return {mode, primaryCand:mode==='attempt'?selAtt:null, primaryStrat:mode==='strategy'?selStrat:null,
    cands, ancestorCands, codeEdges, upstreamEdges:codeEdges, strats, stratEdges};
}

function knowledgeInFocus(link, focus) {
  if (!focus) return false;
  return (link.strategy ? focus.strats : focus.cands).has(link.id);
}

function computeUnifiedHighlight(model) {
  return computeUnifiedFocus(model);
}

function renderCandidateSubCardHtml(att, model, hl) {
  const st = att.status || 'running';
  const stats = att.stats || {};
  const vs = att.verification_summary || {};
  const cc = att.code_changes || {};
  const isBest = model.rank ? model.rank.ids.has(att.id) : model.hasCmpGroups
    ? model.groupWinnerCands.has(att.id)
    : (att.id === DAG.best_attempt_id);
  const isPromoted = Boolean(DAG.promoted_attempt_id && att.id === DAG.promoted_attempt_id);
  const isSelectedDelivery = Boolean(DAG.selected_attempt_id && att.id === DAG.selected_attempt_id);
  const isDiagOnly = att.evidence_quality === 'diagnostic' || att.evidence_quality === 'insufficient' || vs.perf_state === 'diagnostic_only';
  const blkEvs = att.blocked_events || [];
  const hasBlocked = blkEvs.length > 0 || st === 'blocked' || st === 'timeout' || att.evidence_quality === 'blocked';
  const isSel = isSelected('attempt', att.id);
  const isDim = Boolean(hl && !hl.cands.has(att.id));

  const candEntries = (model.candGroupEntries && model.candGroupEntries.get(att.id)) || [];
  const gTags = model.multiCmpGroups && candEntries.length === 1
    ? `<span class="pill" style="font-size:10px;padding:0 5px;color:var(--day-teal, #5eead4);border-color:rgba(20,184,166,.4)" title="所属评测组 ${esc(candEntries[0].group.group_id)}">${esc(candEntries[0].group.group_id)}</span>`
    : '';
  const promTag = isPromoted
    ? `<span class="pill" title="${esc((DAG.promoted_info && DAG.promoted_info.reason) || 'tree.best (promote-candidate)')}" style="background:rgba(139,92,246,.22);color:var(--day-purple, #c4b5fd);border-color:rgba(139,92,246,.5);font-size:10px;padding:0 5px">⬆ 已晋升</span>`
    : '';
  const selTag = isSelectedDelivery
    ? '<span class="pill" style="background:rgba(59,130,246,.22);color:var(--day-blue, #93c5fd);border-color:rgba(59,130,246,.5);font-size:10px;padding:0 5px">当前交付</span>'
    : '';
  const diagTag = isDiagOnly
    ? `<span class="pill" style="background:rgba(245,158,11,.16);color:var(--day-amber, #fde68a);border-color:rgba(245,158,11,.42);font-size:10px;padding:0 5px">${viewerText('仅诊断', 'Diagnostic')}</span>`
    : '';
  const blkTag = hasBlocked
    ? '<span class="pill" style="background:rgba(249,115,22,.2);color:var(--day-orange, #fdba74);border-color:rgba(249,115,22,.45);font-size:10px;padding:0 5px">阻塞</span>'
    : '';

  // Show concrete per-group metrics directly instead of hiding behind cryptic multi-group jargon;
  // when a candidate spans >1 comparison group, keep each group on its own labeled line with contract reason.
  let metrics = '';
  if (candEntries.length > 1) {
    const diffReason = describeGroupDiffReason(candEntries.map(x => x.group));
    const shown = candEntries.slice(0, 2);
    const extraCnt = candEntries.length - shown.length;
    const rowsHtml = shown.map(({ group: g, entry: ce }, idx) => {
      const mName = formatGroupMetricName(g);
      const mVal = ce.aggregate_metric != null
        ? formatGroupMetricValue(g, ce.aggregate_metric)
        : (ce.performance_status || '不完整');
      const tip = `${g.group_id}: ${g.backend || '-'} / ${g.metric || '-'} / ${g.statistic || '-'} / ${(g.cases || []).length} 用例 — ${diffReason}`;
      return `<div class="cand-group-row${idx > 0 ? ' secondary' : ''}" title="${esc(tip)}">
        <span class="cand-group-left"><span class="gm-id">${esc(g.group_id)}</span><span class="gm-name">${esc(mName)}</span></span>
        <span class="gm-val">${esc(mVal)}</span>
      </div>`;
    }).join('');
    const extraHtml = extraCnt > 0
      ? `<div class="cand-group-row secondary"><span class="gm-name">另 ${extraCnt} 组评测</span><span style="font-size:10px;color:var(--muted)">点击查看全部</span></div>`
      : '';
    metrics = `<div class="cand-group-metrics">${rowsHtml}${extraHtml}<div class="cand-group-note" title="${esc(diffReason)}">分属 ${candEntries.length} 组评测（不可互比）</div></div>`;
  } else if (candEntries.length === 1 && candEntries[0].entry.aggregate_metric != null) {
    const g = candEntries[0].group;
    const ce = candEntries[0].entry;
    const tip = `${g.group_id}: ${g.backend || '-'} / ${g.metric || '-'} / ${g.statistic || '-'} / ${(g.cases || []).length} 用例`;
    metrics = `<span class="metric-chip" title="${esc(tip)}">${esc(formatGroupMetricName(g))}: ${esc(formatGroupMetricValue(g, ce.aggregate_metric))}</span>`;
  } else {
    metrics = Object.entries(att.metrics || {}).slice(0, 2)
      .map(([k, v]) => `<span class="metric-chip">${esc(k)}: ${esc(fmtVal(v))}</span>`).join('');
  }
  const emptyMetricTxt = vs.perf_state === 'failed'
    ? '<span style="font-size:10.5px;color:var(--day-red, #fca5a5)">测速失败</span>'
    : (vs.perf_state === 'skipped_after_failure'
      ? '<span style="font-size:10.5px;color:var(--day-red, #fca5a5)">前置失败·跳过测速</span>'
      : (vs.perf_state === 'blocked'
        ? '<span style="font-size:10.5px;color:var(--day-orange, #fdba74)">复测阻塞</span>'
        : '<span style="font-size:10.5px;color:var(--muted)">暂无正式测速结果</span>'));

  const codeParents = model.codeParentsByCand.get(att.id) || [];
  const impliedParent = model.impliedParentByCand.get(att.id);
  const myOwner = model.candOwnerNode.get(att.id);
  const myNode = myOwner ? model.nodeById.get(myOwner) : null;
  let parentPill = '';
  if (!codeParents.length) {
    parentPill = '<span class="cand-parent-pill root" title="无父候选代码继承（初始/基线版本）">首版</span>';
  } else {
    const nonTrivial = codeParents.filter(e => e.source !== impliedParent);
    if (nonTrivial.length) {
      const pTxt = nonTrivial.map(e => candidateVersionLabel(e.source, ohData())).join(', ');
      const anyCross = nonTrivial.some(e => {
        const sOwn = model.candOwnerNode.get(e.source);
        return sOwn && myOwner && sOwn !== myOwner && sOwn !== (myNode && myNode.parent);
      });
      const tip = anyCross
        ? `跨策略分支代码继承自 ${pTxt} (code_from)`
        : `代码继承自 ${pTxt} (code_from)`;
      parentPill = `<span class="cand-parent-pill" title="${esc(tip)}">↳ 改自 ${esc(pTxt)}</span>`;
    }
  }

  const diffTxt = (cc.files && cc.files.length)
    ? `<span style="font-family:monospace">+${cc.total_added || 0}/-${cc.total_removed || 0}</span>`
    : '';
  const hasTl = (att.timeline || []).length > 0;
  const durTxt = hasTl ? fmtDur(measuredAttemptDur(att)) : '';
  const footLeft = [diffTxt, durTxt].filter(Boolean).join(' · ') || `动作 ${stats.action_count || 0}`;

  const accuracyPassed = candEntries.length > 0 && candEntries.every(({ entry }) => entry.accuracy_status === 'passed');
  const stBadgeCls = (isDiagOnly && st === 'passed') ? 'st-diagnostic' : statusClass(st);
  const stBadgeTxt = (isDiagOnly && st === 'passed') ? viewerText('通过（诊断）', 'Passed (diagnostic)') : harnessCandidateStatus(st);
  const oh = ohData() || {};
  const candidate = (oh.candidates || {})[att.id] || {};
  const versionLabel = candidateVersionLabel(att.id, oh);
  const original = oh.baseline_view?.originals?.[att.id];
  const aa = original && controlSummary(controlResults(oh,original));
  const benchStatus = !candEntries.length && recordedBenchStatus(candidate);
  const batches = candidate.unaccepted_measurements || [];
  const latest = batches[batches.length - 1];
  const row = latest?.rows?.[0];
  const observation = row ? [row.case, row.variant, row.value, row.unit].join(' ') : latest?.run_id;
  const idea = oh.live_candidates && !candidate.search_node_id &&
    candidate.bench_results?.find(r => candidateDecision(candidate,r))?.decision.hypothesis;
  const summary = idea || (candidate.strategy_conflict ? '' : candidate.display_caption || candidate.description || candidate.mechanism_id || '');
  const showSummary = summary && (!model.compactNative ||
    (candidate.description && !['冻结基线', '实测源码'].includes(summary)));
  const delivered = (oh.deliveries || []).some(d => d.candidate_id === att.id);
  const isAncestor = Boolean(hl && hl.ancestorCands && hl.ancestorCands.has(att.id));
  const subCls = [
    'cand-subcard',
    isSel ? 'selected' : '',
    !isSel && isAncestor ? 'focus-ancestor' : '',
    isPromoted ? 'promoted-cand' : (isBest ? 'best-cand' : ''),
    isDim ? 'dimmed' : '',
  ].filter(Boolean).join(' ');

  return `<div class="${subCls}" data-attempt-id="${esc(att.id)}">
    <div class="cand-sub-head">
      <span class="cand-sub-id" title="${esc(isBest && model.rank ? model.rank.title : att.id)}">${isBest ? '★ ' : ''}${esc(versionLabel)} ${gTags}${promTag}${selTag}${delivered ? ' · 已交付' : ''}${diagTag}${blkTag}</span>
      <span class="status-badge ${stBadgeCls} ${resultTone(benchStatus || stBadgeTxt)}">${accuracyPassed && st === 'regressed' ? '精度通过 · ' : ''}${esc(benchStatus || stBadgeTxt)}</span>
    </div>
    ${original ? `<div class="original-note">${viewerText('优化起点 · 冻结基线','Starting point · Frozen baseline')}${aa ? '<br>'+esc(aa) : ''}</div>` : ''}
    ${candidateConflict(candidate)}
    ${showSummary ? `<div class="cand-summary" title="${esc(summary)}">${esc(summary.split('\n')[0])}</div>` : ''}
    ${metrics || !benchStatus ? `<div class="cand-sub-metrics">${metrics || emptyMetricTxt}</div>` : ''}
    ${st === "missing_run" ? `<div class="item-meta">${esc(candidate.producer_run)} 未登记</div>` : ""}
    ${latest ? `<div class="item-meta">未验收测量 · ${esc(observation)}</div>` : ""}
    ${model.compactNative ? '' : `<div class="cand-sub-foot"><span>${footLeft}</span>${parentPill}</div>`}
  </div>`;
}

function computeIntraTrackPlan(sn, model) {
  const cands = sn.candidates || [];
  if (cands.length < 2) return { trackCount: 0, edgeTrack: new Map(), sourceGroups: [] };
  const idxMap = new Map(cands.map((c, i) => [c.id, i]));
  const codeBySrc = new Map();
  const pivotItems = [];

  const localCode = (model.intraCodeEdgesByOwner && model.intraCodeEdgesByOwner.get(sn.id)) || [];
  for (const e of localCode) {
    if (!idxMap.has(e.source) || !idxMap.has(e.target)) continue;
    const arr = codeBySrc.get(e.source) || [];
    arr.push(e);
    codeBySrc.set(e.source, arr);
  }
  const localPivot = (model.intraPivotEdgesByOwner && model.intraPivotEdgesByOwner.get(sn.id)) || [];
  for (const e of localPivot) {
    if (!idxMap.has(e.source) || !idxMap.has(e.target)) continue;
    pivotItems.push(e);
  }

  const groups = [];
  for (const [src, edges] of codeBySrc.entries()) {
    const idxs = [idxMap.get(src), ...edges.map(e => idxMap.get(e.target))];
    groups.push({
      key: `code:${src}`,
      source: src,
      kind: 'code',
      edges,
      lo: Math.min(...idxs),
      hi: Math.max(...idxs),
    });
  }
  for (const e of pivotItems) {
    const sIdx = idxMap.get(e.source);
    const tIdx = idxMap.get(e.target);
    groups.push({
      key: `pivot:${e.source}->${e.target}`,
      source: e.source,
      kind: 'pivot',
      edges: [e],
      lo: Math.min(sIdx, tIdx),
      hi: Math.max(sIdx, tIdx),
    });
  }

  // Left-Edge interval packing: shorter spans stay closer to sub-cards; strictly disjoint intervals share tracks.
  groups.sort((a, b) => (a.hi - a.lo) - (b.hi - b.lo) || a.lo - b.lo);
  const trackIntervals = [];
  const edgeTrack = new Map();
  for (const g of groups) {
    let assigned = -1;
    for (let t = 0; t < trackIntervals.length; t++) {
      const overlaps = trackIntervals[t].some(iv => !(g.hi < iv.lo || g.lo > iv.hi));
      if (!overlaps) {
        assigned = t;
        break;
      }
    }
    if (assigned < 0) {
      assigned = trackIntervals.length;
      trackIntervals.push([]);
    }
    trackIntervals[assigned].push({ lo: g.lo, hi: g.hi });
    g.trackIdx = assigned;
    for (const e of g.edges) {
      edgeTrack.set(`${e.type}:${e.source}->${e.target}`, assigned);
    }
  }
  return { trackCount: trackIntervals.length, edgeTrack, sourceGroups: groups };
}

function layoutNativeStrategyCards(nodes, model, strategyEdges, cardWidth, width) {
  // A legacy history without edges is an ordered set of versions. Wrap the
  // cards without implying a parent-child relationship between grid rows.
  if (!strategyEdges.length && !model.codeEdges.length && nodes.every(n=>n.synthetic)) {
    const xLeft={},depth={},step=cardWidth+22;
    const columns=Math.max(1,Math.min(5,Math.floor(((width || 1040)-32)/step)));
    const order=node=>node.control==='baseline'?0:ohData()?.candidates?.[node.candidate_ids[0]]?.version_number ?? Infinity;
    [...nodes].sort((a,b)=>order(a)-order(b)).forEach((node,i)=>{
      depth[node.id]=Math.floor(i/columns);
      xLeft[node.id]=(i%columns)*step;
    });
    return {xLeft,depth,side:new Set()};
  }
  const parents = new Map(nodes.map(node => [node.id, new Set()]));
  const edges = strategyEdges.slice();
  for (const edge of strategyEdges) parents.get(edge.target).add(edge.source);

  function wouldCycle(parent, child) {
    const pending = [parent];
    const seen = new Set();
    while (pending.length) {
      const id = pending.pop();
      if (id === child) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      pending.push(...parents.get(id));
    }
    return false;
  }

  // Candidate lineage sets layout ranks without creating strategy edges.
  for (const edge of model.codeEdges) {
    if (edge.type !== 'code_from' && edge.type !== 'snapshot_compare') continue;
    const parent = model.candOwnerNode.get(edge.source);
    const child = model.candOwnerNode.get(edge.target);
    if (!parent || !child || parents.get(child).has(parent) || wouldCycle(parent, child)) continue;
    parents.get(child).add(parent);
    edges.push({ source: parent, target: child, kind: 'layout' });
  }

  // A frozen control gets a compact row above the search, with no implied link.
  const linked = new Set(edges.flatMap(edge => [edge.source, edge.target]));
  const controls = nodes.filter(node => node.is_baseline && !linked.has(node.id));
  const controlIds = new Set(controls.map(node => node.id));
  // Unlinked comparisons share one column. A control used as a code parent
  // stays in the graph so that its actual lineage still determines its rank.
  const order = ['baseline', 'aa', 'torch-reference'];
  const side = nodes.filter(n => n.control && !controlIds.has(n.id) && !linked.has(n.id))
    .sort((a,b) => order.indexOf(a.control) - order.indexOf(b.control));
  const exploration = nodes.filter(node => !controlIds.has(node.id) && !side.includes(node));
  const layout = computeTreeX(exploration, edges, cardWidth);
  if (controls.length) {
    const rootX = exploration.filter(node => layout.depth[node.id] === 0).map(node => layout.xLeft[node.id]);
    const x = rootX.length ? (Math.min(...rootX) + Math.max(...rootX)) / 2 : 0;
    for (const node of exploration) layout.depth[node.id] += controls.length;
    controls.forEach((node, layer) => {
      layout.depth[node.id] = layer;
      layout.xLeft[node.id] = x;
    });
  }
  layout.side = new Set(side.map(n => n.id));
  const right = Math.max(0, ...Object.values(layout.xLeft).map(x => x + cardWidth + 52));
  side.forEach(n => {
    layout.depth[n.id] = 0;
    layout.xLeft[n.id] = right;
  });
  return layout;
}

function renderDiagnostics(oh, viewport) {
  const rows = oh.tilelang_measurements?.rows || [];
  const items = rows.filter(r => r.experiment_role === 'diagnostic');
  let panel = viewport.querySelector('.experiment-diagnostics');
  if (!items.length) { panel?.remove(); return; }
  if (!panel) {
    panel = document.createElement('details');
    panel.className = 'experiment-diagnostics';
    for (const name of ['pointerdown','mousedown','click','wheel','dblclick'])
      panel.addEventListener(name, e => e.stopPropagation());
    viewport.append(panel);
  }
  const open = new Set(Array.from(panel.querySelectorAll('details[open]'), d => d.dataset.id));
  const title = document.createElement('summary');
  title.textContent = viewerText('诊断','Diagnostics') + ' · ' + items.length;
  panel.replaceChildren(title);
  for (const r of items) {
    const item = document.createElement('details');
    item.dataset.id = r.evaluation_id;
    const heading = document.createElement('summary');
    const links = rows.filter(x => x.prior_diagnostic_ids?.includes(r.evaluation_id))
      .map(x => oh.candidates?.[x.candidate_id]?.version_number).filter(Boolean);
    heading.textContent = [r.diagnostic, ...Array.from(new Set(links), n => 'C'+n)].join(' · ');
    item.append(heading);
    item.ontoggle = () => {
      if (!item.open || item.childElementCount > 1) return;
      const table = document.createElement('table');
      table.className = 'report-fields';
      const header = table.createTHead().insertRow();
      for (const label of ['Shape',viewerText('状态','Status'),viewerText('原始耗时 (ms)','Samples (ms)')])
        header.insertCell().textContent = label;
      const body = table.createTBody();
      const labels = measurementStatusLabels();
      for (const [name,state] of Object.entries(r.case_status || {})) {
        const row = body.insertRow();
        row.insertCell().textContent = name;
        row.insertCell().textContent = labels[state] || state;
        row.insertCell().textContent = r.cases?.[name]?.candidate_ms?.join(', ') || '—';
      }
      item.append(table);
      function section(label, value) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = label;
        const pre = document.createElement('pre');
        pre.textContent = value;
        details.append(summary, pre);
        item.append(details);
      }
      section(viewerText('评测记录','Evaluation'), [r.run, r.evaluation_id, r.error,
        JSON.stringify(r.cases, null, 2)].filter(Boolean).join('\n'));
      for (const [name, source] of Object.entries(r.diagnostic_sources || {})) section(name, source);
    };
    item.open = open.has(r.evaluation_id);
    panel.append(item);
  }
}

function renderUnifiedHarnessDag() {
  const nodesLayer = document.getElementById('nodes-layer');
  const edgesSvg = document.getElementById('edges-layer');
  const candEdgesSvg = document.getElementById('cand-edges-layer');
  const stageEl = document.getElementById('canvas-stage');
  const oh = ohData();
  if (!oh) return;

  const model = buildUnifiedStrategyModel(oh);
  const { compactNative } = model;
  let cardWidth = compactNative ? 258 : COMPOUND_W;
  const layerGap = compactNative ? 36 : TREE_V_GAP;
  const toggle = document.getElementById('fold-leaves');
  if (toggle) {
    toggle.hidden = true;
  }

  const visibleNodes = model.nodes;
  const viewport = document.getElementById('dag-viewport');
  renderDiagnostics(oh, viewport);
  const empty = document.getElementById('harness-empty');
  empty.hidden = visibleNodes.length > 0 || !!viewport.querySelector('.experiment-diagnostics');
  viewport.classList.toggle('without-nodes', !visibleNodes.length);
  if (!visibleNodes.length) {
    const health = DAG.preview_health || {};
    const issue = health.state && !['awaiting_first_sync', 'updating', 'current'].includes(health.state);
    empty.textContent = issue ? previewHealthLabel(health) + ' · ' + (health.error || health.report || '请检查项目绑定') : '等待首个优化节点';
    nodesLayer.replaceChildren();
    if (edgesSvg) edgesSvg.innerHTML = '';
    if (candEdgesSvg) candEdgesSvg.innerHTML = '';
    return;
  }

  const visNodeIds = new Set(visibleNodes.map(n => n.id));
  const stratEdges = [];
  for (const sn of visibleNodes) {
    for (const parent of sn.parents || [sn.parent]) {
      if (sn.synthetic || !parent || !visNodeIds.has(parent)) continue;
      stratEdges.push({
        source: parent,
        target: sn.id,
        kind: 'code',
        type: 'strategy_child',
        color: '#14b8a6',
        label: sn.mode === 'registered' ? 'plan --from' : sn.parent_reasons?.[parent] ? '由候选关系推导' : sn.mechanism_id || '',
        reason: sn.parent_reasons?.[parent] || sn.hypothesis || '',
      });
    }
  }

  const hl = computeUnifiedHighlight(model);
  const treeInfo = compactNative
    ? layoutNativeStrategyCards(visibleNodes, model, stratEdges, cardWidth, viewport.clientWidth)
    : computeTreeX(visibleNodes, stratEdges, cardWidth);
  // Give a single chain more width for its explanations without widening branches.
  const mainNodes = visibleNodes.filter(n => !treeInfo.side?.has(n.id));
  if (compactNative && mainNodes.length &&
      new Set(mainNodes.map(n => treeInfo.depth[n.id])).size === mainNodes.length) {
    cardWidth = Math.max(258, Math.min(420, Math.floor((viewport.clientWidth - 200) / 2)));
    for (const n of mainNodes) treeInfo.xLeft[n.id] = 0;
    for (const id of treeInfo.side) treeInfo.xLeft[id] = cardWidth + 52;
  }
  const byLayer = {};
  for (const sn of visibleNodes) {
    const lk = Number(treeInfo.depth[sn.id] || 0);
    if (!byLayer[lk]) byLayer[lk] = [];
    byLayer[lk].push(sn);
  }
  const layerKeys = Object.keys(byLayer).map(Number).sort((a, b) => a - b);
  for (const lk of layerKeys) {
    const sideOrder = [...(treeInfo.side || [])];
    byLayer[lk].sort((a, b) => (treeInfo.xLeft[a.id] || 0) - (treeInfo.xLeft[b.id] || 0)
      || sideOrder.indexOf(a.id) - sideOrder.indexOf(b.id));
  }

  const kn = oh.knowledge || {};
  const hotById = Object.fromEntries((kn.hot || []).map(h => [h.id, h]));
  const cooledByKey = Object.fromEntries((kn.cooled || []).map(c => [c.key, c]));
  const tlRunsByNode = new Map();
  const htl = harnessTimelineData();
  if (htl) {
    for (const r of (htl.runs || [])) {
      const nid = r.search_node_id || '';
      const arr = tlRunsByNode.get(nid) || [];
      arr.push(r);
      tlRunsByNode.set(nid, arr);
    }
  }

  // Default: all strategy candidates are fully expanded (user can manually collapse huge >8-candidate strategies).
  const foldedCandToStrategy = new Map();
  const intraTrackPlans = new Map();
  const pos = {};

  nodesLayer.innerHTML = layerKeys.flatMap(lk => byLayer[lk]).map(sn => {
    const x = treeInfo.xLeft[sn.id] || 0;
    const y = (treeInfo.depth[sn.id] || 0) * (NODE_H + layerGap);
    const width = treeInfo.side?.has(sn.id) ? 220 : cardWidth;
    pos[sn.id] = { x, y, w: width, h: NODE_H };

    const isSelStrat = !sn.synthetic && isSelected('strategy', sn.id);
    const isDimStrat = Boolean(hl && !hl.strats.has(sn.id));
    const launches = sn.launch_failures || [];
    const possible = launches.filter(f => f.inferred_launch_error).length;
    const launchLabel = [
      possible && viewerText('疑似启动失败','Possible launch failure')+' × '+possible,
      launches.length > possible && viewerText('启动失败','Launch failed')+' × '+(launches.length-possible),
    ].filter(Boolean).join(' · ');
    const hasWarn = !sn.synthetic && (launchLabel ||
      (sn.hot_ids || []).some(hid => hotById[hid] && hotById[hid].drift_status && hotById[hid].drift_status !== 'ok')
      || (sn.cooled_keys || []).some(ck => cooledByKey[ck] && (cooledByKey[ck].successor || cooledByKey[ck].drift_status !== 'ok' || ['needs_revalidation', 'superseded'].includes(cooledByKey[ck].status)))
      || Boolean(sn.plan && sn.plan.drift_status && sn.plan.drift_status !== 'ok')
    );

    const curTag = sn.is_current
      ? '<span class="pill" style="background:rgba(20,184,166,.22);color:var(--day-teal, #5eead4);border-color:rgba(20,184,166,.5);font-size:10px;padding:0 5px">当前策略</span>'
      : '';
    const warnTag = hasWarn
      ? '<span class="pill" style="background:rgba(245,158,11,.18);color:var(--day-amber, #fbbf24);border-color:rgba(245,158,11,.45);font-size:10px;padding:0 5px">⚠</span>'
      : '';
    const mechTag = sn.mechanism_id
      ? `<span class="metric-chip" style="color:var(--day-teal, #5eead4);border-color:rgba(20,184,166,.35)">${esc(sn.mechanism_id)}</span>`
      : '';

    const cands = sn.candidates || [];
    const isManualFold = Boolean(cands.length > 8 && state.collapsedStrategies && state.collapsedStrategies[sn.id]);
    const intraPlan = isManualFold ? { trackCount: 0, edgeTrack: new Map(), sourceGroups: [] } : computeIntraTrackPlan(sn, model);
    intraTrackPlans.set(sn.id, intraPlan);
    const gutterPad = intraPlan.trackCount > 0 ? (14 + Math.min(3, intraPlan.trackCount) * 12) : 0;

    let candsHtml = '';
    if (!cands.length) {
      const emptyTxt = sn.status === 'closed'
        ? '已证伪/关闭 · 无落地候选'
        : (sn.status === 'parked' ? '已停放 · 暂无候选' : '尚无落地候选');
      candsHtml = `<div class="compound-empty">${emptyTxt}</div>`;
    } else if (isManualFold) {
      const keepIdx = new Set([0, cands.length - 1]);
      cands.forEach((c, idx) => {
        if (model.protectedCands.has(c.id) || hl?.cands.has(c.id)) keepIdx.add(idx);
      });
      const hiddenCands = [];
      const chunks = [];
      let foldInserted = false;
      cands.forEach((c, idx) => {
        if (keepIdx.has(idx)) {
          chunks.push(renderCandidateSubCardHtml(c, model, hl));
        } else {
          hiddenCands.push(c);
          foldedCandToStrategy.set(c.id, sn.id);
          if (!foldInserted) {
            chunks.push('__FOLD_SLOT__');
            foldInserted = true;
          }
        }
      });
      const foldBtnHtml = hiddenCands.length
        ? `<button type="button" class="cand-fold-btn" data-expand-strategy="${esc(sn.id)}">展开其余 ${hiddenCands.length} 个候选 (${esc(hiddenCands.map(c => c.id).join(', '))})</button>`
        : '';
      candsHtml = chunks.map(ch => ch === '__FOLD_SLOT__' ? foldBtnHtml : ch).join('');
    } else {
      candsHtml = cands.map(c => renderCandidateSubCardHtml(c, model, hl)).join('');
      if (cands.length > 8) {
        candsHtml += `<button type="button" class="cand-fold-btn" data-expand-strategy="${esc(sn.id)}">收起多余候选 (${cands.length})</button>`;
      }
    }

    const nodeRuns = tlRunsByNode.get(sn.id) || [];
    const runCount = nodeRuns.length || (sn.standalone_run_ids || []).length;
    const closedRuns = nodeRuns.filter(r => r.lifecycle_status === 'closed').length;
    const openRuns = nodeRuns.filter(r => r.lifecycle_status === 'in_flight').length;
    const benchCount = cands.reduce((sum, cand) => sum + (oh.candidates?.[cand.id]?.bench_results?.length || 0), 0);
    const runMeta = runCount ? `任务 ${runCount}${closedRuns ? ` · 已收尾 ${closedRuns}` : ''}${openRuns ? ` · 进行中 ${openRuns}` : ''}` :
      benchCount ? `评测 ${benchCount} 次` : '';
    const cardCls = [
      'node-card',
      'compound-card',
      compactNative ? 'compact-native-card' : '',
      sn.is_current ? 'current-strategy' : '',
      isSelStrat ? 'selected-strategy' : '',
      sn.status === 'closed' ? 'closed-strategy' : '',
      isDimStrat ? 'dimmed' : '',
    ].filter(Boolean).join(' ');

    const stratAttr = sn.synthetic ? '' : `data-strategy-id="${esc(sn.id)}"`;
    const idLabel = sn.synthetic ? viewerText('未归属候选', 'Ungrouped candidates') : sn.id;
    const number = strategyNumber(sn,oh);
    const badge = number && !sn.is_baseline ? `<span class="strategy-number" title="${esc(idLabel)}">${esc(number)}</span>` : '';
    const copy = strategyText(sn);
    const title = sn.synthetic ? idLabel : copy.title;
    const showIdea = !sn.synthetic && (!sn.is_baseline || Boolean(copy.summary));
    const idea = showIdea ? copy.summary || viewerText('未记录优化思路', 'Optimization idea unavailable') : '';
    const benefit = showIdea && copy.benefit ? viewerText(`预期收益 · ${copy.benefit}`, `Expected benefit · ${copy.benefit}`) : '';
    const heading = showIdea
      ? `<span class="strategy-title" title="${esc(title)} · ${esc(idLabel)}">${esc(title)}</span>`
      : esc(title);
    const statusHtml = `<span class="status-badge ${statusClass(sn.status || 'open')}">${esc(harnessCandidateStatus(sn.status || 'open'))}</span>`;
    const header = compactNative
      ? ((sn.is_baseline && !showIdea) || (sn.synthetic && cands.length === 1) ? '' :
        `<div class="node-title">${badge}${heading} ${curTag}${warnTag}${sn.status && sn.status !== 'open' ? statusHtml : ''}</div>`)
      : `<div class="node-head">
        <span class="node-id" title="${esc(idLabel)}" style="color:var(--day-teal, #5eead4)">${esc(number || idLabel)} ${esc(sn.optimization_category || '')} ${curTag}${warnTag}</span>
        ${statusHtml}
      </div>
      <div class="node-title">${heading}</div>`;
    const gutterStyle = gutterPad > 0 ? ` style="padding-left:${gutterPad}px"` : '';
    return `<div class="${cardCls}" style="left:${x}px;top:${y}px;width:${width}px" ${stratAttr} data-compound-id="${esc(sn.id)}">
      ${header}
      ${launchLabel ? `<div class="strategy-explanation" style="color:var(--day-amber,#fcd34d)">${esc(launchLabel)}</div>` : ''}
      ${showIdea && idea !== title ? `<p class="strategy-explanation" title="${esc(idea)}">${esc(idea)}</p>` : ''}
      ${benefit ? `<p class="strategy-benefit" title="${esc(benefit)}">${esc(benefit)}</p>` : ''}
      ${mechTag ? `<div class="metric-row" style="margin-bottom:5px">${mechTag}</div>` : ''}
      ${sn.scope ? `<div class="compound-scope" title="${esc(sn.scope)}">范围: ${esc(sn.scope)}</div>` : ''}
      <div class="compound-cands"${gutterStyle}>${candsHtml}</div>
      ${sn.synthetic || compactNative ? '' : `<div class="node-foot"><span>${esc(runMeta)}</span><span>待验证知识 ${(sn.hot_ids || []).length} · 已沉淀知识 ${(sn.cooled_keys || []).length}</span></div>`}
    </div>`;
  }).join('');

  // Pass 2: measure real outer card heights, stack layers cleanly, then measure canvas-local sub-card rects.
  const cardsById = {};
  nodesLayer.querySelectorAll('.compound-card').forEach(el => {
    const id = el.getAttribute('data-compound-id');
    if (!id) return;
    cardsById[id] = el;
    if (pos[id]) {
      pos[id].h = el.offsetHeight || NODE_H;
      pos[id].w = el.offsetWidth || cardWidth;
    }
  });

  // Leave the upper-right fit/highlight toolbar clear of the first control.
  let cursorY = 0, sideY = mainNodes.length ? 36 : 0;
  const layerBands = [];
  for (const lk of layerKeys) {
    let rowMaxH = compactNative ? 0 : NODE_H;
    for (const sn of byLayer[lk]) {
      const p = pos[sn.id];
      const aside = treeInfo.side?.has(sn.id);
      p.y = aside ? sideY : cursorY;
      if (cardsById[sn.id]) cardsById[sn.id].style.top = p.y + 'px';
      if (aside) {
        sideY += p.h + 10;
        continue;
      }
      rowMaxH = Math.max(rowMaxH, p.h);
    }
    layerBands.push({ lk, top: cursorY, bottom: cursorY + rowMaxH });
    cursorY += rowMaxH + layerGap;
  }

  // Measure sub-cards and fold buttons in canvas-local coordinates (zoom-independent!).
  const subPos = {};
  nodesLayer.querySelectorAll('.cand-subcard').forEach(el => {
    const cid = el.getAttribute('data-attempt-id');
    const r = measureCanvasLocalRect(el, stageEl);
    if (cid && r) subPos[cid] = r;
  });
  const foldPos = {};
  nodesLayer.querySelectorAll('.cand-fold-btn').forEach(el => {
    const nid = el.getAttribute('data-expand-strategy');
    const r = measureCanvasLocalRect(el, stageEl);
    if (nid && r) foldPos[nid] = r;
  });

  state.nodePos = pos;
  state.subPos = subPos;
  state.foldPos = foldPos;
  state.unifiedRenderCtx = {
    model,
    stratEdges,
    hl,
    pos,
    subPos,
    foldPos,
    foldedCandToStrategy,
    intraTrackPlans,
    layerBands,
  };
  renderUnifiedSvgEdges();
  if (treeInfo.side?.size) {
    const main = Object.entries(state.nodePos).filter(([id]) => !treeInfo.side.has(id)).map(([,p]) => p);
    if (main.length && state.bounds) {
      state.bounds.mainCenter = (Math.min(...main.map(p => p.x)) + Math.max(...main.map(p => p.x+p.w))) / 2;
    }
  }
  applyTransform();
}

function estimatePillWidth(text) {
  let est = 16;
  for (const ch of String(text || '')) {
    est += ch.charCodeAt(0) > 127 ? 11 : 6.4;
  }
  return Math.min(184, Math.max(76, Math.round(est)));
}

function renderUnifiedSvgEdges() {
  const ctx = state.unifiedRenderCtx;
  const edgesSvg = document.getElementById('edges-layer');
  const candSvg = document.getElementById('cand-edges-layer') || edgesSvg;
  if (!ctx || !edgesSvg) return;
  const {
    model,
    stratEdges,
    hl,
    pos,
    subPos,
    foldPos,
    foldedCandToStrategy,
    intraTrackPlans,
    layerBands,
  } = ctx;

  // Dual-layer SVG:
  // - `#edges-layer` (z-index: 1, BEHIND cards): teal N* -> N* strategy tree branches.
  // - `#cand-edges-layer` (z-index: 5, IN FRONT of cards): C* -> C* code_from & pivoted_from PCB orthogonal traces
  //   with source dots and target arrowheads directly attached to candidate sub-card borders.
  const stratDefs = `<defs>${edgeMarker('arr-teal', '#14b8a6')}</defs>`;
  const candDefs = `<defs>
    ${edgeMarker('arr-absorbed', 'var(--day-green, #34d399)')}
    ${edgeMarker('arr-code', 'var(--code-lineage)')}
    ${edgeMarker('arr-pivot', '#ef4444')}
  </defs>`;

  const cards = Object.entries(pos).map(([id, p]) => ({
    id, x1: p.x, y1: p.y, x2: p.x + p.w, y2: p.y + p.h,
  }));
  // Pre-seed vertical/horizontal segment registries with teal strategy edges so blue PCB traces never overlap them.
  const vTracks = [];
  const hTracks = [];
  let stratSvgHtml = stratDefs;

  for (const e of stratEdges) {
    const p1 = pos[e.source], p2 = pos[e.target];
    if (!p1 || !p2) continue;
    const stratKey = `strat:${e.source}->${e.target}`;
    const x1 = p1.x + p1.w / 2;
    const y1 = p1.y + p1.h;
    const x2 = p2.x + p2.w / 2;
    const y2 = p2.y;
    const busY = y1 + Math.min(TREE_V_GAP * 0.42, (y2 - y1) * 0.42);
    let points = [[x1, y1], [x1, busY], [x2, busY], [x2, y2]];
    // A cross-generation parent can skip a whole row. Use a free side channel.
    if (y2 > busY && !vClear(x2, busY, y2 - 1, 0, 0)) {
      const exitY = y1 + 9, enterY = y2 - 9;
      const channels = cards.flatMap(c => [c.x2 + 14, c.x1 - 14])
        .sort((a,b) => Math.abs(a-x2) - Math.abs(b-x2));
      const side = channels.find(x => vClear(x, exitY, enterY, 5, 2) && vFree(x, exitY, enterY, 6)
        && hClear(exitY, x1, x, null, 2) && hClear(enterY, x, x2, null, 2));
      if (side !== undefined) {
        const delta = side > x2 ? 22 : -22;
        points = [[x1 + delta,y1], [x1 + delta,exitY], [side,exitY],
                  [side,enterY], [x2 + delta,enterY], [x2 + delta,y2]];
      }
    }
    const d = roundedOrthogonalPath(points, 9);
    const inStratFocus = Boolean(hl && (hl.stratEdges ? hl.stratEdges.has(stratKey) : (hl.strats.has(e.source) && hl.strats.has(e.target))));
    const dimmed = Boolean(hl && !inStratFocus);
    const stratSw = dimmed ? 1 : (inStratFocus ? 1.5 : 1.2);
    const stratOp = dimmed ? 0.14 : (hl && inStratFocus ? 0.94 : 0.84);
    const tipHead = esc(`${e.source} → ${e.target} · 策略分支${e.label ? ' (' + e.label + ')' : ''}`);
    const tipBody = esc(e.reason || '');
    stratSvgHtml += `<g class="edge-group" opacity="${stratOp}">
      <path class="edge-hit" d="${d}" fill="none" stroke="transparent" stroke-width="14" data-tip-head="${tipHead}" data-tip-body="${tipBody}"></path>
      <path class="edge-line" d="${d}" stroke="#14b8a6" stroke-width="${stratSw}" fill="none" marker-end="url(#arr-teal)"/>
    </g>`;
    for (let i = 1; i < points.length; i++) {
      const [[a,b],[c,d]] = [points[i-1],points[i]];
      if (a === c) vTracks.push({x:a, yLo:Math.min(b,d), yHi:Math.max(b,d), kind:'teal'});
      else hTracks.push({y:b, xLo:Math.min(a,c), xHi:Math.max(a,c), kind:'teal'});
    }
  }

  // Geometry helpers for collision-free PCB orthogonal routing
  const hGaps = [];
  const bands = Array.isArray(layerBands) ? layerBands : [];
  for (let i = 0; i < bands.length - 1; i++) {
    const yMin = bands[i].bottom + 12;
    const yMax = bands[i + 1].top - 12;
    if (yMax > yMin + 4) hGaps.push({ yMin, yMax, mid: (yMin + yMax) / 2 });
  }

  function vClear(x, yLo, yHi, padX = 12, padY = 6) {
    const lo = Math.min(yLo, yHi) - padY;
    const hi = Math.max(yLo, yHi) + padY;
    for (const c of cards) {
      if (x >= c.x1 - padX && x <= c.x2 + padX && c.y2 >= lo && c.y1 <= hi) return false;
    }
    return true;
  }

  function hClear(y, xLo, xHi, ignoreIds, padY = 8, padX = 6) {
    const lo = Math.min(xLo, xHi) - padX;
    const hi = Math.max(xLo, xHi) + padX;
    for (const c of cards) {
      if (ignoreIds && ignoreIds.has(c.id)) continue;
      if (y >= c.y1 - padY && y <= c.y2 + padY && c.x2 >= lo && c.x1 <= hi) return false;
    }
    return true;
  }

  function vFree(x, yLo, yHi, minGap = 13) {
    const lo = Math.min(yLo, yHi) - 8;
    const hi = Math.max(yLo, yHi) + 8;
    for (const t of vTracks) {
      if (Math.abs(t.x - x) < minGap && t.yHi >= lo && t.yLo <= hi) return false;
    }
    return true;
  }

  function hFree(y, xLo, xHi, minGap = 11) {
    const lo = Math.min(xLo, xHi) - 8;
    const hi = Math.max(xLo, xHi) + 8;
    for (const t of hTracks) {
      if (Math.abs(t.y - y) < minGap && t.xHi >= lo && t.xLo <= hi) return false;
    }
    return true;
  }

  const placedPills = [];
  function boxClearOfCards(cx, cy, bw, bh, pad = 6) {
    const x1 = cx - bw / 2 - pad, x2 = cx + bw / 2 + pad;
    const y1 = cy - bh / 2 - pad, y2 = cy + bh / 2 + pad;
    for (const c of cards) {
      if (x2 >= c.x1 && x1 <= c.x2 && y2 >= c.y1 && y1 <= c.y2) return false;
    }
    return true;
  }

  function boxClearOfPills(cx, cy, bw, bh, pad = 4) {
    for (const b of placedPills) {
      if (Math.abs(b.x - cx) < (b.w + bw) / 2 + pad && Math.abs(b.y - cy) < (b.h + bh) / 2 + pad) {
        return false;
      }
    }
    return true;
  }

  function findCleanPillOnPoints(pts, bw, bh) {
    // Score straight exterior segments (skipping tiny port stubs) and find first card-free & pill-free spot.
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len >= 26) segs.push({ a, b, len, isVert: Math.abs(a[0] - b[0]) < 0.5 });
    }
    segs.sort((s1, s2) => s2.len - s1.len);
    const fracs = [0.5, 0.36, 0.64, 0.24, 0.76, 0.16, 0.84];
    for (const sg of segs) {
      for (const f of fracs) {
        const px = sg.a[0] + (sg.b[0] - sg.a[0]) * f;
        const py = sg.a[1] + (sg.b[1] - sg.a[1]) * f;
        if (boxClearOfCards(px, py, bw, bh, 6) && boxClearOfPills(px, py, bw, bh, 4)) {
          return { x: px, y: py, clear: true };
        }
      }
    }
    // Fallback: try nudging vertically on the longest segment
    if (segs.length) {
      const sg = segs[0];
      const mx = (sg.a[0] + sg.b[0]) / 2;
      const my = (sg.a[1] + sg.b[1]) / 2;
      for (let step = 1; step <= 8; step++) {
        const dy = (step % 2 === 1 ? 1 : -1) * Math.ceil(step / 2) * (bh + 5);
        if (boxClearOfCards(mx, my + dy, bw, bh, 5) && boxClearOfPills(mx, my + dy, bw, bh, 4)) {
          return { x: mx, y: my + dy, clear: true };
        }
      }
      return { x: mx, y: my, clear: false };
    }
    return null;
  }

  function resolveCandAnchor(cid) {
    if (subPos[cid]) return { rect: subPos[cid], folded: false, owner: model.candOwnerNode.get(cid) };
    const foldStrat = foldedCandToStrategy.get(cid);
    if (foldStrat && foldPos[foldStrat]) {
      return { rect: foldPos[foldStrat], folded: true, owner: foldStrat };
    }
    return null;
  }

  function isCrossBranchEdge(e) {
    const srcOwner = model.candOwnerNode.get(e.source);
    const dstOwner = model.candOwnerNode.get(e.target);
    if (!srcOwner || !dstOwner || srcOwner === dstOwner) return false;
    const dstNode = model.nodeById.get(dstOwner);
    return srcOwner !== (dstNode && dstNode.parent);
  }

  // Always draw ALL visible candidate edges (`code_from` + explicit `pivoted_from`).
  // Focus state (`hl`) drives styling ONLY — never geometry — so clicking cards never shifts routes.
  const drawableEdges = [];
  for (const e of (model.codeEdges || [])) {
    const isCrossBranch = isCrossBranchEdge(e) || e.type === 'absorbed';
    const edgeKey = `${e.type}:${e.source}->${e.target}`;
    const srcA = resolveCandAnchor(e.source);
    const dstA = resolveCandAnchor(e.target);
    if (!srcA || !dstA) continue;
    if (srcA.folded && dstA.folded && srcA.owner === dstA.owner) continue;
    drawableEdges.push({
      edge: e,
      edgeKey,
      isPivot: false,
      isCrossBranch,
      intra: srcA.owner === dstA.owner && !srcA.folded && !dstA.folded,
      srcA,
      dstA,
    });
  }
  for (const e of (model.pivotEdges || [])) {
    const edgeKey = `pivoted_from:${e.source}->${e.target}`;
    const srcA = resolveCandAnchor(e.source);
    const dstA = resolveCandAnchor(e.target);
    if (!srcA || !dstA) continue;
    if (srcA.folded && dstA.folded && srcA.owner === dstA.owner) continue;
    drawableEdges.push({
      edge: e,
      edgeKey,
      isPivot: true,
      isCrossBranch: true,
      intra: srcA.owner === dstA.owner && !srcA.folded && !dstA.folded,
      srcA,
      dstA,
    });
  }


  const routedItems = [];

  // 1) Route intra-strategy edges inside the dedicated left Git-tree gutter (tracks 0..2),
  //    and route any dense overflow tracks (>= 3) cleanly outside the card's left edge without clamping.
  const intraOverflowTrackX = new Map();
  for (const item of drawableEdges.filter(x => x.intra)) {
    const { edge: e, srcA, dstA } = item;
    const plan = intraTrackPlans && intraTrackPlans.get(srcA.owner);
    const trackIdx = (plan && plan.edgeTrack.has(item.edgeKey)) ? plan.edgeTrack.get(item.edgeKey) : 0;
    const r1 = srcA.rect, r2 = dstA.rect;
    const y1 = r1.y + r1.h / 2;
    const y2 = r2.y + r2.h / 2;
    const cardP = pos[srcA.owner];
    let trackX;
    if (trackIdx < 3) {
      trackX = r1.x - 11 - trackIdx * 12;
    } else {
      const overflowKey = `${srcA.owner}:${trackIdx}`;
      if (intraOverflowTrackX.has(overflowKey)) {
        trackX = intraOverflowTrackX.get(overflowKey);
      } else {
        const baseOut = (cardP ? cardP.x : r1.x) - 18;
        let chosen = baseOut - (trackIdx - 3) * 14;
        for (let k = 0; k < 24; k++) {
          const candX = baseOut - k * 14;
          if (vClear(candX, y1, y2, 12, 6) && vFree(candX, y1, y2, 13)) {
            chosen = candX;
            break;
          }
        }
        intraOverflowTrackX.set(overflowKey, chosen);
        trackX = chosen;
      }
      vTracks.push({ x: trackX, yLo: Math.min(y1, y2), yHi: Math.max(y1, y2), kind: 'cand' });
    }
    routedItems.push({
      ...item,
      exitSide: 'left',
      enterSide: 'left',
      sharedOutKey: item.isPivot ? null : `intra:${srcA.owner}:${e.source}`,
      pts: [[r1.x, y1], [trackX, y1], [trackX, y2], [r2.x, y2]],
      pillText: item.isPivot ? '转向 · pivoted_from' : '',
      needLabel: item.isPivot,
      trackX,
    });
  }

  // 2) Route cross-strategy edges using global PCB orthogonal channel router (short/normal inner first,
  //    then true cross-branch/labeled outer with guaranteed room for pills).
  const crossEdges = drawableEdges.filter(x => !x.intra);
  crossEdges.sort((a, b) => {
    const aLbl = (a.isCrossBranch || a.isPivot) ? 1 : 0;
    const bLbl = (b.isCrossBranch || b.isPivot) ? 1 : 0;
    if (aLbl !== bLbl) return aLbl - bLbl;
    const aDist = Math.abs(a.dstA.rect.y - a.srcA.rect.y) + Math.abs(a.dstA.rect.x - a.srcA.rect.x);
    const bDist = Math.abs(b.dstA.rect.y - b.srcA.rect.y) + Math.abs(b.dstA.rect.x - b.srcA.rect.x);
    return aDist - bDist;
  });

  function evaluateCrossRoute(item) {
    const { srcA, dstA } = item;
    const r1 = srcA.rect, r2 = dstA.rect;
    const p1 = pos[srcA.owner] || r1;
    const p2 = pos[dstA.owner] || r2;
    const y1 = r1.y + r1.h / 2;
    const y2 = r2.y + r2.h / 2;
    const needLabel = item.isPivot || (item.isCrossBranch && !model.compactNative);
    const pillText = item.edge.type === 'absorbed' ? '吸收优化' : item.isPivot ? '转向 · pivoted_from' : (needLabel ? '代码继承 · code_from' : '');
    const pillW = pillText ? estimatePillWidth(pillText) : 0;
    const pillH = 20;
    const ignSrc = new Set([srcA.owner]);
    const ignDst = new Set([dstA.owner]);
    const candidates = [];

    function pushCandidate(exitSide, enterSide, pts, segsV, segsH, extraBias) {
      let manhattan = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        manhattan += Math.abs(pts[i + 1][0] - pts[i][0]) + Math.abs(pts[i + 1][1] - pts[i][1]);
      }
      const turns = Math.max(0, pts.length - 2);
      let labelPenalty = 0;
      if (pillText) {
        const pillSpot = findCleanPillOnPoints(pts, pillW, pillH);
        if (!pillSpot || !pillSpot.clear) labelPenalty = 480;
      }
      const cost = manhattan + turns * 26 + (extraBias || 0) + labelPenalty;
      candidates.push({ exitSide, enterSide, pts, segsV, segsH, cost, pillText, needLabel });
    }

    // Helper to test a 3-segment Z/C orthogonal route through vertical track `vx`
    function tryThreeSeg(exitSide, enterSide, vx, extraBias) {
      const sx = exitSide === 'right' ? r1.x + r1.w : r1.x;
      const ex = enterSide === 'right' ? r2.x + r2.w : r2.x;
      const srcBorder = exitSide === 'right' ? p1.x + p1.w : p1.x;
      const dstBorder = enterSide === 'right' ? p2.x + p2.w : p2.x;
      // Ensure stub goes strictly outward from its card border
      if (exitSide === 'right' && vx < srcBorder + 12) return false;
      if (exitSide === 'left' && vx > srcBorder - 12) return false;
      if (enterSide === 'right' && vx < dstBorder + 12) return false;
      if (enterSide === 'left' && vx > dstBorder - 12) return false;

      if (!vClear(vx, y1, y2, 12, 6)) return false;
      // A facing pair needs no vertical track when both ports are level.
      // Keep the midpoint for port spreading if another edge moves one end.
      const facing = exitSide !== enterSide && Math.abs(y1-y2)<0.5;
      if (!facing && !vFree(vx, y1, y2, 13)) return false;
      if (!hClear(y1, srcBorder, vx, ignSrc, 8, 4)) return false;
      if (!hClear(y2, dstBorder, vx, ignDst, 8, 4)) return false;
      if (!facing && !hFree(y1, srcBorder, vx, 10)) return false;
      if (!facing && !hFree(y2, dstBorder, vx, 10)) return false;

      const pts = [[sx, y1], [vx, y1], [vx, y2], [ex, y2]];
      pushCandidate(
        exitSide,
        enterSide,
        pts,
        [{ x: vx, yLo: Math.min(y1, y2), yHi: Math.max(y1, y2) }],
        [
          { y: y1, xLo: Math.min(srcBorder, vx), xHi: Math.max(srcBorder, vx) },
          { y: y2, xLo: Math.min(dstBorder, vx), xHi: Math.max(dstBorder, vx) },
        ],
        extraBias
      );
      return true;
    }

    // Type 1a: direct inter-column channel (right -> left)
    if (p2.x >= p1.x + p1.w + 28) {
      const midX = (p1.x + p1.w + p2.x) / 2;
      for (let k = 0; k < 9; k++) {
        const dx = k === 0 ? 0 : (k % 2 === 1 ? 1 : -1) * Math.ceil(k / 2) * 14;
        if (tryThreeSeg('right', 'left', midX + dx, 0)) break;
      }
    }
    // Type 1b: direct inter-column channel (left -> right)
    if (p1.x >= p2.x + p2.w + 28) {
      const midX = (p2.x + p2.w + p1.x) / 2;
      for (let k = 0; k < 9; k++) {
        const dx = k === 0 ? 0 : (k % 2 === 1 ? 1 : -1) * Math.ceil(k / 2) * 14;
        if (tryThreeSeg('left', 'right', midX + dx, 0)) break;
      }
    }
    // Type 1c: local right-side PCB gutter (right -> right)
    const baseRight = Math.max(p1.x + p1.w, p2.x + p2.w) + 22;
    let foundRight = 0;
    for (let k = 0; k < 18 && foundRight < 2; k++) {
      if (tryThreeSeg('right', 'right', baseRight + k * 14, 18)) foundRight++;
    }
    // Type 1d: local left-side PCB gutter (left -> left)
    const baseLeft = Math.min(p1.x, p2.x) - 22;
    let foundLeft = 0;
    for (let k = 0; k < 18 && foundLeft < 2; k++) {
      if (tryThreeSeg('left', 'left', baseLeft - k * 14, 18)) foundLeft++;
    }

    // Type 2: 5-segment dogleg through an inter-layer horizontal gap (handles diagonal cross-layer routing cleanly!)
    if (hGaps.length && Math.abs(p1.y - p2.y) > 20) {
      // Pick gap immediately adjacent to destination layer on the side facing source
      const targetGap = y2 > y1
        ? [...hGaps].reverse().find(g => g.mid < p2.y && g.mid > p1.y + p1.h - 4)
        : hGaps.find(g => g.mid > p2.y + p2.h && g.mid < p1.y + 4);
      if (targetGap) {
        const exitSide = (p2.x + p2.w / 2 >= p1.x + p1.w / 2) ? 'right' : 'left';
        const enterSide = exitSide === 'right' ? 'left' : 'right';
        const sx = exitSide === 'right' ? r1.x + r1.w : r1.x;
        const ex = enterSide === 'right' ? r2.x + r2.w : r2.x;
        const srcBorder = exitSide === 'right' ? p1.x + p1.w : p1.x;
        const dstBorder = enterSide === 'right' ? p2.x + p2.w : p2.x;
        const dir1 = exitSide === 'right' ? 1 : -1;
        const dir2 = enterSide === 'right' ? 1 : -1;

        // Prefer lower/upper offset away from teal busY (~42% of gap)
        const candYs = [
          targetGap.yMin + (targetGap.yMax - targetGap.yMin) * 0.72,
          targetGap.yMin + (targetGap.yMax - targetGap.yMin) * 0.24,
          targetGap.mid,
          targetGap.yMax - 6,
          targetGap.yMin + 6,
        ];
        for (const hy of candYs) {
          let vx1 = null;
          for (let k = 0; k < 10; k++) {
            const tx = srcBorder + dir1 * (20 + k * 14);
            if (vClear(tx, y1, hy, 12, 5) && vFree(tx, y1, hy, 13) && hClear(y1, srcBorder, tx, ignSrc, 8, 4)) {
              vx1 = tx; break;
            }
          }
          let vx2 = null;
          for (let k = 0; k < 10; k++) {
            const tx = dstBorder + dir2 * (20 + k * 14);
            if (vClear(tx, hy, y2, 12, 5) && vFree(tx, hy, y2, 13) && hClear(y2, dstBorder, tx, ignDst, 8, 4)) {
              vx2 = tx; break;
            }
          }
          if (vx1 != null && vx2 != null && hClear(hy, vx1, vx2, null, 8, 4) && hFree(hy, vx1, vx2, 11)) {
            const pts = [[sx, y1], [vx1, y1], [vx1, hy], [vx2, hy], [vx2, y2], [ex, y2]];
            pushCandidate(
              exitSide,
              enterSide,
              pts,
              [
                { x: vx1, yLo: Math.min(y1, hy), yHi: Math.max(y1, hy) },
                { x: vx2, yLo: Math.min(hy, y2), yHi: Math.max(hy, y2) },
              ],
              [
                { y: y1, xLo: Math.min(srcBorder, vx1), xHi: Math.max(srcBorder, vx1) },
                { y: hy, xLo: Math.min(vx1, vx2), xHi: Math.max(vx1, vx2) },
                { y: y2, xLo: Math.min(dstBorder, vx2), xHi: Math.max(dstBorder, vx2) },
              ],
              10
            );
            break;
          }
        }
      }
    }

    // Try wider local tracks for edges with crowded labels.
    const localLeft = Math.min(p1.x, p2.x);
    const localRight = Math.max(p1.x + p1.w, p2.x + p2.w);
    const outerTries = [
      {side: 'left', base: localLeft - 42, dir: -1},
      {side: 'right', base: localRight + 42, dir: 1},
    ];
    for (const ot of outerTries) {
      for (let k = 0; k < 24; k++) {
        const vx = ot.base + ot.dir * k * 16;
        if (!vClear(vx, y1, y2, 6, 4) || !vFree(vx, y1, y2, 14)) continue;
        const sx = ot.side === 'right' ? r1.x + r1.w : r1.x;
        const ex = ot.side === 'right' ? r2.x + r2.w : r2.x;
        const srcBorder = ot.side === 'right' ? p1.x + p1.w : p1.x;
        const dstBorder = ot.side === 'right' ? p2.x + p2.w : p2.x;
        if (!hClear(y1, srcBorder, vx, ignSrc, 8, 4) || !hClear(y2, dstBorder, vx, ignDst, 8, 4)) continue;
        const pts = [[sx, y1], [vx, y1], [vx, y2], [ex, y2]];
        pushCandidate(
          ot.side,
          ot.side,
          pts,
          [{ x: vx, yLo: Math.min(y1, y2), yHi: Math.max(y1, y2) }],
          [
            { y: y1, xLo: Math.min(srcBorder, vx), xHi: Math.max(srcBorder, vx) },
            { y: y2, xLo: Math.min(dstBorder, vx), xHi: Math.max(dstBorder, vx) },
          ],
          55
        );
        break;
      }
    }

    if (!candidates.length) {
      // Dense fan-out: use separate narrow tracks before sharing a channel.
      // Same-row siblings may need a bypass above or below an intervening card.
      const channels = hGaps.map(g=>g.mid);
      if (bands.length) channels.push(bands[0].top-16, bands[bands.length-1].bottom+16);
      else channels.push(Math.min(p1.y,p2.y)-16, Math.max(p1.y+p1.h,p2.y+p2.h)+16);
      function ports(p,r,cy,owner,y) {
        const found = [];
        for (const side of ['left','right']) {
          const left = side === 'left';
          const border = left ? p.x : p.x+p.w;
          for (const offset of [9,16,23,30]) {
            const x = border + (left ? -offset : offset);
            if (!hClear(cy,border,x,owner,4,3) || !vClear(x,cy,y,4,3)) continue;
            const busy = !vFree(x,cy,y,4);
            found.push({side,x,busy,start:[left?r.x:r.x+r.w,cy]});
            if (!busy) break;
          }
        }
        return found;
      }
      const starts=[], ends=[];
      let foundFree = false;
      const detour = y => Math.abs(y-y1)+Math.abs(y-y2);
      channels.sort((a,b)=>detour(a)-detour(b));
      for (const mid of channels) {
        for (const y of [mid,mid-5,mid+5,mid-10,mid+10]) {
          const from = ports(p1,r1,y1,ignSrc,y);
          const to = ports(p2,r2,y2,ignDst,y);
          if (y===mid) {
            starts.push(...from.map(a=>({...a,y})));
            ends.push(...to.map(b=>({...b,y})));
          }
          for (const a of from) for (const b of to) {
            if (Math.abs(a.x-b.x)<6 || !hClear(y,a.x,b.x,null,4,3)) continue;
            const busy = a.busy || b.busy || !hFree(y,a.x,b.x,4);
            if (!busy) foundFree = true;
            pushCandidate(a.side,b.side,[a.start,[a.x,y1],[a.x,y],[b.x,y],[b.x,y2],b.start],
              [{x:a.x,yLo:Math.min(y1,y),yHi:Math.max(y1,y)},{x:b.x,yLo:Math.min(y2,y),yHi:Math.max(y2,y)}],
              [{y,xLo:Math.min(a.x,b.x),xHi:Math.max(a.x,b.x)}], busy ? 800 : 0);
          }
        }
        if (foundFree) break;
      }
      // Staggered rows can block both endpoint columns. Join two clear
      // horizontal channels outside the graph, never through a card.
      if (!candidates.length) {
        const outside = [Math.min(...cards.map(c=>c.x1))-44,Math.max(...cards.map(c=>c.x2))+44];
        for (const a of starts) for (const b of ends) for (const x of outside) {
          if (a.y===b.y || !hClear(a.y,a.x,x,null,3,3) || !hClear(b.y,b.x,x,null,3,3)) continue;
          pushCandidate(a.side,b.side,[a.start,[a.x,y1],[a.x,a.y],[x,a.y],[x,b.y],[b.x,b.y],[b.x,y2],b.start],
            [{x,yLo:Math.min(a.y,b.y),yHi:Math.max(a.y,b.y)}],
            [{y:a.y,xLo:Math.min(a.x,x),xHi:Math.max(a.x,x)},{y:b.y,xLo:Math.min(b.x,x),xHi:Math.max(b.x,x)}],0);
        }
      }
    }

    candidates.sort((a, b) => a.cost - b.cost);
    const chosen = candidates[0];
    if (!chosen) return null;
    for (const seg of chosen.segsV) vTracks.push({ ...seg, kind: 'cand' });
    for (const seg of chosen.segsH) hTracks.push({ ...seg, kind: 'cand' });
    return { ...item, ...chosen };
  }

  for (const item of crossEdges) {
    const route = evaluateCrossRoute(item);
    if (route) routedItems.push(route);
    else console.warn('No clear path for candidate edge',item.edgeKey);
  }

  // 3) Spread ports along each rendered anchor's left/right borders (grouping by fold anchor when folded)
  //    so dots and arrows never stack or cross!
  const portGroups = new Map();
  function addPortSlot(anc, candId, side, refY, groupKey, setter) {
    if (!anc) return;
    const anchorKey = anc.folded ? `fold:${anc.owner}` : `cand:${candId}`;
    const k = `${anchorKey}::${side}`;
    if (!portGroups.has(k)) portGroups.set(k, { rect: anc.rect, slotMap: new Map() });
    const sub = portGroups.get(k).slotMap;
    if (!sub.has(groupKey)) {
      sub.set(groupKey, { refY, setters: [] });
    }
    const entry = sub.get(groupKey);
    entry.refY = Math.min(entry.refY, refY);
    entry.setters.push(setter);
  }

  routedItems.forEach((it, idx) => {
    const srcKey = it.sharedOutKey || `out:${idx}`;
    const dstKey = `in:${idx}`;
    const pts = it.pts;
    const srcRefY = pts.length >= 3 ? pts[2][1] : pts[pts.length - 1][1];
    const dstRefY = pts.length >= 3 ? pts[pts.length - 3][1] : pts[0][1];
    addPortSlot(it.srcA, it.edge.source, it.exitSide, srcRefY, srcKey, newY => {
      pts[0][1] = newY;
      if (pts.length >= 2) pts[1][1] = newY;
    });
    addPortSlot(it.dstA, it.edge.target, it.enterSide, dstRefY, dstKey, newY => {
      pts[pts.length - 1][1] = newY;
      if (pts.length >= 2) pts[pts.length - 2][1] = newY;
    });
  });

  for (const { rect: r, slotMap } of portGroups.values()) {
    const slots = [...slotMap.values()];
    if (slots.length <= 1) continue;
    slots.sort((a, b) => a.refY - b.refY);
    const pad = Math.min(14, r.h * 0.24);
    const usable = Math.max(8, r.h - pad * 2);
    const step = usable / (slots.length - 1);
    slots.forEach((sl, i) => {
      const py = r.y + pad + i * step;
      for (const fn of sl.setters) fn(py);
    });
  }

  // 4) Emit foreground candidate SVG paths, source anchor dots, and collision-free pill labels.
  // Styling is strictly driven by the single unified focus `hl` (Zero conflict between selection and highlightBest).
  let candSvgHtml = candDefs;
  // Keep foreground routes clickable but never paint over a candidate's text.
  if (model.compactNative) {
    const holes = Object.values(subPos).filter(p=>p.w>8 && p.h>8).map(p =>
      `M${p.x+3} ${p.y+3}h${p.w-6}v${p.h-6}h${6-p.w}Z`).join('');
    candSvgHtml += `<defs><clipPath id="candidate-interiors"><path clip-rule="evenodd" d="M-100000 -100000H100000V100000H-100000Z${holes}"/></clipPath></defs><g clip-path="url(#candidate-interiors)">`;
  }
  let pillsHtml = '';

  function edgeFocusState(it) {
    if (!hl) return { focused: false, upstream: false, dimmed: false };
    const focused = Boolean(hl.codeEdges && hl.codeEdges.has(it.edgeKey));
    const upstream = Boolean(hl.upstreamEdges && hl.upstreamEdges.has(it.edgeKey));
    return { focused, upstream, dimmed: !focused };
  }

  // Draw dimmed edges first, then normal/cross-branch, then focused lineage on top so active paths always win!
  routedItems.sort((a, b) => {
    const fa = edgeFocusState(a);
    const fb = edgeFocusState(b);
    const aPri = fa.focused ? (fa.upstream ? 4 : 3) : (fa.dimmed ? 0 : ((a.isPivot || a.isCrossBranch) ? 2 : 1));
    const bPri = fb.focused ? (fb.upstream ? 4 : 3) : (fb.dimmed ? 0 : ((b.isPivot || b.isCrossBranch) ? 2 : 1));
    return aPri - bPri;
  });

  for (const it of routedItems) {
    const { edge: e, pts, srcA, dstA } = it;

    const d = roundedOrthogonalPath(pts, it.intra ? 6 : 10);
    // Keep hit-target slightly trimmed off sub-card interior by starting at a 4px outward stub
    const hitPts = pts.map(p => [p[0], p[1]]);
    if (hitPts.length >= 2) {
      const dx0 = Math.sign(hitPts[1][0] - hitPts[0][0]);
      if (Math.abs(hitPts[1][0] - hitPts[0][0]) > 6) hitPts[0][0] += dx0 * 4;
      const last = hitPts.length - 1;
      const dx1 = Math.sign(hitPts[last - 1][0] - hitPts[last][0]);
      if (Math.abs(hitPts[last - 1][0] - hitPts[last][0]) > 6) hitPts[last][0] += dx1 * 4;
    }
    const dHit = roundedOrthogonalPath(hitPts, it.intra ? 6 : 10);

    const fs = edgeFocusState(it);
    const dimmed = fs.dimmed;

    const strong = it.isPivot || it.isCrossBranch;
    const sw = dimmed ? 1 : fs.focused ? 1.65 : strong ? 1.4 : 1.25;
    const dotR = dimmed ? 1.8 : fs.focused ? 2.6 : 2.2;
    const opacity = dimmed ? 0.14 : 1;
    const compare = e.type === 'snapshot_compare';
    const dashAttr = compare ? 'stroke-dasharray="4,4"' : it.isPivot ? 'stroke-dasharray="5,4"' : '';
    let strokeCol = 'var(--code-lineage)', arrId = 'arr-code';
    if (it.isPivot) {
      strokeCol = '#ef4444';
      arrId = 'arr-pivot';
    }

    const foldNote = (srcA.folded || dstA.folded) ? '（含已折叠端点，点击展开）' : '';
    if (e.type === 'absorbed') { strokeCol = 'var(--day-green, #34d399)'; arrId = 'arr-absorbed'; }
    const kindLbl = compare ? viewerText('源码对比 · 非继承关系','Snapshot comparison · not lineage') : e.type === 'absorbed' ? '吸收优化 (absorbed)' : it.isPivot ? '失败转向 (pivoted_from)' : '代码继承 (code_from)';
    const tipHead = esc(`${e.source} → ${e.target} · ${kindLbl}${foldNote}`);
    const comparisonNote = compare && (e.match==='identical' ? viewerText('源码内容相同','Identical source') :
      viewerText('与较早版本相比，非空行内容差异数（忽略顺序）','Nonempty line differences from earlier snapshot (order ignored)')+' '+e.changed_lines);
    const tipBody = esc(comparisonNote || e.reason || (it.isPivot ? `转向自 ${e.source}` : `代码继承自 ${e.source}`));

    candSvgHtml += `<g class="edge-group" opacity="${opacity}" style="color:${strokeCol}">
      <path class="edge-hit" d="${dHit}" fill="none" stroke="transparent" stroke-width="10" data-tip-head="${tipHead}" data-tip-body="${tipBody}"></path>
      <path class="edge-line" d="${d}" stroke="${strokeCol}" stroke-width="${sw}" ${dashAttr} fill="none" marker-end="url(#${arrId})"/>
      <circle cx="${pts[0][0].toFixed(1)}" cy="${pts[0][1].toFixed(1)}" r="${dotR}" fill="${strokeCol}" stroke="var(--day-canvas, #0b101b)" stroke-width="1" style="pointer-events:none"/>
    </g>`;

    const touchesPrimaryAttempt = Boolean(
      hl && hl.mode === 'attempt' && (e.source === hl.primaryCand || e.target === hl.primaryCand)
    );
    const showPillText = compare ? '' : it.pillText || (touchesPrimaryAttempt && !model.compactNative ? (e.type === 'absorbed' ? '吸收优化' : it.isPivot ? '转向 · pivoted_from' : '代码继承 · code_from') : '');
    if (showPillText && !it.intra && !dimmed) {
      const bw = estimatePillWidth(showPillText);
      const bh = 20;
      const spot = findCleanPillOnPoints(pts, bw, bh);
      if (spot && spot.clear) {
        placedPills.push({ x: spot.x, y: spot.y, w: bw, h: bh });
        const textCol = it.isPivot ? 'var(--day-red, #fecaca)' : 'var(--day-blue, #dbeafe)';
        pillsHtml += `<g opacity="${opacity}" style="pointer-events:none">
          <rect x="${(spot.x - bw / 2).toFixed(1)}" y="${(spot.y - bh / 2).toFixed(1)}" width="${bw}" height="${bh}" rx="10" fill="var(--day-paper, #0d1424)" stroke="${strokeCol}" stroke-opacity="0.78" stroke-width="1.15"/>
          <text class="edge-label" x="${spot.x.toFixed(1)}" y="${spot.y.toFixed(1)}" text-anchor="middle" fill="${textCol}">${esc(showPillText)}</text>
        </g>`;
      }
    }
  }

  if (model.compactNative) candSvgHtml += '</g>';
  candSvgHtml += pillsHtml;

  edgesSvg.innerHTML = stratSvgHtml + (candSvg === edgesSvg ? candSvgHtml : '');
  if (candSvg !== edgesSvg) candSvg.innerHTML = candSvgHtml;
  sizeDagCanvas([...new Set([edgesSvg, candSvg])], pos, subPos);
}

function candidateDecision(candidate, result) {
  return (!candidate.strategy_conflict || result.decision_scope === 'candidate') &&
    typeof result.decision?.hypothesis === 'string' && result.decision.hypothesis;
}

function candidateConflict(candidate, detail=false) {
  const ids = candidate?.strategy_conflict;
  if (!Array.isArray(ids) || ids.length < 2) return '';
  const title = viewerText('策略归属冲突','Strategy conflict');
  const note = detail ? viewerText('同一份源码登记在多个策略下，暂不归入任何策略。',
    'Identical source was registered under multiple strategies and remains unassigned.') : '';
  return `<div class="strategy-explanation" style="color:var(--day-amber,#fcd34d)">${title} · ${esc([...ids].sort((a,b)=>a.localeCompare(b,'en',{numeric:true})).join(' / '))}${note ? '<br>'+note : ''}</div>`;
}
