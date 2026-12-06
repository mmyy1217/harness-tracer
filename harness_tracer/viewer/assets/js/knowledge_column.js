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
    if (event.kind === 'created')
      add('created:' + event.card, event.title || event.card, event.body, 'create', event.producer);
    for (const citation of event.citations || [])
      add(event.backend + ':' + event.card + ':' + event.sha256, event.card, event.body, 'use', citation.node || citation.candidate, Boolean(citation.node), citation.contribution);
  }
  for (const node of oh.strategy_nodes || [])
    for (const ref of node.references || [])
      if (ref.kind === 'knowledge' && ref.source && !ref.read_id) add(ref.source, ref.source.split('/').pop(), ref.contribution, 'use', node.id, true, ref.contribution);
  for (const item of oh.knowledge?.cooled || [])
    add(item.path + ':' + item.sha256, item.id, item.statement, 'use', item.search_node_id, true, item.reason);
  for (const item of oh.knowledge?.hot || []) {
    const body = item.revisions?.at(-1)?.statement || '';
    add('hot:' + item.id, item.id, body, 'create');
    for (const node of item.nodes || []) add('hot:' + item.id, item.id, body, 'create', node, true);
  }
  return [...cards.values()];
}

let knowledgeFrame = 0;
let columnCards = [];
let columnSource;
function renderKnowledgeColumn() {
  const column = document.getElementById('knowledge-column');
  const oh = ohData();
  if (oh !== columnSource) {
    columnSource = oh;
    columnCards = knowledgeCards(oh || {});
    column.innerHTML = '<h2>知识卡片</h2>' + columnCards.map((card, i) =>
      `<details class="kb-card" data-kb-index="${i}"><summary><small>${[...card.kinds].map(k => k === 'use' ? '引用' : '生成').join(' · ')}</small>${esc(card.title)}</summary>
      <div class="material-prose kb-prose">${materialDoc(String(card.body || ''), {path:card.key}, oh.materials || [])}</div></details>`).join('');
  }
  column.hidden = state.view !== 'dag' || !columnCards.length;
  queueKnowledgeLines();
}

function queueKnowledgeLines() {
  if (!knowledgeFrame) knowledgeFrame = requestAnimationFrame(drawKnowledgeLines);
}

function drawKnowledgeLines() {
  knowledgeFrame = 0;
  const column = document.getElementById('knowledge-column');
  const svg = document.getElementById('knowledge-lines');
  const group = svg.querySelector('g');
  group.replaceChildren();
  if (column.hidden) return;
  const area = svg.getBoundingClientRect();
  const viewport = document.getElementById('dag-viewport').getBoundingClientRect();
  for (const [i, card] of columnCards.entries()) {
    const anchor = column.querySelector(`[data-kb-index="${i}"] summary`).getBoundingClientRect();
    const endY = anchor.top + anchor.height / 2;
    if (endY < area.top || endY > area.bottom) continue;
    for (const link of card.links) {
      const attr = link.strategy ? 'data-compound-id' : 'data-attempt-id';
      const node = document.querySelector(`#nodes-layer [${attr}="${CSS.escape(link.id)}"]`);
      if (!node) continue;
      const bounds = node.getBoundingClientRect();
      const startY = link.strategy ? bounds.top + Math.min(18, bounds.height / 2) : bounds.top + bounds.height / 2;
      if (bounds.left < viewport.left || bounds.left > viewport.right || startY < viewport.top || startY > viewport.bottom) continue;
      const x = bounds.left - area.left, y = startY - area.top;
      const ex = anchor.right - area.left, ey = endY - area.top, mid = (x + ex) / 2;
      const use = link.kind === 'use';
      const path = document.createElementNS('http://www.w3.org/2000/svg','path');
      path.setAttribute('d', use ? `M${ex} ${ey} C${mid} ${ey} ${mid} ${y} ${x} ${y}` : `M${x} ${y} C${mid} ${y} ${mid} ${ey} ${ex} ${ey}`);
      path.setAttribute('stroke', use ? '#14b8a6' : '#ab83ed');
      path.setAttribute('marker-end', use ? 'url(#kb-use)' : 'url(#kb-create)');
      group.append(path);
    }
  }
}

const kbColumn = document.getElementById('knowledge-column');
kbColumn.addEventListener('scroll', queueKnowledgeLines);
kbColumn.addEventListener('toggle', queueKnowledgeLines, true);
new ResizeObserver(queueKnowledgeLines).observe(document.getElementById('dag-viewport'));
