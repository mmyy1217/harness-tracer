// Keep card provenance separate from the strategy and code lineage graphs.
function knowledgeCards(oh) {
  const cards = new Map();
  function add(key, title, body, kind, id, strategy = false, reason = '') {
    if (!cards.has(key)) cards.set(key, {key, title, body, kinds: new Set(), links: []});
    const card = cards.get(key);
    card.kinds.add(kind);
    if (kind === 'read' || !id) return;
    let link = card.links.find(link => link.kind === kind && link.id === id && link.strategy === strategy);
    if (!link) {
      link = {kind, id, strategy, reasons: new Set()};
      card.links.push(link);
    }
    if (reason) link.reasons.add(reason);
  }
  for (const event of oh.execution_timeline?.knowledge_activity || []) {
    if (event.kind === 'created') {
      const body = event.context_conflict ? '来源记录冲突，生成策略和候选尚未确认。\n\n' + (event.body || '') : event.body;
      add('created:' + (event.id || event.card), event.title || event.card, body, 'create', event.producer, false, event.reason);
      if (event.producer_node) add('created:' + (event.id || event.card), event.title || event.card, event.body, 'create', event.producer_node, true, event.reason);
    } else if (event.id && event.sha256) {
      const key = event.backend + ':' + event.card + ':' + event.sha256;
      const readBody = (event.gaps || []).includes('evaluation_link_unverified')
        ? '评测关联尚未核实。\n\n' + (event.body || '') : event.body;
      add(key, event.card, readBody, 'read');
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

// Keep both graph endpoints, but print each explanation only once.
function knowledgeReasons(card, oh) {
  const groups = new Map();
  for (const link of card.links) {
    if (!link.reasons.size) continue;
    const node = link.strategy && oh.strategy_nodes?.find(n => n.id === link.id);
    const label = link.strategy ? strategyNumber(node, oh) || link.id : candidateVersionLabel(link.id, oh);
    for (const reason of link.reasons) {
      if (!groups.has(reason)) groups.set(reason, new Set());
      groups.get(reason).add(label);
    }
  }
  return [...groups].map(([reason, labels]) =>
    '<div>' + esc([...labels].join(' / ')) + ' · ' + esc(reason) + '</div>').join('');
}

let knowledgeFrame = 0;
let columnCards = [];
let columnSource;
let columnLanguage;
function renderKnowledgeColumn() {
  const column = document.getElementById('knowledge-column');
  const oh = ohData();
  if (oh !== columnSource || state.language !== columnLanguage) {
    const sameProject = columnSource && columnSource.project?.project_id === oh?.project?.project_id;
    const scrollTop = sameProject ? column.scrollTop : 0;
    const openCards = new Set(sameProject ? [...column.querySelectorAll('.kb-card[open]')]
      .map(el => columnCards[Number(el.dataset.kbIndex)]?.key) : []);
    columnSource = oh;
    columnLanguage = state.language;
    columnCards = knowledgeCards(oh || {});
    const labels = {use: viewerText('引用', 'Cited'), read: viewerText('读取', 'Read'), create: viewerText('生成', 'Created')};
    column.innerHTML = `<h2>${viewerText('知识卡片', 'Knowledge cards')}</h2>` + columnCards.map((card, i) =>
      `<details class="kb-card" data-kb-index="${i}"${openCards.has(card.key) ? ' open' : ''}><summary><small>${[...card.kinds].map(k => labels[k]).join(' · ')}</small>${esc(card.title)}</summary>
      <div class="material-prose kb-prose">${knowledgeReasons(card, oh)}${materialDoc(String(card.body || ''), {path:card.key}, oh.materials || [])}</div></details>`).join('');
    column.scrollTop = scrollTop;
  }
  const hasCards = Boolean(columnCards.length);
  column.hidden = state.view !== 'dag' || !hasCards;
  queueKnowledgeLines();
}

function queueKnowledgeLines() {
  if (!knowledgeFrame) knowledgeFrame = requestAnimationFrame(drawKnowledgeLines);
}

// Approach the card from its left gutter. Merge occupied row intervals
// so a link can cross the canvas in the nearest clear horizontal gap.
function knowledgeRoute(ex, ey, x, y, boxes, scale, reverse) {
  const pad = Math.min(8, 8 * scale);
  const port = x - 2 * pad;
  const rail = Math.min(ex + 2 * pad, port);
  const occupied = [];
  for (const box of boxes) {
    if (box.left >= x - 0.5 || box.right <= rail) continue;
    const last = occupied.at(-1);
    if (last && last.bottom >= box.top - pad) last.bottom = Math.max(last.bottom, box.bottom + pad);
    else occupied.push({top:box.top - pad, bottom:box.bottom + pad});
  }
  const hit = occupied.find(b => b.top < y && y < b.bottom);
  const lane = hit ? (Math.abs(hit.top-y) <= Math.abs(hit.bottom-y) ? hit.top : hit.bottom) : y;
  const pts = [[ex,ey],[rail,ey],[rail,lane],[port,lane],[port,y],[x,y]];
  return roundedOrthogonalPath(reverse ? pts.reverse() : pts, pad);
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
  // Exclude card interiors from the overlay, including during drag and zoom.
  const boxes = Object.values(nodePos).map(p => {
    const left = viewport.left + tx + p.x * scale - area.left;
    const top = viewport.top + ty + p.y * scale - area.top;
    return {left, top, right:left+p.w*scale, bottom:top+p.h*scale};
  }).sort((a,b) => a.top - b.top);
  const cuts = boxes.map(b => `M${b.left} ${b.top}H${b.right}V${b.bottom}H${b.left}Z`);
  svg.style.clipPath = `path(evenodd, "M0 0H${area.width}V${area.height}H0Z${cuts.join(' ')}")`;
  const summaries = column.querySelectorAll('.kb-card > summary');
  const parts = [], active = [];
  const ctx = state.unifiedRenderCtx;
  const focus = ctx?.hl;
  // Use the exact N/C sets drawn by the DAG, even for offscreen ancestors.
  for (const [i, summary] of summaries.entries()) {
    const links = columnCards[i].links;
    const lit = links.some(link => knowledgeInFocus(link, focus));
    const card = summary.parentElement;
    card.classList.toggle('kb-related', lit);
    card.classList.toggle('kb-muted', Boolean(focus) && !lit);
  }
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
      const fold = ctx?.foldedCandToStrategy?.get(link.id);
      const p = link.strategy ? nodePos[link.id] : (subPos[link.id] || (fold && ctx.foldPos?.[fold]) || nodePos[link.id]);
      if (!p) continue;
      const bLeft = viewport.left + tx + p.x * scale;
      const bTop = viewport.top + ty + p.y * scale;
      const bH = (p.h || 0) * scale;
      const startY = link.strategy ? bTop + Math.min(18 * scale, bH / 2) : bTop + bH / 2;
      if (bLeft < viewport.left || bLeft > viewport.right || startY < viewport.top || startY > viewport.bottom) continue;
      const owner = !link.strategy && Object.values(nodePos).find(n =>
        n.x <= p.x && n.y <= p.y && n.x+n.w >= p.x+p.w-1 && n.y+n.h >= p.y+p.h-1);
      const x = (owner ? viewport.left + tx + owner.x * scale : bLeft) - area.left;
      const y = startY - area.top;
      const use = link.kind !== 'create';
      const d = knowledgeRoute(ex, ey, x, y, boxes, scale, !use);
      const lit = knowledgeInFocus(link, focus);
      const opacity = lit ? 0.96 : (focus ? 0.045 : 0.13);
      (lit ? active : parts).push(`<path class="${lit ? 'kb-related' : ''}" d="${d}" opacity="${opacity}" stroke-width="${lit ? 1.4 : 1}" stroke="${use ? '#14b8a6' : '#ab83ed'}" marker-end="url(#${use ? 'kb-use' : 'kb-create'})"/>`);
    }
  }
  group.innerHTML = parts.concat(active).join('');
}

document.querySelector('#knowledge-lines defs').innerHTML =
  edgeMarker('kb-use', '#14b8a6') + edgeMarker('kb-create', '#ab83ed');
const kbColumn = document.getElementById('knowledge-column');
kbColumn.addEventListener('scroll', queueKnowledgeLines);
kbColumn.addEventListener('toggle', queueKnowledgeLines, true);
new ResizeObserver(queueKnowledgeLines).observe(document.getElementById('dag-viewport'));
