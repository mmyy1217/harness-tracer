// A run name is free text. Only the ledger or an explicit role can identify a control.
function controlRole(id, oh, row) {
  const code=oh?.candidates?.[id];
  if (oh?.baseline_view?.aliases?.[id]) return 'aa';
  if (row?.evaluation_kind==='freeze' || code?.role==='baseline' || id?.startsWith('freeze-')) return 'baseline';
  const trials=(code?.bench_results || []).filter(r=>r.experiment_role!=='diagnostic');
  const common=trials[0]?.experiment_role;
  const role=row?.experiment_role || code?.experiment_role || code?.role ||
    (common && trials.every(r=>r.experiment_role===common) && common);
  if (['aa','aa_control'].includes(role)) return 'aa';
  if (['torch-reference','torch_reference'].includes(role)) return 'torch-reference';
  if (role==='reference' || role==='control') return role;
  return null;
}

function measurementKey(row) {
  // The legacy matrix synthesizes an ID, while the drawer retains the line.
  const line=row.history_line;
  const id=row.evaluation_id || (line!=null ? `history-${row.run}-line-${line}` : row.observed_at);
  return JSON.stringify([row.run,id]);
}

// A median belongs to its exact set of trials, even if this C has other runs.
function measurementSelection(rows) {
  const keys=[...new Set((rows || []).filter(Boolean).map(measurementKey))];
  return keys.length>1 ? 'group:'+JSON.stringify(keys) : keys[0] || '';
}

function measurementGroup(key) {
  return key?.startsWith('group:') ? new Set(JSON.parse(key.slice(6))) : null;
}

// Resolve coverage before applying any UI filter. Old exports may only have a
// freeze row or the explicit complement of a measured subset.
function frozenCases(rows,generation) {
  if (!generation) return [];
  const group=rows.filter(r=>r.generation===generation && !r.exam_modified);
  const freeze=group.find(r=>r.evaluation_kind==='freeze' && (r.ok===true || r.frozen_cases?.length));
  if (freeze?.frozen_cases?.length) return freeze.frozen_cases;
  const names=r=>Object.keys({...r.case_settings,...r.case_status,...r.cases});
  if (freeze && names(freeze).length) return names(freeze);
  return [...new Set(group.filter(r=>r.ok===true && Array.isArray(r.missing_cases))
    .flatMap(r=>[...names(r),...r.missing_cases]))];
}

function comparisonConflict(row) {
  return row.exam_modified || row.comparison_conflicts?.length || row.ineligible_reasons?.some(reason=>
    ['candidate_modified_during_run','generation_changed','environment_mismatch','target_mismatch',
     'device_mismatch','timing_mode_mismatch','exam_modified','no_frozen_baseline'].includes(reason));
}

function isProbe(row) {
  return row.quick || row.evaluation_kind==='probe' || row.experiment_role==='diagnostic' ||
    row.missing_cases?.length>0 || row.ineligible_reasons?.some(r=>r==='probe'||r==='missing_cases');
}

function measurementClass(row, required=[]) {
  if (!row) return 'standalone';
  if (row.ok!==true || row.complete===false || (row.evaluation_terminal && row.evaluation_terminal!=='completed')
      || comparisonConflict(row) || evaluationFailed(row)) return 'unverified';
  if (isProbe(row) || required.some(k=>!row.cases?.[k])) return 'probe';
  return row.official_comparison===true && !row.ineligible_reasons?.length ? 'official':'diagnostic';
}

function measurementIdentity(row) {
  return [row?.generation,row?.timing_mode,row?.target,row?.device,row?.environment_id || row?.environment,
    row?.objective,row?.comparison_identity];
}

function validMeasuredCase(row,name) {
  const m=(row.case_results || row.cases)?.[name];
  return m?.accuracy===true && !m.failure && m.fallback?.ok!==false &&
    (!row.case_status?.[name] || row.case_status[name]==='measured');
}

function candidateVersionLabel(id, oh, run, kind, row) {
  if (!id) return run || viewerText('未关联候选', 'Unlinked candidate');
  const original = oh?.baseline_view?.originals?.[id];
  if (original) {
    const suffix = Object.keys(oh.baseline_view.originals).length > 1 ? ' · '+id.slice(7,13) : '';
    return viewerText('C0 · 原始实现','C0 · Original') + suffix;
  }
  if (oh?.baseline_view?.aliases?.[id]) return 'C0 · ' + controlLabel(kind || 'bench');
  const candidate = oh?.candidates?.[id];
  if (candidate?.registered_id) return viewerText('登记 ', 'Registered ') + candidate.registered_id;
  const role=controlRole(id,oh,row);
  if (role==='baseline') return viewerText('C0 · 冻结基线', 'C0 · Frozen baseline');
  const prefix=candidate?.version_number?'C'+candidate.version_number+' · ':'';
  if (role==='aa') return prefix+controlLabel(kind || 'bench');
  if (role==='torch-reference') return prefix+viewerText('PyTorch 标杆', 'PyTorch reference');
  if (role==='reference' || role==='control') return prefix+viewerText('对照','Reference')+' · '+(candidate?.origin_run||id);
  if (id.startsWith('disputed-')) return viewerText('身份冲突','Conflicting ID')+' · '+(candidate?.origin_run || id);
  if (!id.startsWith('bench-')) return id;
  const results = candidate?.bench_results || [];
  const originRun = candidate?.origin_run || (results.find(row => row.decision) || results[0])?.run || run;
  if (candidate?.version_number) {
    const label = /^variant-[0-9a-f]{16}$/.test(originRun) ? viewerText('变体', 'Variant') : originRun;
    return 'C' + candidate.version_number + (label ? ' · ' + label : '');
  }
  // Never manufacture a C number from array position. It can collide
  // with the stable number already assigned to a different source.
  return originRun || id;
}

// The requested subset can be complete without covering the frozen suite.
function accuracyCoverage(results) {
  const expected = new Set();
  const passed = new Set();
  let known = false;
  for (const row of results) {
    const settings = Object.keys(row.case_settings || {});
    const missing = Array.isArray(row.missing_cases) ? row.missing_cases : [];
    known ||= settings.length > 0 || Array.isArray(row.missing_cases);
    for (const name of [...settings,...missing,...Object.keys(row.case_results || {})]) expected.add(name);
    for (const [name, result] of Object.entries(row.case_results || {})) {
      if (result?.accuracy === true) passed.add(name);
    }
  }
  if (!known || !expected.size) return viewerText('已测项通过 · 总数未知','Checked cases passed · total unknown');
  const count = passed.size+'/'+expected.size;
  if (passed.size < expected.size) return viewerText('精度通过 ','Passed ')+count;
  if (!results.some(row => [...expected].every(name => row.case_results?.[name]?.accuracy === true)))
    return viewerText('分次通过 ','Across runs ')+count;
  return viewerText('精度通过','Accuracy passed');
}

function controlResults(oh, original) {
  const rows = oh.tilelang_measurements?.rows || [];
  return (original?.controls || []).flatMap(id => (oh.candidates[id]?.bench_results || []).map(result => {
    const key = result.evaluation_id || (result.history_line && `history-${result.run}-line-${result.history_line}`);
    const legacy = !result.evaluation_id && result.history_line && 'history-line-'+result.history_line;
    const row = key && rows.find(r => r.candidate_id === id && r.run === result.run &&
      (r.evaluation_id === key || (legacy && r.evaluation_id === legacy)));
    const kind = row?.evaluation_kind || result.evaluation_kind;
    return {...result, aaControl:kind === 'probe' ? 'probe' : kind === 'bench' ? 'bench' : 'unknown'};
  }));
}

function controlLabel(kind) {
  if (kind === 'probe') return viewerText('A/A 探测','A/A probe');
  if (kind === 'bench') return viewerText('A/A 对照','A/A control');
  return viewerText('A/A 类型未知','A/A unclassified');
}

function evaluationFailed(row) {
  return row.ok === false || !!row.error || Object.values(row.case_status || {}).includes('failed');
}

function controlSummary(results) {
  return ['bench','probe','unknown'].map(kind => {
    const rows = results.filter(r => r.aaControl === kind);
    if (!rows.length) return '';
    const failed = rows.some(r => evaluationFailed(r) || Object.values(r.case_results || {}).some(c => c?.accuracy === false));
    return controlLabel(kind)+' × '+rows.length+(failed ? viewerText('（有失败）',' (failure)') : '');
  }).filter(Boolean).join(' · ');
}

// An open export is evidence of partial results, not proof a worker is running.
function pendingCoverage(row) {
  const states = Object.values(row.case_status || {}).filter(s => s !== 'not_requested');
  const count = states.filter(s => s === 'measured').length;
  const label = viewerText('待终态','Awaiting final status');
  return states.length ? viewerText('已计时 ','Timed ')+count+'/'+states.length+' · '+label : label;
}

function recordedBenchStatus(candidate) {
  const results = candidate?.bench_results || [];
  const cases = results.flatMap(result => Object.values(result.case_results || {}));
  const measured = cases.some(item => item?.candidate_ms?.length || item?.samples_ms?.length);
  const failed = cases.some(item => item?.accuracy === false);
  if (!failed && results.length === 1 && results[0].terminal === false)
    return pendingCoverage(results[0]);
  if (results.some(r => r.evaluation_terminal === 'unknown'))
    return measured ? viewerText('已测 · 另有评测未见终态', 'Measured · unresolved evaluation') :
      viewerText('尚无评测终态', 'No final result yet');
  if (!failed && results.some(evaluationFailed))
    return measured ? viewerText('已测 · 有评测失败', 'Measured · evaluation failures') :
      viewerText('评测失败', 'Evaluation failed');
  if (measured && !failed && cases.length && cases.every(c => c?.accuracy === true))
    return accuracyCoverage(results) + (results.length===1 && results[0].complete===true &&
      cases.some(c=>c.constraints_met===false) ? viewerText(' · 约束未达标',' · Target missed') : '');
  return measured ? (failed ? viewerText('已测 · 有精度失败', 'Measured · accuracy failures') : viewerText('已测', 'Measured')) :
    failed ? viewerText('精度失败', 'Accuracy failed') : '';
}

function reportFieldTable(rows) {
  return '<div class="report-table-scroll"><table class="report-fields"><tbody>' +
    rows.filter(([, value]) => value != null && value !== '').map(([label, value]) =>
      '<tr><th scope="row">'+esc(label)+'</th><td>'+value+'</td></tr>').join('') + '</tbody></table></div>';
}

function measurementFields(object) {
  return reportFieldTable(Object.entries(object).map(([key, value]) => [key,
    value == null || (Array.isArray(value) && !value.length) ? null :
    esc(typeof value === 'object' ? JSON.stringify(value) : value)]));
}

function renderMatrix() {
  const el = document.getElementById('matrix-view');
  if (!el) return;
  const oh = ohData();
  const groups = (oh && Array.isArray(oh.comparison_groups)) ? oh.comparison_groups : [];
  const data = oh?.tilelang_measurements;
  const native = data?.rows?.length || data?.rooflines?.length
    ? performanceView.render(data, oh) : '';
  function display(html) {
    const old = el.querySelector?.('.hw-table');
    const left=old?.scrollLeft, top=old?.scrollTop;
    el.innerHTML = html;
    // Diagnostics may precede the first modeled result.
    if (oh?.hardware_profiles && !el.querySelector('.hw-section') &&
        (LIVE_API || !native || location.hash==='#performance/hardware')) {
      el.innerHTML = `<div class="rf-root rf-results">${hardwareView.section(oh, html)}</div>`;
    }
    if (old) {
      const grid = el.querySelector('.hw-table');
      if (grid) { grid.scrollLeft = left; grid.scrollTop = top; }
    }
  }
  if (native && !performanceView.showGroups()) {
    display(native);
    return;
  }
  if (!groups.length) {
    display(native || `<div class="empty-state">${LIVE_API ? viewerText('正在等待首条评测记录…','Waiting for the first evaluation…') : viewerText('暂无带比较契约的候选评测数据。', 'No comparable candidate evaluations.')}</div>`);
    return;
  }

  const isoBanner = groups.length > 1
    ? `<div class="mx-banner">共 <b>${groups.length} 组</b>独立 <code>comparison_identity</code>，已严格分表隔离，禁止跨组互比数值或排名。</div>`
    : '';

  const cardsHtml = groups.map(g => {
    const cases = g.cases || [];
    const cands = g.candidates || [];
    const attInputs = g.attested_inputs || {};
    const inpEntries = Object.entries(attInputs);
    const inpParts = inpEntries.map(([k, v]) =>
      `<span><b>${esc(k)}:</b> <code>${esc(v.path)}</code> <span style="opacity:.75">(${esc(v.sha256 || '')})</span></span>`
    ).join('');
    const metricTitle = formatGroupMetricName(g);
    const headBadges = [
      `<span class="oh-chip primary">${esc(g.group_id)}</span>`,
      `<span style="font-weight:700;color:var(--text-bright);font-size:13px">${esc(metricTitle)}</span>`,
      `<span class="oh-chip">${esc(g.backend || 'unknown')} · ${esc(g.metric || '-')} · ${esc(g.statistic || '-')}</span>`,
      g.comparable_contract ? '' : '<span class="oh-chip warn">legacy / unscoped</span>',
    ].filter(Boolean).join(' ');

    const compIdShort = String(g.comparison_identity || '').slice(0, 12);
    const contractSummary = [
      'evaluation-plan@1',
      compIdShort ? `comparison: ${compIdShort}` : null,
      g.performance_kind ? `perf_kind: ${g.performance_kind}` : null,
      inpEntries.length ? `${inpEntries.length} attested inputs` : '无独立输入快照',
    ].filter(Boolean).join(' · ');

    const thCases = cases.map(cs => {
      const lim = cs.max_latency_ms != null ? `≤ ${esc(fmtVal(cs.max_latency_ms))} ms` : '';
      const ms = cs.min_samples != null ? `n≥${esc(cs.min_samples)}` : '';
      const subBits = [lim, ms].filter(Boolean).join(' · ');
      const outsTip = (cs.outputs || []).length ? `required outputs: ${cs.outputs.join(', ')}` : '';
      return `<th title="${esc(outsTip)}">
        <div>${esc(cs.id)}</div>
        ${subBits ? `<div style="font-weight:400;font-size:10px;color:var(--muted)">${subBits}</div>` : ''}
      </th>`;
    }).join('');

    const rowsHtml = cands.map(c => {
      const isVerifiedFastest = Boolean(g.fastest_verified_candidate_id && c.candidate_id === g.fastest_verified_candidate_id);
      const isRawOnlyFastest = Boolean(!isVerifiedFastest && g.fastest_candidate_id && c.candidate_id === g.fastest_candidate_id);
      const isProm = Boolean(c.promoted);
      const recs = c.device_receipts || [];
      const recBadge = renderHarnessDeviceReceiptBadge(recs, g.backend)
        || '<span class="pill" style="color:var(--muted)">no receipt</span>';
      const aggTxt = c.aggregate_metric != null
        ? `<div class="mx-cell-stat">${esc(formatGroupMetricValue(g, c.aggregate_metric))}</div>`
        : '<div style="font-size:11px;color:var(--muted)">不完整</div>';

      const caseTds = cases.map(cs => {
        const cell = (c.cases || {})[cs.id];
        if (!cell) return '<td style="color:var(--muted);font-size:11px">未测</td>';
        const outEntries = Object.entries(cell.outputs || {});
        const missOuts = cell.missing_outputs || [];
        const outPills = [
          ...outEntries.map(([ok, ov]) => {
            if (ov === true) return `<span class="mx-out ok">✓ ${esc(ok)}</span>`;
            if (ov === false) return `<span class="mx-out fail">✗ ${esc(ok)}</span>`;
            const lbl = ov == null ? '未判定' : String(ov);
            return `<span class="mx-out miss">? ${esc(ok)}: ${esc(lbl)}</span>`;
          }),
          ...missOuts.map(mo => `<span class="mx-out miss">缺 ${esc(mo)}</span>`),
        ].join('');
        let perfHtml = '';
        if (cell.stat_value != null) {
          const threshHit = cell.max_latency_ms != null;
          const threshFail = cell.threshold_passed === false;
          const samplesFail = cell.samples_sufficient === false;
          const okPerf = cell.perf_passed !== false;
          const statColor = (threshHit || samplesFail) ? (okPerf ? 'var(--day-green, #6ee7b7)' : 'var(--day-red, #fca5a5)') : 'var(--text-bright)';
          let threshTag = '';
          if (threshHit) {
            if (threshFail) {
              threshTag = `<span style="font-size:10px;margin-left:3px;color:var(--day-red, #f87171)" title="超过上限 ${esc(fmtVal(cell.max_latency_ms))} ms">✗</span>`;
            } else if (samplesFail) {
              threshTag = `<span style="font-size:10px;margin-left:3px;color:var(--day-amber, #fbbf24)" title="样本不足">✗</span>`;
            } else {
              threshTag = `<span style="font-size:10px;margin-left:3px;color:var(--day-green, #34d399)">✓</span>`;
            }
          } else if (samplesFail) {
            threshTag = `<span style="font-size:10px;margin-left:3px;color:var(--day-amber, #fbbf24)" title="样本不足">✗</span>`;
          }
          let deltaHtml = '';
          if (cell.delta_vs_parent_pct != null && c.parent_candidate) {
            const sign = cell.delta_vs_parent_pct > 0 ? '+' : '';
            const cls = cell.delta_vs_parent_pct === 0 ? '' : (cell.regressed_vs_parent ? 'bad' : 'good');
            deltaHtml = ` <span class="mx-delta ${cls}" title="vs ${esc(c.parent_candidate)}">${sign}${esc(cell.delta_vs_parent_pct)}%</span>`;
          }
          const jitter = (cell.min_ms != null && cell.max_ms != null)
            ? `<div class="mx-cell-jitter">${esc(fmtVal(cell.min_ms))}–${esc(fmtVal(cell.max_ms))} · n=${esc(cell.samples)}${samplesFail ? ' (样本不足)' : ''}</div>`
            : '';
          perfHtml = `<div class="mx-cell-stat" style="color:${statColor}">${esc(fmtVal(cell.stat_value))} ms${threshTag}${deltaHtml}</div>${jitter}`;
        } else if (g.performance_kind !== 'none') {
          perfHtml = '<div style="font-size:11px;color:var(--muted)">无性能样本</div>';
        }
        const failCellBg = (cell.accuracy_passed === false || cell.perf_passed === false)
          ? 'background:rgba(239,68,68,0.08)'
          : (cell.regressed_vs_parent ? 'background:rgba(245,158,11,0.07)' : '');
        return `<td style="${failCellBg}">${outPills ? `<div class="mx-outs">${outPills}</div>` : ''}${perfHtml}</td>`;
      }).join('');

      const promBadge = isProm
        ? '<span class="pill" title="tree.best (promote-candidate)" style="background:rgba(139,92,246,.22);color:var(--day-purple, #c4b5fd);border-color:rgba(139,92,246,.5);font-size:10px;padding:0 5px">⬆ promoted</span>'
        : '';
      const fastBadge = isVerifiedFastest && !isProm
        ? '<span class="pill" style="font-size:10px;padding:0 5px;color:var(--day-green, #34d399);border-color:rgba(16,185,129,.4)">达标最优</span>'
        : (isRawOnlyFastest
          ? '<span class="pill" style="font-size:10px;padding:0 5px;color:var(--day-amber, #fbbf24);border-color:rgba(245,158,11,.45)">原始指标最优</span>'
          : '');
      const metaBits = [
        c.search_node_id ? esc(c.search_node_id) : null,
        c.run_id ? `<code>${esc(c.run_id)}</code>` : null,
        c.latest_run_id && c.latest_run_id !== c.run_id ? `(latest <code>${esc(c.latest_run_id)}</code>)` : null,
        c.parent_candidate ? `← ${esc(c.parent_candidate)}` : null,
      ].filter(Boolean).join(' · ');

      return `<tr class="mx-row">
        <td>
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
            <button type="button" class="oh-chip-btn" data-jump-attempt="${esc(c.candidate_id)}">${esc(c.candidate_id)}</button>
            ${promBadge}${fastBadge}
          </div>
          <div style="font-size:10.5px;color:var(--muted);margin-top:3px">${metaBits}</div>
          ${isProm && c.promotion_reason ? `<div style="font-size:11px;color:var(--day-purple, #c4b5fd);margin-top:3px">${esc(c.promotion_reason)}</div>` : ''}
        </td>
        <td>
          <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:4px">
            <span class="status-badge ${statusClass(c.accuracy_status)}">acc:${esc(c.accuracy_status)}</span>
            <span class="status-badge ${statusClass(c.performance_status)}">perf:${esc(c.performance_status)}</span>
          </div>
          <div>${recBadge}</div>
        </td>
        <td>${aggTxt}</td>
        ${caseTds}
      </tr>`;
    }).join('');

    return `<div class="mx-group" id="mx-group-${esc(g.group_id)}">
      <div class="mx-group-head">
        <div class="oh-bar-group">${headBadges}</div>
        <div style="font-size:11px;color:var(--muted)">${cands.length} candidates · ${cases.length} cases${g.comparable_contract ? '' : ' · 仅原始数据（不参与排名）'}</div>
      </div>
      <details class="mx-contract-details">
        <summary class="mx-contract-summary">${esc(contractSummary)}</summary>
        <div class="mx-attested">
          <span><b>comparison_identity:</b> <code>${esc(g.comparison_identity || '-')}</code></span>
          ${inpParts || '<span>未登记独立环境/协议输入快照</span>'}
          <span style="color:var(--day-secondary, #94a3b8)">注：comparison_identity 不含物理设备编号；设备回执见各候选列。</span>
        </div>
      </details>
      <div class="mx-scroll">
        <table class="mx-table">
          <thead>
            <tr>
              <th>candidate</th>
              <th>validation · receipt</th>
              <th>aggregate (${esc(g.statistic || '-')})</th>
              ${thCases}
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>`;
  }).join('');

  display(native + isoBanner + cardsHtml);
}

function caseRooflinePlot(point, status, evidence, color) {
  const log = x => Number.isFinite(x) && x > 0 ? Math.log10(x) : null;
  const intensity = log(point.arithmetic_intensity), achieved = log(point.achieved_gflops);
  if (intensity == null || achieved == null) return '';
  const calibration = point.measured_ceilings || {};
  const models = [
    {peak:log(point.peak_gflops), bw:log(point.memory_bandwidth_gbps), color:'#52728e', name:'目录上限'},
    {peak:log(calibration.peak_gflops), bw:log(calibration.memory_bandwidth_gbps), color:'#278465', name:'实测上限'},
  ].filter(m => m.peak != null || m.bw != null);
  const knees = models.filter(m => m.peak != null && m.bw != null).map(m => m.peak - m.bw);
  const lo = Math.min(intensity, ...knees) - .4, hi = Math.max(intensity, ...knees) + .4;
  const xy = (m,x) => [x, Math.min(m.peak ?? Infinity, m.bw == null ? Infinity : m.bw + x)];
  const curves = models.map(m => [lo, ...knees.slice().sort((a,b)=>a-b), hi].map(x=>xy(m,x)));
  const ys = [achieved, ...curves.flat().map(p=>p[1])];
  const bottom = Math.min(...ys) - .2, top = Math.max(...ys) + .2;
  const x = value => 64 + 240 * (value - lo) / (hi - lo);
  const y = value => 105 - 73 * (value - bottom) / (top - bottom);
  const coord = values => x(values[0])+','+y(values[1]);
  const curvesHtml = curves.map((c,i) => '<polyline points="'+c.map(coord).join(' ')+'" fill="none" stroke="'+
    models[i].color+'" stroke-width="2"><title>'+models[i].name+'</title></polyline>').join('');
  return '<svg viewBox="0 0 330 144" width="330" role="img" aria-label="用例 Roofline 对数坐标图">' +
    '<g fill="currentColor" font-size="10"><text x="7" y="16">GFLOP/s</text>'+
    '<text x="160" y="139">FLOP/byte</text><text x="5" y="38">10^'+top.toFixed(1)+'</text>'+
    '<text x="5" y="105">10^'+bottom.toFixed(1)+'</text><text x="60" y="119">10^'+lo.toFixed(1)+'</text>'+
    '<text x="274" y="119">10^'+hi.toFixed(1)+'</text></g>'+
    '<path d="M64 27 V105 H304" fill="none" stroke="currentColor"/>'+curvesHtml+
    (evidence === '输入依据齐全' ? '' : '<ellipse cx="'+x(intensity)+'" cy="'+y(achieved)+'" rx="7" ry="7" fill="none" stroke="'+color+'" stroke-dasharray="2 2"/>') +
    '<circle cx="'+x(intensity)+'" cy="'+y(achieved)+'" r="4" fill="'+color+'"><title>'+esc(status+' · '+evidence)+'</title></circle></svg>';
}

function renderRooflineEvidence(response, row) {
  if (!response) return '';
  const point = response.result;
  if (!point && response.error === "unknown target: 'cpu'") return '<div>Roofline 不适用 · CPU 未配置硬件模型</div>';
  if (!point) return '<div>Roofline 分析失败 · ' + esc(response.error || '原因未知') + '</div>';
  function v(x) { return Number.isFinite(x) ? esc(fmtVal(x)) : '未知'; }
  const ceilings = point.measured_ceilings;
  const missing = point.missing_evidence;
  const status = !row ? '独立分析' : row.complete === false ? '结束状态未知' : row.official_comparison === true ?
    '正式评测' : row.official_comparison === false ? '非正式评测' : '评测资格未知';
  const color = {'正式评测':'#137354','非正式评测':'#b25817','结束状态未知':'#aa385e','评测资格未知':'#687383','独立分析':'#5b55a4'}[status];
  const evidence = !Array.isArray(missing) ? '输入依据未知' : missing.length ? '缺少输入依据 ' + missing.join('、') : '输入依据齐全';
  const metadata = {输入: point.inputs, 输入依据: point.input_evidence, 计算峰值来源: point.peak_source,
    带宽来源: point.bandwidth_source, 校准记录: ceilings};
  return '<details><summary>Roofline · ' + v(point.achieved_gflops) + ' GFLOP/s · ' + status + ' · ' + esc(evidence) + '</summary>' +
    caseRooflinePlot(point, status, evidence, color) + '<div>' + esc([point.device,point.dtype,point.engine].filter(Boolean).join(' · ')) +
    ' · 算术强度 ' + v(point.arithmetic_intensity) + ' FLOP/byte</div>' +
    '<div>目录上限 · ' + v(point.peak_gflops) + ' GFLOP/s · ' + v(point.memory_bandwidth_gbps) + ' GB/s</div>' +
    '<div>实测上限 · ' + (ceilings ? v(ceilings.peak_gflops) + ' GFLOP/s · ' +
      v(ceilings.memory_bandwidth_gbps) + ' GB/s' : '未提供校准记录') + '</div>' +
    measurementFields(metadata) + '</details>';
}

function measurementStatusLabels() {
  return viewerText({measured:'已测', not_requested:'未请求', not_measured:'未计时', failed:'失败',
    interrupted:'中断', unknown:'未知', no_measurement_record:'未见测量记录'},
  {measured:'Measured', not_requested:'Not requested', not_measured:'Untimed', failed:'Failed',
    interrupted:'Interrupted', unknown:'Unknown', no_measurement_record:'No measurement record'});
}

function sampleMedian(samples) {
  if (!Array.isArray(samples) || !samples.length || !samples.every(t=>Number.isFinite(t) && t>0)) return null;
  const sorted = [...samples].sort((a,b)=>a-b), mid=sorted.length>>1;
  return sorted[mid]/2 + sorted[(sorted.length-1)>>1]/2;
}

function trialRole(row) {
  const roles=viewerText({confirmation:'确认',screening:'筛选',diagnostic:'诊断',optimization:'优化'},
    {confirmation:'Confirmation',screening:'Screening',diagnostic:'Diagnostic',optimization:'Optimization'});
  return Object.hasOwn(roles,row.experiment_role) ? roles[row.experiment_role] : '';
}

function timingLabel(row) {
  return row.timing_mode==='profiler_task' ? 'Kernel' : row.timing_mode==='event' ? 'Event' : '';
}

function renderTilelangMeasurements(data, oh) {
  if (!data?.rows?.length && !data?.rooflines?.length) return '';
  const status = measurementStatusLabels();
  const groups = new Map();
  for (const row of data.rows || []) {
    if (row.experiment_role === 'diagnostic' && !row.candidate_id) continue;
    const group = row.generation || viewerText('基线代次未知', 'Unknown baseline generation');
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(row);
  }
  const panels = Array.from(groups, ([generation, rows]) => {
    const required = frozenCases(data.allRows || data.rows,rows[0].generation);
    const caseNames = new Set(required);
    for (const row of rows) {
      for (const mapping of [row.case_settings, row.cases, row.case_status]) {
        for (const name of Object.keys(mapping || {})) caseNames.add(name);
      }
    }
    const cases = [...caseNames].filter(name => !data.visibleCases || data.visibleCases.has(name)).sort((a,b)=>a.localeCompare(b,"en",{numeric:true}));
    const heads = Array.from(cases, name => '<th scope="col" class="mx-number">' + esc(name) + '</th>').join('');
    const time = row => Date.parse(row.recorded_at) || 0;
    const sortedRows = rows.slice().sort((a, b) =>
      Number(b.evaluation_kind === 'freeze') - Number(a.evaluation_kind === 'freeze') || time(a) - time(b));
    const rank = data.highlight;
    const objective = rows.find(r=>r.objective)?.objective;
    const rankLabel = objective==='kernel' ? ' · Kernel' : objective==='event' ? ' · Event' : '';
    const scores = !data.visibleCases && rank?.aggregation === 'geomean_of_case_medians' && generation === rank.generation
      ? rank.standings : [];
    const summary = scores.map((entry,index) => {
      const label = candidateVersionLabel(entry.candidate_id,oh);
      const cells = cases.map(name => {
        const point = entry.case_medians[name];
        if (!point?.median_sources) return '<td>—</td>';
        const sources = point.median_sources.map(r=>r.run+' · '+r.evaluation_id).join(' / ');
        return `<td class="mx-number" title="${esc(sources)}">${point.median_ratio.toPrecision(6)}×</td>`;
      }).join('');
      const counts = new Map();
      for (const r of entry.rounds || []) counts.set(r.run, (counts.get(r.run) || 0) + 1);
      const runs = Array.from(counts, ([run,n]) => esc(run)+' × '+n).join(' · ');
      return `<tr class="mx-summary"><th scope="row" class="mx-version"><button class="mx-version-link" data-jump-attempt="${esc(entry.candidate_id)}">${index===0?'★ ':''}${esc(label)}</button></th>
        <td>${entry.sample_count} ${viewerText('轮全量','full runs')}${runs ? '<div class="mx-native-secondary">'+runs+'</div>' : ''}</td><td class="mx-number"><strong>${entry.score_ratio.toPrecision(6)}×</strong></td>${cells}</tr>`;
    }).join('');
    const lines = sortedRows.map(row => {
      const values = Array.from(cases, name => {
        const m = row.cases?.[name] || {};
        const state = status[row.case_status?.[name]] || (row.missing_cases?.includes(name) ? status.not_requested : status.unknown);
        const samples = m.candidate_ms || m.samples_ms;
        const median = sampleMedian(samples) ?? (Number.isFinite(m.median_ms) ? m.median_ms : null);
        const control = row.evaluation_kind==='freeze' ? 'baseline' : 'candidate';
        const event = row.timing_mode==='profiler_task' ? sampleMedian(m.event_samples_ms?.[control]) : null;
        const auxiliary = event==null ? '' : '<div class="mx-native-secondary" title="'+
          viewerText('独立采样，不计入排名','Separate samples, excluded from ranking')+'">Event '+esc(fmtVal(event))+' ms</div>';
        const accuracy = m.accuracy === true ? viewerText('精度通过', 'Accuracy passed') :
          m.accuracy === false ? viewerText('精度失败', 'Accuracy failed') : '';
        const tone = m.accuracy === false || row.case_status?.[name] === 'failed' ? 'bad' :
          m.ratio > 1.02 ? 'slow' : m.ratio > 0 && m.ratio < .98 ? 'gain' : '';
        const ratio = Number.isFinite(m.ratio) ? esc(fmtVal(m.ratio)) + '×' : '';
        const {roofline, ...metrics} = m;
        const failure = m.failure?.reason || (m.fallback?.ok===false && m.fallback.reason);
        const main = median == null ? state : (event==null?'':'Kernel ') + esc(fmtVal(median)) + ' ms';
        if (!Object.keys(m).length && state === status.not_requested)
          return '<td class="mx-number mx-skip" title="'+esc(state)+'">·</td>';
        return '<td class="mx-number '+tone+'"><div class="mx-native-value" title="' + esc(state) + '">' + main + '</div>' + auxiliary +
          '<div class="mx-native-secondary">' + ratio + (accuracy ? ' <span class="accuracy" title="'+esc(accuracy)+'">'+(m.accuracy ? '✓' : '✕')+'</span>' : '') + '</div>' +
          (failure ? '<details class="mx-native-secondary mx-failure"><summary>'+viewerText('失败原因','Reason')+'</summary>' + esc(failure) + '</details>' : '') +
          (Object.keys(metrics).length || roofline ? `<details class="mx-native-detail"><summary title="${viewerText('用例指标', 'Case metrics')}" aria-label="${viewerText('用例指标', 'Case metrics')}">⋯</summary>` +
            measurementFields(metrics) + renderRooflineEvidence(roofline, row) + '</details>' : '') + '</td>';
      }).join('');
      const eligibility = row.complete !== false && row.evaluation_kind==='freeze' && row.ok === true ? viewerText('冻结基线','Frozen baseline') :
        row.complete === false ? viewerText('结束状态未知', 'Completion unknown') :
        evaluationFailed(row) ? viewerText('评测失败','Failed evaluation') :
        comparisonConflict(row) ? viewerText('不可比','Incompatible') :
        isProbe(row) ? viewerText('部分评测 / 探测','Partial / probe') :
        row.official_comparison === true ? viewerText('正式评测', 'Official evaluation') :
        row.official_comparison === false ? viewerText('诊断评测', 'Diagnostic evaluation') :
        row.evaluation_kind === 'freeze' ? viewerText('冻结基线', 'Frozen baseline') : viewerText('资格未知', 'Eligibility unknown');
      const detail = {[viewerText('评测', 'Evaluation')]:row.evaluation_id, [viewerText('运行', 'Run')]:row.run,
        [viewerText('轮次用途', 'Trial role')]:row.experiment_role,
        [viewerText('设备', 'Device')]:row.device, [viewerText('目标', 'Target')]:row.target,
        [viewerText('环境', 'Environment')]:row.environment || row.environment_id,
        [viewerText('口径冲突', 'Conflicts')]:row.comparison_conflicts,
        [viewerText('计时方式', 'Timing mode')]:row.timing_mode, [viewerText('对照基线', 'Baseline')]:row.baseline_evaluation_id,
        [viewerText('评测错误', 'Error')]:row.error, [viewerText('不可晋升原因', 'Ineligibility reasons')]:row.ineligible_reasons};
      const label = candidateVersionLabel(row.candidate_id, oh, row.run, row.evaluation_kind || "unknown", row);
      const nodeId = oh?.candidates?.[row.candidate_id]?.search_node_id;
      const node = oh?.strategy_nodes?.find(node => node.id === nodeId)
        || oh?.strategy_nodes?.find(node => node.candidate_ids?.includes(row.candidate_id));
      const strategy = node ? strategyHeading(node,oh) : '';
      const version = row.candidate_id && oh?.candidates?.[row.candidate_id]
        ? `<button type="button" class="mx-version-link" data-jump-attempt="${esc(row.candidate_id)}" data-measurement-key="${esc(measurementKey(row))}" title="${esc(row.candidate_id)} · ${viewerText('在演进图定位', 'Locate in DAG')}">${esc(label)}</button>`
        : esc(label);
      const ratios = required.map(name => row.cases?.[name]?.ratio);
      const combined = !data.visibleCases && required.length && measurementClass(row,required)!=='unverified'
        && !row.missing_cases?.length && required.every(name=>validMeasuredCase(row,name))
        && ratios.every(value => Number.isFinite(value) && value > 0)
        ? esc(fmtVal(Math.exp(ratios.reduce((sum, value) => sum + Math.log(value), 0) / ratios.length))) + '×' : '—';
      return '<tr class="mx-row' + (row.candidate_id && row.candidate_id === data.focusId ? ' pa-current' : '') +
        '"><th scope="row" class="mx-version">' + version +
        (strategy && strategy !== label ? '<div class="mx-native-secondary">' + esc(strategy) + '</div>' : '') +
        (row.current_best ? '<b class="flag-win">'+viewerText('当前最优','Current best')+'</b>' :
          row.promoted ? '<b class="flag-win">'+viewerText('曾晋升','Promoted')+'</b>' : '') +
        (row.promotion_pending && (row.would_promote || row.would_promote_groups?.length)
          ? '<b class="flag-wait">'+viewerText('待晋升','Pending promotion')+'</b>' : '') +
        (row.current_groups || []).map(g=>'<b class="flag-win">'+viewerText('分组最优','Group best')+' · '+esc(g)+'</b>').join('') +
        (row.promoted_groups || []).filter(g=>!row.current_groups?.includes(g)).map(g=>'<b class="flag-win">'+viewerText('分组曾晋升','Group promoted')+' · '+esc(g)+'</b>').join('') +
        (typeof DAG !== "undefined" && DAG.selected_attempt_id === row.candidate_id && row.candidate_id ? '<b class="flag-win">'+viewerText('最终选择','Selected')+'</b>' : '') +
        '</th><td><details class="mx-native-detail"><summary title="'+esc(eligibility)+'">'+esc(row.run || '—')+'</summary>' +
        measurementFields(detail) + '</details><div class="mx-native-secondary">' +
          (trialRole(row)?'<span class="mx-trial-role">'+esc(trialRole(row))+'</span> · ':'')+eligibility +
          (row.timing_mode === 'event' ? viewerText(' · Event 区间',' · Event interval') :
            row.timing_mode === 'profiler_task' ? viewerText(' · 任务总耗时',' · Task sum') : '') +
          (row.objective==='kernel' && row.timing_mode==='event' ? viewerText(' · 仅筛选',' · Screening only') : '') +
          (row.quick ? ' · Quick' : '') + (row.profiles?.length ? ' · Profile' : '') + '</div>' +
        '</td><td class="mx-number mx-native-value">' + combined + '</td>' + values + '</tr>';
    }).join('');
    const ranking = summary ? `<div class="mx-group"><div class="mx-group-head"><strong>${viewerText('诊断排名','Diagnostic ranking')}${rankLabel}</strong>
      <span class="mx-native-secondary">${viewerText('各用例取配对耗时比中位数，再取等权几何平均 · 越低越好','Geometric mean of per-shape median paired latency ratios · Lower is better')}</span></div>
      <div class="mx-scroll"><table class="mx-table mx-native"><thead><tr><th>${viewerText('候选版本','Candidate')}</th><th>${viewerText('有效评测','Evaluations')}</th>
      <th class="mx-number">${viewerText('综合耗时比','Geomean ratio')}</th>${heads}</tr></thead><tbody>${summary}</tbody></table></div></div>` : '';
    return ranking + '<div class="mx-group"><div class="mx-group-head" title="' + esc(generation) +
      `"><strong>${viewerText('候选性能对照', 'Candidate performance')}</strong><span class="mx-native-secondary">${viewerText('延迟中位数 · × 候选 / 基线 · ✓ 精度通过 · ✕ 精度失败 · 底色表示耗时变化超过 2%', 'Median latency · × is candidate / paired baseline')}</span></div>` +
      `<div class="mx-scroll"><table class="mx-table mx-native"><thead><tr><th scope="col">${viewerText('候选版本', 'Candidate version')}</th>` +
      `<th scope="col">${viewerText('评测运行', 'Evaluation run')}</th><th scope="col" class="mx-number">${viewerText('几何均比', 'Geomean latency ratio')}</th>`+heads+
      '</tr></thead><tbody>'+lines+'</tbody></table></div></div>';
  });
  for (const call of data.rooflines || []) {
    const args = call.arguments || {};
    panels.push('<div class="mx-group"><div class="mx-group-head">' +
      esc([call.run, candidateVersionLabel(args.candidate_id, oh), args.case || '用例未知'].join(' · ')) +
      '</div>' + renderRooflineEvidence(call.response) + '</div>');
  }
  for (const warning of data.warnings || []) panels.push('<div>'+esc(warning)+'</div>');
  return panels.join('');
}
