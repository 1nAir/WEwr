import { store } from '../store.js';
import { insightFiles, latestMid } from '../contracts.js';
import { aggregate, importantEvents, singleStep, usually } from '../utils/insights.js';
import { keepPlace } from '../utils/dom.js';
import { escapeHtml } from '../utils/format.js';
import { tierWord } from '../utils/series.js';

export { aggregate };

const date = ts => new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const clock = ts => new Date(ts * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const shortDay = ts => new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const name = code => escapeHtml(store.getItemMeta(code).name);
const option = (key, label) => `<option value="${escapeHtml(key)}">${label}</option>`;
const GROUPS = { all_items: 'All items', raw: 'Raw materials', craft: 'Craft', cases: 'Cases &amp; Scraps' };
const SIDES = { both: 'Bull &amp; Bear', bull: 'Bull', bear: 'Bear' };
const PERIODS = { '7d': '7D', '30d': '30D', all: 'All dates' };
const pick = (label, field, options) => `<label>${label}<select name="${field}">${options}</select></label>`;
const segments = (field, list, current, label) => `<div class="segments" role="group" aria-label="${label}">${list.map(([value, text]) =>
  `<button type="button" data-set="${field}" data-value="${value}" aria-pressed="${value === current}">${text}</button>`).join('')}</div>`;

function day(ts) {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const d = date(ts);
  return d === date(Date.now() / 1000) ? '' : d === date(+yesterday / 1000) ? 'Yesterday' : shortDay(ts);
}

export class InsightsView {
  constructor(key) {
    this.root = document.getElementById('subview-' + key);
    this.key = key;
    this.isEvents = key === 'events';
    // Lives until the tab is closed
    this.state = this.isEvents ? { scope: null, kind: 'important', horizon: 'all', item: 'all_items', open: [] }
      : { item: 'all_items', period: '30d', horizon: '6h', side: 'both', threshold: '4', strength: 'regular', open: [] };
    this.limit = 150;
    this.root.onchange = e => {
      const patch = { [e.target.name]: e.target.value };
      // "All items" in the list means the same as the button.
      if (this.isEvents && patch.item === 'all_items') patch.scope = 'all';
      this.set(patch);
    };
    this.root.addEventListener('toggle', e => {
      const id = e.target.dataset.panel;
      this.state.open = [...this.state.open.filter(p => p !== id), ...(e.target.open ? [id] : [])];
    }, true);
    this.root.onclick = e => {
      const link = e.target.closest('.event-row');
      if (link) this.returnTo = { y: window.scrollY, href: link.hash };
      const button = e.target.closest('button');
      if (!button) return;
      const { set, value } = button.dataset;
      // Mine, All items and one chosen item replace each other.
      if (set) this.set({ [set]: value, ...(set === 'scope' && { item: 'all_items' }) });
      else if (button.hasAttribute('data-broaden')) this.set({ period: 'all', item: 'all_items', side: 'both' });
      else if (button.hasAttribute('data-more')) {
        const old = this.limit;
        this.limit += 150;
        keepPlace(this.root, () => this.render());
        this.root.querySelectorAll('.event-entry')[old]?.querySelector('a').focus({ preventScroll: true });
      }
    };
  }

  set(patch) {
    Object.assign(this.state, patch);
    this.limit = 150;
    keepPlace(this.root, () => this.render());
  }

  async init() {
    this.data = await store.fetchSlice(insightFiles[this.key] + '.json');
    if (this.isEvents) {
      if (store.eventsDefaultScope || !this.state.scope) {
        Object.assign(this.state, { scope: store.prefs.favorites.length ? 'favorites' : 'all', item: 'all_items' });
      }
      store.eventsDefaultScope = null;
    }
    this.render();
  }

  refresh(data) {
    this.data = data;
    keepPlace(this.root, () => this.render());
  }

  render() {
    this.root.innerHTML = this.isEvents ? this.events() : this.results();
    for (const el of this.root.querySelectorAll('select')) el.value = this.state[el.name];
    if (this.isEvents && location.hash.startsWith('#analytics/events')) store.markRead(this.data);
  }

  results() {
    const { data, state } = this, { period, item, side, strength, horizon, threshold, open = [] } = state;
    const block = data.periods[period], limit = `±${data.thresholds[threshold] / 10}%`;
    const keys = Object.keys(block.items).sort((a, b) => name(a).localeCompare(name(b)));
    const favorite = k => store.prefs.favorites.includes(k);
    const options = list => list.map(k => option(k, name(k))).join('');
    const mine = keys.filter(favorite);
    const { n, w, a, later, pending, missing } = aggregate(data, state, strength);
    const usual = usually(data, state, strength);
    const percent = v => (100 * v / n).toFixed(1) + '%';
    const title = GROUPS[item] || name(item);
    const changed = [item !== 'all_items' && title, side !== 'both' && SIDES[side], String(threshold) !== '4' && limit, period !== '30d' && PERIODS[period]].filter(Boolean);
    const bar = (label, count, share, cls) => `<div class="way-bar ${cls}"><div><span>${label}</span><b>${Math.round(100 * count / n)}%</b>
        ${usual ? `<small>usually ${Math.round(share)}%</small>` : ''}</div>
      <div class="way-track"><i style="width:${100 * count / n}%"></i>${usual ? `<u style="left:${share}%"></u>` : ''}</div></div>`;
    const mid = keys.includes(item) ? latestMid(data, item) ?? store.cache.get('summary.json')?.items?.[item]?.mid : null;
    const panel = (id, label, body) => `<details data-panel="${id}" ${open.includes(id) ? 'open' : ''}><summary>${label}</summary>${body}</details>`;
    return `<section class="review-panel way">
      <h2>Do signals work?</h2>
      <p>${title}${side === 'both' ? '' : ` · ${SIDES[side]} only`} · ${shortDay(block.coverage_start_ts)} – ${shortDay(block.coverage_end_ts)} · ${n} ${n === 1 ? 'signal' : 'signals'}${n && n < 30 ? ' <span class="sample">Small sample</span>' : ''}</p>
      <div class="way-top">${segments('horizon', [['6h', '6h'], ['24h', '24h']], horizon, 'Signal model')}
        ${segments('strength', [['regular', 'Regular'], ['strong', 'Strong']], strength, 'Signal strength')}</div>
      ${n ? `${bar('Price moved with the signal first', w, usual?.w, 'with')}${bar('Price moved against it first', a, usual?.a, 'against')}${bar(`Stayed within ${limit}`, n - w - a, usual?.rest, '')}
        ${usual ? '<p class="way-key"><u></u>Usually: the same items at any time, signal or not</p>' : ''}
        ${singleStep(mid, data.thresholds[threshold] / 1000) ? `<p class="way-note">For low-priced items ${limit} is a single price step</p>` : ''}`
    : '<p>No completed signals for this selection.</p><button type="button" class="action" data-broaden>Show all items and dates</button>'}
      ${panel('filters', `Filters${changed.length ? ` <span>${changed.join(' · ')}</span>` : ''}`, `<div class="filter-grid">
        ${pick('Item', 'item', Object.entries(GROUPS).map(([k, v]) => option(k, v)).join('') +
          (mine.length ? `<optgroup label="★ Mine">${options(mine)}</optgroup>` : '') + `<optgroup label="Items">${options(keys.filter(k => !favorite(k)))}</optgroup>`)}
        ${pick('Dates', 'period', Object.entries(PERIODS).map(([k, v]) => option(k, v)).join(''))}
        ${pick('Direction', 'side', Object.entries(SIDES).map(([k, v]) => option(k, v)).join(''))}
        ${pick('Price move', 'threshold', data.thresholds.map((v, i) => option(String(i), `±${v / 10}%`)).join(''))}</div>`)}
      ${panel('how', 'How it is measured', `${n ? `<div class="way-facts">
        <div class="perf-row"><span>With the signal first</span><span>${w} of ${n} · ${percent(w)}</span></div>
        <div class="perf-row"><span>Against it first</span><span>${a} of ${n} · ${percent(a)}</span></div>
        <div class="perf-row"><span>Within ${limit}</span><span>${n - w - a} of ${n} · ${percent(n - w - a)}</span></div>
        <div class="perf-row"><span>No adverse crossing</span><span>${n - a - later} of ${n} · ${percent(n - a - later)}</span></div></div>` : ''}
        <p>${pending} Pending · ${missing} Missing · Model since ${date(Number(data.model_version))}${block.retention_limited ? ' · Limited by retention' : ''}</p>
        <p>Regular starts at one arrow, Strong at two arrows or the first upgrade in a run. Each has its own starting price and clock, so their windows may overlap. The window is ${horizon}.</p>
        <p>Price is the middle of Bid and Ask at each snapshot. Unfinished signals and signals with a gap in price data are left out. Spread, fees and order size are not included, so this is not profit.</p>`)}</section>`;
  }

  /** Lines on screen: one entry per item and snapshot, one line per model or volume spike. */
  selection(kind = this.state.kind, scope = this.state.scope) {
    const { horizon, item } = this.state;
    return (kind === 'important' ? importantEvents(this.data.events) : this.data.events)
      .filter(e => item !== 'all_items' ? e.item === item : scope === 'all' || store.prefs.favorites.includes(e.item))
      .map(e => ({ ...e, changes: e.changes.filter(c => horizon === 'all' || c.horizon === horizon) }))
      .filter(e => e.changes.length || e.hot_vol);
  }

  events() {
    const { scope, kind, horizon, item, open } = this.state;
    const list = this.selection(), one = item !== 'all_items', mine = !one && scope === 'favorites', important = kind === 'important';
    const line = (e, first, model, text) => `<a class="event-row" href="#analytics/signals?item=${encodeURIComponent(e.item)}&horizon=${model}&ts=${e.ts}">
      ${first ? `<time title="${date(e.ts)}">${clock(e.ts)}</time><img src="assets/${encodeURIComponent(e.item)}.webp" alt="" width="20" height="20" loading="lazy"><strong>${name(e.item)}</strong>`
    : '<i></i><i></i><i></i>'}<span>${text}</span></a>`;
    const tone = n => n > 0 ? 'text-buy' : n < 0 ? 'text-sell' : '';
    const change = c => (important ? (c.to_tier ? `<b class="${tone(c.to_tier)}">${tierWord(c.to_tier)}</b>` : '<b>Strong<span class="desktop-only"> signal</span> ended</b>')
      : `<b><span class="${tone(c.from_tier)}">${tierWord(c.from_tier)}</span> → <span class="${tone(c.to_tier)}">${tierWord(c.to_tier)}</span></b>`) + ` <small>${c.horizon}</small>`;
    const entry = (e, i, all) => {
      const heading = day(e.ts) && day(e.ts) !== day(all[i - 1]?.ts ?? Date.now() / 1000) ? `<h3 class="event-day">${day(e.ts)}</h3>` : '';
      const lines = e.changes.map(c => [c.horizon, change(c)]);
      if (e.hot_vol) lines.push([e.changes[0]?.horizon || (horizon === 'all' ? '24h' : horizon), `<b class="text-btc">Volume ${Number(e.hot_vol.vol_spike_x).toFixed(1)}×</b>`]);
      return `${heading}<div class="event-entry">${lines.map(([model, text], i) => line(e, !i, model, text)).join('')}</div>`;
    };
    const empty = () => {
      if (mine && !store.prefs.favorites.length) return '<div class="events-empty"><a class="action" href="#favorites">Choose items</a></div>';
      const button = (field, value, label) => `<button type="button" class="action" data-set="${field}" data-value="${value}">${label}</button>`;
      return `<div class="events-empty"><p>No ${important ? 'important ' : ''}changes${mine ? ' for your items' : one ? ` for ${name(item)}` : ''} in 24h</p>
        ${important && this.selection('every').length ? button('kind', 'every', 'Show every change') : ''}
        ${mine || one ? button('scope', 'all', 'Show all items') : ''}</div>`;
    };
    const pill = (field, value, label) => {
      const on = this.state[field] === value && !(one && field === 'scope');
      return `<button type="button" class="filter-pill ${on ? 'active' : ''}" data-set="${field}" data-value="${value}" aria-pressed="${on}">${label}</button>`;
    };
    const changed = [horizon !== 'all' && horizon, one && name(item)].filter(Boolean);
    return `<section class="events">
      <div class="signal-filters" role="group" aria-label="Filter events">${pill('scope', 'all', 'All items')}${pill('scope', 'favorites', '★ Mine')}<i></i>${pill('kind', 'important', 'Important')}${pill('kind', 'every', 'Every change')}</div>
      <details data-panel="filters" ${open.includes('filters') ? 'open' : ''}><summary>Filters${changed.length ? ` <span>${changed.join(' · ')}</span>` : ''}</summary><div class="filter-grid">
        ${pick('Signal', 'horizon', option('all', '6h and 24h') + option('6h', '6h') + option('24h', '24h'))}
        ${pick('Item', 'item', option('all_items', 'All items') + Object.keys(store.meta.items).sort((a, b) => name(a).localeCompare(name(b))).map(c => option(c, name(c))).join(''))}</div></details>
      ${list.length ? `<div class="table-card">${list.slice(0, this.limit).map(entry).join('')}</div>` : empty()}
      ${list.length > this.limit ? '<button type="button" class="action" data-more>Show more (+150)</button>' : ''}</section>`;
  }
}
