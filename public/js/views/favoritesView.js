import { store } from '../store.js';
import { keepPlace } from '../utils/dom.js';
import { signalPlot } from '../components/signalPlot.js';
import { freshness } from '../utils/freshness.js';
import { change, linePath, lineGap, midText, priceDomain, shortAge, tierArrow, tierWord } from '../utils/series.js';
import { readPref, stamp, zonesOf } from '../utils/signals.js';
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

const RANGES = [[24, '24H', '24h'], [72, '3D', '3d'], [168, '7D', '7d']];
const tone = n => n > 0 ? 'text-buy' : n < 0 ? 'text-sell' : 'text-muted';
const signed = (n, digits) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(digits) + '%';

/** Below 0.05% the price did not move for a reader, so it gets no sign and no colour. */
function changeText(pct) {
  if (!Number.isFinite(pct)) return ['—', 'text-muted'];
  return Math.abs(pct) < 0.05 ? ['0.0%', 'text-muted'] : [signed(pct, 1), tone(pct)];
}
function arrow(tier, title = '') {
  return `<b class="${tone(tier)}" title="${title || tierWord(tier)}">${tier == null ? '—' : tierArrow(tier)}</b>`;
}
const withAge = f => arrow(f?.tier) + (f?.tier ? ` <small>${shortAge(f.tier_age_sec, f.tier_age_lower_bound)}</small>` : '');

export class FavoritesView {
  constructor() {
    this.root = document.getElementById('view-favorites');
    Object.assign(this, readPref(store.prefs.chartPrefs, 'myMarket', { hours: [24, RANGES.map(r => r[0])], horizon: ['24h', ['6h', '24h']] }));
    this.open = new Set();
    this.root.onclick = e => {
      if (e.target.closest('.watch-events')) store.eventsDefaultScope = 'favorites';
      const button = e.target.closest('button'), card = e.target.closest('.market-card');
      if (button) this.handle(button);
      else if (card && !card.classList.contains('expanded')) this.toggle(card);
    };
  }

  async init() {
    this.request = null;
    this.series = null;
    this.data = await store.fetchSlice('summary.json');
    this.codes = Object.keys(this.data.items);
    this.selected = new Set(store.prefs.favorites.filter(c => this.codes.includes(c)));
    this.editing = false;
    this.render();
    this.seen();
  }

  /** Cards on screen show every signal change, so the dot on the star has done its work. */
  seen() {
    if (this.selected.size && !this.editing && location.hash.startsWith('#favorites')) store.markRead(store.meta);
  }

  async refresh(data) {
    if (this.editing || !this.selected.size) {
      this.data = data;
      this.series = null;
      return;
    }
    let pair;
    try { pair = await store.paired('summary.json', 'watchlist_history.json', data); }
    catch { return; }
    [this.data, this.series] = pair;
    keepPlace(this.root, () => this.render());
    this.seen();
  }

  /** Sources matter only when one of them is behind. */
  updateFreshness() {
    const box = this.root.querySelector('.sources');
    if (!box) return;
    const ts = this.data.timestamps;
    const market = [ts.orderbook, ts.analytics, ts.trades];
    box.innerHTML = [['Market', market.every(Boolean) ? Math.min(...market) : null, 'analytics'], ['Companies', ts.companies, 'companies']]
      .filter(([, t, key]) => freshness(t, key) !== 'fresh')
      .map(([label, t]) => `<span class="text-btc">${label} data · ${timeAgo(t)}</span>`).join(' ');
  }

  notice() {
    this.root.querySelector('[data-storage]').textContent = store.sessionOnly ? 'Saved for this session only. Device storage unavailable.' : '';
  }

  handle(button) {
    const { edit, pick, hours, horizon, retry } = button.dataset;
    if (edit != null) {
      this.request = null;
      this.editing = !this.editing;
      this.render();
      this.seen();
      window.scrollTo({ top: 0, behavior: 'instant' });
    } else if (pick) {
      if (!this.selected.delete(pick)) this.selected.add(pick);
      else this.open.delete(pick);
      store.save({ favorites: [...this.selected] });
      this.notice();
      const on = this.selected.has(pick);
      button.setAttribute('aria-pressed', String(on));
      button.querySelector('span').textContent = on ? '★' : '☆';
    } else if (retry != null) this.history();
    else if (hours || horizon) {
      if (hours) this.hours = Number(hours);
      else this.horizon = horizon;
      store.save({ chartPrefs: { ...store.prefs.chartPrefs, myMarket: { hours: this.hours, horizon: this.horizon } } });
      keepPlace(this.root, () => this.render());
    } else if (button.dataset.show != null) this.toggle(button.closest('.market-card'));
  }

  toggle(card) {
    const code = card.dataset.item;
    if (!this.open.delete(code)) this.open.add(code);
    // The header button stays in place, so the keyboard focus does too.
    const next = document.createRange().createContextualFragment(this.row(code)).firstElementChild;
    const head = card.firstElementChild;
    card.className = next.className;
    head.setAttribute('aria-expanded', String(this.open.has(code)));
    while (head.nextSibling) head.nextSibling.remove();
    while (next.children[1]) card.append(next.children[1]);
    this.plot(card);
    const box = card.getBoundingClientRect();
    if (box.bottom > innerHeight || box.top < 0) card.scrollIntoView({ block: 'start' });
  }

  async history() {
    if (!this.selected.size || this.editing || this.series || this.request) return;
    const token = this.request = Symbol();
    const status = html => { const el = this.root.querySelector('.watch-status'); if (el) el.innerHTML = html; };
    try {
      const [base, series] = await store.paired('summary.json', 'watchlist_history.json', this.data, {
        onRetry: () => { if (token === this.request) status('Updating price history…'); },
      });
      if (token !== this.request) return;
      this.data = base;
      this.series = series;
      keepPlace(this.root, () => this.render());
    } catch (err) {
      if (token === this.request) status((err?.code === 'SNAPSHOT_CHANGED' ? 'Market snapshot is updating. ' : '') +
        '<button type="button" class="action" data-retry>Retry price history</button>');
    } finally {
      if (token === this.request) this.request = null;
    }
  }

  /** Points of one item inside the chosen range. */
  slice(code) {
    const { labels, items, gaps } = this.series, row = items[code];
    const from = labels.at(-1) - this.hours * 3600, start = labels.findIndex(t => t >= from);
    return { start, from, end: labels.at(-1), times: labels.slice(start), mid: row.mid.slice(start), t24: row.t24.slice(start),
      gaps: new Set(gaps.map(i => i - start)) };
  }

  spark(code) {
    if (!this.series?.items[code]) return '<div class="spark"></div>';
    const { times, mid, t24, gaps, from, end } = this.slice(code), domain = priceDomain(mid);
    if (!domain) return '<div class="spark"><small>No price data in this range</small></div>';
    const x = t => 200 * (t - from) / (end - from || 1), y = v => 2 + 36 * (domain[1] - v) / (domain[1] - domain[0]);
    const line = linePath(times, mid, x, y, lineGap(times), gaps);
    const last = line.segments.at(-1).at(-1);
    const dot = `left:${x(times[last]) / 2}%;top:${y(mid[last])}px`;
    return `<div class="spark"><svg viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true"><path d="${line.d}"/></svg><i style="${dot}"></i>
      <div class="spark-signal">${zonesOf(times, t24, gaps).map(([a, b, tier]) =>
        `<i class="${tier > 0 ? 'up' : 'down'} ${Math.abs(tier) === 2 ? 'strong' : ''}" style="left:${(x(a) / 2).toFixed(2)}%;width:${(x(b) / 2 - x(a) / 2).toFixed(2)}%"></i>`).join('')}</div></div>`;
  }

  plot(card) {
    const code = card.dataset.item, box = card.querySelector('.price-view');
    if (!box || !this.series?.items[code]) return;
    const it = this.data.items[code], row = this.series.items[code];
    const read = card.querySelector('.sig-readout'), pressure = card.querySelector('[data-pressure]');
    const start = this.slice(code).start;
    signalPlot(box, this.series, code, this.horizon, this.hours, {
      onCursor: ({ live, missing, ts, mid, index }) => {
        read.innerHTML = `<time>${live ? 'Now' : stamp(ts)}</time><span>${missing ? 'No data at this time' : `Price <b>${midText(live ? it.mid : mid)}</b>`}</span>
          <span class="both">${missing ? '' : `6h ${live ? withAge(it.f6) : arrow(row.t6[start + index])} 24h ${live ? withAge(it.f24) : arrow(row.t24[start + index])}`}</span>`;
        this.pressure(pressure, live ? it.bp_h1 : missing ? null : row.bp[start + index]);
      },
    });
  }

  pressure(box, value) {
    const ok = Number.isFinite(value);
    box.querySelector('i').style.setProperty('--buyers', (ok ? value : 0) + '%');
    box.querySelector('b').textContent = ok ? Math.round(value) + '% buyers' : '—';
  }

  segments(kind, list, current, label) {
    return `<div class="segments" role="group" aria-label="${label}">${list.map(([value, text]) =>
      `<button type="button" data-${kind}="${value}" aria-pressed="${value === current}">${text}</button>`).join('')}</div>`;
  }

  render() {
    const empty = !this.selected.size;
    this.root.innerHTML = `<section class="watchlist">
      <div class="watch-top"><h2>My Market</h2>
        ${this.editing || empty ? '' : this.segments('hours', RANGES, this.hours, 'Range')}
        ${empty && !this.editing ? '' : `<button type="button" class="action" data-edit>${this.editing ? 'Done' : 'Edit'}</button>`}</div>
      <div class="sources"></div><small role="status" data-storage></small>
      ${this.editing ? `<p class="text-muted">Choose items to watch on this device.</p><div class="pick-grid">
        ${this.codes.map(c => `<button type="button" class="action" data-pick="${escapeHtml(c)}" aria-pressed="${this.selected.has(c)}">
          <span>${this.selected.has(c) ? '★' : '☆'}</span><img src="assets/${encodeURIComponent(c)}.webp" width="21" height="21" alt="">
          ${escapeHtml(store.getItemMeta(c).name)}</button>`).join('')}</div>`
    : empty ? '<div class="watch-empty"><button type="button" class="action" data-edit>Choose items</button></div>'
      : `<div class="watch-status" role="status"></div>
        <div class="market-cards">${[...this.selected].map(code => this.row(code)).join('')}</div>
        <a class="watch-events" href="#analytics/events">All signal changes for my items</a>`}</section>`;
    this.updateFreshness();
    this.notice();
    this.root.querySelectorAll('.market-card.expanded').forEach(el => this.plot(el));
    this.history();
  }

  row(code) {
    const it = this.data.items[code], meta = store.getItemMeta(code), id = encodeURIComponent(code);
    const open = this.open.has(code), stats = this.series?.items[code] ? change(this.slice(code).mid) : null;
    const [move, color] = stats ? changeText(stats.pct) : ['', ''];
    const quotes = `<span class="quotes">Bid <b class="text-buy">${formatPrice(it.bid)}</b> · Ask <b class="text-sell">${formatPrice(it.ask)}</b> · ${formatSpreadPct(it.bid, it.ask, it.spread_pct)}</span>`;
    const head = `<button type="button" class="market-head" data-show="${id}" aria-expanded="${open}">
        <img src="assets/${id}.webp" alt="" width="22" height="22"><span>${escapeHtml(meta.name)}</span>
        <b>${midText(it.mid)}</b><small class="${color}">${move}</small></button>`;
    if (!open) return `<article data-item="${id}" class="market-card">${head}
      <div class="market-mid">${this.spark(code)}<div class="market-signals"><span>6h ${withAge(it.f6)}</span><span>24h ${withAge(it.f24)}</span></div></div>
      <div class="market-foot">${quotes}<span>${stats?.lo != null ? `${midText(stats.lo)}–${midText(stats.hi)}` : ''}</span></div></article>`;

    const link = (path, title, query = '') => `<a href="#${path}?item=${id}${query}">${title}</a>`;
    const wall = (name, w) => `${name} ${!w || !Number.isFinite(w[1]) ? '—' : w[1] > 99 ? '&gt;99h' : `~${w[1]}h`}`;
    const size = ['bid', 'ask'].map(side => it.walls[side] ? `${side === 'bid' ? 'Bid' : 'Ask'} ${formatInt(it.walls[side][0])} ₿` : '').filter(Boolean).join(' · ');
    const away = [it.bid_vs_vwap_pct, it.ask_vs_vwap_pct].some(n => Math.abs(n) > 0.5);
    const fact = (label, value, title = '') => `<div class="perf-row"${title ? ` title="${title}"` : ''}><span>${label}</span><span>${value}</span></div>`;
    return `<article data-item="${id}" class="market-card expanded">${head}
      <div class="market-foot">${quotes}${this.segments('horizon', [['6h', '6h'], ['24h', '24h']], this.horizon, 'Signal model')}</div>
      <div class="sig-readout"><time>Now</time><span>Price <b>${midText(it.mid)}</b></span><span class="both">6h ${withAge(it.f6)} 24h ${withAge(it.f24)}</span></div>
      <div class="price-view"></div>
      <div class="market-facts"><div class="perf-row" data-pressure><span>Buy pressure</span><span><i class="pressure" style="--buyers:${it.bp_h1 ?? 0}%"></i><b>${Number.isFinite(it.bp_h1) ? Math.round(it.bp_h1) + '% buyers' : '—'}</b></span></div>
        ${fact('Wall to clear', `${wall('Bid', it.walls.bid)} · ${wall('Ask', it.walls.ask)}`, size)}
        ${meta.pp > 0 ? fact('Profit per PP', `Min ${formatPPPrice(it.min_pp)} · Max ${formatPPPrice(it.max_pp)}`) : ''}
        ${away ? fact('Price vs 24h average', `Bid ${this.vs(it.bid_vs_vwap_pct)} · Ask ${this.vs(it.ask_vs_vwap_pct)}`) : ''}</div>
      <div class="market-links">${link('market/orderbook', 'Order Book')}${link('market/trades', 'Trades')}
        ${link('analytics/signals', 'Signal history', `&horizon=${this.horizon}&period=${RANGES.find(r => r[0] === this.hours)[2]}`)}${meta.pp > 0 ? link('profitability', 'Profitability') : ''}</div></article>`;
  }

  vs(n) {
    return Number.isFinite(n) ? signed(n, 1) : '—';
  }
}
