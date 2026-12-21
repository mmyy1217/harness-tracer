// A viewer choice only. Never change recorded parents, measurements or promotions.
const comparisonChoices = new Map();
const comparisonCache = new WeakMap();

function comparisonBase(id) {
  const selected = comparisonChoices.get(id);
  return selected && DAG.attempts.find(a => a.id === selected && a.id !== id);
}

function comparisonPicker(id, oh) {
  if (!oh?.live_candidates || !oh.candidates?.[id]?.version_number) return '';
  const ids = Object.keys(oh.candidates).filter(k => k !== id && oh.candidates[k].version_number)
    .sort((a,b)=>oh.candidates[a].version_number-oh.candidates[b].version_number);
  const original = oh.baseline_view?.paired?.[id];
  if (original && DAG.attempts.some(a=>a.id===original)) ids.unshift(original);
  if (!ids.length) return '';
  const choice = comparisonBase(id)?.id;
  const peer=oh.comparison_edges?.find(e=>e.target===id)?.source;
  const hint = peer ? viewerText('默认 Diff 对比相似源码，不代表继承','Default Diff compares similar snapshots, not ancestry') : viewerText('默认对比配对基线和代码父版本，无父版本时对比 C0。选择 C0 沿用配对计时。',
    'Default: paired timing and parent Diff, falling back to C0. C0 uses paired timing.');
  return `<label class="compare-picker" title="${hint}"><span>${viewerText('对比','Compare')}</span>
    <select data-compare="${esc(id)}" aria-label="${viewerText('选择对比版本','Comparison version')}">
      <option value="">${viewerText('默认','Default')}</option>
      ${ids.map(k=>`<option value="${esc(k)}" ${choice===k?'selected':''}>${esc(candidateVersionLabel(k,oh))}</option>`).join('')}
    </select></label>`;
}

// Match unique lines in order (patience diff). Bound the LCS work for repeated
// lines between anchors, so replacing a large generated kernel stays linear-space.
function comparisonLines(a,b) {
  const ops = [];
  function unique(lines) {
    const positions = new Map();
    lines.forEach((line,i)=>positions.set(line,positions.has(line)?-1:i));
    return positions;
  }
  const left=unique(a), right=unique(b), tails=[];
  for (const [line,i] of left) {
    const j=right.get(line);
    if (i<0 || !(j>=0)) continue;
    let lo=0, hi=tails.length;
    while (lo<hi) {
      const mid=(lo+hi)>>1;
      if (tails[mid].j<j) lo=mid+1;
      else hi=mid;
    }
    tails[lo]={i,j,prev:tails[lo-1]};
  }
  const anchors=[];
  for (let t=tails[tails.length-1];t;t=t.prev) anchors.push(t);
  anchors.reverse().push({i:a.length,j:b.length});
  let x=0,y=0;
  for (const {i,j} of anchors) {
    while (x<i && y<j && a[x]===b[y]) { ops.push(' '+a[x++]); y++; }
    let u=i,v=j;
    while (u>x && v>y && a[u-1]===b[v-1]) { u--; v--; }
    const m=u-x,n=v-y;
    if (m && n && m*n<=65536) {
      const lengths=new Uint32Array((m+1)*(n+1));
      for (let p=u-1;p>=x;p--) for (let q=v-1;q>=y;q--) {
        const k=(u-p)*(n+1)+v-q;
        lengths[k]=a[p]===b[q]?1+lengths[k-n-2]:Math.max(lengths[k-n-1],lengths[k-1]);
      }
      while (x<u && y<v) {
        const k=(u-x)*(n+1)+v-y;
        if (a[x]===b[y]) { ops.push(' '+a[x++]); y++; }
        else if (lengths[k-n-1]>=lengths[k-1]) ops.push('-'+a[x++]);
        else ops.push('+'+b[y++]);
      }
    }
    while (x<u) ops.push('-'+a[x++]);
    while (y<v) ops.push('+'+b[y++]);
    while (x<i) { ops.push(' '+a[x++]); y++; }
    if (i<a.length) { ops.push(' '+a[x++]); y++; }
  }
  return ops;
}

function comparisonPatch(before, after, from, to) {
  const split = text => text.match(/[^\n]*\n|[^\n]+$/g) || [];
  const ops = comparisonLines(split(before),split(after));
  let added=0, removed=0;
  const hunks=[];
  ops.forEach((line,i)=>{
    if (line[0]===' ') return;
    if (line[0]==='+') added++; else removed++;
    const last=hunks[hunks.length-1], end=Math.min(ops.length,i+4);
    if (last && last.end>=i-3) last.end=end;
    else hunks.push({start:Math.max(i-3,0),end});
  });
  const out=['--- '+from,'+++ '+to];
  let inserted=0, deleted=0;
  for (const {start,end} of hunks) {
    const part=ops.slice(start,end);
    let old=0, current=0;
    for (const line of part) {
      if (line[0]!=='+') old++;
      if (line[0]!=='-') current++;
    }
    out.push(`@@ -${start-inserted+(old?1:0)},${old} +${start-deleted+(current?1:0)},${current} @@`);
    // Removed lines advance only the left cursor, added lines only the right.
    inserted+=part.length-old;
    deleted+=part.length-current;
    for (const line of part) out.push(line.endsWith('\n') ? line.slice(0,-1) : line+'\n\\ No newline at end of file');
  }
  return {added,removed,diff:hunks.length ? out.join('\n') : ''};
}

// Only the live projection uses content-addressed code. Offline HTML is self-contained.
const pendingCode = new Set();
const loadedCode = new Map();
function loadComparisonCode(attempt) {
  const token = attempt?.code_changes?.token;
  if (!token || !/^[a-f0-9]{64}$/.test(token) || typeof LIVE_API === 'undefined' || !LIVE_API) return false;
  if (loadedCode.has(token)) {
    attempt.code_changes = loadedCode.get(token);
    return false;
  }
  if (!pendingCode.has(token)) {
    pendingCode.add(token);
    fetch('/api/code/' + token).then(response => {
      if (!response.ok) throw Error('Source unavailable');
      return response.json();
    }).then(changes => {
      loadedCode.set(token, changes);
      if (loadedCode.size > 12) loadedCode.delete(loadedCode.keys().next().value);
      for (const a of DAG.attempts) {
        if (a.code_changes?.token === token) {
          a.code_changes = changes;
          comparisonCache.delete(a);
        }
      }
      renderDrawer();
      syncCodePanel();
    }).catch(() => {
      for (const a of DAG.attempts) {
        if (a.code_changes?.token === token) a.code_changes = {files:[], unavailable:true};
      }
      renderDrawer();
      syncCodePanel();
    }).finally(() => pendingCode.delete(token));
  }
  return true;
}

function effectiveCodeBase(att,oh) {
  const start = oh?.baseline_view?.paired?.[att?.id];
  // Portable snapshots supply complete files, not pre-rendered per-file patches.
  const parent = oh?.candidates?.[att?.id]?.diff_base_id ||
    oh?.comparison_edges?.find(e=>e.target===att?.id && e.type==='snapshot_compare')?.source;
  const recorded = parent && parent !== att.id && DAG.attempts.find(a => a.id === parent);
  // A comparison fallback is not a code_from edge.
  return att && (comparisonBase(att.id) || recorded || (start && !(DAG.edges || []).some(e =>
    e.type === 'code_from' && e.target === att.id) && DAG.attempts.find(a=>a.id===start)));
}

function comparisonLoading(att,oh) {
  return pendingCode.has(att?.code_changes?.token) ||
    pendingCode.has(effectiveCodeBase(att,oh)?.code_changes?.token);
}

function comparisonFiles(att,oh) {
  const base = effectiveCodeBase(att,oh);
  const loading = loadComparisonCode(att);
  const comparing = loadComparisonCode(base);
  if (loading || comparing) return [];
  const files=att?.code_changes?.files || [];
  if (!base) {
    const path=oh?.baseline_view?.originals?.[att?.id]?.entry?.source;
    return path ? [...files].sort((a,b)=>Number(b.path===path)-Number(a.path===path)) : files;
  }
  const cached=comparisonCache.get(att);
  if (cached?.base===base && cached.source===att.code_changes && cached.reference===base.code_changes) return cached.files;
  function index(a) {
    const result=new Map(Object.keys(oh.candidates[a.id].source_identity || {}).map(path=>[path,null]));
    for (const f of a.code_changes?.files || []) {
      if (f.status!=='removed' && f.status!=='git_diff') result.set(f.path,f);
    }
    return result;
  }
  const left=index(base), right=index(att);
  // The same entry may move from src/original to the candidate package.
  if (oh.comparison_edges?.some(e=>e.source===base.id && e.target===att.id)) {
    const byName = new Map([...left.keys()].map(p=>[p.split('/').pop(),p]));
    for (const path of right.keys()) {
      const old=byName.get(path.split('/').pop());
      if (old && old!==path && !left.has(path)) {
        left.set(path,left.get(old));
        left.delete(old);
      }
    }
  }
  const original=oh.baseline_view?.originals?.[base.id];
  if (original) {
    const entry=original.entry;
    // Only the matched operator entry participates, never the frozen test harness.
    const sources = [...right.keys()].filter(path => path.endsWith('.py'));
    const path = entry?.path || (sources.length === 1 ? sources[0] : null);
    if (entry?.source && path && right.has(path) && left.has(entry.source)) {
      left.set(path,left.get(entry.source));
    }
    for (const path of left.keys()) if (!right.has(path)) left.delete(path);
  }
  const compared=[];
  for (const path of new Set([...right.keys(),...left.keys()])) {
    const a=left.get(path), b=right.get(path);
    const file={path,base_attempt_id:base.id,content:b?.content};
    // A matched baseline entry anchors the comparison. New helper files are additions.
    const mapped = original?.entry?.path;
    if ((original && !a && !(mapped && left.get(mapped)?.content != null && !left.has(path))) || !left.size || !right.size || (left.has(path) && (a?.content==null || a.content_truncated)) ||
        (right.has(path) && (b?.content==null || b.content_truncated))) {
      compared.push({...file,status:'base_unavailable'});
      continue;
    }
    const patch=comparisonPatch(a?.content || '',b?.content || '',
      a ? candidateVersionLabel(base.id,oh)+'/'+a.path : '/dev/null',
      b ? candidateVersionLabel(att.id,oh)+'/'+path : '/dev/null');
    const status=!a?'added':!b?'removed':patch.diff?'modified':'unchanged';
    if (!patch.diff && !a) patch.diff='new file · '+path;
    if (!patch.diff && !b) patch.diff='deleted file · '+path;
    compared.push({...file,...patch,status});
  }
  comparisonCache.set(att,{base,source:att.code_changes,reference:base.code_changes,files:compared});
  return compared;
}

// Compare raw candidate medians, not ratios obtained against different baseline samples.
function comparisonTimings(oh,id,result,baseId) {
  const rows=oh.tilelang_measurements?.rows || [];
  const key=measurementKey(result);
  const current=rows.find(r=>r.candidate_id===id && measurementKey(r)===key);
  const required=frozenCases(rows,current?.generation);
  const eligible=r=>r?.complete && !r.quick && r.generation && (r.baseline_evaluation_id || required.length) &&
    r.device!=null && r.timing_mode && (r.environment_id || r.environment) && measurementClass(r,required)!=='unverified';
  function same(a,b) {
    if (a===b) return a!==undefined;
    if (!a || !b || typeof a!=='object' || typeof b!=='object' || Array.isArray(a)!==Array.isArray(b)) return false;
    const keys=Object.keys(a);
    return keys.length===Object.keys(b).length && keys.every(key=>Object.hasOwn(b,key) && same(a[key],b[key]));
  }
  const peers=eligible(current) ? rows.filter(r=>r.candidate_id===baseId && eligible(r) &&
    r.baseline_evaluation_id===current.baseline_evaluation_id &&
    measurementClass(r,required)===measurementClass(current,required) &&
    same(measurementIdentity(r).map(v=>v??null),measurementIdentity(current).map(v=>v??null)))
    .sort((a,b)=>String(b.recorded_at).localeCompare(String(a.recorded_at))) : [];
  function median(row,name) {
    const data=row?.cases?.[name], samples=data?.candidate_ms;
    if (row?.case_status?.[name]!=='measured' || !validMeasuredCase(row,name) ||
        !Array.isArray(samples) || !samples.length || !samples.every(t=>Number.isFinite(t)&&t>0)) return null;
    const values=[...samples].sort((a,b)=>a-b);
    return (values[values.length>>1]+values[(values.length-1)>>1])/2;
  }
  return name=>{
    const time=median(current,name);
    const peer=peers.find(r=>current.case_settings?.[name] && same(current.case_settings[name],r.case_settings?.[name]) && median(r,name)!=null);
    if (!peer || !time) return {reason:time && peers.length && !peers.some(r=>r.cases?.[name])
      ? viewerText('未测','Not measured') : viewerText('不可比','Unavailable')};
    const base=median(peer,name);
    return {base,time,speedup:base/time,source:peer.run+' · '+peer.evaluation_id};
  };
}
