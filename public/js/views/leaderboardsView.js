import { store } from '../store.js';
import {
  formatPrice,
  formatInt,
  formatMoney,
  formatPct,
  escapeHtml,
  renderItemName,
  formatDateRange,
  formatDateShort,
} from '../utils/format.js';
import { keepPlace, refreshHistory, renderKeepingFocus, syncParams } from '../utils/dom.js';
import { isOlder } from '../utils/freshness.js';
import { ALL_ICON, itemMenu } from '../components/itemMenu.js';
import { renderEntityInline, renderProfileLink } from '../components/entityBadge.js';

const BOARDS = {
  live_sell: ['Selling now', 'Selling'],
  live_buy: ['Buying now', 'Buying'],
  trade_buyers: ['Top buyers', 'Bought'],
  trade_sellers: ['Top sellers', 'Sold'],
};
const WINDOWS = { '24h': '24H', '7d': '7D', '30d': '30D', all: 'All' };
const DAYS_FILE = 'leaderboard_days.json';
const PRICE_LIMIT = 30;

const FOUND_LIMIT = 5; // Players in one search answer


const pieces = value => `${formatInt(value)} ${Math.round(Number(value)) === 1 ? 'pc' : 'pcs'}`;

/**
 * Market → Leaderboards: 25 largest sellers and buyers, now or by completed trades.
 * A row opens the items of one participant. Orders and the last 24 hours have real prices,
 * longer periods show pieces and the average price by day.
 */
export class LeaderboardsView {
  constructor(mountEl) {
    this.mountEl = mountEl;
    this.mobile = matchMedia('(max-width: 768px)');
    this.mobile.addEventListener('change', () => {
      if (this.data) this.render();
    });
    this.data = null;
    this.scope = 'all'; // 'all' | 'item'
    this.selectedItem = 'steel';
    this.metric = 'live_sell'; // a key of BOARDS
    this.window = '24h'; // a key of WINDOWS
    this.expandedRows = new Set();
    this.openItems = new Map(); // row -> item with its prices or days in view, null when closed
    this.allPrices = new Set(); // "row item" with the full list of prices
    this.days = null; // leaderboard_days.json, false when it did not load
    this.freshDays = false; // The next request must not take the days from the browser cache
    this.daysFor = null; // The data whose days are loading now
    this.query = ''; // Name of a player to look for on every board
    mountEl.addEventListener('click', e => this.onClick(e.target));
    mountEl.addEventListener('input', e => {
      if (e.target.matches('[data-lb-search]')) this.search(e.target.value);
    });
    mountEl.addEventListener('change', e => {
      if (e.target.name !== 'leaderboard_item') return;
      this.query = '';
      this.scope = e.target.value === 'all' ? 'all' : 'item';
      if (this.scope === 'item') this.selectedItem = e.target.value;
      this.closeRows();
      this.update(e.target);
    });
  }

  async init(forceRefresh = false) {
    await store.ensureMeta(forceRefresh);
    const data = await store.fetchSlice('leaderboards.json', forceRefresh), again = !!this.data;
    this.setData(data, again);
    this.render();
    this.loadDays();
  }

  refresh(data) {
    this.setData(data, true);
    keepPlace(this.mountEl, () => this.render());
    this.loadDays();
  }

  /** New boards need new days. */
  setData(data, freshDays) {
    this.stopDays?.();
    this.data = data;
    this.days = null;
    this.freshDays = freshDays;
  }

  closeRows() {
    this.expandedRows.clear();
    this.openItems = new Map();
    this.allPrices = new Set();
  }

  /** The address names the board on screen, so F5 and a shared link open the same one. */
  syncUrl() {
    const player = this.query.trim() || null;
    const trades = this.isTradesMetric() || (player && this.window !== '24h'), plain = this.scope === 'all' && this.metric === 'live_sell';
    syncParams({
      player,
      mode: plain ? null : this.metric,
      item: plain ? null : this.scope === 'all' ? 'all' : this.selectedItem,
      window: trades ? this.window : null,
    });
  }

  /** A click on a filter or a row: redraw, keep the keyboard focus, name the board in the address. */
  update(control) {
    renderKeepingFocus(this.mountEl, control, () => this.render());
    this.syncUrl();
  }

  applyDeepLink({ item = null, mode = null, window: winKey = null, player = null } = {}) {
    const board = () => [this.metric, this.window, this.scope, this.selectedItem, this.query].join();
    const before = board();
    this.query = player || '';
    if (mode && ['live_sell', 'live_buy', 'trade_buyers', 'trade_sellers'].includes(mode)) {
      this.metric = mode;
    }
    if (winKey && ['24h', '7d', '30d', 'all'].includes(winKey)) {
      this.window = winKey;
    }
    if (item === 'all') {
      this.scope = 'all';
    } else if (item && store.meta?.items?.[item]) {
      this.scope = 'item';
      this.selectedItem = item;
    }
    if (board() !== before) {
      this.closeRows();
      if (this.data) this.render();
    }
    this.syncUrl();
  }

  renderPeriodBadge(windowKey) {
    if (windowKey === '24h') return '';
    const info = (this.data && this.data.periods_info && this.data.periods_info[windowKey]) || null;
    if (!info) return '';

    const count = info.days_count || 0;
    const target = info.target_days || 0;
    const isPartial = Boolean(info.is_partial);
    const rangeText = formatDateRange(info.start_date, info.end_date);
    const tooltip = `Data available: ${info.start_date || ''} to ${info.end_date || ''} (${count} day${count === 1 ? '' : 's'})`;

    if (windowKey === 'all') {
      return `
        <span class="period-badge" title="${escapeHtml(tooltip)}">
          ${count}d total<span class="desktop-only">${rangeText ? ` (${rangeText})` : ''}</span>
        </span>
      `;
    }

    if (isPartial) {
      return `
        <span class="period-badge badge-warning" title="${escapeHtml(tooltip)}">
          ${count} of ${target} days<span class="desktop-only">${rangeText ? ` (${rangeText})` : ''}</span>
        </span>
      `;
    }

    return `
      <span class="period-badge desktop-only" title="${escapeHtml(tooltip)}">
        ${rangeText ? escapeHtml(rangeText) : `${target}d`}
      </span>
    `;
  }

  isTradesMetric() {
    return !this.metric.startsWith('live_');
  }

  /** Real prices exist for orders and for the last 24 hours only. */
  isByDay() {
    return this.isTradesMetric() && this.window !== '24h';
  }

  /** A board, by default the one on screen, and the way it writes its numbers. `item` is null for all items. */
  getActiveLeaderboardList(metric = this.metric, item = this.scope === 'all' ? null : this.selectedItem) {
    const all = !item, selling = metric === 'live_sell', buying = ['live_buy', 'trade_buyers'].includes(metric);
    const pp = all ? 1 : store.getItemMeta(item).pp;
    const source = (all ? this.data?.global_pp : this.data?.by_item?.[item]) || {};
    const money = value => `${formatMoney(value)} ₿`, goods = value => pp > 0 ? `${formatInt(value * pp)} PP` : pieces(value);
    if (!metric.startsWith('live_')) {
      const period = source.trades?.[this.window] || {}, side = buying ? 'top_buyers' : 'top_sellers';
      return {
        label: `${buying ? 'Spent' : 'Earned'} (${WINDOWS[this.window]})`,
        list: period[side] || period[`${side}_money`] || [],
        main: entry => money(entry.value),
        sub: entry => entry.sub_value > 0 ? goods(entry.sub_value) : '',
      };
    }
    const list = source.live_depth?.[(selling ? 'top_sellers' : 'top_buyers') + (all ? '_pp' : '')] || [];
    if (!selling) return { label: 'In orders (₿)', list, main: entry => money(entry.value), sub: entry => entry.sub_value > 0 ? goods(entry.sub_value) : '' };
    return {
      label: `On sale (${pp > 0 ? 'PP' : 'pcs'})`,
      list,
      main: entry => goods(entry.value),
      sub: entry => all ? (entry.sub_value > 0 && entry.sub_value !== entry.value ? pieces(entry.sub_value) : '') :
        `${pp > 1 ? `${pieces(entry.value)} · ` : ''}${formatPct(entry.sub_value, 1)}${this.mobile.matches ? '' : ' of all'}`,
    };
  }

  // ---- Drawing ---------------------------------------------------------------------------------

  render() {
    if (!this.mountEl || !this.data) return;
    const items = store.meta?.items || {}, order = Object.values(store.meta?.production_lines || {}).flat();
    const place = code => (order.indexOf(code) + 1 || 999), name = code => store.getItemMeta(code).name;
    const codes = Object.keys(items).sort((a, b) => place(a) - place(b) || name(a).localeCompare(name(b)));
    const mobile = this.mobile.matches, all = this.scope === 'all', searching = !!this.query.trim();
    this.mountEl.innerHTML = `<div class="table-top">
        <div class="segments lb-boards" role="group" aria-label="Leaderboard">${Object.entries(BOARDS).map(([key, [long, short]]) =>
          `<button type="button" data-lb-metric="${key}" aria-pressed="${!searching && key === this.metric}" aria-label="${long}">${mobile ? short : long}</button>`).join('')}</div>
        ${itemMenu({ name: 'leaderboard_item', value: all ? 'all' : this.selectedItem, groups: [{ codes, first: [['all', 'All items']] }] })}
        <div class="search-box lb-search"><svg class="search-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" /><path d="M13 13l4 4" stroke-linecap="round" /></svg>
          <input type="text" class="search-input" data-lb-search name="player" autocomplete="off" spellcheck="false" maxlength="40" aria-label="Find a player" placeholder="Find a player…" value="${escapeHtml(this.query)}">
          <button type="button" class="search-clear-btn" data-lb-clear aria-label="Clear search" ${this.query ? '' : 'hidden'}>✕</button></div>
        ${this.isTradesMetric() || searching ? `<div class="segments" role="group" aria-label="Period">${Object.entries(WINDOWS).map(([key, label]) =>
          `<button type="button" data-lb-window="${key}" aria-pressed="${key === this.window}">${label}</button>`).join('')}</div>${this.renderPeriodBadge(this.window)}` : ''}
        ${all && !searching && this.metric === 'live_sell' ? '<small class="table-note">Without cases and scraps: they have no PP</small>' : ''}
      </div>
      <div class="table-card">${searching ? this.renderFound() : this.renderBoard()}</div>`;
  }

  renderBoard() {
    const all = this.scope === 'all', board = this.getActiveLeaderboardList();
    return `<table class="terminal-table lb-table ${all ? 'lb-scope-all' : 'lb-scope-item'}">
          <thead><tr><th style="width:46px;text-align:center">#</th><th style="text-align:left">Participant</th>
            ${all && !this.mobile.matches ? '<th style="width:32%;text-align:left">Top items</th>' : ''}
            <th class="lb-val-col" style="text-align:right">${board.label}</th></tr></thead>
          <tbody>${this.renderLeaderboardRows(board)}</tbody>
        </table>`;
  }

  // ---- One player on every board ---------------------------------------------------------------

  /** The field keeps its cursor: only the other controls and the table are drawn again. */
  search(query) {
    const had = !!this.query.trim();
    this.query = query;
    const input = this.mountEl.querySelector('[data-lb-search]');
    this.mountEl.querySelector('[data-lb-clear]').hidden = !query;
    if (had === !!query.trim()) this.mountEl.querySelector('.table-card').innerHTML = had ? this.renderFound() : this.renderBoard();
    else {
      const at = input.selectionStart;
      this.render();
      const next = this.mountEl.querySelector('[data-lb-search]');
      next.focus({ preventScroll: true });
      next.setSelectionRange(at, at);
    }
    this.syncUrl();
  }

  /** Places of the players whose name fits, the closest names first. */
  findPlayers() {
    const query = this.query.trim().toLowerCase(), players = new Map();
    for (const item of [null, ...Object.keys(this.data.by_item || {})]) {
      for (const metric of Object.keys(BOARDS)) {
        const board = this.getActiveLeaderboardList(metric, item);
        board.list.slice(0, 25).forEach((entry, i) => {
          const name = String(entry.name || '').toLowerCase();
          if (!name.includes(query)) return;
          const key = String(entry.id || name);
          if (!players.has(key)) players.set(key, { entry, rank: name === query ? 0 : name.startsWith(query) ? 1 : 2, places: [] });
          players.get(key).places.push({ item, metric, place: i + 1, value: board.main(entry) });
        });
      }
    }
    return [...players.values()].sort((a, b) => a.rank - b.rank || b.places.length - a.places.length);
  }

  renderFound() {
    const players = this.findPlayers(), period = WINDOWS[this.window];
    if (!players.length) return `<p class="lb-none">Nobody with this name in any top 25, now or over ${this.window === 'all' ? 'all time' : period}. Try another period.</p>`;
    const icon = code => code ? `<img src="assets/${escapeHtml(code)}.webp" width="22" height="22" alt="">` : ALL_ICON;
    return players.slice(0, FOUND_LIMIT).map(({ entry, places }) => `<section class="lb-found">
        <h3>${renderEntityInline(entry, true)}<small>${places.length} ${places.length === 1 ? 'place' : 'places'}</small></h3>
        ${places.sort((a, b) => a.place - b.place).map(p => `<button type="button" data-lb-go="${escapeHtml(entry.id)}" data-go-item="${escapeHtml(p.item || 'all')}" data-go-metric="${p.metric}">
          <span class="rank-badge ${p.place < 4 ? `rank-${p.place}` : ''}">#${p.place}</span>${icon(p.item)}
          <b>${p.item ? renderItemName(store.getItemMeta(p.item)) : 'All items'}</b><span>${BOARDS[p.metric][0]}${p.metric.startsWith('live_') ? '' : ` · ${period}`}</span><strong>${p.value}</strong></button>`).join('')}</section>`).join('') +
      (players.length > FOUND_LIMIT ? `<p class="lb-none">${players.length - FOUND_LIMIT} more. Type more letters.</p>` : '');
  }

  /** Opens the board with this player unfolded. */
  openPlace({ lbGo: id, goItem: item, goMetric: metric }) {
    this.query = '';
    this.metric = metric;
    this.scope = item === 'all' ? 'all' : 'item';
    if (item !== 'all') this.selectedItem = item;
    this.closeRows();
    this.expandedRows.add(id);
    this.days ||= null;
    this.render();
    this.syncUrl();
    this.loadDays();
    const row = this.mountEl.querySelector(`[data-lb-row="${CSS.escape(id)}"]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'center' });
  }

  /** The same shares as in the open row. */
  renderTopItemsPreview(entry) {
    const rows = this.breakdown(entry).sort((a, b) => b.weight - a.weight), top = rows.slice(0, 3), extra = rows.length - top.length;
    if (!rows.length) return '<span class="text-muted mono" style="font-size:max(11px,0.74rem)">—</span>';
    return `<div class="lb-top-items-cell">${top.map(x => `<span class="lb-top-item-pill" title="${escapeHtml(x.meta.name)}: ${x.share}">
        <img src="assets/${escapeHtml(x.code)}.webp" alt="" class="lb-top-item-icon" loading="lazy" /><span class="mono">${x.share}</span></span>`).join('')}
      ${extra > 0 ? `<span class="lb-top-item-more mono">+${extra}</span>` : ''}</div>`;
  }

  renderLeaderboardRows(board) {
    const mobile = this.mobile.matches, items = this.scope === 'all' && !mobile, columns = items ? 4 : 3;
    if (!board.list.length) return `<tr><td colspan="${columns}" class="text-center text-muted" style="padding:28px">Nobody here for this choice.</td></tr>`;
    return board.list.slice(0, 25).map((entry, i) => {
      const key = String(entry.id || i), open = this.expandedRows.has(key), sub = board.sub(entry);
      return `<tr tabindex="0" aria-expanded="${open}" class="item-row ${open ? 'expanded' : ''}" data-lb-row="${escapeHtml(key)}">
          <td class="text-center"><span class="rank-badge ${i < 3 ? `rank-${i + 1}` : ''}">#${i + 1}</span></td>
          <td><div class="lb-participant-cell"><span class="expand-caret">▶</span>${renderEntityInline(entry, true, !mobile)}</div></td>
          ${items ? `<td>${this.renderTopItemsPreview(entry)}</td>` : ''}
          <td class="text-right"><span class="metric-primary text-buy">${board.main(entry)}</span>${sub ? `<span class="metric-sub">${sub}</span>` : ''}</td>
        </tr>${open ? `<tr class="drawer-row"><td colspan="${columns}"><div class="drawer-container">${mobile ? renderProfileLink(entry) : ''}${this.renderBreakdown(key, entry)}</div></td></tr>` : ''}`;
    }).join('');
  }

  // ---- One participant -------------------------------------------------------------------------

  /** Sellers now are compared by PP, but cases and scraps have none. */
  sharesPP(items) { return this.metric === 'live_sell' && items.some(x => x.pp); }

  /** Items of a participant with everything the two layouts need. Shares are of the total in the row: PP for sellers now, else ₿. */
  breakdown(entry) {
    const items = (entry.by_item || []).map(b => {
      const meta = store.getItemMeta(b.item), units = Number(b.units) || 0, money = Number(b.money) || 0;
      const orders = this.isByDay() ? [] : (b.orders || []).map(o => ({ price: Number(o.price ?? o.p), units: Number(o.quantity ?? o.q) })).filter(o => o.units > 0);
      const pp = b.pp > 0 ? b.pp : meta.pp > 0 ? units * meta.pp : 0;
      return {
        code: b.item, meta, units, orders, money, pp, average: b.avg_price,
        // One price that equals the average tells nothing new
        more: this.isByDay() || orders.length > 1,
      };
    });
    const byPP = this.sharesPP(items);
    for (const x of items) x.weight = byPP ? x.pp : x.money;
    const total = items.reduce((sum, x) => sum + x.weight, 0) + this.archivedMoney(entry);
    for (const x of items) x.share = this.shareText(x.weight, total);
    // The file sorts sellers by PP, so cases and scraps went last there whatever their share
    return byPP ? items : items.sort((a, b) => b.money - a.money);
  }

  /** Items that are not in the game any more: the total has their money, the list does not. */
  archivedMoney(entry) {
    if (this.metric === 'live_sell') return 0;
    const rest = (Number(entry.value) || 0) - (entry.by_item || []).reduce((sum, b) => sum + (Number(b.money) || 0), 0);
    return rest >= 1 ? rest : 0; // Less than 1 ₿ is rounding
  }

  shareText(part, total) {
    const share = total > 0 ? (part / total) * 100 : 0;
    return share > 0 && share < 1 ? '&lt;1%' : `${Math.round(share)}%`;
  }

  /** The item with its prices in view. A computer always shows one, a phone waits for a tap. */
  openItem(key, rows) {
    if (this.openItems.has(key)) return this.openItems.get(key);
    return !this.mobile.matches || (this.scope === 'item' && rows[0].more) ? rows[0].code : null;
  }

  renderBreakdown(key, entry) {
    const rows = this.breakdown(entry);
    if (!rows.length) return '<p class="text-muted">No items to show.</p>';
    const open = this.openItem(key, rows), id = `data-lb-key="${escapeHtml(key)}"`;
    const archived = this.archivedMoney(entry), byPP = this.sharesPP(rows), rest = this.shareText(archived, Number(entry.value));
    const image = (code, size) => `<img src="assets/${escapeHtml(code)}.webp" width="${size}" height="${size}" alt="" loading="lazy">`;
    if (this.mobile.matches) {
      return `<div class="lb-items">${rows.map(x => {
        const on = open === x.code && x.more, tag = x.more ? 'button' : 'div';
        return `<${tag} class="lb-item" ${x.more ? `type="button" ${id} data-lb-item="${escapeHtml(x.code)}" aria-expanded="${on}"` : ''}>${image(x.code, 26)}
          <b>${renderItemName(x.meta)}</b><strong>${formatMoney(x.money)} ₿</strong>
          <small>${x.pp ? `${formatInt(x.pp)} PP` : pieces(x.units)}${x.pp && x.pp !== x.units ? ` · ${pieces(x.units)}` : ''}</small><small>avg ${formatPrice(x.average)}${rows.length > 1 || archived ? ` · ${x.share}${byPP ? ' of PP' : ''}` : ''}</small>
          <i>${x.more ? (on ? '▾' : '▸') : ''}</i></${tag}>${on ? `<div class="lb-more">${this.renderMore(key, entry, x)}</div>` : ''}`;
      }).join('')}${archived ? `<div class="lb-item archived"><span></span><b>Archived items</b><strong>${formatMoney(archived)} ₿</strong><small>not in the game now</small><small>${rest}</small><i></i></div>` : ''}</div>`;
    }
    const chosen = rows.find(x => x.code === open) || rows[0];
    return `<div class="lb-split"><table class="fact-table lb-facts"><thead><tr><th>Item</th><th>PP</th><th>Pieces</th><th>Average price</th><th>Value</th><th>${byPP ? 'PP share' : 'Share'}</th></tr></thead><tbody>${
      rows.map(x => `<tr tabindex="0" ${id} data-lb-item="${escapeHtml(x.code)}" ${x === chosen ? 'class="on" aria-current="true"' : ''}>
        <td>${image(x.code, 22)}${escapeHtml(x.meta.name)}</td><td>${x.pp ? formatInt(x.pp) : '<span class="text-muted">–</span>'}</td><td>${formatInt(x.units)}</td>
        <td>${formatPrice(x.average)}</td><td class="text-btc">${formatMoney(x.money)} ₿</td><td class="text-muted">${x.share}</td></tr>`).join('')}${
      archived ? `<tr class="archived" title="Not in the game now"><td>Archived items</td><td></td><td></td><td></td><td class="text-btc">${formatMoney(archived)} ₿</td><td class="text-muted">${rest}</td></tr>` : ''}</tbody></table>
      <div>${this.renderMore(key, entry, chosen)}</div></div>`;
  }

  renderMore(key, entry, x) {
    const head = (text, columns = '') => `<div class="lb-head">${this.mobile.matches ? '' : `<b>${escapeHtml(x.meta.name)}</b>`}<span>${text}</span>${columns}</div>`;
    if (!this.isByDay()) {
      if (!x.orders.length) return head('No prices to show.');
      if (x.orders.length === 1) return head(`all at ${formatPrice(x.orders[0].price)} ₿`);
      const prices = x.orders.map(o => o.price);
      return head(`${prices.length} prices, ${formatPrice(Math.min(...prices))} – ${formatPrice(Math.max(...prices))}`, '<small>pcs</small>') + this.renderPrices(key, x);
    }
    if (this.days === false) return head('Daily details are not available right now.');
    if (!this.days) return head('Loading days…');
    const days = this.daysOf(entry.id, x);
    if (!this.addsUp(days, x)) return head('Daily details are not available right now.');
    if (!days.length) return head('No daily details for this item.');
    const top = Math.max(1, ...days.filter(d => d.date).map(d => d.units));
    return `${head('by day')}<table class="ladder"><thead><tr><th>Day</th><th></th><th>pcs</th><th>avg price</th></tr></thead><tbody>${days.map(d =>
      `<tr><td>${d.label}</td><td>${d.date ? `<i style="width:${Math.max(1, (d.units / top) * 100).toFixed(1)}%"></i>` : ''}</td><td>${formatInt(d.units)}</td><td>${formatPrice(d.money / d.units)}</td></tr>`).join('')}</tbody></table>`;
  }

  renderPrices(key, x) {
    const full = this.allPrices.has(`${key} ${x.code}`), sorted = [...x.orders].sort((a, b) => b.units - a.units), top = sorted[0];
    const shown = (full ? sorted : sorted.slice(0, PRICE_LIMIT)).sort((a, b) => b.price - a.price);
    return `<table class="ladder"><tbody>${shown.map(o => `<tr class="${o === top ? 'top' : ''}"><td>${formatPrice(o.price)}</td>
      <td><i style="width:${Math.max(1, (o.units / top.units) * 100).toFixed(1)}%"></i></td><td>${formatInt(o.units)}</td></tr>`).join('')}</tbody></table>
      ${sorted.length > PRICE_LIMIT ? `<button type="button" class="quiet" data-lb-key="${escapeHtml(key)}" data-lb-prices="${escapeHtml(x.code)}">${
        full ? `Show the ${PRICE_LIMIT} largest` : `Show all ${sorted.length} prices`}</button>` : ''}`;
  }

  /**
   * Days of the chosen period, newest first. All time reaches further back than the file,
   * so the rest becomes one line and the pieces still add up to the total. It can be the only line.
   */
  daysOf(id, x) {
    const rows = this.days?.participants?.[id]?.[this.metric === 'trade_buyers' ? 'buy' : 'sell']?.[x.code] || [];
    const { start_date: start = '', end_date: end = '' } = this.data.periods_info?.[this.window] || {};
    const days = rows.map(([index, units, money]) => ({ date: this.days.days[index], units, money }))
      .filter(d => d.date >= start && d.date <= end && d.units > 0)
      .map(d => ({ ...d, label: formatDateShort(d.date) })).reverse();
    if (this.window === 'all') {
      const units = x.units - days.reduce((sum, d) => sum + d.units, 0), money = x.money - days.reduce((sum, d) => sum + d.money, 0);
      if (units > 0 && money > 0) days.push({ label: 'Earlier', units, money });
    }
    return days;
  }

  /**
   * The two files can be of different snapshots. The days of 7D and 30D are over, so their numbers are mostly the same,
   * but not right after midnight. All time has today in it, and there an older file would hide the difference in Earlier.
   */
  addsUp(days, x) {
    const { timestamp: ts } = this.days, board = this.data.timestamp;
    return ts === board || (!(this.window === 'all' && ts < board) && days.reduce((sum, d) => sum + d.units, 0) === x.units);
  }

  /** Loaded once, for an open row of a longer period, and again while the file is missing or older than the board. */
  async loadDays() {
    if (this.days || !this.isByDay() || !this.expandedRows.size || this.daysFor === this.data) return;
    const data = this.daysFor = this.data;
    const show = days => {
      this.days = days;
      keepPlace(this.mountEl, () => this.render());
    };
    const days = await store.fetchSlice(DAYS_FILE, this.freshDays).catch(() => false); // The text in the row says so
    if (data !== this.data) return;
    this.daysFor = null;
    if (days) this.freshDays = false;
    if (days.timestamp > data.timestamp) window.dispatchEvent(new Event('newer-data')); // The board is the old one
    show(days);
    this.stopDays?.();
    if (isOlder(DAYS_FILE, days, data.timestamp)) this.stopDays = refreshHistory(store, DAYS_FILE, this.mountEl, show, { minTs: data.timestamp, now: true, held: days || {} });
  }

  // ---- Events ----------------------------------------------------------------------------------

  onClick(target) {
    const place = target.closest('[data-lb-go]');
    if (place) return target.closest('a') ? undefined : this.openPlace(place.dataset);
    if (target.closest('[data-lb-clear]')) {
      this.search('');
      this.mountEl.querySelector('[data-lb-search]').value = '';
      return this.mountEl.querySelector('[data-lb-search]').focus();
    }
    const metric = target.closest('[data-lb-metric]'), period = target.closest('[data-lb-window]');
    const prices = target.closest('[data-lb-prices]'), item = target.closest('[data-lb-item]'), row = target.closest('[data-lb-row]');
    if (metric || period) {
      if (metric) {
        this.metric = metric.dataset.lbMetric;
        this.query = '';
      }
      else this.window = period.dataset.lbWindow;
      this.closeRows();
    } else if (prices) {
      const id = `${prices.dataset.lbKey} ${prices.dataset.lbPrices}`;
      if (!this.allPrices.delete(id)) this.allPrices.add(id);
    } else if (item) {
      const { lbKey: key, lbItem: code } = item.dataset;
      this.openItems.set(key, this.mobile.matches && item.getAttribute('aria-expanded') === 'true' ? null : code);
    } else if (row && !target.closest('a')) {
      const key = row.dataset.lbRow;
      if (!this.expandedRows.delete(key)) {
        this.expandedRows.add(key);
        this.days ||= null; // Try again after a failure
        this.loadDays();
      }
    } else return;
    this.update(metric || period || prices || item || row);
  }
}
