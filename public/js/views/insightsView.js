import { store } from '../store.js';
import { insightFiles } from '../contracts.js';
import { keepPlace } from '../utils/dom.js';
import { escapeHtml } from '../utils/format.js';
import { tier } from './favoritesView.js';

const date = ts => new Date(ts*1000).toLocaleDateString('en-GB',{day:'numeric', month:'short',year:'numeric'});
const clock = ts => new Date(ts*1000).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
const name = code => escapeHtml(store.getItemMeta(code).name);
const option = (key,label) => `<option value="${escapeHtml(key)}">${label}</option>`;
function day(ts) {
  const today=new Date(), yesterday=new Date();
  yesterday.setDate(today.getDate()-1);
  const d=date(ts);
  return d===date(+today/1000)?'':d===date(+yesterday/1000)?'Yesterday':d;
}

export function aggregate(data,{item,period,horizon,side,threshold},strength) {
  const items=data.periods[period].items;
  const codes=item==='all_items'?Object.keys(items):data.groups[item] || [item];
  let n=0,pending=0,missing=0,w=0,a=0,later=0;
  for (const code of codes) for (const s of side==='both'?['bull','bear']:[side]) {
    const cell=items[code][horizon][s][strength];
    const [count,p,m]=cell.c;
    n+=count; pending+=p; missing+=m;
    if (!count) continue;
    const [first,against,reversed]=cell.t[threshold];
    w+=first; a+=against; later+=reversed;
  }
  return {n,pending,missing,w,a,later};
}

export class InsightsView {
  constructor(key) {
    this.root=document.getElementById('subview-'+key);
    this.key=key;
    this.isEvents=key==='events';
    this.state={item:'all_items',period:'30d',horizon:this.isEvents?'all':'6h',scope:'all',side:'both',threshold:'4',strength:'regular'};
    this.limit=150;
    this.root.onchange=e=>{
      this.state[e.target.name]=e.target.value;
      this.limit=150;
      this.render(e.target.name);
    };
    this.root.onclick=e=>{
      if(e.target.closest('[data-all-events]')) {
        Object.assign(this.state,{scope:'all',item:'all_items',horizon:'all'});
        this.render('scope');
      }
      const link=e.target.closest('.event-entry a');
      if (link) this.returnTo={y:window.scrollY,href:link.hash};
      if (e.target.closest('[data-more]')) {
        const old=this.limit;
        this.limit+=150;
        this.render();
        this.root.querySelectorAll('.event-row')[old]?.focus({preventScroll:true});
      }
      const btn=e.target.closest('[data-strength]');
      if (btn) {
        this.state.strength=btn.dataset.strength;
        this.render();
        this.root.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
      }
      if (e.target.closest('[data-broaden]')) {
        Object.assign(this.state,{period:'all',item:'all_items',side:'both'});
        this.render('item');
      }
    };
  }
  async init() {
    this.data=await store.fetchSlice(insightFiles[this.key]+'.json');
    if (this.isEvents && store.eventsDefaultScope === 'favorites') {
      store.eventsDefaultScope = null;
      if (store.prefs.favorites.length) {
        this.state.scope = 'favorites';
        this.limit = 150;
      }
    }
    this.render();
  }
  refresh(data) {
    this.data=data;
    keepPlace(this.root,()=>this.render());
  }
  render(focus) {
    this.root.innerHTML=this.isEvents?this.events():this.results();
    for (const el of this.root.querySelectorAll('select')) {
      el.value=this.state[el.name];
      if(el.name===focus) el.focus({preventScroll:true});
    }
  }
  results() {
    const {period,item,strength,horizon}=this.state;
    const block=this.data.periods[period];
    const keys=Object.keys(block.items).sort((a,b)=>name(a).localeCompare(name(b)));
    const favorite=k=>store.prefs.favorites.includes(k);
    const options=list=>list.map(k=>option(k,name(k))).join('');
    const fav=keys.filter(favorite);
    const regular=aggregate(this.data,this.state,'regular'),strong=aggregate(this.data,this.state,'strong');
    const {n,w,a,later,pending,missing}=strength==='regular'?regular:strong;
    const percent=v=>n?(100*v/n).toFixed(1)+'%':'—';
    const cols=[['With first',w,'text-buy'],['No crossing',n-w-a,''],['Against first',a,'text-sell']];
    return `<section class="review-panel way">
      <div class="tool-row"><div><h2>Which way first?</h2><div class="way-coverage">${date(block.coverage_start_ts)} – ${date(block.coverage_end_ts)}${block.retention_limited?' · Limited by retention':''}</div></div><select aria-label="Period" name="period"><option value="7d">7D</option><option value="30d">30D</option><option value="all">All</option></select></div>
      <div class="way-controls">
      <label>${keys.includes(item)?`<img width="22" height="22" alt="" src="assets/${encodeURIComponent(item)}.webp">`:''}
        <select name="item" aria-label="Item">
        ${option('all_items','All items')+option('raw','Raw materials')+option('craft','Craft')+option('cases','Cases &amp; Scraps')}
        ${fav.length?`<optgroup label="★ Favorites">${options(fav)}</optgroup>`:''}
        <optgroup label="Items">${options(keys.filter(k=>!favorite(k)))}</optgroup></select></label>
        <select name="horizon" aria-label="Horizon"><option>6h</option><option>24h</option></select>
        <select name="side" aria-label="Direction"><option value="both">Bull &amp; Bear</option><option value="bull">Bull</option><option value="bear">Bear</option></select>
        <select name="threshold" aria-label="Mid movement">${this.data.thresholds.map((v,i)=>option(String(i),'±'+v/10+'%')).join('')}</select>
      </div>
      <div class="segments">${[['regular','Regular',regular],['strong','Strong',strong]].map(([k,label,r])=>
        `<button data-strength="${k}" aria-pressed="${strength===k}">${label} · ${r.n}</button>`).join('')}</div>
      ${n?`<div class="ratio">${cols.map(([,v])=>`<i style="width:${v*100/n}%"></i>`).join('')}</div>`:''}
      <div class="way-columns">${cols.map(([label,v,cls])=>`<div>${label}<b class="${cls}">${percent(v)}</b>${n?v:'—'}</div>`).join('')}</div>
      ${n?`<div class="way-safe">No adverse crossing <b>${percent(n-a-later)}</b></div>
      <p>${n-a-later} of ${n} avoided the opposite threshold throughout ${horizon}. ${later} went with the signal first and crossed against it later.</p>
      ${n<30?'<span class="sample">Small sample</span>':''}`:
      '<p>No completed signals for this selection.</p><button class="action" data-broaden>Show all items and dates</button>'}
      <details><summary>How this works</summary>
      <p>${pending} Pending · ${missing} Missing · Model since ${date(Number(this.data.model_version))}</p>
      <p>Regular starts at one arrow. Strong starts at two arrows or the first upgrade in a run. Each has its own starting mid price and clock. Their windows may overlap.</p>
      <p>We track which boundary the sampled mid price reaches first. No crossing means neither boundary was observed. Missing or unfinished paths are excluded. Small thresholds may coincide because of the price tick.</p>
      <p>Mid is halfway between Bid and Ask. Spread, fees, size and execution are excluded. Avoiding a crossing does not guarantee a profit.</p></details></section>`;
  }
  events() {
    const {scope,horizon,item}=this.state;
    const all=horizon==='all';
    if(all) store.markRead(this.data);
    const list=this.data.events.filter(e=>(item==='all_items'||e.item===item) && (scope==='all'||store.prefs.favorites.includes(e.item)) &&
      (all || e.hot_vol || e.changes.some(c=>c.horizon===horizon)));
    const event=e=>{
      if(all && e.changes.length>1) {
        const [first,...rest]=e.changes;
        const firstUrl=`#analytics/signals?item=${encodeURIComponent(e.item)}&horizon=${first.horizon}&ts=${e.ts}`;
        const subRows=rest.map((c,idx)=>{
          const subUrl=`#analytics/signals?item=${encodeURIComponent(e.item)}&horizon=${c.horizon}&ts=${e.ts}`;
          const extra=idx===rest.length-1 && e.hot_vol?`<br>Hot Vol ${Number(e.hot_vol.vol_spike_x)}×`:'';
          return `<a class="event-row-sub" href="${subUrl}"><span></span><span></span><span>${c.horizon} ${tier(c.from_tier)} → ${tier(c.to_tier)}${extra}</span>↗</a>`;
        }).join('');
        return `<div class="event-entry"><a class="event-row" href="${firstUrl}"><time title="${date(e.ts)}"><small>${day(e.ts)}</small>${clock(e.ts)}</time>
          <strong>${name(e.item)}</strong><span>${first.horizon} ${tier(first.from_tier)} → ${tier(first.to_tier)}</span>↗</a>${subRows}</div>`;
      }
      const model=all?e.changes[0]?.horizon||'24h':horizon;
      const url=`#analytics/signals?item=${encodeURIComponent(e.item)}&horizon=${model}&ts=${e.ts}`;
      const other=all?[]:e.changes.filter(c=>c.horizon!==horizon);
      const lines=e.changes.filter(c=>all||c.horizon===horizon).map(c=>`${c.horizon} ${tier(c.from_tier)} → ${tier(c.to_tier)}`);
      if(e.hot_vol) lines.push(`Hot Vol ${Number(e.hot_vol.vol_spike_x)}×`);
      return `<div class="event-entry"><a class="event-row" href="${url}"><time title="${date(e.ts)}"><small>${day(e.ts)}</small>${clock(e.ts)}</time>
        <strong>${name(e.item)}</strong><span>${lines.join('<br>')}</span>↗</a>
        ${other.length?`<details><summary>Other horizon</summary>${other.map(c=>`<a href="${url.replace('horizon='+model,'horizon='+c.horizon)}">${c.horizon} ${tier(c.from_tier)} → ${tier(c.to_tier)} ↗</a>`).join('')}</details>`:''}</div>`;
    };
    return `<section class="review-panel"><div class="tool-row"><h2>Last 24 hours</h2><span>${list.length} events</span></div>
      <div class="events-filters"><select name="scope" aria-label="Watchlist"><option value="all">All</option><option value="favorites">★ Favorites</option></select>
      <select name="horizon" aria-label="Model horizon"><option value="all">All horizons</option><option value="6h">6h model</option><option value="24h">24h model</option></select>
      <select name="item" aria-label="Item">${option('all_items','All items')+Object.keys(store.meta.items).map(c=>option(c,name(c))).join('')}</select></div>
      ${!this.data.hot_vol_events_since_ts?'<p>Hot Vol history is not available yet.</p>':`<p>Hot Vol tracked since ${date(this.data.hot_vol_events_since_ts)}</p>`}
      ${list.slice(0,this.limit).map(event).join('') || (scope==='favorites' && !store.prefs.favorites.length?'<a class="action" href="#favorites">Choose favorites</a>':'<p>No events for this selection.</p><button class="action" data-all-events>Show all events</button>')}
      ${list.length>this.limit?'<button class="action" data-more>Show more (+150)</button>':''}</section>`;
  }
}
