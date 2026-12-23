import { store } from '../store.js';
import { keepPlace } from '../utils/dom.js';
import { signalPlot } from '../components/signalPlot.js';
import { escapeHtml, timeAgo, formatPrice, formatPPPrice, formatInt, formatSpreadPct } from '../utils/format.js';

export const delta = n => Number.isFinite(n) ? `${n > 0 ? '+' : ''}${n.toFixed(2)}%` : '—';
export const pct = n => Number.isFinite(n) ? n + '%' : '—';
export const tier = n => n == null ? '—' : ['↓↓','↓','•','↑','↑↑'][n + 2] || '—';
export function duration(s) {
  if (!Number.isFinite(s)) return '—';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm';
  return m < 1440 ? `${Math.floor(m/60)}h ${m%60}m` : `${Math.floor(m/1440)}d ${Math.floor(m/60)%24}h`;
}
export function age(f, type='tier') {
  return (f[type+'_age_lower_bound'] ? '≥' : '') + duration(f[type+'_age_sec']);
}
function signal(f) {
  if (!f || f.tier == null) return '—';
  return `<b class="${f.tier>0?'text-buy':f.tier<0?'text-sell':'text-muted'}">${tier(f.tier)}
    ${Number.isFinite(f.score) ? (f.score>0?'+':'') + f.score.toFixed(2) : '—'}</b>
    ${f.tier?`<small>${age(f)}</small>`:''}`;
}
export class FavoritesView {
  constructor() {
    this.root = document.getElementById('view-favorites');
    this.horizon='6h';
    this.hours=24;
    this.open=new Set();
    this.root.onclick=e=>{
      if (e.target.closest('.watch-events')) {
        if (this.selected.size) store.eventsDefaultScope = 'favorites';
        return;
      }
      const card=e.target.closest('.market-card');
      const btn=e.target.closest('button');
      if(btn)this.handle(btn);
      else if(card && !card.classList.contains('expanded'))this.handle(card.querySelector('[data-show]'));
    };
  }
  async init() {
    this.request=null;
    this.series=null;
    this.data = await store.fetchSlice('summary.json');
    this.codes = Object.keys(this.data.items);
    this.selected = new Set(store.prefs.favorites.filter(c=>this.codes.includes(c)));
    this.editing = !this.selected.size;
    this.render();
  }
  async refresh(data) {
    if(this.editing || !this.selected.size) {
      this.data=data;
      this.series=null;
      return;
    }
    let pair;
    try { pair=await store.paired('summary.json','watchlist_history.json',data); }
    catch { return; }
    [this.data,this.series]=pair;
    keepPlace(this.root,()=>this.render());
  }
  updateFreshness() {
    const box = this.root.querySelector('.sources');
    if (!box) return;
    const ts = this.data.timestamps;
    const market = [ts.orderbook,ts.analytics,ts.trades];
    box.innerHTML = [['Market',market.every(Boolean) ? Math.min(...market) : null,3600],
      ['Companies',ts.companies,21600]].map(([label,t,limit]) =>
      `<span class="${!t || Date.now()/1000-t>limit?'text-btc':''}">${label} · ${timeAgo(t)}</span>`).join(' ');
  }
  notice() {
    this.root.querySelector('[data-storage]').textContent=store.sessionOnly?'Saved for this session only. Device storage unavailable.':'';
  }
  handle(button) {
    if (!button) return;
    const {edit,pick,remove,show} = button.dataset;
    if (edit != null) {
      this.request=null;
      this.editing = !this.editing;
      this.render();
    } else if (pick) {
      if (this.selected.has(pick)) this.selected.delete(pick);
      else this.selected.add(pick);
      store.save({favorites:[...this.selected]});
      this.root.querySelector('[data-total]').textContent=this.selected.size;
      this.notice();
      button.setAttribute('aria-pressed',String(this.selected.has(pick)));
      button.querySelector('span').textContent = this.selected.has(pick)?'★':'☆';
    } else if (remove) {
      this.selected.delete(remove);
      this.open.delete(remove);
      store.save({favorites:[...this.selected]});
      this.editing = !this.selected.size;
      this.render();
    } else if (show) {
      if(this.open.has(show))this.open.delete(show);
      else this.open.add(show);
      const card=button.closest('.market-card');
      const open=this.open.has(show);
      card.classList.toggle('expanded',open);
      button.setAttribute('aria-expanded',String(open));
      button.querySelector('[data-caret]').textContent=open?'⌃':'⌄';
      card.querySelector('[id]').hidden=!open;
      if(!open) {
        const tag=card.querySelector('.market-now-tag');
        if(tag)tag.hidden=true;
      }
      this.plot(card);
      if(open && card.getBoundingClientRect().bottom>innerHeight) card.scrollIntoView({block:'start'});
    } else if (button.hasAttribute('data-retry')) this.history();
    else if (button.dataset.hours || button.dataset.horizon) {
      if(button.dataset.hours)this.hours=Number(button.dataset.hours);
      else this.horizon=button.dataset.horizon;
      this.render();
    }
  }
  async history() {
    if (!this.selected.size || this.editing || this.series || this.request) return;
    const token=this.request=Symbol();
    try {
      const [base,series]=await store.paired('summary.json','watchlist_history.json',this.data,{
        onRetry:()=>{
          if(token===this.request) {
            const target=this.root.querySelector('.watch-status');
            if(target)target.textContent='Updating price history…';
          }
        },
      });
      if(token!==this.request)return;
      this.request=null;
      this.data=base;
      this.series=series;
      this.render();
    } catch (err) {
      if(token!==this.request)return;
      this.request=null;
      const target=this.root.querySelector('.watch-status');
      if(target)target.innerHTML=err?.code==='SNAPSHOT_CHANGED'
        ?'Market snapshot is updating. <button class="action" data-retry>Retry price history</button>'
        :'<button class="action" data-retry>Retry price history</button>';
    }
  }
  plot(card) {
    const code=card.dataset.item, box=card.querySelector('.price-view');
    if(!this.series)return;
    const tag=card.querySelector('.market-now-tag');
    signalPlot(box,this.series,code,this.horizon,this.hours,{
      mini:!card.classList.contains('expanded'),
      onScrub:isPast=>{if(tag)tag.hidden=!isPast;},
    });
  }
  render() {
    const focus=this.root.contains(document.activeElement)?document.activeElement.dataset:null;
    const segment=(key,list,current)=>`<div class="segments" role="group" aria-label="${key==='hours'?'Chart range':'Forecast horizon'}"><small>${key==='hours'?'Range':'Signal'}</small>${list.map(([value,label])=>`<button data-${key}="${value}" aria-pressed="${value===current}">${label}</button>`).join('')}</div>`;
    this.root.innerHTML=`<section class="review-panel watchlist">
      <div class="tool-row"><h2>★ My Market <small data-total>${this.selected.size}</small></h2><a class="watch-events" href="#analytics/events">Events ↗</a>
        <button class="action" data-edit>${this.editing?'Done':'Edit'}</button></div>
      <div class="sources"></div><small role="status" data-storage></small>
      ${this.editing ? `<p>Choose items to watch on this device.</p><div class="pick-grid">
        ${this.codes.map(c=>`<button class="action" data-pick="${escapeHtml(c)}" aria-pressed="${this.selected.has(c)}">
          <span>${this.selected.has(c)?'★':'☆'}</span><img src="assets/${encodeURIComponent(c)}.webp" width="21" height="21" alt="">
          ${escapeHtml(store.getItemMeta(c).name)}</button>`).join('')}</div>`:
      this.selected.size ? `<div class="watch-tools">
        ${segment('horizon',[['6h','6h'],['24h','24h']],this.horizon)}
        ${segment('hours',[[24,'24H'],[72,'3D'],[168,'7D']],this.hours)}</div>
        <div class="watch-status">${this.series?'':'Loading history…'}</div>
        <div class="market-cards">${[...this.selected].map(code=>this.row(code)).join('')}</div>`:
        '<p>No favorites yet. Use Edit favorites to begin.</p>'}</section>`;
    this.updateFreshness();
    this.notice();
    this.root.querySelectorAll('.market-card').forEach(el=>this.plot(el));
    for (const key of ['edit','horizon','hours','show']) if(focus?.[key]!=null)
      this.root.querySelector(`[data-${key}="${CSS.escape(focus[key])}"]`)?.focus({preventScroll:true});
    this.history();
  }
  row(code) {
    const it=this.data.items[code], meta=store.getItemMeta(code),id=encodeURIComponent(code);
    const expanded=this.open.has(code);
    const link=(path,title)=>`<a class="drawer-quick-link" href="#${path}?item=${id}">${title} ↗</a>`;
    const wall=side=>{
      const w=it.walls[side];
      return w?`${formatInt(w[0])} ₿ · ${Number.isFinite(w[1])?'~'+w[1]+'h':'—'}`:'—';
    };
    const metric=(label,value)=>`<div><small>${label}</small>${value}</div>`;
    return `<article data-item="${id}" class="market-card ${expanded?'expanded':''}">
      <button class="market-head" data-show="${id}" aria-expanded="${expanded}" aria-controls="detail-${id}">
        <span title="${escapeHtml(meta.name)}"><img src="assets/${id}.webp" alt="">${escapeHtml(meta.short||meta.name)}</span>
        <span>Spread ${formatSpreadPct(it.bid,it.ask,it.spread_pct)} <b data-caret>${expanded?'⌃':'⌄'}</b></span>
      </button>
      <div class="market-pair"><span>Best Bid <b class="text-buy">${formatPrice(it.bid)}</b></span>
        <span>Best Ask <b class="text-sell">${formatPrice(it.ask)}</b></span></div>
      <div class="price-view"></div>
      <div class="market-pair market-signals"><span class="market-sig-left"><span class="market-now-tag" hidden>Now</span><span>6h ${signal(it.f6)}</span></span><span>24h ${signal(it.f24)}</span></div>
      <div id="detail-${id}" ${expanded?'':'hidden'}>
        <div class="market-extra">
          ${metric('Bid wall',wall('bid'))}${metric('Ask wall',wall('ask'))}
          ${metric('Bid vs 24h VWAP',delta(it.bid_vs_vwap_pct))}${metric('Ask vs 24h VWAP',delta(it.ask_vs_vwap_pct))}
          ${meta.pp>0?metric('Fast ₿/PP',formatPPPrice(it.min_pp))+metric('Own ₿/PP',formatPPPrice(it.max_pp)):''}
        </div>
        <div class="drawer-cross-links">${link('market/orderbook','Order Book')}${link('market/trades','Trades')}
          ${link('analytics/signals','Analytics')}${meta.pp>0?link('profitability','Profitability'):''}
          <button class="drawer-quick-link watch-remove" data-remove="${id}">★ Remove</button></div>
      </div></article>`;
  }
}
