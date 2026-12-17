function computeTreeX(attempts, allEdges, cardWidth) {
  const cardW = cardWidth || NODE_W;
  // Build a clean primary tree skeleton:
  // 1) Prefer code_from as the structural parent (so returning to an earlier code base
  //    like A2 -> A6 forms a clean sibling branch beside A3 -> A4 -> A5).
  // 2) Otherwise fall back to causal parent (preferring deepest / non-cycle parent).
  const idSet = new Set(attempts.map(a => a.id));
  const attOrder = Object.fromEntries(attempts.map((a, i) => [a.id, i]));
  const inEdges = {};
  for (const a of attempts) inEdges[a.id] = [];
  for (const e of allEdges) {
    if (idSet.has(e.source) && idSet.has(e.target) && e.source !== e.target) {
      inEdges[e.target].push(e);
    }
  }

  const treeParent = {};
  const treeChildren = {};
  for (const a of attempts) treeChildren[a.id] = [];

  function createsCycle(parentId, childId) {
    let cur = parentId;
    const seen = new Set();
    while (cur && !seen.has(cur)) {
      if (cur === childId) return true;
      seen.add(cur);
      cur = treeParent[cur];
    }
    return false;
  }

  for (const a of attempts) {
    const incoming = inEdges[a.id] || [];
    if (!incoming.length) continue;
    // Prefer code_from first, then motivated_by/derived_from/absorbed, then pivoted_from.
    const score = e => {
      if (e.kind === 'code') return 0;
      if (e.type === 'motivated_by' || e.type === 'derived_from') return 1;
      if (e.type === 'absorbed') return 2;
      return 3;
    };
    const sorted = [...incoming].sort((x, y) => {
      const sd = score(x) - score(y);
      if (sd !== 0) return sd;
      // For absorbed/multi-parent, prefer the later/deeper parent so merge sits below branches.
      return (attOrder[y.source] || 0) - (attOrder[x.source] || 0);
    });
    for (const cand of sorted) {
      if (!createsCycle(cand.source, a.id)) {
        treeParent[a.id] = cand.source;
        treeChildren[cand.source].push(a.id);
        break;
      }
    }
  }

  // Sort children deterministically by attempt order.
  for (const id of Object.keys(treeChildren)) {
    treeChildren[id].sort((x, y) => (attOrder[x] || 0) - (attOrder[y] || 0));
  }

  const roots = attempts.filter(a => !treeParent[a.id]).map(a => a.id);
  const depth = {};
  const xLeft = {};
  const LEAF_WRAP_COLS = 6;
  const SMALL_BRANCH_MAX_SIZE = 8;

  // Compact Reingold-Tilford contour packing with balanced spine placement and
  // multi-row shelf wrapping for high-fanout leaves / small branches.
  function packBlocks(blocks, gap) {
    const shifts = [0];
    const curL = blocks[0].left.slice();
    const curR = blocks[0].right.slice();
    for (let i = 1; i < blocks.length; i++) {
      const bl = blocks[i].left;
      const br = blocks[i].right;
      const overlapD = Math.min(curR.length, bl.length);
      let minShift = -Infinity;
      for (let d = 0; d < overlapD; d++) {
        const need = curR[d] + gap - bl[d];
        if (need > minShift) minShift = need;
      }
      if (!Number.isFinite(minShift)) minShift = 0;
      shifts.push(minShift);
      for (let d = 0; d < br.length; d++) {
        const v = br[d] + minShift;
        if (d < curR.length) curR[d] = Math.max(curR[d], v);
        else curR.push(v);
      }
      for (let d = 0; d < bl.length; d++) {
        const v = bl[d] + minShift;
        if (d < curL.length) curL[d] = Math.min(curL[d], v);
        else curL.push(v);
      }
    }
    return { shifts, left: curL, right: curR };
  }

  function blockWidth(b) {
    let minL = Infinity, maxR = -Infinity;
    for (let i = 0; i < b.left.length; i++) {
      if (b.left[i] < minL) minL = b.left[i];
      if (b.right[i] > maxR) maxR = b.right[i];
    }
    return Number.isFinite(maxR - minL) ? (maxR - minL) : cardW;
  }

  function buildShelf(subBlocks, maxWidthPx) {
    const rows = [];
    let curRow = [];
    let curW = 0;
    for (const b of subBlocks) {
      const bw = blockWidth(b);
      if (curRow.length && curW + TREE_H_GAP + bw > maxWidthPx) {
        rows.push(curRow);
        curRow = [b];
        curW = bw;
      } else {
        curW = curRow.length ? (curW + TREE_H_GAP + bw) : bw;
        curRow.push(b);
      }
    }
    if (curRow.length) rows.push(curRow);

    const pos = {};
    const dep = {};
    const lc = [];
    const rc = [];
    let dOffset = 0;
    let maxRowW = 0;
    for (const row of rows) {
      const packed = packBlocks(row, TREE_H_GAP);
      let rMin = Infinity;
      for (const v of packed.left) if (v < rMin) rMin = v;
      if (!Number.isFinite(rMin)) rMin = 0;
      const rowH = packed.left.length;
      for (let i = 0; i < row.length; i++) {
        const dx = packed.shifts[i] - rMin;
        for (const [sid, sx] of Object.entries(row[i].pos)) pos[sid] = sx + dx;
        for (const [sid, sd] of Object.entries(row[i].dep)) dep[sid] = sd + dOffset;
      }
      for (let d = 0; d < rowH; d++) {
        const lv = packed.left[d] - rMin;
        const rv = packed.right[d] - rMin;
        lc.push(lv);
        rc.push(rv);
        if (rv > maxRowW) maxRowW = rv;
      }
      dOffset += rowH;
    }
    return { pos, dep, left: lc, right: rc, anchor: (maxRowW - cardW) / 2, size: Object.keys(pos).length };
  }

  function stackVertically(blocksList) {
    const pos = {};
    const dep = {};
    const lc = [];
    const rc = [];
    let dOffset = 0;
    let maxW = cardW;
    for (const b of blocksList) maxW = Math.max(maxW, blockWidth(b));
    for (const b of blocksList) {
      let minL = Infinity;
      for (const v of b.left) if (v < minL) minL = v;
      if (!Number.isFinite(minL)) minL = 0;
      const bw = blockWidth(b);
      const dx = (maxW - bw) / 2 - minL;
      for (const [sid, sx] of Object.entries(b.pos)) pos[sid] = sx + dx;
      for (const [sid, sd] of Object.entries(b.dep)) dep[sid] = sd + dOffset;
      for (let d = 0; d < b.left.length; d++) {
        lc.push(b.left[d] + dx);
        rc.push(b.right[d] + dx);
      }
      dOffset += b.left.length;
    }
    return { pos, dep, left: lc, right: rc, anchor: (maxW - cardW) / 2, size: Object.keys(pos).length };
  }

  const visitedTree = new Set();
  function layoutSubtree(id) {
    visitedTree.add(id);
    const kids = (treeChildren[id] || []).filter(cid => !visitedTree.has(cid));
    if (!kids.length) {
      return {
        pos: { [id]: 0 },
        dep: { [id]: 0 },
        left: [0],
        right: [cardW],
        anchor: 0,
        size: 1,
      };
    }

    const childBlocks = kids.map(cid => layoutSubtree(cid));
    const major = [];
    const smallBranches = [];
    const leaves = [];
    for (const b of childBlocks) {
      if (b.size === 1) leaves.push(b);
      else if (b.size <= SMALL_BRANCH_MAX_SIZE) smallBranches.push(b);
      else major.push(b);
    }

    const maxShelfW = LEAF_WRAP_COLS * cardW + (LEAF_WRAP_COLS - 1) * TREE_H_GAP;
    let blocks;
    if (!major.length && (leaves.length > LEAF_WRAP_COLS || smallBranches.length > LEAF_WRAP_COLS)) {
      const vStack = [];
      if (leaves.length) vStack.push(buildShelf(leaves, maxShelfW));
      if (smallBranches.length) vStack.push(buildShelf(smallBranches, maxShelfW));
      blocks = [stackVertically(vStack)];
    } else if (leaves.length > LEAF_WRAP_COLS || smallBranches.length > LEAF_WRAP_COLS || (major.length && (leaves.length + smallBranches.length) >= 2)) {
      const sideBlocks = [];
      if (smallBranches.length > LEAF_WRAP_COLS) sideBlocks.push(buildShelf(smallBranches, maxShelfW));
      else sideBlocks.push(...smallBranches);
      if (leaves.length > LEAF_WRAP_COLS) sideBlocks.push(buildShelf(leaves, maxShelfW));
      else sideBlocks.push(...leaves);

      if (major.length && sideBlocks.length) {
        // Balance side branches/shelves symmetrically around the major spine to prevent one-sided drift.
        const leftSide = [];
        const rightSide = [];
        let lw = 0, rw = 0;
        const sortedSides = [...sideBlocks].sort((a, b) => blockWidth(b) - blockWidth(a));
        for (const sb of sortedSides) {
          const w = blockWidth(sb);
          if (lw <= rw) {
            leftSide.push(sb);
            lw += w;
          } else {
            rightSide.push(sb);
            rw += w;
          }
        }
        blocks = [...leftSide, ...major, ...rightSide];
      } else {
        blocks = [...major, ...sideBlocks];
      }
    } else {
      blocks = childBlocks;
    }

    const packed = packBlocks(blocks, TREE_H_GAP);
    const firstAnchor = blocks[0].anchor + packed.shifts[0];
    const lastAnchor = blocks[blocks.length - 1].anchor + packed.shifts[blocks.length - 1];
    const parentX = (firstAnchor + lastAnchor) / 2;

    const pos = { [id]: 0 };
    const dep = { [id]: 0 };
    let totalSize = 1;
    for (let i = 0; i < blocks.length; i++) {
      const dx = packed.shifts[i] - parentX;
      for (const [sid, sx] of Object.entries(blocks[i].pos)) pos[sid] = sx + dx;
      for (const [sid, sd] of Object.entries(blocks[i].dep)) dep[sid] = sd + 1;
      totalSize += blocks[i].size;
    }
    const newL = [0];
    const newR = [cardW];
    for (let d = 0; d < packed.left.length; d++) {
      newL.push(packed.left[d] - parentX);
      newR.push(packed.right[d] - parentX);
    }
    return { pos, dep, left: newL, right: newR, anchor: 0, size: totalSize };
  }

  const rootBlocks = [];
  for (const r of roots) {
    if (!visitedTree.has(r)) rootBlocks.push(layoutSubtree(r));
  }
  // Ensure any disconnected/cycle nodes still get laid out.
  for (const a of attempts) {
    if (!visitedTree.has(a.id)) {
      rootBlocks.push({
        pos: { [a.id]: 0 },
        dep: { [a.id]: (a.layout && a.layout.layer) || 0 },
        left: [0],
        right: [cardW],
        anchor: 0,
        size: 1,
      });
      visitedTree.add(a.id);
    }
  }

  if (rootBlocks.length) {
    const packedRoots = packBlocks(rootBlocks, Math.round(TREE_H_GAP * 1.25));
    let globalMinX = Infinity;
    for (let i = 0; i < rootBlocks.length; i++) {
      const dx = packedRoots.shifts[i];
      for (const [sid, sx] of Object.entries(rootBlocks[i].pos)) {
        const v = sx + dx;
        xLeft[sid] = v;
        if (v < globalMinX) globalMinX = v;
      }
      for (const [sid, sd] of Object.entries(rootBlocks[i].dep)) {
        depth[sid] = sd;
      }
    }
    if (!Number.isFinite(globalMinX)) globalMinX = 0;
    for (const sid of Object.keys(xLeft)) {
      xLeft[sid] = Math.round(xLeft[sid] - globalMinX);
    }
  }

  // Push multi-parent merge nodes (e.g. absorbed) below all their causal parents,
  // and propagate the depth increase down their tree descendants so a child is never placed above its parent.
  function pushSubtreeDepth(nodeId, minDepth, seen) {
    if (seen.has(nodeId)) return;
    seen.add(nodeId);
    if ((depth[nodeId] || 0) < minDepth) {
      depth[nodeId] = minDepth;
    }
    for (const cid of (treeChildren[nodeId] || [])) {
      pushSubtreeDepth(cid, depth[nodeId] + 1, seen);
    }
  }
  let depthAdjusted = false;
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const e of allEdges) {
      if (e.kind === 'code' || e.type === 'pivoted_from') continue;
      if (depth[e.source] != null && depth[e.target] != null && treeParent[e.target] !== e.source) {
        if (depth[e.target] <= depth[e.source]) {
          pushSubtreeDepth(e.target, depth[e.source] + 1, new Set());
          changed = true;
          depthAdjusted = true;
        }
      }
    }
    if (!changed) break;
  }

  // Post-pass guard: if multi-parent depth pushes placed two nodes onto the same depth,
  // nudge overlapping nodes right so cards never collide.
  if (depthAdjusted) {
    const byD = {};
    for (const a of attempts) {
      const d = depth[a.id] || 0;
      if (!byD[d]) byD[d] = [];
      byD[d].push(a.id);
    }
    for (const ids of Object.values(byD)) {
      ids.sort((u, v) => (xLeft[u] || 0) - (xLeft[v] || 0));
      for (let i = 1; i < ids.length; i++) {
        const minX = (xLeft[ids[i - 1]] || 0) + cardW + TREE_H_GAP;
        if ((xLeft[ids[i]] || 0) < minX) xLeft[ids[i]] = minX;
      }
    }
  }

  return { xLeft, depth, treeParent, treeChildren };
}

function measureCanvasLocalRect(el, stageEl) {
  if (!el || !stageEl) return null;
  let x = 0;
  let y = 0;
  let cur = el;
  while (cur && cur !== stageEl) {
    x += cur.offsetLeft || 0;
    y += cur.offsetTop || 0;
    cur = cur.offsetParent;
  }
  return { x, y, w: el.offsetWidth || 0, h: el.offsetHeight || 0 };
}

// Use graph units so thicker focus/hover strokes never enlarge the arrowhead.
// The tip meets the card border, leaving room for a shaft in the 20px row gap.
function edgeMarker(id, color) {
  return `<marker id="${id}" markerUnits="userSpaceOnUse" markerWidth="7" markerHeight="6"
    refX="7" refY="3" orient="auto"><path d="M0 0L7 3L0 6L1.4 3Z" fill="${color}" stroke="none"/></marker>`;
}

function roundedOrthogonalPath(pts, radius) {
  // Remove consecutive duplicates & collinear intermediate points.
  const clean = [];
  for (const pt of pts) {
    if (!clean.length || Math.hypot(pt[0] - clean[clean.length - 1][0], pt[1] - clean[clean.length - 1][1]) > 0.5) {
      clean.push(pt);
    }
  }
  const simp = [];
  for (let i = 0; i < clean.length; i++) {
    if (i > 0 && i < clean.length - 1) {
      const a = simp[simp.length - 1], b = clean[i], c = clean[i + 1];
      if ((Math.abs(a[0] - b[0]) < 0.5 && Math.abs(b[0] - c[0]) < 0.5) ||
          (Math.abs(a[1] - b[1]) < 0.5 && Math.abs(b[1] - c[1]) < 0.5)) {
        continue;
      }
    }
    simp.push(clean[i]);
  }
  if (simp.length < 2) return '';
  let d = `M ${simp[0][0]} ${simp[0][1]}`;
  for (let i = 1; i < simp.length - 1; i++) {
    const prev = simp[i - 1], cur = simp[i], next = simp[i + 1];
    const v1x = cur[0] - prev[0], v1y = cur[1] - prev[1];
    const v2x = next[0] - cur[0], v2y = next[1] - cur[1];
    const len1 = Math.hypot(v1x, v1y), len2 = Math.hypot(v2x, v2y);
    const r = Math.min(radius, len1 / 2, len2 / 2);
    const sx = cur[0] - (v1x / len1) * r, sy = cur[1] - (v1y / len1) * r;
    const ex = cur[0] + (v2x / len2) * r, ey = cur[1] + (v2y / len2) * r;
    d += ` L ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cur[0].toFixed(1)} ${cur[1].toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
  }
  const last = simp[simp.length - 1];
  d += ` L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
  return d;
}

function mergeParallelEdges(edges) {
  // Visual rule:
  //   SOLID line  = code/optimization actually inherited or merged (code_from / absorbed,
  //                 or primary motivated_by/derived_from when target has no explicit code parent)
  //   DASHED line = non-inherited cross-branch reference or pivot away from an abandoned branch
  const targetsWithExplicitInherit = new Set();
  for (const e of edges) {
    if (e.kind === 'code' || e.type === 'absorbed') {
      targetsWithExplicitInherit.add(e.target);
    }
  }
  const byPair = new Map();
  for (const e of edges) {
    const k = e.source + '->' + e.target;
    if (!byPair.has(k)) byPair.set(k, []);
    byPair.get(k).push(e);
  }
  const implicitInheritedTarget = new Set();
  const merged = [];
  for (const list of byPair.values()) {
    const targetId = list[0].target;
    const causal = list.filter(e => e.kind !== 'code');
    const code = list.filter(e => e.kind === 'code');
    const hasAbsorb = causal.some(e => e.type === 'absorbed');
    const hasCode = code.length > 0;
    const isImplicitBase = !hasCode && !hasAbsorb
      && !targetsWithExplicitInherit.has(targetId)
      && !implicitInheritedTarget.has(targetId)
      && causal.some(e => e.type === 'motivated_by' || e.type === 'derived_from');
    if (isImplicitBase) implicitInheritedTarget.add(targetId);
    const inherited = hasCode || hasAbsorb || isImplicitBase;

    if (inherited) {
      const base = Object.assign({}, causal[0] || code[0]);
      base.inherited = true;
      base.style = 'solid';
      if (hasAbsorb) {
        base.color = '#10b981';
        base.label = hasCode ? 'code_from + absorbed' : 'absorbed';
      } else {
        base.color = '#3b82f6';
        const hasPivot = causal.some(e => e.type === 'pivoted_from');
        base.label = hasPivot ? 'code_from + pivoted_from' : 'code_from';
      }
      const reasons = [...causal.map(c => c.reason), ...code.map(c => c.reason)].filter(Boolean);
      base.reason = [...new Set(reasons)].join(' | ');
      merged.push(base);
    } else {
      for (const e of causal) {
        const ref = Object.assign({}, e);
        ref.inherited = false;
        ref.style = 'dashed';
        if (ref.type === 'pivoted_from') {
          ref.color = '#ef4444';
          ref.label = 'pivoted_from';
        } else if (ref.type === 'motivated_by' || ref.type === 'derived_from') {
          ref.color = '#60a5fa';
          ref.label = 'motivated_by';
        } else {
          ref.color = '#a78bfa';
          ref.label = ref.type || ref.label;
        }
        merged.push(ref);
      }
    }
  }
  return merged;
}


// Use rendered SVG geometry so bends, labels and both edge layers share the node coordinate system.
function sizeDagCanvas(layers, nodes, subnodes) {
  const rects = Object.values(nodes).map(p => ({x: p.x, y: p.y, width: p.w || NODE_W, height: p.h}));
  for (const layer of layers) rects.push(layer.getBBox());
  const left = Math.floor(Math.min(...rects.map(r => r.x))) - 20;
  const top = Math.floor(Math.min(...rects.map(r => r.y))) - 20;
  const width = Math.ceil(Math.max(...rects.map(r => r.x + r.width))) - left + 20;
  const height = Math.ceil(Math.max(...rects.map(r => r.y + r.height))) - top + 20;
  const stage = document.getElementById('canvas-stage');
  stage.style.width = width + 'px';
  stage.style.height = height + 'px';
  document.getElementById('nodes-layer').style.transform = `translate(${-left}px, ${-top}px)`;
  for (const layer of layers) {
    layer.style.left = layer.style.top = '0px';
    layer.setAttribute('width', width);
    layer.setAttribute('height', height);
    layer.setAttribute('viewBox', `${left} ${top} ${width} ${height}`);
  }
  const shifted = positions => Object.fromEntries(Object.entries(positions).map(([id, p]) =>
    [id, {...p, x: p.x - left, y: p.y - top}]));
  state.nodePos = shifted(nodes);
  state.subPos = shifted(subnodes);
  state.bounds = {minX: 0, minY: 0, maxX: width, maxY: height};
}
