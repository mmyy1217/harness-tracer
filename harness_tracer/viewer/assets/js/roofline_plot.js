const rooflinePlot = (function(){
  const tr=viewerText, {pos}=rooflineData;
  const L=70, T=40;
  const n=v=>+v.toPrecision(4);
  const short=v=>v.length>22?v.slice(0,21)+'…':v;
  function marker(kind,c,r=5) {
    const attr=`fill="${c}" stroke="var(--rf-plot)" stroke-width="1.15"`;
    if(kind==='base') return `<circle r="${r}" fill="var(--rf-plot)" stroke="${c}" stroke-width="2"/>`;
    if(kind==='active') return `<path d="M0 -${r+1} L${r+1} 0 0 ${r+1} -${r+1} 0Z" ${attr}/>`;
    if(kind==='target') return `<path transform="scale(${r/5})" d="M0 -7 1.9 -2.3 7 -2 3 1.3 4.4 6 0 3.2 -4.4 6 -3 1.3 -7 -2 -1.9 -2.3Z" ${attr}/>`;
    return `<circle r="${r}" ${attr}/>`;
  }
  const line=(d,cls,extra='')=>`<path class="${cls}" d="${d}" fill="none" ${extra}/>`;
  const label=(x,y,t,anchor='middle',cls='',attr='')=>`<text x="${x}" y="${y}" text-anchor="${anchor}" class="${cls}" ${attr}>${esc(t)}</text>`;
  const full=(width,height,svg,cls,desc)=>`<svg class="rf-plot ${cls}" viewBox="0 0 ${width} ${height}" style="min-width:${Math.round(width*.72)}px" role="group" aria-label="${esc(desc)}">${svg}</svg>`;
  function dot(ctx,p,x,y,r=5) {
    const {color,kind}=ctx.ui.view==='history'?{color:`var(--pa-${p.shape.i%8})`,kind:'point'}:ctx.style(p.series);
    ctx.positions.push({p,x,y});
    return `<g class="rf-dot" ${ctx.ui.view==='physical' ? `data-rf-series="${esc(p.series.sid)}"` : ''} data-rf-p="${p.index}" data-rf-shape="${p.shape.i}" role="button" tabindex="0" aria-label="${esc(ctx.describe(p))}" transform="translate(${x},${y})">
      <circle class="rf-hit" r="${r+3}" fill="transparent"/>${marker(kind,color,r)}</g>`;
  }
  const empty=t=>`<div class="pa-blank">${esc(t)}</div>`;
  function logTicks(a,b,span,minGap) {
    const values=[],delta=b-a;
    // Prefer the 1–2–5 sequence and fill space with readable subdivisions.
    if(delta<.23) return ticks(10**a,10**b,Math.max(2,Math.floor(span/minGap)));
    const scale=span/delta;
    const factors=scale/minGap>=12?[1,1.2,1.5,2,2.5,3,4,5,6,7,8,9]:scale/minGap>=6?[1,1.5,2,3,4,5,7]:[1,2,5];
    for(let j=Math.floor(a);j<=Math.ceil(b);j+=Math.max(1,Math.ceil(minGap/scale))) {
      for(const k of factors) {
        const tick=Math.log10(k)+j;
        if(tick>=a && tick<=b && (!values.length || (tick-Math.log10(values.at(-1)))*scale>minGap*.8)) values.push(10**tick);
      }
    }
    return values;
  }
  function ticks(lo,hi,count=6) {
    const aim=(hi-lo)/count, unit=10**Math.floor(Math.log10(aim));
    const step=[1,2,2.5,5,10].find(t=>unit*t>=aim)*unit;
    const start=Math.ceil(lo/step);
    return Array.from({length:Math.max(0,Math.floor(hi/step)-start+1)},(_,i)=>(start+i)*step);
  }
  function plotLabels(hints,obstacles,l,r,t,b,max) {
    const occupied=obstacles.map(p=>[p.x-6,p.y-6,p.x+6,p.y+6]);
    let out='',count=0;
    for(const hint of hints) {
      if(count>=max) break;
      const {x,y,txt,color,i}=hint, w=Array.from(txt).reduce((n,ch)=>n+(ch.charCodeAt(0)>255?12:6.55),0)+12;
      for(const [dx,dy] of [[12,24],[-12,-24],[12,-24],[-12,24],[15,-42],[-15,42],[15,42],[-15,-42],[15,-62],[-15,62]]) {
        const a=x+dx-(dx<0?w:0),c=a+w,d=y+dy-10,e=d+20;
        if(a<l || c>r || d<t || e>b || occupied.some(([x1,y1,x2,y2])=>a<x2 && x1<c && d<y2 && y1<e)) continue;
        occupied.push([a-3,d-3,c+3,e+3]);
        out+=`<g class="rf-callout" data-rf-shape="${i}" style="color:${color}">`+
          line(`M${x} ${y}L${x+dx} ${y+dy}`,'rf-leader')+label(dx>0?a+5:c-5,y+dy+4,txt,dx>0?'start':'end','rf-note')+'</g>';
        count++;
        break;
      }
    }
    return out;
  }
  // Fit in log space. A live refresh can shift the extrema slightly, so
  // retain the previous limits while the change fits inside the padding.
  function focusedRange(ui,xs,ys,margin,peak,bw,bi) {
    const previous=ui.fitRange;
    function stable(lo,hi,index) {
      const tolerance=(hi-lo)*.025;
      return previous && Math.abs(previous[index]-lo)<tolerance &&
        Math.abs(previous[index+1]-hi)<tolerance ?
        previous.slice(index,index+2) : [lo,hi];
    }
    const left=Math.min(...xs),right=Math.max(...xs);
    const span=right-left;
    // A single intensity needs a finite viewport. For distinct intensities
    // reserve about 8% on each side, or space for the two label columns.
    const pad=span===0 ? .025 : Math.max(.00001,span*margin);
    let lo=left-pad,hi=right+pad;
    if(pos(peak) && pos(bw)) {
      const knee=Math.log10(peak/bw);
      if(knee>=left-1.5*pad && knee<=right+1.5*pad) {
        lo=Math.min(lo,knee-.5*pad);
        hi=Math.max(hi,knee+.5*pad);
      }
    }
    const [x0,x1]=stable(lo,hi,0);
    // The envelope is monotonic. Both endpoints cover its visible segment,
    // including the plateau, without pulling a distant ridge into view.
    if(pos(peak) && pos(bw)) {
      for(const band of [bw,bi]) if(pos(band)) {
        for(const x of [x0,x1]) ys.push(Math.min(Math.log10(peak),x+Math.log10(band)));
      }
    } else if(pos(peak)) ys.push(Math.log10(peak));
    const low=Math.min(...ys),high=Math.max(...ys);
    const gap=Math.max(.025,(high-low)*.1);
    const [y0,y1]=stable(low-gap,high+gap,2);
    ui.fitRange=[x0,x1,y0,y1];
    return ui.fitRange;
  }

  function physical(ctx) {
    const {set,visible,ui,versions,shapes,width:W}=ctx;
    const points=visible.filter(p=>pos(p.x)&&pos(p.y));
    if(!points.length) return empty(tr('对数坐标需要正值计算强度和吞吐量。请检查输入。','Log axes require positive intensity and throughput. Check inputs.'));
    // Dense batches share x coordinates. Keep measured positions intact and
    // fan labels out in throughput order, one selectable row per version.
    const named=ui.labels && shapes.length<=2 && versions.length>1 &&
      shapes.every(s=>new Set(points.filter(p=>p.shape===s).map(p=>p.x)).size===1);
    const dense=versions.length>12;
    const H=named&&!dense?Math.max(ctx.height,versions.length*19+152):ctx.height,R=W-29,B=H-54;
    const {peak,bw}=set, bi=set.model.bidirectional_gbps;
    const ridge=pos(peak)&&pos(bw)?peak/bw:null;
    const xs=points.map(p=>Math.log10(p.x)),ys=points.map(p=>Math.log10(p.y));
    const tf=pos(peak)?peak>=10000:Math.max(...ys)>=4, unit=tf?1000:1;
    const unitName=tf?'TFLOP/s':'GFLOP/s';
    const gutter=Math.min(163,(R-L)*.26);
    const margin=named?gutter/(R-L-2*gutter):.1;
    function autoRange() {
      if(ui.fit && LIVE_API) return focusedRange(ui,xs,ys,margin,peak,bw,bi);
      // Preserve full range and the point-only fit in exported reports.
      if(ridge && !ui.fit) xs.push(Math.log10(ridge));
      if(pos(peak) && !ui.fit) ys.push(Math.log10(peak));
      function extent(v,margin) {
        const a=Math.min(...v),b=Math.max(...v);
        const pad=Math.max(.075,(b-a)*margin);
        return [a-pad,b+pad];
      }
      const [min,max]=extent(xs,named?margin:.14);
      if(ridge && !ui.fit) ys.push(Math.min(Math.log10(peak),min+Math.log10(bw)));
      return [min,max,...extent(ys,.12)];
    }
    const [x0,x1,y0,y1]=ui.zoom || autoRange();
    ctx.domain=[x0,x1,y0,y1,L,R,T,B];
    const xx=v=>L+(v-x0)/(x1-x0)*(R-L), yy=v=>B-(v-y0)/(y1-y0)*(B-T);
    const X=v=>xx(Math.log10(v)),Y=v=>yy(Math.log10(v));
    const inside=(x,y)=>x>=L && x<=R && y>=T && y<=B;
    const peakY=pos(peak)?Y(peak):null, knee=ridge?X(ridge):null;
    const showKnee=ridge && knee>L+21 && knee<R-20;
    const showPeak=pos(peak) && peakY>=T && peakY<=B;
    const clip='clip-path="url(#rf-crop)"';
    let svg=`<defs><clipPath id="rf-crop"><rect x="${L}" y="${T}" width="${R-L}" height="${B-T}"/></clipPath>
      <linearGradient id="rf-roof-shade" x2="0" y2="1"><stop stop-color="var(--rf-red)" stop-opacity=".12"/><stop offset="1" stop-color="var(--rf-red)" stop-opacity=".035"/></linearGradient></defs>`;
    svg+=label(L,T-18,tr('等效吞吐','Throughput')+'  ·  '+unitName,'start','rf-axis')+
      label(R,T-18,ui.zoom||ui.fit?tr('局部范围','Detail'):tr('双对数坐标','Log–log scale'),'end')+
      label((L+R)/2,H-10,tr('计算强度','Arithmetic intensity')+'  ·  FLOP/B','middle','rf-axis');
    // Closely spaced intensities can round to identical four-digit labels.
    const precision=Math.max(4,Math.ceil(-Math.log10(x1-x0))+3);
    const intensity=v=>+v.toPrecision(precision);
    for(const value of logTicks(x0,x1,R-L,54)) {
      const x=X(value);
      svg+=line(`M${x} ${T}V${B}`,'rf-grid');
      if(!showKnee || Math.abs(x-knee)>40) svg+=label(x,B+20,intensity(value));
    }
    for(const value of logTicks(y0-Math.log10(unit),y1-Math.log10(unit),B-T,29)) {
      const y=Y(value*unit);
      svg+=line(`M${L} ${y}H${R}`,'rf-grid');
      if(!showPeak || Math.abs(y-peakY)>16) svg+=label(L-11,y+4,n(value),'end');
    }
    svg+=line(`M${L} ${T}V${B}H${R}`,'rf-edge');
    const obstacles=[];
    function reserve(a,b,c,d) {
      const m=Math.max(1,Math.ceil(Math.hypot(a-c,b-d)/9));
      for(let i=0;i<=m;i++) obstacles.push({x:a+(c-a)*i/m,y:b+(d-b)*i/m});
    }
    if(ridge) {
      const envelope=band=>{
        const start=yy(x0+Math.log10(band)),end=yy(x1+Math.log10(band));
        const k=X(peak/band);
        if(k<=L) return `M${L} ${peakY}H${R}`;
        if(k>=R) return `M${L} ${start}L${R} ${end}`;
        return `M${L} ${start}L${k} ${peakY}H${R}`;
      };
      svg+=`<g ${clip}><path d="${envelope(bw)}V${T}H${L}Z" fill="url(#rf-roof-shade)"/>`;
      if(pos(bi)) svg+=line(envelope(bi),'rf-bidir');
      svg+=line(envelope(bw),'pa-roof')+'</g>';
      if(ui.labels) {
        for(let x=L;x<=R;x+=8) {
          const y=yy(x0+(x1-x0)*(x-L)/(R-L)+Math.log10(bw));
          obstacles.push({x,y:Math.max(y,peakY)});
          if(pos(bi)) obstacles.push({x,y:Math.max(yy(x0+(x1-x0)*(x-L)/(R-L)+Math.log10(bi)),peakY)});
        }
      }
      if(showKnee) {
        svg+=line(`M${knee} ${Math.min(B,Math.max(T,peakY))}V${B}`,'rf-guide')+label(knee,B+20,intensity(ridge),'middle','rf-hot');
        if(showPeak) {
          svg+=`<circle cx="${knee}" cy="${peakY}" r="4.7" fill="var(--rf-plot)" stroke="var(--rf-red)" stroke-width="2.4"/>`+
            label(knee+(knee>R-130?-10:10),Math.max(T+10,peakY-10),tr('拐点 ','Ridge ')+intensity(ridge),knee>R-130?'end':'start','rf-hot');
          reserve(knee,peakY-10,knee+(knee>R-130?-106:106),peakY-10);
        }
      }
      if(showPeak) svg+=line(`M${L} ${peakY}H${Math.min(R,Math.max(L,knee))}`,'rf-guide')+label(L-11,peakY+4,n(peak/unit),'end','rf-hot');
      const ax=Math.max(L,xx(y0-Math.log10(bw))), bx=Math.min(knee,R,xx(y1-Math.log10(bw)));
      const ambient=ax+(bx-ax)*.3, ay=yy(x0+(x1-x0)*(ambient-L)/(R-L)+Math.log10(bw));
      const angle=-Math.atan2((B-T)/(y1-y0),(R-L)/(x1-x0))*180/Math.PI;
      if(bx-ax>250 && ay>T+43) {
        svg+=label(ambient,ay-17,ctx.bandwidth(bw),'middle','rf-hot',`transform="rotate(${angle} ${ambient} ${ay})"`);
        for(let x=ambient-56;x<ambient+55;x+=12) obstacles.push({x,y:ay-17+(x-ambient)*Math.tan(angle*Math.PI/180)});
      }
    }
    let paths='',dots='',hints=[];
    const projected=points.map(p=>({x:X(p.x),y:Y(p.y),p})).filter(q=>inside(q.x,q.y));
    const at=new Map(projected.map(q=>[q.p,q]));
    // Draw the reference and the selected version last, above close trials.
    const paintOrder=[...versions].sort((a,b)=>Number(a===ctx.active)-Number(b===ctx.active) ||
      Number(a===ctx.base)-Number(b===ctx.base));
    if(ui.lines) for(const v of paintOrder) {
      const tracks=new Map();
      for(const s of shapes) {
        const q=at.get(s.points.get(v.sid));
        if(!q) continue;
        // Batch groups are not distinct computational modes.
        const mode=q.p.p.dimensions?.mode || q.p.item.row?.case_settings?.[s.name]?.mode || (q.p.item.row ? '' : s.mode);
        if(!tracks.has(mode)) tracks.set(mode,[]);
        tracks.get(mode).push(q);
      }
      for (const track of tracks.values()) {
        if(track.length<2 || v.role==='observation') continue;
        track.sort((a,b)=>a.x-b.x);
        if(ui.labels && !named) track.slice(1).forEach(({x,y},i)=>reserve(track[i].x,track[i].y,x,y));
        paths+=line(track.map(({x,y},i)=>(i?'L':'M')+x+' '+y).join(' '),'rf-track',
          `data-rf-series="${esc(v.sid)}" data-rf-shape="${track[0].p.shape.i}" stroke="${ctx.style(v).color}"${ctx.style(v).kind==='extra'?' stroke-dasharray="5 4" stroke-dashoffset="'+(v.order%9)+'"':v.role==='target'?' stroke-dasharray="3 4"':''}`);
      }
    }
    for(const s of shapes) {
      const track=versions.map(v=>at.get(s.points.get(v.sid))).filter(Boolean);
      if(!track.length) continue;
      const {x,y,p}=at.get(s.points.get(ctx.active?.sid)) || track.at(-1);
      if(ui.gaps && pos(p.floor) && pos(p.input.ops)) {
        const ty=Y(p.input.ops/p.floor/1000);
        paths+=`<g class="rf-gap" data-rf-shape="${s.i}">`+line(`M${x} ${y}V${ty}m-3 0h6`,'rf-stem')+'</g>';
      }
      const txt=short(s.short)+'  '+(pos(p.duration)?ctx.fmt(p.duration,1)+' μs':n(p.y/unit)+' '+unitName);
      hints.push({x,y,txt,i:s.i,color:ctx.style(p.series).color});
    }
    const radii={base:6.1,active:5.6,best:4.3,target:4.9,extra:4,point:4.5};
    const byVersion=new Map(paintOrder.map(v=>[v,[]]));
    for(const q of projected) byVersion.get(q.p.series).push(q);
    for(const [v,rows] of byVersion) for(const q of rows) {
      const kind=ctx.style(v).kind;
      dots+=dot(ctx,q.p,q.x,q.y,dense && kind==='extra'?2.6:radii[kind]);
    }
    svg+=`<g ${clip}>${paths}</g><g class="rf-marks">${dots}</g>`;
    if(named) {
      const columns=shapes.map(s=>projected.filter(q=>q.p.shape===s).sort((a,b)=>a.y-b.y))
        .filter(col=>col.length).sort((a,b)=>a[0].x-b[0].x);
      columns.forEach((col,j)=>{
        const x=col[0].x, dir=(columns.length===1 ? x<(L+R)/2 : j===1) ? 1 : -1;
        const best=versions.map(v=>col[0].p.shape.points.get(v.sid)).filter(p=>p?.series.role==='version' && pos(p.duration))
          .reduce((a,p)=>!a || p.duration<a.duration?p:a,null);
        const fastest=col.find(q=>q.p===best);
        if(dense) {
          const key=col.filter(q=>q===fastest || q.p.series===ctx.active || q.p.series===ctx.base);
          col=key.length?key:col.slice(0,3);
        }
        if(!col.length) return;
        const pitch=dense?24:19, span=(col.length-1)*pitch;
        const ceiling=showPeak && dir>0 && knee<R-110 ? peakY+50 : T+45;
        const top=Math.min(B-span-18,Math.max(T+45,ceiling,col[Math.floor(col.length/2)].y-span/2));
        const edge=dir>0 ? R-4 : L+4;
        const end=edge-dir*112, anchor=dir>0?'end':'start';
        const current=col.find(q=>q.p.series===ctx.active)?.p;
        svg+=label(edge,top-32,short(col[0].p.shape.short),anchor,'rf-axis');
        if(pos(current?.duration)) svg+=label(edge,top-17,ctx.fmt(current.duration,2)+' μs',anchor,'rf-note','style="color:var(--rf-active)"');
        col.forEach(({p,y},i)=>{
          const cy=top+i*pitch, {color}=ctx.style(p.series);
          const title=dense && p===fastest?.p?p.series.label.split(' · ')[0]+tr(' · 候选最快',' · Fastest'):p.series.label, text=title.length>16?title.slice(0,15)+'…':title;
          svg+=`<g class="rf-node-name" data-rf-p="${p.index}" data-rf-series="${esc(p.series.sid)}" data-rf-shape="${p.shape.i}" style="color:${color}" role="button" tabindex="0" aria-label="${esc(ctx.describe(p))}">`+
            line(`M${x} ${y}L${end+dir*4} ${cy}h${dir*3}`,'rf-leader')+
            `<rect x="${Math.min(edge,end)}" y="${cy-9}" width="112" height="18" rx="3"/>`+
            label(edge,cy+4,text,anchor,'rf-note')+'</g>';
        });
      });
    } else if(ui.labels) svg+=plotLabels(hints.reverse(),[...projected,...obstacles],L,R,T,B,10);
    return full(W,H,svg,dense?'rf-physical rf-dense':'rf-physical',tr('硬件 Roofline 图','Hardware Roofline chart'));
  }


  function history(ctx) {
    const {versions,shapes,visible,ui}=ctx;
    const relative=ui.relative && ctx.base;
    const val=p=>{
      if(!p || !pos(p.duration)) return null;
      if(!relative) return p.duration;
      const base=p.shape.points.get(ctx.base.sid);
      return pos(base?.duration)?100*(p.duration/base.duration-1):null;
    };
    const nums=visible.map(val).filter(Number.isFinite);
    if(!nums.length) return empty(tr('没有可对照的延迟。','No comparable latency.'));
    if(relative) nums.push(0);
    const W=Math.max(ctx.width,versions.length*34+195),H=ctx.height,B=H-40,R=W-123;
    const min=Math.min(...nums),max=Math.max(...nums),pad=(max-min)*.14 || Math.abs(max)*.1 || 1;
    const lo=min-pad,hi=max+pad;
    const Y=n=>B-(n-lo)/(hi-lo)*(B-T);
    const X=i=>L+(R-L)*(i+.5)/versions.length;
    const title=relative?tr('相对 ','Change vs ')+ctx.base.label+'  ·  %':tr('延迟','Latency')+'  ·  μs';
    let svg=label(L,20,title,'start','rf-axis')+label(R,20,tr('越低越好','Lower is better'),'end');
    for(const t of ticks(lo,hi,8)) {
      svg+=line(`M${L} ${Y(t)}H${R}`,relative && !t?'rf-zero':'rf-grid');
      svg+=label(L-9,Y(t)+4,n(t)+(relative?'%':''),'end');
    }
    versions.forEach((v,i)=>{
      const x=X(i), ref=['best','target'].includes(v.role);
      if(ref) svg+=`<rect x="${x-(R-L)/versions.length/2}" y="${T}" width="${(R-L)/versions.length}" height="${B-T}" fill="${ctx.style(v).color}" opacity=".045"/>`;
      const name=v.role==='paired'?tr('配对基线','Paired base'):v.label.split(' · ')[0];
      svg+=line(`M${x} ${T}V${B}`,'rf-grid')+label(x,B+22,short(name),'middle','rf-axis');
    });
    let marks='';
    const hints=[];
    for(const s of shapes) {
      let prev=null;
      const color=`var(--pa-${s.i%8})`;
      versions.forEach((v,i)=>{
        const p=s.points.get(v.sid),t=val(p);
        if(!Number.isFinite(t)) {prev=null;return;}
        const x=X(i),y=Y(t);
        const ref=['best','target'].includes(v.role);
        if(prev) svg+=line(`M${prev.x} ${prev.y}L${x} ${y}`,'rf-history-line',
          `data-rf-shape="${s.i}" stroke="${color}"${ref?' stroke-dasharray="4 5"':''}`);
        marks+=dot(ctx,p,x,y,4.6);

        prev={x,y};
      });
      if(prev) hints.push({...prev,txt:short(s.short),i:s.i,color});
    }
    svg+=marks;
    {
      // One ordered column, with a separate connector for each trace.
      hints.sort((a,b)=>a.y-b.y);
      const max=Math.floor((B-T)/17);
      const anchors=hints.length<=max?hints:hints.filter((_,i)=>i%Math.ceil(hints.length/max)===0);
      let y=T;
      for(const a of anchors) {a.ty=Math.max(y,a.y);y=a.ty+17;}
      y=B-5;
      for(const a of anchors.reverse()) {
        a.ty=Math.min(a.ty,y);y=a.ty-17;
        svg+=`<g class="rf-callout" data-rf-shape="${a.i}" style="color:${a.color}">`+
          line(`M${a.x+6} ${a.y}L${R+4} ${a.ty}h7`,'rf-leader')+
          label(R+18,a.ty+4,a.txt,'start','rf-note')+'</g>';
      }
    }
    return full(W,H,svg,'rf-history',title);
  }
  function latency(ctx) {
    const {shapes,visible,versions}=ctx;
    const nums=visible.flatMap(p=>[p.duration,p.floor]).filter(pos);
    if(!nums.length) return empty(tr('没有已记录的延迟。','No latency data.'));
    const W=ctx.width,end=W-152,left=161,pitch=14,step=Math.max(34,versions.length*pitch+12),H=shapes.length*step+72;
    const max=Math.max(...nums)*1.06;
    const X=t=>left+(end-left)*t/max;
    let hits='';
    let svg=label(15,21,'Shape','start','rf-axis')+label(left,21,tr('延迟  ·  μs','Latency  ·  μs'),'start','rf-axis')+
      label(W-89,21,'μs','end','rf-axis')+label(W-14,21,tr('达成率','Reach'),'end','rf-axis');
    for(const t of ticks(0,max,8)) {
      svg+=line(`M${X(t)} 30V${H-34}`,'rf-grid')+label(X(t),H-12,n(t));
    }
    shapes.forEach((s,i)=>{
      const y=30+(i+.5)*step,p=s.points.get(ctx.active?.sid) || (!ctx.active?s.points.values().next().value:null);
      const points=versions.map(v=>s.points.get(v.sid)).filter(Boolean);
      const floor=points[0]?.floor;
      svg+=`<g class="rf-stripe" data-rf-shape="${s.i}"><rect x="0" y="${y-step/2}" width="${W}" height="${step}" opacity="${i%2?.035:0}" fill="currentColor"/>`+
        label(15,y+4,s.short.length>13?s.short.slice(0,12)+'…':s.short,'start','rf-axis');
      if(pos(floor)) svg+=line(`M${X(floor)} ${y-step/2+4}v${step-8}`,'rf-tick');
      svg+=label(W-89,y+4,ctx.fmt(p?.duration),'end','rf-axis')+label(W-14,y+4,ctx.pct(p?.eff),'end',p?.eff>100?'rf-hot':'rf-axis')+'</g>';
      versions.forEach((v,j)=>{
        const q=s.points.get(v.sid);
        if(!pos(q?.duration)) return;
        const py=y+(j-(versions.length-1)/2)*pitch;
        const code=v.label.match(/^C[0-9]+(?= |$)/)?.[0] || v.label.split(' · ')[0].slice(0,6);
        svg+=label(left-9,py+3.6,code,'end','rf-code',`data-rf-shape="${s.i}" data-rf-p="${q.index}" style="color:${ctx.style(v).color}"`);
        svg+=`<rect x="${left}" y="${py-2.7}" width="${X(q.duration)-left}" height="5.4" rx="1" fill="${ctx.style(v).color}" opacity="${q===p ? .65 : .32}" data-rf-shape="${s.i}" data-rf-p="${q.index}"/>`;
        svg+=dot(ctx,q,X(q.duration),py,3.1);
        // Each bar and its endpoint share a single, non-overlapping hit row.
        hits+=`<rect x="${left-50}" y="${py-pitch/2}" width="${X(q.duration)-left+56}" height="${pitch}" fill="transparent" data-rf-p="${q.index}"/>`;
      });
    });
    return full(W,H,svg+hits,'rf-latency',tr('逐项延迟与达成率','Latency and attainment'));
  }
  function render(ctx) {
    ctx.positions=[];
    return ctx.ui.view==='history'?history(ctx):ctx.ui.view==='latency'?latency(ctx):physical(ctx);
  }
  return {render,marker};
})();
