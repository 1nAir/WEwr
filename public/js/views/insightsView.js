import { store } from '../store.js';
import { insightFiles, signalsOf } from '../contracts.js';
import { choose, important, tidyEvents, totals } from '../utils/insights.js';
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
const PERIODS = { '7d': '7D', '30d': '30D', all: 'All dates' };
const ROOMS_FILE = insightFiles.results + '.json';
const LEVELS = { 1: 'Regular', 2: 'Strong' };
const WAYS = { with: 'with the arrow', still: 'did not move', against: 'against it' };
const percent = n => `${Math.round(n)}%`;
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
    this.state = this.isEvents ? { scope: null, kind: 'important', item: 'all_items', open: [] } : { item: 'all_items', period: '30d' };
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
      else if (button.hasAttribute('data-broaden')) this.set({ item: 'all_items', period: 'all' });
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
    // Events say nothing about room to profit, the file of Results does. Without it every important event stays
    const [data, rooms] = await Promise.all([store.fetchSlice(insightFiles[this.key] + '.json'), this.isEvents && store.fetchSlice(ROOMS_FILE).catch(() => null)]);
    if (rooms?.snapshot_ts < data.snapshot_ts) await store.replaceSlice(ROOMS_FILE, data.snapshot_ts); // Results were opened a while ago
    this.rooms = store.cache.get(ROOMS_FILE);
    this.data = data;
    if (this.isEvents) {
      if (store.eventsDefaultScope || !this.state.scope) {
        Object.assign(this.state, { scope: store.prefs.favorites.length ? 'favorites' : 'all', item: 'all_items' });
      }
      store.eventsDefaultScope = null;
    }
    this.render();
  }

  /** False when the second file of this update is not published yet. The old lines stay. */
  async refresh(data) {
    if (this.isEvents) {
      const rooms = await store.replaceSlice(ROOMS_FILE, data.snapshot_ts);
      if (!rooms) return false;
      this.rooms = rooms;
    }
    this.data = data;
    keepPlace(this.root, () => this.render());
    return true;
  }

  render() {
    this.root.innerHTML = this.isEvents ? this.events() : this.results();
    for (const el of this.root.querySelectorAll('select')) el.value = this.state[el.name];
    if (this.isEvents && location.hash.startsWith('#analytics/events')) store.markRead(this.data);
  }

  results() {
    const { data, state } = this, sum = totals(choose(data, state)), { n } = sum;
    const keys = Object.keys(data.items).sort((a, b) => name(a).localeCompare(name(b)));
    const favorite = k => store.prefs.favorites.includes(k), since = shortDay(data.live_from);
    const head = `<div class="way-head">
      <div><h2>Do signals work?</h2><p>${n ? `${days(sum.from, data.snapshot_ts)} · ${n} ${n === 1 ? 'signal' : 'signals'}${n < 30 ? ' <span class="sample">Small sample</span>' : ''}` : 'No completed signals for this selection'}</p></div>
      <div class="way-pick">${itemMenu({ name: 'item', value: state.item, groups: [{ first: Object.entries(GROUPS) }, { title: '★ Mine', codes: keys.filter(favorite) },
        { title: 'Items', codes: keys.filter(k => !favorite(k)) }] })}
        <select name="period" aria-label="Dates">${Object.entries({ ...PERIODS, new: `From ${since}` }).map(([k, v]) => option(k, v)).join('')}</select></div></div>`;
    if (!n) return `<section class="review-panel way">${head}<button type="button" class="action" data-broaden>Show all items and dates</button></section>`;

    const part = (heading, note, rows, label, color = '') => rows.length ? `<div><h3>${heading}</h3><p>${note}</p>${rows.map(x => `<div class="way-row"><span>${label(x.value)} <small>${x.n}</small></span>${
      x.n < 10 ? '<small>too few</small>' : `<b class="${color}">${percent(x.share)}</b>`}</div>`).join('')}</div>` : '';
    return `<section class="review-panel way">${head}
      <h3>Where the price went first</h3><p>By 0.5% or more, within 12 hours after the signal</p>
      <div class="way-legend">${sum.ways.map(x => `<span class="${x.key}"><b>${percent(x.share)}</b> ${WAYS[x.key]}</span>`).join('')}</div>
      <div class="way-stack" aria-hidden="true">${sum.ways.map(x => x.share < 0.5 ? '' : `<i class="${x.key}" style="flex-grow:${x.share}"></i>`).join('')}</div>
      ${n < 30 ? '' : `<div class="way-parts">${part('By strength', 'How often the price went with the arrow', sum.levels, level => `${arrowText(level)} ${LEVELS[level]}`, 'text-buy')}
        ${part('By room to profit', 'How often a trade was in profit after the spread', sum.rooms, room => `${roomIcon(room)} ${ROOMS[room]}`)}</div>`}
      ${sum.from < data.live_from ? `<p class="way-before">Signals before ${since} were counted afterwards. Expect a little less from new ones.</p>` : ''}</section>`;
  }

  /** Lines on screen, one for each change of a signal or a volume spike. */
  selection(kind = this.state.kind, scope = this.state.scope) {
    const { item } = this.state;
    // Own and chosen items keep everything: a signal with low room still helps to time a sale or a purchase
    const everything = item !== 'all_items' || scope === 'favorites';
    // Room at the start of the signal. The one of now changes every few minutes, and old lines would come and go with it
    const low = e => !everything && signalsOf(this.rooms, e.item).find(s => s.start === e.start)?.room === 0;
    return tidyEvents(this.data.events)
      .filter(e => item !== 'all_items' ? e.item === item : scope === 'all' || store.prefs.favorites.includes(e.item))
      .filter(e => kind === 'every' || (important(e) && (e.kind === 'volume' || !low(e))));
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
