import { store } from '../store.js';
import { ForecastHistoryChart } from '../components/forecastHistoryChart.js';
import { escapeHtml, timeAgo, formatPrice, formatPPPrice, formatInt } from '../utils/format.js';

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
    this.root.onclick = e => this.handle(e.target.closest('button'));
  }
  async init() {
    this.data = await store.fetchSlice('summary.json');
    this.codes = Object.keys(this.data.items);
    this.selected = new Set(this.codes.filter(c => store.prefs.favorites.includes(c)));
    this.editing = !this.selected.size;
    this.render();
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
  handle(button) {
    if (!button) return;
    const {edit,pick,remove,show} = button.dataset;
    if (edit != null) {
      if (this.editing) store.save({favorites:[...this.selected]});
      this.editing = !this.editing;
      this.render();
    } else if (pick) {
      if (this.selected.has(pick)) this.selected.delete(pick);
      else this.selected.add(pick);
      button.setAttribute('aria-pressed',String(this.selected.has(pick)));
      button.querySelector('span').textContent = this.selected.has(pick)?'★':'☆';
    } else if (remove) {
      this.selected.delete(remove);
      store.save({favorites:[...this.selected]});
      this.editing = !this.selected.size;
      this.render();
    } else if (show != null) this.toggleHistory(show);
  }
  async toggleHistory(code) {
    const box = this.root.querySelector('.signal-history');
    const btn = this.root.querySelector('[data-show=""]');
    const opening = box.hidden || !!code;
    box.hidden = !opening;
    btn.setAttribute('aria-expanded',String(opening));
    btn.textContent = opening ? 'Hide Signal History' : 'Show Signal History';
    if (!opening) {
      this.chart?.destroy();
      this.chart = null;
      box.replaceChildren();
      return;
    }
    if (this.chart) this.chart.selectItem(code);
    else {
      box.textContent = 'Loading history…';
      try {
        const data = await store.fetchSlice('analytics_history.json');
        if (!box.isConnected || box.hidden || this.chart) return;
        const items = Object.fromEntries(Object.entries(data.items).filter(([key])=>this.selected.has(key)));
        this.chart = new ForecastHistoryChart({mountEl:box, initialItem:code || this.active});
        this.chart.setData({...data,items});
      } catch {
        box.textContent = 'Signal history unavailable. Close and reopen to retry.';
      }
    }
    box.scrollIntoView({block:'start'});
  }
  render() {
    this.chart?.destroy();
    this.chart = null;
    this.root.innerHTML = `<section class="review-panel watchlist">
      <div class="tool-row">
        <h2>★ My Market</h2>
        <a class="watch-events" href="#analytics/events">Events ↗</a>
        <button class="action" data-edit>${this.editing?'Done':'Edit favorites'}</button>
      </div>
      <p class="sources"></p>
      ${this.editing ? `<p>Choose the items you want to watch on this device.</p>
        <div class="pick-grid">${this.codes.map(c=>`<button class="action" data-pick="${escapeHtml(c)}" aria-pressed="${this.selected.has(c)}">
          <span>${this.selected.has(c)?'★':'☆'}</span> ${escapeHtml(store.getItemMeta(c).name)}</button>`).join('')}</div>` :
        this.selected.size ? `<div class="watch-grid column-labels"><span>Item</span><span>Bid / Ask</span><span>Spread</span><span>24h</span></div>
        ${[...this.selected].map(code=>this.row(code)).join('')}
        <button class="action" data-show="" aria-expanded="false">Show Signal History</button>` :
        '<p>No favorites yet. Use Edit favorites to begin.</p>'}
      </section><div class="signal-history" hidden></div>`;
    this.updateFreshness();
    this.root.querySelectorAll('details').forEach(el=>el.ontoggle=()=>{
      if (el.open) {
        this.active = el.dataset.item;
        this.chart?.selectItem(this.active);
      }
    });
  }
  row(code) {
    const it = this.data.items[code], meta = store.getItemMeta(code);
    const wall = it.wall, id = encodeURIComponent(code);
    const link = (path,title) => `<a class="drawer-quick-link" href="#${path}?item=${id}">${title} ↗</a>`;
    const quote = (name,side) => `<div>${name} <b>${formatPrice(it[side])}</b>
      <small>${it[side+'_top1_qty']==null?'—':formatInt(it[side+'_top1_qty'])} pcs</small></div>`;
    return `<details data-item="${id}"><summary class="watch-grid">
      <strong><img src="assets/${id}.webp" alt="">${escapeHtml(meta.name)}</strong>
      <span><b class="text-buy">${formatPrice(it.bid)}</b><br><b class="text-sell">${formatPrice(it.ask)}</b></span>
      <span>${Number.isFinite(it.spread_pct) ? it.spread_pct.toFixed(2)+'%' : '—'}</span><span>${signal(it.f24)}</span></summary>
      <div class="watch-card">
        <div class="pick-grid">${quote('Sell now (Bid)','bid')}${quote('Buy now (Ask)','ask')}</div>
        <p>Buy pressure ${pct(it.bp_h1)} · ${wall?`${wall.side} wall ${formatInt(wall.btc)} ₿ ~${wall.clear_hrs}h`:'Wall —'}</p>
        <div>Sell now ${delta(it.bid_vs_vwap_pct)} · Buy now ${delta(it.ask_vs_vwap_pct)} vs 24h VWAP</div>
        <p>Compares quotes with the average trade price. Excludes trading costs.</p>
        <div class="pick-grid"><div>6h ${signal(it.f6)}</div><div>24h ${signal(it.f24)}</div></div>
        ${meta.pp>0 ? `<p>Fast / Own ${formatPPPrice(it.min_pp)} / ${formatPPPrice(it.max_pp)} ₿/PP · 3d Supply ΔPP ${delta(it.delta_pp_72h_pct)}</p>`:''}
        <div class="drawer-cross-links">${link('market/orderbook','Order Book')}${link('market/trades','Trades')}
          ${link('analytics/signals','Analytics')}${meta.pp>0?link('profitability','Profitability'):''}
          <button class="drawer-quick-link" data-show="${id}">History ↓</button>
          <button class="drawer-quick-link" data-remove="${id}">★ Remove</button></div>
      </div></details>`;
  }
}
