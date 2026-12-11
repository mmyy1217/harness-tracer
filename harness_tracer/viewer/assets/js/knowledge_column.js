// Keep card provenance separate from the strategy and code lineage graphs.
function knowledgeCards(oh) {
  const cards = new Map();
  function add(key, title, body, kind, id, strategy = false, reason = '') {
    if (!cards.has(key)) cards.set(key, {key, title, body, kinds: new Set(), links: []});
    const card = cards.get(key);
    card.kinds.add(kind);
    if (id && !card.links.some(link => link.kind === kind && link.id === id && link.strategy === strategy))
      card.links.push({kind, id, strategy, reason});
  }
  for (const event of oh.execution_timeline?.knowledge_activity || []) {
    if (event.kind === 'created') {
      const body = event.context_conflict ? '来源记录冲突，生成策略和候选尚未确认。\n\n' + (event.body || '') : event.body;
      add('created:' + event.card, event.title || event.card, body, 'create', event.producer, false, event.reason);
      if (event.producer_node) add('created:' + event.card, event.title || event.card, event.body, 'create', event.producer_node, true, event.reason);
    } else if (event.id && event.sha256) {
      const key = event.backend + ':' + event.card + ':' + event.sha256;
      const ctx = event.context || {};
      const readBody = (event.gaps || []).includes('evaluation_link_unverified')
        ? '评测关联尚未核实。\n\n' + (event.body || '') : event.body;
      add(key, event.card, readBody, 'read', ctx.candidate_id, false, ctx.reason);
      if (ctx.search_node_id) add(key, event.card, event.body, 'read', ctx.search_node_id, true, ctx.reason);
    }
    for (const citation of event.citations || [])
      add(event.backend + ':' + event.card + ':' + event.sha256, event.card, event.body, 'use', citation.node || citation.candidate, Boolean(citation.node), citation.contribution);
  }
  for (const node of oh.strategy_nodes || [])
    for (const ref of node.references || [])
      if (ref.kind === 'knowledge' && ref.source && !ref.read_id) add(ref.source, ref.source.split('/').pop(), ref.contribution, 'use', node.id, true, ref.contribution);
  for (const item of oh.knowledge?.cooled || []) {
    add(item.path + ':' + item.sha256, item.id, item.statement, 'use', item.search_node_id, true, item.reason);
    if (item.candidate_id) add(item.path + ':' + item.sha256, item.id, item.statement, 'use', item.candidate_id, false, item.reason);
  }
  for (const item of oh.knowledge?.hot || []) {
    const body = item.revisions?.at(-1)?.statement || '';
    add('hot:' + item.id, item.id, body, 'create');
    for (const cid of item.evidence_candidate_ids || []) add('hot:' + item.id, item.id, body, 'create', cid);
    for (const node of item.nodes || []) add('hot:' + item.id, item.id, body, 'create', node, true);
  }
  return [...cards.values()];
}

let knowledgeFrame = 0;
let columnCards = [];
let columnSource;
let columnLanguage;
function renderKnowledgeColumn() {
  const column = document.getElementById('knowledge-column');
  const oh = ohData();
  if (oh !== columnSource || state.language !== columnLanguage) {
    const openCards = oh === columnSource
      ? new Set([...column.querySelectorAll('details[open]')].map(el => el.dataset.kbIndex)) : new Set();
    columnSource = oh;
    columnLanguage = state.language;
    columnCards = knowledgeCards(oh || {});
    const labels = {use: viewerText('引用', 'Cited'), read: viewerText('读取', 'Read'), create: viewerText('生成', 'Created')};
    column.innerHTML = `<h2>${viewerText('知识卡片', 'Knowledge cards')}</h2>` + columnCards.map((card, i) =>
      `<details class="kb-card" data-kb-index="${i}"${openCards.has(String(i)) ? ' open' : ''}><summary><small>${[...card.kinds].map(k => labels[k]).join(' · ')}</small>${esc(card.title)}</summary>
      <div class="material-prose kb-prose">${card.links.filter(l => l.reason).map(l => '<div>' + esc(l.id) + ' · ' + esc(l.reason) + '</div>').join('')}${materialDoc(String(card.body || ''), {path:card.key}, oh.materials || [])}</div></details>`).join('');
  }
  const hasCards = Boolean(columnCards.length);
  const btn = document.getElementById('btn-knowledge');
  if (btn) {
    btn.style.display = (state.view === 'dag' && hasCards) ? '' : 'none';
    btn.classList.toggle('active', Boolean(state.showKnowledge));
    btn.textContent = state.showKnowledge ? viewerText('隐藏知识', 'Hide knowledge') : viewerText('显示知识', 'Show knowledge');
  }
  column.hidden = state.view !== 'dag' || !hasCards || !state.showKnowledge;
  queueKnowledgeLines();
}

function queueKnowledgeLines() {
  if (!knowledgeFrame) knowledgeFrame = requestAnimationFrame(drawKnowledgeLines);
}

function drawKnowledgeLines() {
  knowledgeFrame = 0;
  const column = document.getElementById('knowledge-column');
  const svg = document.getElementById('knowledge-lines');
  if (!svg || !column) return;
  const group = svg.querySelector('g');
  if (!group) return;
  if (column.hidden || !columnCards.length) {
    if (group.childNodes.length) group.replaceChildren();
    svg.style.display = 'none';
    return;
  }
  svg.style.display = '';
  const vpEl = document.getElementById('dag-viewport');
  if (!vpEl) return;
  const area = svg.getBoundingClientRect();
  const viewport = vpEl.getBoundingClientRect();
  const tx = state.tx || 0;
  const ty = state.ty || 0;
  const scale = state.scale || 1;
  const nodePos = state.nodePos || {};
  const subPos = state.subPos || {};

  // Read left-column summary anchors once, then project graph endpoints purely from world coordinates
  // (zero per-node querySelector / getBoundingClientRect layout thrashing during pan & zoom).
  const summaries = column.querySelectorAll('.kb-card > summary');
  const parts = [];
  for (let i = 0; i < columnCards.length; i++) {
    const summaryEl = summaries[i];
    if (!summaryEl) continue;
    const anchor = summaryEl.getBoundingClientRect();
    const endY = anchor.top + anchor.height / 2;
    if (endY < area.top || endY > area.bottom) continue;
    const ex = anchor.right - area.left;
    const ey = endY - area.top;
    const card = columnCards[i];
    for (const link of card.links) {
      const p = link.strategy ? nodePos[link.id] : (subPos[link.id] || nodePos[link.id]);
      if (!p) continue;
      const bLeft = viewport.left + tx + p.x * scale;
      const bTop = viewport.top + ty + p.y * scale;
      const bH = (p.h || 0) * scale;
      const startY = link.strategy ? bTop + Math.min(18 * scale, bH / 2) : bTop + bH / 2;
      if (bLeft < viewport.left || bLeft > viewport.right || startY < viewport.top || startY > viewport.bottom) continue;
      const x = bLeft - area.left;
      const y = startY - area.top;
      const mid = (x + ex) / 2;
      const use = link.kind !== 'create';
      const d = use
        ? `M${ex.toFixed(1)} ${ey.toFixed(1)} C${mid.toFixed(1)} ${ey.toFixed(1)} ${mid.toFixed(1)} ${y.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`
        : `M${x.toFixed(1)} ${y.toFixed(1)} C${mid.toFixed(1)} ${y.toFixed(1)} ${mid.toFixed(1)} ${ey.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
      parts.push(`<path d="${d}" stroke="${use ? '#14b8a6' : '#ab83ed'}" marker-end="url(#${use ? 'kb-use' : 'kb-create'})"/>`);
    }
  }
  group.innerHTML = parts.join('');
}

const kbColumn = document.getElementById('knowledge-column');
kbColumn.addEventListener('scroll', queueKnowledgeLines);
kbColumn.addEventListener('toggle', queueKnowledgeLines, true);
new ResizeObserver(queueKnowledgeLines).observe(document.getElementById('dag-viewport'));
