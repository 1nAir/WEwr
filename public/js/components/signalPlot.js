const number = Number.isFinite;
const dt = new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
export const stamp = t => t ? dt.format(t*1000) : '—';
export const midText = m => number(m)?m.toFixed(4).replace(/0$/,''):'—';
const level = t => ['↓↓','↓','•','↑','↑↑'][t+2] || '—';
const color = t => t>0?'#50dcab':t<0?'#ff7886':'#c9d3ec';
function lower(a,t) {
  let l=0,r=a.length;
  while(l<r) {const m=(l+r)>>1; if(a[m]<t) l=m+1; else r=m;}
  return l;
}

// Positions always use recorded seconds. A missing sample splits the path.
export function signalPlot(root,data,code,h,hours,{mini=false,onMarker,eventTs,onScrub,selectedMarker}={}) {
  const row=data.items[code], times=data.labels;
  if(!row || !times.length) {root.textContent='No observations';return;}
  const suffix=h.slice(0,-1), scores=row['s'+suffix], tiers=row['t'+suffix];
  const end=times.at(-1), from=hours?end-hours*3600:times[0], start=lower(times,from);
  const gaps=new Set(data.gaps), broken=new Set(row.mg);
  const markers=(row['m'+suffix]||[]).filter(r=>r[0]>=from);
  const zones=row['z'+suffix]?.filter(z=>z[1]>=from) || [];
  if (!row['z'+suffix]) {
    for(let i=start;i<times.length;i++) {
      const t=tiers[i], prev=tiers[i-1];
      if(!number(t) || !number(scores[i])) continue;
      const joined=i>0 && !gaps.has(i) && number(prev) && number(scores[i-1]);
      if(joined && t!==prev) markers.push([times[i],t?0:3,t,row.mid[i]]);
      if(t && joined && t===prev && zones.length) zones.at(-1)[1]=times[i];
      else if(t) zones.push([times[i],times[i],t]);
    }
  }
  let selected=times.length-1;
  let lastPhase=null;
  let lastW=0;
  const markerKey=m=>m?`${m[0]}:${m[1]}:${m[2]}`:'';
  let pickedKey=markerKey(selectedMarker);
  function syncSelect(pick) {
    if(!pick)return;
    const idx=pickedKey?markers.findIndex(m=>markerKey(m)===pickedKey):-1;
    pick.value=idx>=0?String(idx):'';
  }
  function draw() {
    const w=Math.max(220,root.clientWidth||320),height=mini?78:204,pad=mini?7:14;
    const left=mini?6:46,right=mini?w-6:w-36,range=right-left;
    lastW=w;
    const x=t=>left+range*(t-from)/Math.max(1,end-from);
    const prices=row.mid.slice(start).filter(number);
    for(const marker of markers) if(number(marker[3])) prices.push(marker[3]);
    const min=prices.length?Math.min(...prices):0,max=prices.length?Math.max(...prices):1;
    const bound=Math.max(1,...scores.slice(start).filter(number).map(Math.abs));
    const y=m=>min===max?height/2:pad+(height-2*pad)*(max-m)/(max-min);
    const sy=s=>height/2-(height/2-pad)*s/bound;
    const fmt=n=>n.toFixed(1);
    function path(values,project,price) {
      let d='',pen=false,dots='';
      for(let i=start;i<times.length;i++) {
        const v=values[i];
        if(!number(v)){pen=false;continue;}
        const px=fmt(x(times[i])),py=fmt(project(v));
        const move=!pen||gaps.has(i)||(price && broken.has(i));
        d+=(move?'M':'L')+px+' '+py;
        if(move && (!number(values[i+1])||gaps.has(i+1)||(price && broken.has(i+1)))) dots+=`<circle cx="${px}" cy="${py}" r="2.5"/>`;
        pen=true;
      }
      return `<g fill="${price?'#8dccff':'#efbc67'}">${dots}<path d="${d}" stroke="${price?'#8dccff':'#efbc67'}" fill="none" stroke-width="${price?1.9:1.35}" vector-effect="non-scaling-stroke"/></g>`;
    }
    const axis=mini?'':[0,.5,1].map(k=>{
      const yy=pad+k*(height-2*pad);
      return `<path d="M${left} ${yy}H${right}" stroke="#52607c" opacity=".35" stroke-dasharray="3 3"/>
        <text x="0" y="${yy+4}" fill="#8dccff">${prices.length && (max!==min || k===.5)?midText(max-k*(max-min)):''}</text>
        <text x="${w-3}" text-anchor="end" y="${yy+4}" fill="#efbc67">${fmt((1-2*k)*bound)}</text>`;
    }).join('');
    const dense=markers.length>range/5;
    const dots=markers.map(([t,k,v,m],i)=>{
      if(!number(m))return '';
      return `<g data-point="${i}" transform="translate(${fmt(x(t))} ${fmt(y(m))})" color="${color(v)}" fill="${color(v)}">
        <circle r="${dense?1.5:mini?2:3}" stroke="#161c29"/>${Math.abs(v)===2 && !dense?'<circle r="5" fill="none" stroke="currentColor" opacity=".6"/>':''}
        <circle r="${dense?4:8}" fill="transparent"/></g>`;
    }).join('');
    const empty=!prices.length?'No valid mid prices':times.length-start===1?'One observation':!zones.length?'No active signals':'';
    root.innerHTML=`${mini?'':'<div class="plot-key"><span>Mid ₿</span><span>Score</span></div>'}
      <svg class="signal-plot" viewBox="0 0 ${w} ${height}" ${mini?'aria-hidden="true"':'role="slider" tabindex="0" aria-label="Observation time"'} >
      ${zones.map(([a,b,v])=>`<rect x="${fmt(x(Math.max(from,a)))}" width="${fmt(Math.max(1,x(b)-x(Math.max(a,from))))}" height="${height}" fill="${color(v)}" opacity="${Math.abs(v)===2 ? .2 : .085}"/>`).join('')}
      <rect data-phase fill="#beb6ff" opacity=".16" height="${height}" width="0"/>
      ${axis}${mini?'':path(scores,sy,false)}${path(row.mid,y,true)}${dots}
      <path data-cursor stroke="#d6deef" opacity=".8" pointer-events="none"/></svg>
      ${mini?'':`<div class="plot-dates"><span>${stamp(from)}</span><span>${stamp(end)}</span></div>
      <div class="plot-readout"></div>
      ${empty?`<div class="plot-empty">${empty} ${onMarker && hours && hours<168?'<button class="action" data-widen>Show 7 days</button>':''}</div>`:''}`}`;
    if(mini)return;
    const svg=root.querySelector('svg'),readout=root.querySelector('.plot-readout');
    svg.setAttribute('aria-valuemin',start);svg.setAttribute('aria-valuemax',times.length-1);
    function show(i) {
      selected=Math.max(start,Math.min(times.length-1,i));
      i=selected;
      const s=scores[i],p=row.bp?.[i],t=times[i];
      svg.setAttribute('aria-valuenow',i);
      svg.querySelector('[data-cursor]').setAttribute('d',`M${x(t)} 0V${height}`);
      readout.innerHTML=`<time>${stamp(t)}</time><span>Mid <b>${midText(row.mid[i])}</b></span>
        <span>Score <b>${level(tiers[i])} ${number(s)?s.toFixed(2):'—'}</b></span>
        ${row.bp?`<div>Buy Pressure <b>${number(p)?p.toFixed(1)+'%':'—'}</b><i style="--bp:${number(p)?p:0}%"></i></div>`:''}`;
      svg.setAttribute('aria-valuetext',readout.innerText);
      onScrub?.(i<times.length-1);
    }
    const reset=()=>show(times.length-1);
    show(selected);
    if(lastPhase) {
      const [a,b]=lastPhase;
      const rect=svg.querySelector('[data-phase]');
      rect.setAttribute('x',x(Math.max(from,a)));
      rect.setAttribute('width',Math.max(0,x(b)-x(Math.max(from,a))));
      if(a>=from && times[lower(times,a)]!==a) {
        svg.querySelector('[data-cursor]').setAttribute('d',`M${x(a)} 0V${height}`);
        readout.textContent=stamp(a)+' · Signal between archived samples';
      }
    }
    svg.onkeydown=e=>{
      const i={ArrowLeft:selected-1,ArrowRight:selected+1,Home:start,End:times.length-1,Escape:times.length-1}[e.key];
      if(i!==undefined){e.preventDefault();show(i);}
      if(e.key==='Enter' && onMarker) {
        const mark=markers.find(m=>m[0]===times[selected]);
        if(mark)onMarker(mark);
      }
    };
    svg.onpointerdown=svg.onpointermove=e=>{
      const box=svg.getBoundingClientRect();
      const t=from+((e.clientX-box.left)*w/box.width-left)/range*(end-from);
      let i=lower(times,t);
      const missing=(gaps.has(i)||broken.has(i)) && times[i]!==t;
      if(i>start && (i===times.length || t-times[i-1]<times[i]-t))i--;
      if(missing && Math.abs(t-times[i])>900) {
        readout.textContent='Observation unavailable';svg.querySelector('[data-cursor]').removeAttribute('d');onScrub?.(true);return;
      }
      show(i);
    };
    svg.onpointerleave=e=>{if(e.pointerType==='mouse')reset();};
    svg.ondblclick=reset;
    if (onMarker) {
      svg.onclick=e=>{
        const point=e.target.closest('[data-point]');
        if(point) {
          const idx=Number(point.dataset.point);
          pickedKey=markerKey(markers[idx]);
          const pick=root.querySelector('select');
          if(pick) pick.value=String(idx);
          onMarker(markers[idx]);
        }
      };
      if(markers.length) {
        const pick=document.createElement('select');
        pick.setAttribute('aria-label','Historical signal');
        pick.innerHTML='<option value="">Select a historical signal</option>'+markers.map(([t,k,v],i)=>
          `<option value="${i}">${stamp(t)} · ${level(v)} ${['Regular','Strong','Level change','Faded'][k]}</option>`).reverse().join('');
        syncSelect(pick);
        pick.onchange=()=>{
          if(pick.value) {
            const idx=Number(pick.value);
            pickedKey=markerKey(markers[idx]);
            onMarker(markers[idx]);
          } else {
            pickedKey='';
          }
        };
        root.append(pick);
      }
    }
    return (a,b,marker)=>{
      if(marker!==undefined) {
        pickedKey=marker?markerKey(marker):'';
        syncSelect(root.querySelector('select'));
      }
      lastPhase=[a,b];
      const rect=svg.querySelector('[data-phase]');
      rect.setAttribute('x',x(Math.max(from,a)));
      rect.setAttribute('width',Math.max(0,x(b)-x(Math.max(from,a))));
      if(a>=from && times[lower(times,a)]===a) show(lower(times,a));
      else if(a>=from) {
        svg.querySelector('[data-cursor]').setAttribute('d',`M${x(a)} 0V${height}`);
        readout.textContent=stamp(a)+' · Signal between archived samples';
      }
    };
  }
  if(eventTs && times[lower(times,eventTs)]===eventTs) selected=lower(times,eventTs);
  let hl=draw();
  if(root._plotRO) root._plotRO.disconnect();
  if(typeof ResizeObserver==='function') {
    root._plotRO=new ResizeObserver(()=>{
      if(!root.isConnected){root._plotRO.disconnect();root._plotRO=null;return;}
      const nw=Math.max(220,root.clientWidth||320);
      if(Math.abs(nw-lastW)>=12) hl=draw();
    });
    root._plotRO.observe(root);
  }
  return mini?undefined:(a,b,marker)=>hl?.(a,b,marker);
}
