function renderMatrix() {
  const el = document.getElementById('matrix-view');
  if (!el) return;
  const oh = ohData();
  const groups = (oh && Array.isArray(oh.comparison_groups)) ? oh.comparison_groups : [];
  const native = renderTilelangMeasurements(oh?.tilelang_measurements);
  if (!groups.length) {
    el.innerHTML = native || '<div class="empty-state">暂无带比较契约的候选评测数据。</div>';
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

  el.innerHTML = native + isoBanner + cardsHtml;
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
    '<pre>' + esc(JSON.stringify(metadata, null, 2)) + '</pre></details>';
}

function renderTilelangMeasurements(data) {
  if (!data?.rows?.length && !data?.rooflines?.length) return '';
  const status = {measured:'已测', not_requested:'未请求', not_measured:'未计时', failed:'失败',
    interrupted:'中断', unknown:'未知', no_measurement_record:'未见测量记录'};
  const groups = new Map();
  for (const row of data.rows || []) {
    const group = row.generation || '基线代次未知';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(row);
  }
  const panels = Array.from(groups, ([generation, rows]) => {
    const cases = new Set();
    for (const row of rows) {
      for (const mapping of [row.case_settings, row.cases, row.case_status]) {
        for (const name of Object.keys(mapping || {})) cases.add(name);
      }
    }
    const heads = Array.from(cases, name => '<th scope="col">' + esc(name) + '</th>').join('');
    const lines = rows.map(row => {
      const values = Array.from(cases, name => {
        const m = row.cases?.[name] || {};
        const state = status[row.case_status?.[name]] || '未知';
        const samples = m.candidate_ms || m.samples_ms;
        let measurement = '';
        if (Array.isArray(samples) && samples.length && samples.every(Number.isFinite)) {
          const sorted = samples.slice().sort((a,b) => a-b);
          const half = Math.floor(sorted.length / 2);
          const median = sorted.length % 2 ? sorted[half] : sorted[half-1]/2 + sorted[half]/2;
          measurement = '<div>' + esc(fmtVal(median)) + ' ms</div>';
        }
        const {roofline, ...metrics} = m;
        return '<td><strong>' + state + '</strong>' + measurement +
          (m.failure ? '<div>' + esc(m.failure.reason) + '</div>' : '') + renderRooflineEvidence(roofline, row) +
          (Object.keys(metrics).length ? '<details><summary>用例指标</summary><pre>' +
            esc(JSON.stringify(metrics,null,2)) + '</pre></details>' : '') + '</td>';
      }).join('');
      const eligibility = row.complete === false ? '结束状态未知' : row.official_comparison === true ? '正式评测' :
        row.official_comparison === false ? '非正式评测' : '';
      const detail = {评测:row.evaluation_id, 运行:row.run, 设备:row.device, 环境:row.environment,
        计时方式:row.timing_mode, 对照基线:row.baseline_evaluation_id, 评测错误:row.error, 不可晋升原因:row.ineligible_reasons};
      return '<tr><th scope="row">' + esc(row.candidate_id || '未关联候选') +
        (eligibility ? '<div>'+eligibility+'</div>' : '') +
        (row.run ? '<details><summary>'+esc(row.run)+'</summary><pre>'+esc(JSON.stringify(detail,null,2))+
          '</pre></details>' : '') + '</th>' + values + '</tr>';
    }).join('');
    return '<div class="mx-group"><div class="mx-group-head">逐用例实测 · ' + esc(generation) +
      '</div><div class="mx-scroll"><table class="mx-table"><thead><tr><th>候选 / 运行</th>'+heads+
      '</tr></thead><tbody>'+lines+'</tbody></table></div></div>';
  });
  for (const call of data.rooflines || []) {
    const args = call.arguments || {};
    panels.push('<div class="mx-group"><div class="mx-group-head">' +
      esc([call.run, args.candidate_id || '未关联候选', args.case || '用例未知'].join(' · ')) +
      '</div>' + renderRooflineEvidence(call.response) + '</div>');
  }
  for (const warning of data.warnings || []) panels.push('<div>'+esc(warning)+'</div>');
  return panels.join('');
}
