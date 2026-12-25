import { store } from '../store.js';
import { insightFiles, latestMid, roomNow } from '../contracts.js';
import { choose, important, singleStep, tidyEvents, totals } from '../utils/insights.js';
import { keepPlace } from '../utils/dom.js';
import { itemMenu } from '../components/itemMenu.js';
import { escapeHtml, formatDateRange } from '../utils/format.js';
import { arrowText, tone } from '../utils/series.js';
import { ROOMS, roomIcon } from '../utils/signals.js';

const date = ts => new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const clock = ts => new Date(ts * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const shortDay = ts => new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const days = (from, to) => formatDateRange(...[from, to].map(ts => new Date(ts * 1000).toLocaleDateString('en-CA')));
const name = code => escapeHtml(store.getItemMeta(code).name);
const option = (key, label) => `<option value="${escapeHtml(key)}">${label}</option>`;
const GROUPS = { all_items: 'All items', raw: 'Raw materials', craft: 'Craft', cases: 'Cases & Scraps' };
const SIDES = { both: 'Up and down', up: 'Only up', down: 'Only down' };
const PERIODS = { '7d': '7D', '30d': '30D', all: 'All dates' };
const LEVELS = ['Any', 'Low', 'Medium', 'High'];
const START = { item: 'all_items', period: '30d', side: 'both', strength: '0' };
const pick = (label, field, options) => `<label>${label}<select name="${field}">${options}</select></label>`;
const plural = n => `${n} ${n === 1 ? 'signal' : 'signals'}`;
const signed = n => (Math.abs(n) < 0.05 ? '' : n > 0 ? '+' : '−') + Math.abs(n).toFixed(1) + '%';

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
    this.state = this.isEvents ? { scope: null, kind: 'important', item: 'all_items', open: [] } : { ...START, open: [] };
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
      else if (button.hasAttribute('data-broaden')) this.set({ ...START, period: 'all' });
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
    const { data, state } = this, { item, period, side, strength, open = [] } = state;
    const list = choose(data, state), sum = totals(list), { n } = sum;
    const keys = Object.keys(data.items).sort((a, b) => name(a).localeCompare(name(b)));
    const favorite = k => store.prefs.favorites.includes(k), mine = keys.filter(favorite);
    const title = escapeHtml(GROUPS[item] || store.getItemMeta(item).name);
    const periods = { ...PERIODS, new: `New, from ${shortDay(data.live_from)}` };
    const changed = [item !== START.item && title, side !== START.side && SIDES[side], strength !== START.strength && `${LEVELS[strength]} strength`,
      period !== START.period && periods[period]].filter(Boolean);
    const bar = (label, value, cls = 'with') => `<div class="way-bar ${cls}"><div><span>${label}</span><b>${Math.round(value.share)}%</b>
        ${value.usual === null ? '' : `<small>usually ${Math.round(value.usual)}%</small>`}</div>
      <div class="way-track"><i style="width:${value.share}%"></i>${value.usual === null ? '' : `<u style="left:${value.usual}%"></u>`}</div></div>`;
    const section = (heading, note, body) => body ? `<h3>${heading}</h3>${note ? `<p>${note}</p>` : ''}${body}` : '';
    const counted = list.some(s => s.start < data.live_from) ? `<p class="way-before">Signals from before ${shortDay(data.live_from)} were counted afterwards, and the formula was chosen on those very days. Expect a little less from new signals.</p>` : '';
    const mid = keys.includes(item) ? latestMid(data, item) : null;
    const panel = (id, label, body) => `<details data-panel="${id}" ${open.includes(id) ? 'open' : ''}><summary>${label}</summary>${body}</details>`;
    const share = (label, value) => `<div class="perf-row"><span>${label}</span><span>${Math.round(value.share * value.n / 100)} of ${value.n} · ${value.share.toFixed(1)}%</span></div>`;
    return `<section class="review-panel way">
      <h2>Do signals work?</h2>
      <p>${changed.length ? `${title} · ` : ''}${n ? `${days(Math.min(...list.map(s => s.start)), data.snapshot_ts)} · ` : ''}${plural(n)}${n && n < 30 ? ' <span class="sample">Small sample</span>' : ''}</p>
      ${n ? `${counted}
        <div class="way-main">${bar('Went with the arrow', sum.with)}${bar('Went against it', sum.against, 'against')}${bar('Did not move in 12 hours', sum.still, '')}</div>
        ${sum.right === null ? '' : `<p class="way-right">When the price moved, the arrow was right <b>${Math.round(sum.right)}%</b> of the time.</p>`}
        ${sum.own ? section('If you wait until the signal closes', '', `${bar('Own goods: better price', sum.own)}${bar('Buy and sell: in plus after the spread', sum.trip)}
          <p>On average ${signed(sum.average[0])} for own goods, ${signed(sum.average[1])} for buy and sell.</p>`) : ''}
        ${strength === '0' ? section('By strength', 'Arrows at the start. How often the price went with them first', sum.levels.map(x =>
          bar(`<span class="way-arrows">${side === 'both' ? '' : arrowText(side === 'up' ? x.level : -x.level)}</span>${LEVELS[x.level]} · ${plural(x.n)}`, x)).join('')) : ''}
        ${section('Buy and sell by room', 'Room: how much the price usually moves against the spread', sum.rooms.map(x => bar(`${roomIcon(x.room)} ${ROOMS[x.room]} · ${plural(x.n)}`, x)).join(''))}
        ${sum.any ? section('Not only at the start', 'Counted from any moment while the arrow is on', bar('Went with the arrow', sum.any)) : ''}
        ${sum.with.usual === null ? '' : '<p class="way-key"><u></u>Usually: the same items, signal or not</p>'}
        ${singleStep(mid) ? '<p class="way-note">One price step of this item is already 0.5% or more</p>' : ''}`
    : '<p>No completed signals for this selection.</p><button type="button" class="action" data-broaden>Show all items and dates</button>'}
      ${panel('filters', `Filters${changed.length ? ` <span>${changed.join(' · ')}</span>` : ''}`, `<div class="filter-grid">
        <div class="field">Item${itemMenu({ name: 'item', value: item, groups: [{ first: Object.entries(GROUPS) }, { title: '★ Mine', codes: mine },
          { title: 'Items', codes: keys.filter(k => !favorite(k)) }] })}</div>
        ${pick('Dates', 'period', Object.entries(periods).map(([k, v]) => option(k, v)).join(''))}
        ${pick('Direction', 'side', Object.entries(SIDES).map(([k, v]) => option(k, v)).join(''))}
        ${pick('Strength', 'strength', LEVELS.map((v, i) => option(String(i), v)).join(''))}</div>`)}
      ${panel('how', 'How it is measured', `${n ? `<div class="way-facts">${share('Went with the arrow', sum.with)}${share('Went against it', sum.against)}${share('Did not move in 12 hours', sum.still)}
        ${sum.own ? share('Own goods: better price', sum.own) + share('Buy and sell: in plus', sum.trip) : ''}</div>` : ''}
        <p>${sum.open} too new to judge · ${sum.lost} without full data</p>
        <p>A signal begins when the arrow lights up. It is closed after three quiet hours or when the arrow turns. Its strength is the one it had at the start.</p>
        <p><b>Where the price went first.</b> A move counts when the best Bid and the best Ask both shift by 0.5% to one side and hold it for two updates. We start from the update after the arrow and wait for up to 12 hours, the first move decides.</p>
        <p><b>If you wait.</b> Trades go from the update after the start to the update after the close, at market prices. Own goods are sold later on an up signal and bought later on a down signal. Buy and sell pays the spread: bought at Ask and sold at Bid, or sold and bought back. Order size and fees are not included. Your own orders do not pay the spread, but they may stay unfilled.</p>
        <p><b>Room</b> is the average price move over 24 hours in the 7 days before the signal, divided by the spread at its start. Below 1 is low, from 2 is high. It does not tell the direction.</p>
        <p><b>Not only at the start.</b> The same question for every update while the arrow was on. A signal counts once, however long it was on.</p>
        <p><b>Usually</b> is the same item in the week before and after the signal, asked every two hours, with a signal or without. For the trades it takes the same length of time.</p>`)}</section>`;
  }

  /** Lines on screen, one for each change of a signal or a volume spike. */
  selection(kind = this.state.kind, scope = this.state.scope) {
    const { item } = this.state;
    // Own and chosen items keep everything: a signal with low room still helps to time a sale or a purchase
    const everything = item !== 'all_items' || scope === 'favorites';
    // The same room as in the Room column of Signals
    const low = code => !everything && roomNow(this.rooms?.[code]?.room)?.level_24h === 0;
    return tidyEvents(this.data.events)
      .filter(e => item !== 'all_items' ? e.item === item : scope === 'all' || store.prefs.favorites.includes(e.item))
      .filter(e => kind === 'every' || (important(e) && (e.kind === 'volume' || !low(e.item))));
  }

  events() {
    const { scope, kind, item, open } = this.state;
    const list = this.selection(), one = item !== 'all_items', mine = !one && scope === 'favorites', rare = kind === 'important';
    const arrows = n => `<span class="${tone(n)}">${arrowText(n)}</span>`;
    const text = e => ({
      new: () => `<b>New ${arrows(e.to)}</b>`,
      stronger: () => `<b>Stronger ${arrows(e.from)} → ${arrows(e.to)}</b>`,
      turned: () => `<b>Turned ${arrows(e.from)} → ${arrows(e.to)}</b>`,
      quiet: () => `Quiet ${arrows(e.from)}`,
      back: () => `Back ${arrows(e.to)}`,
      closed: () => `<b>Closed ${arrows(e.from)}</b>${Number.isFinite(e.move) ? ` <small>price ${signed(e.move)}</small>` : ''}`,
      volume: () => `<b class="text-btc">Volume ${Number(e.times).toFixed(1)}×</b>`,
    }[e.kind] || (() => `${Math.abs(e.to) > Math.abs(e.from) ? 'Stronger' : 'Weaker'} ${arrows(e.from)} → ${arrows(e.to)}`))();
    const entry = (e, i, all) => {
      const last = all[i - 1], heading = day(e.ts) && day(e.ts) !== day(last?.ts ?? Date.now() / 1000) ? `<h3 class="event-day">${day(e.ts)}</h3>` : '';
      return `${heading}<div class="event-entry"><a class="event-row" href="#analytics/signals?item=${encodeURIComponent(e.item)}&ts=${e.start ?? e.ts}">
        <time title="${date(e.ts)}">${clock(e.ts)}</time><img src="assets/${encodeURIComponent(e.item)}.webp" alt="" width="20" height="20" loading="lazy"><strong>${name(e.item)}</strong><span>${text(e)}</span></a></div>`;
    };
    const empty = () => {
      if (mine && !store.prefs.favorites.length) return '<div class="events-empty"><a class="action" href="#favorites">Choose items</a></div>';
      const button = (field, value, label) => `<button type="button" class="action" data-set="${field}" data-value="${value}">${label}</button>`;
      return `<div class="events-empty"><p>No ${rare ? 'important ' : ''}changes${mine ? ' for your items' : one ? ` for ${name(item)}` : ''} in 24h</p>
        ${rare && this.selection('every').length ? button('kind', 'every', 'Show every change') : ''}
        ${mine || one ? button('scope', 'all', 'Show all items') : ''}</div>`;
    };
    const pill = (field, value, label) => {
      const on = this.state[field] === value && !(one && field === 'scope');
      return `<button type="button" class="filter-pill ${on ? 'active' : ''}" data-set="${field}" data-value="${value}" aria-pressed="${on}">${label}</button>`;
    };
    return `<section class="events">
      <div class="signal-filters" role="group" aria-label="Filter events">${pill('scope', 'all', 'All items')}${pill('scope', 'favorites', '★ Mine')}<i></i>${pill('kind', 'important', 'Important')}${pill('kind', 'every', 'Every change')}</div>
      <details data-panel="filters" ${open.includes('filters') ? 'open' : ''}><summary>Filters${one ? ` <span>${name(item)}</span>` : ''}</summary><div class="filter-grid">
        <div class="field">Item${itemMenu({ name: 'item', value: item, groups: [{ first: [['all_items', 'All items']],
          codes: Object.keys(store.meta.items).sort((a, b) => name(a).localeCompare(name(b))) }] })}</div></div></details>
      ${list.length ? `<div class="table-card">${list.slice(0, this.limit).map(entry).join('')}</div>` : empty()}
      ${list.length > this.limit ? '<button type="button" class="action" data-more>Show more (+150)</button>' : ''}</section>`;
  }
}
