import { store } from '../store.js';
import { escapeHtml } from '../utils/format.js';
import { duration, delta, pct, tier } from './favoritesView.js';

const date = ts => new Date(ts*1000).toLocaleDateString('en-GB',{day:'numeric', month:'short',year:'numeric'});
const clock = ts => new Date(ts*1000).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const small = n => n < 30 ? '<span class="sample">Small sample</span>' : '';
const name = code => escapeHtml(store.getItemMeta(code).name);
const option = (key,label) => `<option value="${escapeHtml(key)}">${label}</option>`;
const counts = r => `${r.match} Match · ${r.flat} Flat · ${r.miss} Miss`;
const gaps = r => `${r.pending} Pending · ${r.missing} Missing`;
function breakdown(block) {
  return `<div class="results-grid column-labels"><span>Level</span><span>Match</span><span>+ Flat</span><span>Mid Δ%</span></div>` +
    [2,1,-1,-2].map(n => {
      const r = block.levels[n], sign = r.median_move_pct*n;
      return `<details><summary class="results-grid">
        <span>${tier(n)} ${Math.abs(n)===2?'Strong':n>0?'Bull':'Bear'}</span>
        <span>${pct(r.match_pct)}</span><span>${pct(r.match_plus_flat_pct)}</span>
        <span class="${sign>0?'text-buy':sign<0?'text-sell':''}">${delta(r.median_move_pct)}</span></summary>
        <p>${counts(r)} · ${gaps(r)} ${small(r.n)}</p>
        <p>Match ${r.match}/${r.n} · Match + Flat ${r.match+r.flat}/${r.n}</p></details>`;
    }).join('');
}
function faded(f) {
  const n = f.with_signal + f.against_signal;
  return `<details class="review-panel"><summary>After signal faded</summary>
    <div class="fade-stats"><span class="text-buy">${f.with_signal} With signal</span>
    <span class="text-sell">${f.against_signal} Against</span><span>${f.waiting} Waiting</span></div>
    <p>${n?`${pct(f.with_share_pct)} with signal · ${duration(f.median_wait_sec)} median wait · `:''}${f.interrupted} Interrupted ${small(n)}</p>
    <p>First observed mid-price move after a signal faded while price stayed flat. Later signals may occur. Open cases are shown separately.</p>
    <p>Only completed cases count toward the share and median wait. The median does not predict how long your trade will take.</p>
    ${f.incomplete_coverage?'<p>Incomplete historical coverage</p>':''}</details>`;
}
export class InsightsView {
  constructor(key) {
    this.root = document.getElementById('subview-'+key);
    this.isEvents = key === 'events';
    this.state = {item:'all_items',period:'30d',horizon:this.isEvents?'all':'24h',scope:'all'};
    this.limit = 150;
    this.root.onchange = e => {
      const key = e.target.name;
      this.state[key] = e.target.value;
      this.limit = 150;
      this.render(key);
    };
    this.root.onclick = e => {
      if (e.target.closest('[data-more]')) {
        this.limit += 150;
        this.render();
      }
    };
  }
  async init() {
    this.data = await store.fetchSlice('analytics_results.json');
    this.render();
  }
  render(focus) {
    this.root.innerHTML = this.isEvents ? this.events() : this.results();
    for (const el of this.root.querySelectorAll('select')) {
      el.value = this.state[el.name];
      if (el.name===focus) el.focus({preventScroll:true});
    }
  }
  results() {
    const {period,item,horizon} = this.state;
    const data = this.data.periods[period];
    if (!data) return '<p>Results will appear after the first observations.</p>';
    const keys = Object.keys(data.items).filter(k=>k!=='all_items');
    const favorites = keys.filter(k=>store.prefs.favorites.includes(k));
    const options = list => list.map(k=>option(k,name(k))).join('');
    const group = data.items[item][horizon], r = group.new_direction.all_signals;
    const width = n=>100*n/Math.max(1,r.n);
    return `<div class="review-stack"><section class="review-panel">
      <div class="tool-row"><select name="item" aria-label="Item">
        ${option('all_items','All Items')}
        ${favorites.length?`<optgroup label="★ Favorites">${options(favorites)}</optgroup>`:''}
        <optgroup label="Items">${options(keys.filter(k=>!favorites.includes(k)))}</optgroup></select>
        <select name="horizon" aria-label="Model horizon"><option>6h</option><option>24h</option></select></div>
      <details class="coverage"><summary>${period.toUpperCase()} · ${date(data.coverage_start_ts)} – ${date(data.coverage_end_ts)} · ${escapeHtml((data.model_version||'').split('_')[0])}</summary>
        <select name="period" aria-label="Period">${['7d','30d','all'].map(k=>option(k,k.toUpperCase())).join('')}</select>
        ${data.retention_limited?'Limited to retained history (180 days max)':''}</details>
      <div class="pick-grid big-stat">
        <div>Match<strong>${pct(r.match_pct)}</strong>${r.match} / ${r.n}</div>
        <div>Match + Flat<strong>${pct(r.match_plus_flat_pct)}</strong>${r.match+r.flat} / ${r.n}</div>
      </div>
      <div class="ratio"><i style="width:${width(r.match)}%"></i><i style="width:${width(r.flat)}%"></i><i style="width:${width(r.miss)}%"></i></div>
      <div>${counts(r)}</div><p>${gaps(r)} ${small(r.n)}</p>
      <div>Median move toward signal <strong>${delta(r.median_signed_move_pct)}</strong></div>
      <p>Based on mid-price movement. Spread, order size and queue position are excluded.</p>
      </section><section class="review-panel"><h3>New direction</h3>
      <p>First signal after Neutral or a reversal. Flat includes moves within ±0.001%.</p>
      ${breakdown(group.new_direction)}</section>
      ${faded(group.after_fade)}
      <details class="review-panel"><summary>By level change</summary><p>Includes strengthening and weakening signals.</p>
      ${breakdown(group.level_change)}</details></div>`;
  }
  events() {
    const {scope,horizon} = this.state;
    const all = horizon === 'all';
    if (all) store.markRead(this.data);
    const list = this.data.events.filter(e =>
      (scope==='all' || store.prefs.favorites.includes(e.item)) &&
      (all || e.changes.some(c=>c.horizon===horizon)));
    const event = e => {
      const model = all ? e.changes[0]?.horizon || '24h' : horizon;
      const url = `#analytics/signals?item=${encodeURIComponent(e.item)}&horizon=${model}&ts=${e.ts}`;
      const lines = e.changes.map(c=>`${c.horizon} ${tier(c.from_tier)} → ${tier(c.to_tier)}`);
      if (e.hot_vol) lines.push(`Hot Vol ${e.hot_vol.vol_spike_x}×`);
      return `<a class="event-row" href="${url}"><time title="${date(e.ts)}">${clock(e.ts)}</time>
        <strong>${name(e.item)}</strong><span>${lines.join('<br>')}</span>↗</a>`;
    };
    return `<section class="review-panel"><div class="tool-row"><h2>Last 24 hours</h2><span>${list.length} events</span></div>
      <div class="tool-row"><select name="scope" aria-label="Watchlist"><option value="all">All</option><option value="favorites">★ Favorites</option></select>
      <select name="horizon" aria-label="Model horizon"><option value="all">All horizons</option><option value="6h">6h model</option><option value="24h">24h model</option></select></div>
      ${!this.data.hot_vol_events_since_ts?'<p>Hot Vol history is not available yet.</p>':`<p>Hot Vol tracked since ${date(this.data.hot_vol_events_since_ts)}</p>`}
      ${list.slice(0,this.limit).map(event).join('') || '<p>No events for this selection.</p>'}
      ${list.length>this.limit?'<button class="action" data-more>Show more (+150)</button>':''}</section>`;
  }
}
