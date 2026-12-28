import { SignalChart } from '../components/signalChart.js';
import { signalWhy } from '../components/signalWhy.js';
import { store } from '../store.js';
import { roomNow, signalNow } from '../contracts.js';
import { tidyEvents } from '../utils/insights.js';
import { PERIODS, ROOMS, nowText, readPref, roomIcon, signalCell } from '../utils/signals.js';
import { arrowText, shortAge, tone } from '../utils/series.js';
import { WIDE, hasParams, holdStill, keepPlace, refreshHistory, syncParams } from '../utils/dom.js';
import { SECTIONS } from '../utils/freshness.js';
import {
  formatPrice,
  formatBtcShort,
  formatSpreadPct,
  escapeHtml,
  renderItemName,
} from '../utils/format.js';

const HISTORY = 'signals_history.json';
const SORTS = ['signal', 'room', 'vol_spike_x'];
/** The chosen order works inside each group, so signals that are on now always come first. */
const GROUPS = [['On now', ''], ['Fading', 'too late to enter'], ['No signal', '']];
const groupOf = it => {
  const s = signalNow(it.signal);
  return !s ? GROUPS.length : s.level ? 0 : s.side ? 1 : 2;
};
const CHANGES = { new: 'New', stronger: 'Stronger', quiet: 'Quiet', back: 'Back', closed: 'Closed', turned: 'Turned' };

/**
 * Analytics → Signals: one short row per item, the reasons behind it on demand, and the history chart.
 * On a wide screen the chart and the reasons stay on the right, and a row only picks the item.
 */
export class AnalyticsView {
  constructor(mountEl) {
    this.mountEl = mountEl;
    this.wide = matchMedia(WIDE);
    this.wide.addEventListener('change', () => {
      if (this.mountEl.querySelector('.signals')) keepPlace(this.mountEl, () => this.refreshTable());
    });
    this.data = null;
    this.historyData = null;
    this.filter = 'all'; // 'all' | 'on' | 'changed' | 'mine' | 'hot'
    this.sortField = 'signal'; // One of SORTS
    this.sortDesc = true;
    const [field, desc] = store.prefs.sort?.signals || [];
    if (SORTS.includes(field)) Object.assign(this, { sortField: field, sortDesc: desc !== false });
    this.expandedItems = new Set();
    this.reasons = new Set(); // Items with "Why this signal" open
    this.listed = ''; // My Market as the table shows it, see listKey()
    this.historyChart = null;
    this.chartState = { item: null, ...readPref(store.prefs.chartPrefs, 'signals', { period: ['3d', PERIODS.map(p => p.key)] }) };
  }

  /** `kept` is the refresh button: the chart stays until the new history comes, a link to a signal still opens it. */
  async init(forceRefresh = false, subtab = null, kept = false) {
    await store.ensureMeta(forceRefresh);
    if (!kept) this.pendingJump = null;
    this.data = await store.fetchSlice('analytics.json', forceRefresh);
    if (this.data.items?.[store.state.item]) this.chartState.item = store.state.item;
    if (kept && this.historyData) this.refreshTable();
    else {
      this.historyData = null;
      this.render();
    }
    this.loadHistory();
  }

  refresh(data) {
    this.data = data;
    keepPlace(this.mountEl, () => this.refreshTable());
    this.updateHistory();
  }

  /**
   * Brings the chart up to the newest moment the site knows about. The table, Events and a link can be ahead of its file:
   * they already have a signal that has just begun, or the end of one. `now` does not wait until the chart is in view.
   */
  updateHistory(now = false) {
    const events = store.cache.get(SECTIONS.events.file)?.snapshot_ts || 0;
    this.stopHistory?.();
    this.stopHistory = refreshHistory(store, HISTORY,
      this.mountEl.querySelector('#analytics-history-chart-mount'), history => {
        if (history === this.historyData) return;
        this.historyData = history;
        this.mountHistoryChart();
      }, { minTs: Math.max(this.data.timestamp, events, this.historyChart?.linked || 0), now, held: this.historyData, tried: () => this.historyChart?.markLate() });
  }

  async loadHistory() {
    const turn = this.loading = {}; // The table can be updated while the history is on its way
    try {
      const history = await store.fetchSlice(HISTORY);
      if (turn !== this.loading) return;
      this.historyData = history;
      this.mountHistoryChart();
      if (this.pendingJump && store.state.section === 'analytics' && store.state.analyticsSubtab === 'signals') this.jump();
      else this.updateHistory();
    } catch {
      const mount = this.mountEl.querySelector('#analytics-history-chart-mount');
      if (!mount || turn !== this.loading) return;
      mount.innerHTML = '<button class="action">Retry signal history</button>';
      mount.firstChild.onclick = () => this.loadHistory();
    }
  }

  /** Back on this screen: the item may have been chosen on another one. A link says for itself what to open. */
  resume(params) {
    const code = store.state.item, wide = this.wide.matches;
    if (this.listed !== this.listKey()) keepPlace(this.mountEl, () => this.refreshTable()); // My Market was changed there
    else this.renderFilters();
    if (hasParams(params) || !this.data?.items?.[code] || (code === this.chartState.item && (wide || this.expandedItems.has(code)))) return;
    this.selectItem(code);
    if (!wide) this.expandedItems.add(code);
    this.refreshTable();
  }

  /** My Market, while the table shows only it. */
  listKey() { return this.filter === 'mine' ? store.prefs.favorites.join() : ''; }

  /** The star of `code` was pressed. On a phone the row stays until the next visit, so a slip can be undone. Without the last star all rows come back. */
  onPreferences(code) {
    if (!this.data) return;
    if (this.listed !== this.listKey() && (this.wide.matches || !this.getFilterCounts().mine)) {
      holdStill(() => this.row(code), () => keepPlace(this.mountEl, () => this.refreshTable()));
    } else this.renderFilters();
  }

  jump() {
    if (!this.pendingJump || !this.historyChart || !this.historyData) return;
    this.historyChart.jump({ ...this.pendingJump, period: this.chartState.period });
    this.pendingJump = null;
    this.updateHistory(true);
  }

  /** A link with a time or a period opens the chart, any other link opens the row. Old links also had a model. */
  focusItem(code, params = new URLSearchParams()) {
    if (!this.data?.items?.[code]) return;
    if (PERIODS.some(p => p.key === params.get('period'))) this.chartState.period = params.get('period');
    if (['ts', 'period', 'horizon'].some(name => params.has(name))) {
      // selectItem() would rewrite the address and lose the signal time.
      this.chartState.item = store.state.item = code;
      this.showSelected();
      this.pendingJump = { item: code, ts: Number(params.get('ts')) };
      this.jump();
      return;
    }
    this.pendingJump = null;
    const beside = this.wide.matches && code === this.chartState.item; // On the right already, so Back does not touch the filter
    this.selectItem(code);
    if (!beside && !this.matches(this.data.items[code], this.filter)) this.filter = 'all';
    if (!this.wide.matches) this.expandedItems.add(code);
    this.refreshTable();
    this.row(code)?.scrollIntoView({ block: this.wide.matches ? 'nearest' : 'center' });
  }

  /** The chart follows the last opened item. */
  selectItem(code) {
    this.pendingJump = null;
    this.chartState.item = store.state.item = code;
    this.showSelected();
    if (!this.historyChart) {
      // The chart keeps the address in step, but its history is still loading.
      syncParams({ item: code, ts: null, horizon: null });
      return;
    }
    if (this.historyChart.period !== this.chartState.period) this.historyChart.setPeriod(this.chartState.period);
    this.historyChart.selectItem(code);
    syncParams({ item: code });
  }

  /** F5 and a shared link open the same item, as on the other screens. A link to one signal stays whole. */
  syncUrl() {
    const code = store.state.item;
    if (!/[?&]ts=/.test(location.hash)) syncParams({ item: code === this.chartState.item ? code : null });
  }

  row(code) {
    return this.mountEl.querySelector(`[data-an-row="${CSS.escape(code)}"]`);
  }

  /** Wide screen: marks the chosen row and puts its details below the chart. */
  showSelected() {
    const box = this.mountEl.querySelector('.signals-side .signal-details'), wide = this.wide.matches;
    if (!box) return;
    if (wide) this.chartState.item ||= this.getFilteredSortedItems()[0]?.code || this.getAllItemsList()[0].code;
    const code = this.chartState.item;
    this.mountEl.querySelectorAll('[data-an-row]').forEach(row => {
      const on = wide && row.dataset.anRow === code;
      row.classList.toggle('selected', on);
      if (on) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
    });
    const it = wide && this.data.items[code];
    box.hidden = !it;
    box.innerHTML = it ? this.renderDetails(it, store.getItemMeta(code)) : '';
    if (it) this.bindDetails(box);
  }

  /** Arrow keys walk through the table. A hidden choice starts from the nearest end. */
  step(direction) {
    const codes = this.getFilteredSortedItems().map(it => it.code), at = codes.indexOf(this.chartState.item);
    const next = codes[at < 0 ? (direction > 0 ? 0 : codes.length - 1) : at + direction];
    if (!next) return;
    this.selectItem(next);
    const row = this.row(next);
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest' });
  }

  /** Changes of the last hour, the newest first. */
  recentChanges(it) {
    return tidyEvents(signalNow(it.signal)?.news || []).sort((a, b) => b.ts - a.ts);
  }

  renderChangeRow(it, meta, expanded) {
    const badge = n => `<span class="level-badge level-${n}">${arrowText(n)}</span>`;
    const lines = this.recentChanges(it).map(({ kind, from, to, ts }) => `<div class="signal-transition">
        <span class="signal-path">${badge(from)} → ${badge(to)}</span>
        <span>${CHANGES[kind] || (Math.abs(to) > Math.abs(from) ? 'Stronger' : 'Weaker')}</span>
        <time>${shortAge(this.data.timestamp - ts)}</time>
      </div>`).join('');
    return `<tr tabindex="0" ${this.rowState(expanded)} data-an-row="${escapeHtml(it.code)}">
      <td colspan="4"><div class="change-entry">
        <div class="product-cell"><span class="expand-caret">▶</span>
          <img src="assets/${escapeHtml(it.code)}.webp" alt="" class="item-icon" />
          ${renderItemName(meta)}
          <span class="change-quotes mono">Bid ${formatPrice(it.best_bid)} · Ask ${formatPrice(it.best_ask)}</span>
        </div>
        <div>${lines}</div>
      </div></td>
    </tr>`;
  }

  rowState(expanded) {
    return this.wide.matches ? 'class="item-row"' : `class="item-row ${expanded ? 'expanded' : ''}" aria-expanded="${expanded}"`;
  }

  formatClearHrs(hrs) {
    if (hrs === null || hrs === undefined || !Number.isFinite(Number(hrs))) return '—';
    const h = Number(hrs);
    if (h >= 100) return '>99h';
    return `~${h.toFixed(1)}h`;
  }

  getAllItemsList() {
    return Object.values(this.data?.items || {});
  }

  matches(it, filter) {
    if (filter === 'on') return groupOf(it) === 0;
    if (filter === 'changed') return this.recentChanges(it).length > 0;
    if (filter === 'hot') return Boolean(it.is_hot_anomaly);
    if (filter === 'mine') return store.prefs.favorites.includes(it.code);
    return true;
  }

  getFilterCounts() {
    const all = this.getAllItemsList();
    return Object.fromEntries(['all', 'on', 'changed', 'mine', 'hot'].map(f => [f, all.filter(it => this.matches(it, f)).length]));
  }

  getFilteredSortedItems() {
    const filtered = this.getAllItemsList().filter(it => this.matches(it, this.filter));
    if (this.filter === 'changed') {
      const latest = it => this.recentChanges(it)[0].ts;
      return filtered.sort((a, b) => latest(b) - latest(a) || a.code.localeCompare(b.code));
    }
    const value = it => {
      const s = signalNow(it.signal), room = roomNow(it.room);
      // The strongest signals first, then the newest. Quiet ones by the time they went quiet
      if (this.sortField === 'signal') return s?.level ? [s.level, s.started] : s?.side ? [s.lit] : [];
      // How many times the usual move covers the spread, inside of one level
      if (this.sortField === 'room') return room ? [room.level_24h, room.move_24h / room.spread_pct] : [];
      return Number.isFinite(it.vol_spike_x) ? [it.vol_spike_x] : [];
    };
    const name = it => store.getItemMeta(it.code)?.name || String(it.code);
    return filtered.sort((a, b) => {
      const x = value(a), y = value(b), order = x.length && y.length ? x.reduce((sum, v, i) => sum || v - y[i], 0) : 0;
      return groupOf(a) - groupOf(b) || Number(!x.length) - Number(!y.length) || (this.sortDesc ? -order : order) || name(a).localeCompare(name(b));
    });
  }

  render() {
    if (!this.mountEl) return;
    if (!this.getAllItemsList().length) {
      this.mountEl.innerHTML = '<div class="table-card"><p class="text-muted" style="padding:28px;text-align:center">Signals appear after the next update.</p></div>';
      return;
    }
    const sortable = (field, label, title) =>
      `<th tabindex="0" class="sortable" data-sort="${field}" title="${title}">${label}</th>`;
    this.mountEl.innerHTML = `<div class="signals">
      <div class="signals-list">
        <div class="signal-filters" role="group" aria-label="Filter signals"></div>
        <div class="table-card"><table class="terminal-table signals-table">
          <thead><tr><th>Item</th>${sortable('signal', 'Signal', 'Where the price is likely to go, how strong it is and for how long')}
            ${sortable('room', 'Room', 'Room to profit: how much the price usually moves in 24h against the spread')}
            ${sortable('vol_spike_x', 'Vol 1h', 'Last hour against the 24h hourly average')}</tr></thead>
          <tbody></tbody></table></div></div>
      <div class="signals-side"><div id="analytics-history-chart-mount"></div>
        <div class="signal-details" hidden></div></div></div>`;
    this.mountEl.querySelector('.signals-table').addEventListener('keydown', e => {
      const direction = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (!direction || !this.wide.matches) return;
      e.preventDefault();
      this.step(direction);
    });
    this.mountEl.querySelectorAll('th.sortable').forEach(th => th.addEventListener('click', () => {
      this.sortDesc = this.sortField !== th.dataset.sort || !this.sortDesc;
      this.sortField = th.dataset.sort;
      store.saveSort('signals', this.sortField, this.sortDesc);
      this.refreshTable();
    }));
    this.refreshTable();
    this.mountHistoryChart();
  }

  mountHistoryChart() {
    const chartMount = this.mountEl.querySelector('#analytics-history-chart-mount');
    if (!chartMount) return;
    if (!this.historyData) {
      chartMount.textContent = 'Loading history…';
      return;
    }
    const topItem = this.getFilteredSortedItems()[0]?.code || this.getAllItemsList()[0]?.code || null;
    this.historyChart ||= new SignalChart({
      ...this.chartState,
      item: this.chartState.item || topItem,
      late: () => store.behind(HISTORY, this.data.timestamp),
      onStateChange: state => {
        // Not the first item, the chart opens it by itself
        if (state.item && state.item !== (this.chartState.item || topItem)) {
          store.state.item = state.item;
          syncParams({ item: state.item });
        }
        Object.assign(this.chartState, state);
        this.showSelected();
      },
    });
    // The page is shorter for a moment, until the signal is drawn again
    keepPlace(this.mountEl, () => this.historyChart.mountAt(chartMount, this.historyData, topItem));
  }

  renderFilters(counts = this.getFilterCounts()) {
    const box = this.mountEl.querySelector('.signal-filters');
    if (!box) return;
    const pill = (id, label) => `<button type="button" class="filter-pill ${this.filter === id ? 'active' : ''}" data-filter="${id}"
      aria-pressed="${this.filter === id}">${label}</button>`;
    box.innerHTML = pill('all', `All ${counts.all}`) + pill('on', `On now ${counts.on}`) + pill('changed', `Changed 1h ${counts.changed}`) +
      pill('mine', `★ Mine${counts.mine ? ' ' + counts.mine : ''}`) + (counts.hot ? pill('hot', `Hot volume ${counts.hot}`) : '');
    // The row scrolls on a phone. A fade tells that there is more on the right.
    box.onscroll = () => box.classList.toggle('has-more', box.scrollWidth - box.clientWidth - box.scrollLeft > 4);
    box.onscroll();
    box.querySelectorAll('[data-filter]').forEach(el => el.onclick = () => {
      if (el.dataset.filter === 'mine' && !this.getFilterCounts().mine) {
        location.hash = '#favorites';
        return;
      }
      this.filter = el.dataset.filter;
      keepPlace(this.mountEl, () => this.refreshTable());
    });
  }

  refreshTable() {
    const root = this.mountEl, counts = this.getFilterCounts();
    if (['hot', 'mine'].includes(this.filter) && !counts[this.filter]) this.filter = 'all';
    this.listed = this.listKey();
    this.renderFilters(counts);
    root.querySelector('.signals-table thead').hidden = this.filter === 'changed';
    root.querySelectorAll('th[data-sort]').forEach(th => {
      const on = th.dataset.sort === this.sortField;
      th.classList.toggle('sorted', on);
      th.setAttribute('aria-sort', on ? (this.sortDesc ? 'descending' : 'ascending') : 'none');
      th.querySelector('.sort-arrow')?.remove();
      if (on) th.insertAdjacentHTML('beforeend', `<span class="sort-arrow">${this.sortDesc ? '↓' : '↑'}</span>`);
    });
    this.renderTableRows();
  }

  /** Is the usual move larger than the spread? The strength of a signal does not tell this. */
  renderRoom(it) {
    const room = roomNow(it.room);
    if (!room) return '';
    const day = room.level_24h, pct = n => (n > 0 && n < 0.095 ? n.toFixed(2) : n.toFixed(1)) + '%';
    const advice = ['Better for timing your own sale or purchase than for a quick trade.', 'A quick trade needs a good moment.', 'The usual move is well above the spread.'][day];
    return `<div class="room-note">${roomIcon(day)} <b>Room to profit: ${ROOMS[day]}</b>
      <p>Usually moves ${pct(room.move_24h)} in 24h. The spread${room.order ? ' for 1,000 ₿' : ''} is ${pct(room.spread_pct)}.${signalNow(it.signal)?.level ? ' ' + advice : ''}</p></div>`;
  }

  renderRow(it, meta, expanded) {
    const code = escapeHtml(it.code);
    return `<tr tabindex="0" ${this.rowState(expanded)} data-an-row="${code}">
      <td><div class="signal-item"><span class="expand-caret">▶</span><img src="assets/${code}.webp" alt="" width="22" height="22" loading="lazy"><span>${escapeHtml(meta.name)}</span></div></td>
      <td>${signalCell(signalNow(it.signal), this.data.timestamp)}</td>
      <td>${roomNow(it.room) ? roomIcon(it.room.level_24h) : '<span class="text-muted">—</span>'}</td>
      <td class="${it.is_hot_anomaly ? 'text-btc' : ''}">${Number.isFinite(it.vol_spike_x) ? it.vol_spike_x.toFixed(1) + '×' : '—'}</td></tr>`;
  }

  renderTableRows() {
    const tbody = this.mountEl.querySelector('.signals-table tbody');
    const items = this.getFilteredSortedItems(), split = !['on', 'changed'].includes(this.filter);
    const heading = (it, i) => {
      const group = groupOf(it), [title, note] = GROUPS[group] || [];
      if (!split || !title || (i && groupOf(items[i - 1]) === group)) return '';
      return `<tr class="group-row"><th colspan="4" scope="colgroup"><b>${title} · ${items.filter(x => groupOf(x) === group).length}</b>${note ? ` <span>${note}</span>` : ''}</th></tr>`;
    };
    const empty = this.filter === 'on' ? 'No signals right now.' : 'No items here right now.';
    tbody.innerHTML = items.map((it, i) => {
      const meta = store.getItemMeta(it.code), expanded = !this.wide.matches && this.expandedItems.has(it.code);
      return heading(it, i) + (this.filter === 'changed' ? this.renderChangeRow(it, meta, expanded) : this.renderRow(it, meta, expanded)) +
        (expanded ? `<tr class="drawer-row"><td colspan="4"><div class="signal-details">${this.renderDetails(it, meta)}</div></td></tr>` : '');
    }).join('') || `<tr><td colspan="4" class="text-muted signals-empty">${empty}</td></tr>`;
    tbody.querySelectorAll('[data-an-row]').forEach(row => row.addEventListener('click', () => {
      const code = row.dataset.anRow;
      if (this.wide.matches) {
        this.selectItem(code);
        return;
      }
      if (this.expandedItems.delete(code)) {
        if (store.state.item === code) store.state.item = null;
        this.syncUrl();
      } else {
        this.expandedItems.add(code);
        this.selectItem(code);
      }
      const focused = document.activeElement === row;
      this.renderTableRows();
      if (focused) this.row(code)?.focus({ preventScroll: true });
    }));
    this.bindDetails(tbody);
    this.showSelected();
  }

  bindDetails(root) {
    root.querySelectorAll('[data-stop-prop]').forEach(el => el.addEventListener('click', e => e.stopPropagation()));
    root.querySelectorAll('[data-why]').forEach(el => el.addEventListener('toggle', () => {
      if (el.open) this.reasons.add(el.dataset.why);
      else this.reasons.delete(el.dataset.why);
    }));
    // The address may already be this one, then no route change would follow.
    root.querySelectorAll('[data-history]').forEach(el => el.addEventListener('click', e => {
      if (location.hash !== el.hash) return;
      e.preventDefault();
      this.focusItem(el.dataset.history, new URLSearchParams(el.hash.split('?')[1]));
    }));
  }

  renderDetails(it, meta) {
    const code = encodeURIComponent(it.code), link = (path, title) => `<a href="#${path}?item=${code}" class="drawer-quick-link">${title} ↗</a>`;
    const fact = (label, value) => `<div class="perf-row"><span>${label}</span><span>${value}</span></div>`;
    const wall = (btc, hours) => `${formatBtcShort(btc || 0)} ₿ · clears in ${escapeHtml(this.formatClearHrs(hours))}`;
    const share = n => Number.isFinite(n) ? `${Math.round(n)}% buyers` : '—';
    const signal = signalNow(it.signal), arrows = signal?.side ? signal.side * (signal.level || signal.best) : 0, why = signalWhy(signal);
    return `<div class="signal-levels"><p>${arrows ? `<b class="${tone(arrows)} ${signal.level ? '' : 'pale'}">${arrowText(arrows)}</b> ` : ''}${nowText(signal, this.data.timestamp)}</p>
        <a class="action" data-history="${escapeHtml(it.code)}" href="#analytics/signals?item=${code}&period=${this.chartState.period}">Signal history</a></div>
      ${this.renderRoom(it)}
      <div class="signal-facts">
        ${fact('Bid · Ask', `<b class="text-buy">${formatPrice(it.best_bid)}</b> · <b class="text-sell">${formatPrice(it.best_ask)}</b> · ${formatSpreadPct(it.best_bid, it.best_ask, it.spread_pct)}`)}
        ${fact('Buy pressure', share(it.bp_h1))}
        ${fact('Bid wall', wall(it.buy_w2_btc, it.clear_buy_hrs))}
        ${fact('Ask wall', wall(it.sell_w2_btc, it.clear_sell_hrs))}
        ${fact('Volume, last hour', `${formatBtcShort(it.vol_1h_btc || 0)} ₿ · ${Number(it.vol_spike_x || 0).toFixed(1)}× average`)}
        ${fact('Trades, last hour', share(it.taker_buy_pct_1h))}</div>
      ${why ? `<details class="signal-why" data-why="${escapeHtml(it.code)}" ${this.reasons.has(it.code) ? 'open' : ''}><summary>${signal.side ? 'Why this signal' : 'Why there is no signal'}</summary>${why}</details>` : ''}
      <div class="drawer-cross-links">${store.watchButton(it.code)}${link('market/orderbook', 'Order Book')}${link('market/trades', 'Trades')}
        ${meta.pp > 0 ? link('profitability', 'Profitability') + link('companies/items', 'Companies') : ''}</div>`;
  }
}
