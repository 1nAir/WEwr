import { store } from '../store.js';
import { insightFiles, latestMid, roomNow } from '../contracts.js';
import { aggregate, details, importantEvents, singleStep, usually } from '../utils/insights.js';
import { keepPlace } from '../utils/dom.js';
import { itemMenu } from '../components/itemMenu.js';
import { escapeHtml } from '../utils/format.js';
import { tierWord } from '../utils/series.js';
import { ROOMS, roomIcon } from '../utils/signals.js';

export { aggregate };

const date = ts => new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const clock = ts => new Date(ts * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const shortDay = ts => new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const name = code => escapeHtml(store.getItemMeta(code).name);
const option = (key, label) => `<option value="${escapeHtml(key)}">${label}</option>`;
const GROUPS = { all_items: 'All items', raw: 'Raw materials', craft: 'Craft', cases: 'Cases & Scraps' };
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
    const [data] = await Promise.all([store.fetchSlice(insightFiles[this.key] + '.json'), this.loadRooms()]);
    this.data = data;
    if (this.isEvents) {
      if (store.eventsDefaultScope || !this.state.scope) {
        Object.assign(this.state, { scope: store.prefs.favorites.length ? 'favorites' : 'all', item: 'all_items' });
      }
      store.eventsDefaultScope = null;
    }
    this.render();
  }

  /** Events say nothing about room to profit. Without it every important event stays. */
  async loadRooms() {
    if (!this.isEvents) return;
    try { this.rooms = (await store.fetchSlice('analytics.json')).items; } catch { /* Keeps the last known one */ }
  }

  refresh(data) {
    this.data = data;
    keepPlace(this.root, () => this.render());
    // Room changes slowly, so the newer one waits for the next render
    if (this.isEvents) store.replaceSlice('analytics.json').then(() => this.loadRooms());
  }

  render() {
    this.root.innerHTML = this.isEvents ? this.events() : this.results();
    for (const el of this.root.querySelectorAll('select')) el.value = this.state[el.name];
    if (this.isEvents && location.hash.startsWith('#analytics/events')) store.markRead(this.data);
  }

  results() {
    const { data, state } = this, { period, item, side, strength, horizon, threshold, open = [] } = state;
    const block = data.periods[period], move = `${data.thresholds[threshold] / 10}%`, limit = `±${move}`;
    const keys = Object.keys(block.items).sort((a, b) => name(a).localeCompare(name(b)));
    const favorite = k => store.prefs.favorites.includes(k);
    const mine = keys.filter(favorite);
    const sum = aggregate(data, state, strength), { n, pending, missing } = sum || { n: 0 };
    const usual = sum && usually(data, state, strength);
    const { rooms, fade, any } = n ? details(data, state, strength) : {};
    const title = escapeHtml(GROUPS[item] || store.getItemMeta(item).name);
    const changed = [item !== 'all_items' && title, side !== 'both' && SIDES[side], String(threshold) !== '4' && limit, period !== '30d' && PERIODS[period]].filter(Boolean);
    const rows = [['worked', `Enough to profit, ${move} or more after the spread`, 'with'], ['right', 'Right direction, but less than that', 'right'],
      ['against', 'Only against the signal', 'against'], ['flat', `Stayed within ${limit}`, '']];
    const bar = (label, value, common, cls = 'with') => `<div class="way-bar ${cls}"><div><span>${label}</span><b>${Math.round(value)}%</b>
        ${common == null ? '' : `<small>usually ${Math.round(common)}%</small>`}</div>
      <div class="way-track"><i style="width:${value}%"></i>${common == null ? '' : `<u style="left:${common}%"></u>`}</div></div>`;
    const more = !n ? '' : `${any ? `<h3>Not only at the first arrow</h3><p>A trade started at any moment while the signal is on</p>
        ${bar(`Enough to profit, ${move} or more after the spread`, any.share, any.usual)}` : ''}
      ${rooms ? `<h3>Chance to profit by room</h3><p>Room: how much the price usually moves against the spread</p>
        ${[2, 1, 0].filter(i => rooms[i]).map(i => bar(`${roomIcon(i)} ${ROOMS[i]} · ${rooms[i].n} ${rooms[i].n === 1 ? 'signal' : 'signals'}`, rooms[i].worked, rooms[i].usual)).join('')}` : ''}
      ${fade ? `<h3>Without guessing the best moment</h3><p>The trade is made when the signal fades</p>
        ${bar('Own goods: sold or bought later at a better price', fade.own, fade.usualOwn)}
        ${bar('Bought and sold: in profit after the spread', fade.round, fade.usualRound)}` : ''}`;
    const mid = keys.includes(item) ? latestMid(data, item) ?? store.cache.get('summary.json')?.items?.[item]?.mid : null;
    const panel = (id, label, body) => `<details data-panel="${id}" ${open.includes(id) ? 'open' : ''}><summary>${label}</summary>${body}</details>`;
    return `<section class="review-panel way">
      <h2>Do signals work?</h2>
      <p>${title}${side === 'both' ? '' : ` · ${SIDES[side]} only`} · ${shortDay(block.coverage_start_ts)} – ${shortDay(block.coverage_end_ts)} · ${n} ${n === 1 ? 'signal' : 'signals'}${n && n < 30 ? ' <span class="sample">Small sample</span>' : ''}</p>
      <div class="way-top">${segments('horizon', [['6h', '6h'], ['24h', '24h']], horizon, 'Signal model')}
        ${segments('strength', [['regular', 'Regular'], ['strong', 'Strong']], strength, 'Signal strength')}</div>
      ${n ? `${rows.map(([key, label, cls]) => bar(label, 100 * sum[key] / n, usual?.[key], cls)).join('')}
        ${more}
        ${usual ? '<p class="way-key"><u></u>Usually: the same items, signal or not</p>' : ''}
        ${singleStep(mid, data.thresholds[threshold] / 1000) ? `<p class="way-note">For low-priced items ${limit} is a single price step</p>` : ''}`
    : !sum ? '<p>Results appear after the next update.</p>' : '<p>No completed signals for this selection.</p><button type="button" class="action" data-broaden>Show all items and dates</button>'}
      ${panel('filters', `Filters${changed.length ? ` <span>${changed.join(' · ')}</span>` : ''}`, `<div class="filter-grid">
        <div class="field">Item${itemMenu({ name: 'item', value: item, groups: [{ first: Object.entries(GROUPS) }, { title: '★ Mine', codes: mine },
          { title: 'Items', codes: keys.filter(k => !favorite(k)) }] })}</div>
        ${pick('Dates', 'period', Object.entries(PERIODS).map(([k, v]) => option(k, v)).join(''))}
        ${pick('Direction', 'side', Object.entries(SIDES).map(([k, v]) => option(k, v)).join(''))}
        ${pick('Price move', 'threshold', data.thresholds.map((v, i) => option(String(i), `±${v / 10}%`)).join(''))}</div>`)}
      ${panel('how', 'How it is measured', `${n ? `<div class="way-facts">
        ${rows.map(([key, label]) => `<div class="perf-row"><span>${label}</span><span>${sum[key]} of ${n} · ${(100 * sum[key] / n).toFixed(1)}%</span></div>`).join('')}</div>` : ''}
        ${sum ? `<p>${pending} still open · ${missing} without full data · Model since ${date(Number(data.model_version))}${block.retention_limited ? ' · Limited by retention' : ''}</p>` : ''}
        <p>While a signal is on, it repeats its forecast with every update. So it is judged from its start until ${horizon} after it faded. A move against it before that is not a failure yet, and a turn after a good move does not spoil the result.</p>
        <p>“Enough to profit” means you could buy at Ask and later sell at Bid ${move} higher, or sell and buy back ${move} lower, at prices held for two updates in a row. It shows that there was a chance, not that everyone caught the best moment. Order size and any fees are not included.</p>
        <p>“Not only at the first arrow” starts the same trade at every update while the signal is on and gives each one ${horizon}. A signal counts once, however long it was on.${any && any.n < n ? ` ${n - any.n} of ${n} signals have no full data for this.` : ''}</p>
        <p>Room is the average price move over ${horizon} in the 7 days before the signal, divided by the spread at its start. Below 1 is low, from 2 is high. It does not tell the direction. Signals of items with too little history have no room. “Usually” there means the same items at times with the same room, or at any time when such times are few.</p>
        <p>“Without guessing” starts one update after the signal and ends when it fades. ${fade && fade.n < n ? `Signals that faded before that update are not traded: ${n - fade.n} of ${n}. ` : ''}Own goods are sold later on a Bull signal and bought later on a Bear signal, on the same side of the order book. The price move filter does not change these two lines.</p>
        <p>For cheap items one price step can be as large as the spread, so a profit there needs your own orders. Regular starts at one arrow, Strong at two arrows or the first upgrade. They are counted separately and may overlap.</p>`)}</section>`;
  }

  /** Lines on screen: one entry per item and snapshot, one line per model or volume spike. */
  selection(kind = this.state.kind, scope = this.state.scope) {
    const { horizon, item } = this.state;
    // Own and chosen items keep everything: a signal with low room still helps to time a sale or a purchase
    const everything = item !== 'all_items' || scope === 'favorites';
    // The room of the whole day, the same as in the Room column of Signals
    const low = code => !everything && roomNow(this.rooms?.[code]?.room)?.level_24h === 0;
    return (kind === 'important' ? importantEvents(this.data.events)
      .map(e => ({ ...e, changes: low(e.item) ? [] : e.changes })) : this.data.events)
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
        <div class="field">Item${itemMenu({ name: 'item', value: item, groups: [{ first: [['all_items', 'All items']],
          codes: Object.keys(store.meta.items).sort((a, b) => name(a).localeCompare(name(b))) }] })}</div></div></details>
      ${list.length ? `<div class="table-card">${list.slice(0, this.limit).map(entry).join('')}</div>` : empty()}
      ${list.length > this.limit ? '<button type="button" class="action" data-more>Show more (+150)</button>' : ''}</section>`;
  }
}
