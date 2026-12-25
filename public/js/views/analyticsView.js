import { ForecastHistoryChart } from '../components/forecastHistoryChart.js';
import { store } from '../store.js';
import { roomNow } from '../contracts.js';
import { PERIODS, ROOMS, levelText, readPref, roomIcon } from '../utils/signals.js';
import { shortAge, tierArrow, tierWord } from '../utils/series.js';
import { WIDE, keepPlace, refreshHistory, syncParams } from '../utils/dom.js';
import {
  formatPrice,
  formatBtcShort,
  formatSpreadPct,
  escapeHtml,
  renderItemName,
} from '../utils/format.js';

const FORECAST = { score_6h: 'forecast_6h', score_24h: 'forecast_24h' };
const SORTS = ['score_24h', 'score_6h', 'room', 'vol_spike_x'];
const tone = n => n > 0 ? 'text-buy' : n < 0 ? 'text-sell' : 'text-muted';
/** The best mix so far: both signals look the same way and the usual move is not smaller than the spread. */
const agree = it => (it.forecast_6h?.tier || 0) * (it.forecast_24h?.tier || 0) > 0 && roomNow(it.room)?.level_24h > 0;
const level = f => Math.abs(Number(f?.tier || 0));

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
    this.filter = 'all'; // 'all' | 'strong' | 'changed' | 'mine' | 'hot'
    this.sortField = 'score_24h'; // One of SORTS
    this.sortDesc = true;
    const [field, desc] = store.prefs.sort?.signals || [];
    if (SORTS.includes(field)) Object.assign(this, { sortField: field, sortDesc: desc !== false });
    this.expandedItems = new Set();
    this.reasons = new Set(); // Items with "Why this signal" open
    this.historyChart = null;
    this.chartState = {
      item: null,
      ...readPref(store.prefs.chartPrefs, 'signals', {
        period: ['3d', PERIODS.map(p => p.key)], horizon: ['24h', ['6h', '24h']],
      }),
    };
  }

  async init(forceRefresh = false) {
    await store.ensureMeta(forceRefresh);
    this.pendingJump = null;
    this.data = await store.fetchSlice('analytics.json', forceRefresh);
    this.historyData = null;
    if (this.data.items?.[store.state.item]) this.chartState.item = store.state.item;
    this.render();
    this.loadHistory();
  }

  refresh(data) {
    this.data = data;
    keepPlace(this.mountEl, () => this.refreshTable());
    this.stopHistory?.();
    this.stopHistory = refreshHistory(store, 'analytics_history.json',
      this.mountEl.querySelector('#analytics-history-chart-mount'), history => {
        this.historyData = history;
        this.mountHistoryChart();
      }, { minTs: data.timestamp });
  }

  async loadHistory() {
    const data = this.data;
    try {
      const history = await store.fetchSlice('analytics_history.json');
      if (data !== this.data) return;
      this.historyData = history;
      this.mountHistoryChart();
      if (store.state.section === 'analytics' && store.state.analyticsSubtab === 'signals') this.jump();
    } catch {
      const mount = this.mountEl.querySelector('#analytics-history-chart-mount');
      if (!mount || data !== this.data) return;
      mount.innerHTML = '<button class="action">Retry signal history</button>';
      mount.firstChild.onclick = () => this.loadHistory();
    }
  }

  /** Back on this screen: the item may have been chosen on another one. A link says for itself what to open. */
  resume(params) {
    const code = store.state.item;
    if (params?.size || !this.data?.items?.[code] || code === this.chartState.item) return;
    this.selectItem(code);
    if (!this.wide.matches) this.expandedItems.add(code);
    this.refreshTable();
  }

  jump() {
    if (!this.pendingJump || !this.historyChart || !this.historyData) return;
    this.historyChart.jump({ ...this.pendingJump, period: this.chartState.period });
    this.pendingJump = null;
  }

  /** A link with a horizon opens the chart, any other link opens the row. */
  focusItem(code, params = new URLSearchParams()) {
    if (!this.data?.items?.[code]) return;
    if (PERIODS.some(p => p.key === params.get('period'))) this.chartState.period = params.get('period');
    const horizon = params.get('horizon');
    if (['6h', '24h'].includes(horizon)) {
      // selectItem() would rewrite the address and lose the signal time.
      this.chartState.item = store.state.item = code;
      this.showSelected();
      this.pendingJump = { item: code, horizon, ts: Number(params.get('ts')) };
      this.jump();
      return;
    }
    this.pendingJump = null;
    this.selectItem(code);
    this.filter = 'all';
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
      if (new URLSearchParams(location.hash.split('?')[1]).has('item')) syncParams({ item: code, ts: null });
      return;
    }
    if (this.historyChart.period !== this.chartState.period) this.historyChart.setPeriod(this.chartState.period);
    this.historyChart.selectItem(code);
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

  recentChanges(it) {
    return ['6h', '24h'].flatMap(horizon => {
      const f = it[`forecast_${horizon}`];
      if (!Number.isInteger(f?.tier) || !Number.isInteger(f.prev_tier) ||
          Math.abs(f.tier) > 2 || Math.abs(f.prev_tier) > 2 || f.prev_tier === f.tier || f.tier_age_lower_bound ||
          !Number.isFinite(f.tier_age_sec) || f.tier_age_sec < 0 || f.tier_age_sec > 3600) return [];
      return [{ horizon, f }];
    }).sort((a, b) => a.f.tier_age_sec - b.f.tier_age_sec);
  }

  changed(it) {
    return this.recentChanges(it).length > 0;
  }

  renderChangeRow(it, meta, expanded) {
    const badge = n => `<span class="forecast-badge tier-${n}">${tierArrow(n)}</span>`;
    const lines = this.recentChanges(it).map(({ horizon, f }) => {
      const from = f.prev_tier, to = f.tier;
      const label = !to ? 'Faded' : !from ? 'New' : from * to < 0 ? 'Reversed' :
        Math.abs(to) > Math.abs(from) ? 'Stronger' : 'Weaker';
      return `<div class="signal-transition">
        <span>${horizon}</span>
        <span class="signal-path">${badge(from)} → ${badge(to)}</span>
        <span>${label}</span>
        <b class="mono ${to > 0 ? 'text-buy' : to < 0 ? 'text-sell' : 'text-muted'}">${this.formatSigned(f.score, 2)}</b>
        <time>${shortAge(f.tier_age_sec)}</time>
      </div>`;
    }).join('');
    return `<tr tabindex="0" ${this.rowState(expanded)} data-an-row="${escapeHtml(it.code)}">
      <td colspan="5"><div class="change-entry">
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

  formatSigned(val, decimals = 1, suffix = '') {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
    const raw = Number(val);
    const eps = 0.5 * Math.pow(10, -decimals);
    const n = Math.abs(raw) < eps ? 0 : raw;
    return `${n > 0 ? '+' : ''}${n.toFixed(decimals)}${suffix}`;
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
    if (filter === 'strong') return level(it.forecast_24h) === 2 || level(it.forecast_6h) === 2;
    if (filter === 'changed') return this.changed(it);
    if (filter === 'hot') return Boolean(it.is_hot_anomaly);
    if (filter === 'mine') return store.prefs.favorites.includes(it.code);
    return true;
  }

  getFilterCounts() {
    const all = this.getAllItemsList();
    return Object.fromEntries(['all', 'strong', 'changed', 'mine', 'hot'].map(f => [f, all.filter(it => this.matches(it, f)).length]));
  }

  getFilteredSortedItems() {
    const filtered = this.getAllItemsList().filter(it => this.matches(it, this.filter));
    if (this.filter === 'changed') {
      const latest = it => this.recentChanges(it)[0].f.tier_age_sec;
      return filtered.sort((a, b) => latest(a) - latest(b) || a.code.localeCompare(b.code));
    }
    // The level goes first: each group of items has its own thresholds, so a regular
    // signal of one item can have a higher score than a strong signal of another.
    const field = FORECAST[this.sortField];
    const byRoom = this.sortField === 'room';
    // How many times the usual move covers the spread, inside of one level
    const size = room => room ? room.move_24h / room.spread_pct : null;
    const value = it => field ? it[field]?.score : byRoom ? size(roomNow(it.room)) : it.vol_spike_x;
    const grouped = this.grouped();
    const group = it => field ? level(it[field]) : byRoom ? it.room.level_24h : 0;
    const name = it => store.getItemMeta(it.code)?.name || String(it.code);
    return filtered.sort((a, b) => {
      if (grouped && agree(a) !== agree(b)) return agree(a) ? -1 : 1;
      const x = value(a), y = value(b);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return Number(Number.isFinite(y)) - Number(Number.isFinite(x));
      const order = group(a) - group(b) || Math.abs(x) - Math.abs(y);
      return (this.sortDesc ? -order : order) || name(a).localeCompare(name(b));
    });
  }

  /** The default order puts items where 6h and 24h agree on top. Any other order is only about its column. */
  grouped() {
    return this.sortField === 'score_24h' && this.sortDesc && this.filter !== 'changed';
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
          <thead><tr><th>Item</th>${sortable('score_6h', '6h', 'For timing an order')}${sortable('score_24h', '24h', 'For the day ahead')}
            ${sortable('room', 'Room', 'Room to profit in 24h: how much the price usually moves against the spread')}
            ${sortable('vol_spike_x', 'Vol<small> 1h</small>', 'Last hour against the 24h hourly average')}</tr></thead>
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
    this.historyChart ||= new ForecastHistoryChart({
      ...this.chartState,
      item: this.chartState.item || topItem,
      onHistory: data => { this.historyData = data; },
      onStateChange: state => {
        // Not the first item the chart opens by itself
        if (this.chartState.item && state.item && state.item !== this.chartState.item) store.state.item = state.item;
        Object.assign(this.chartState, state);
        this.showSelected();
      },
    });
    this.historyChart.mountAt(chartMount, this.historyData, topItem);
  }

  renderFilters(counts) {
    const box = this.mountEl.querySelector('.signal-filters');
    const pill = (id, label) => `<button type="button" class="filter-pill ${this.filter === id ? 'active' : ''}" data-filter="${id}"
      aria-pressed="${this.filter === id}">${label}</button>`;
    box.innerHTML = pill('all', `All ${counts.all}`) + pill('strong', `Strong ${counts.strong}`) + pill('changed', `Changed 1h ${counts.changed}`) +
      pill('mine', '★ Mine') + (counts.hot ? pill('hot', `Hot volume ${counts.hot}`) : '');
    // The row scrolls on a phone. A fade tells that there is more on the right.
    box.onscroll = () => box.classList.toggle('has-more', box.scrollWidth - box.clientWidth - box.scrollLeft > 4);
    box.onscroll();
    box.querySelectorAll('[data-filter]').forEach(el => el.onclick = () => {
      if (el.dataset.filter === 'mine' && !counts.mine) {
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

  renderSignalCell(f) {
    if (!Number.isFinite(f?.score)) return '<span class="text-muted">—</span>';
    if (!f.tier) return '<span class="text-muted" title="Neutral">–</span>';
    return `<span class="signal-cell" title="${tierWord(f.tier)}"><b class="${tone(f.tier)}">${tierArrow(f.tier)}</b> ${shortAge(f.tier_age_sec, f.tier_age_lower_bound)}</span>`;
  }

  /** Is the usual move larger than the spread? The strength of a signal does not tell this. */
  renderRoom(it) {
    const room = roomNow(it.room);
    if (!room) return '';
    const day = room.level_24h, short = room.level_6h;
    const advice = ['Better for timing your own sale or purchase than for a quick trade.', 'A quick trade needs a good moment.', 'The usual move is well above the spread.'][day];
    const signal = level(it.forecast_6h) || level(it.forecast_24h);
    const pct = n => (n > 0 && n < 0.095 ? n.toFixed(2) : n.toFixed(1)) + '%';
    return `<div class="room-note">${roomIcon(day)} <b>Room to profit: ${ROOMS[day]}</b>${short === day ? '' : ` in 24h, ${ROOMS[short]} in 6h`}
      <p>Usually moves ${pct(room.move_24h)} in 24h and ${pct(room.move_6h)} in 6h. The spread${room.order ? ' for 1,000 ₿' : ''} is ${pct(room.spread_pct)}.${signal ? ' ' + advice : ''}</p></div>`;
  }

  renderRow(it, meta, expanded) {
    const code = escapeHtml(it.code);
    return `<tr tabindex="0" ${this.rowState(expanded)} data-an-row="${code}">
      <td><div class="signal-item"><span class="expand-caret">▶</span><img src="assets/${code}.webp" alt="" width="22" height="22" loading="lazy"><span>${escapeHtml(meta.name)}</span></div></td>
      <td>${this.renderSignalCell(it.forecast_6h)}</td><td>${this.renderSignalCell(it.forecast_24h)}</td>
      <td>${roomNow(it.room) ? roomIcon(it.room.level_24h) : '<span class="text-muted">—</span>'}</td>
      <td class="${it.is_hot_anomaly ? 'text-btc' : ''}">${Number.isFinite(it.vol_spike_x) ? it.vol_spike_x.toFixed(1) + '×' : '—'}</td></tr>`;
  }

  renderTableRows() {
    const tbody = this.mountEl.querySelector('.signals-table tbody');
    const items = this.getFilteredSortedItems();
    const split = this.grouped() && items.some(agree);
    const heading = (it, i) => {
      if (!split || (i && agree(it) === agree(items[i - 1]))) return '';
      return `<tr class="group-row"><th colspan="5" scope="colgroup">${agree(it) ? '<b>6h and 24h agree</b> · room to profit is not low' : 'Other items'}</th></tr>`;
    };
    tbody.innerHTML = items.map((it, i) => {
      const meta = store.getItemMeta(it.code), expanded = !this.wide.matches && this.expandedItems.has(it.code);
      return heading(it, i) + (this.filter === 'changed' ? this.renderChangeRow(it, meta, expanded) : this.renderRow(it, meta, expanded)) +
        (expanded ? `<tr class="drawer-row"><td colspan="5"><div class="signal-details">${this.renderDetails(it, meta)}</div></td></tr>` : '');
    }).join('') || '<tr><td colspan="5" class="text-muted signals-empty">No items here right now.</td></tr>';
    tbody.querySelectorAll('[data-an-row]').forEach(row => row.addEventListener('click', () => {
      const code = row.dataset.anRow;
      if (this.wide.matches) {
        this.selectItem(code);
        return;
      }
      if (!this.expandedItems.delete(code)) {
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

  renderFactorBars(factors) {
    return factors
      .map((f) => {
        const c = Number(f.contrib || 0);
        const pct = Math.min(100, Math.round((Math.abs(c) / 0.65) * 100));
        const dirCls = c > 0.005 ? 'pos' : c < -0.005 ? 'neg' : 'neu';
        const valCls = c > 0.005 ? 'text-buy' : c < -0.005 ? 'text-sell' : 'text-muted';
        return `
          <div class="factor-bar-row has-popover" tabindex="0" data-stop-prop="1">
            <div class="factor-bar-label">
              <span>${escapeHtml(f.label)}</span>
              <span class="mono text-muted">${escapeHtml(f.raw)}</span>
            </div>
            <div class="factor-bar-track">
              <div class="factor-bar-mid"></div>
              <div class="factor-bar-fill ${dirCls}" style="width:${pct / 2}%"></div>
            </div>
            <div class="factor-bar-contrib mono ${valCls}">${this.formatSigned(c, 2)}</div>
            <div class="factor-popover" role="tooltip">${escapeHtml(f.tip || '')}</div>
          </div>
        `;
      })
      .join('');
  }

  factors(it) {
    const c6 = it.forecast_6h?.components || {}, f24 = it.forecast_24h || {}, c24 = f24.components || {};
    const fmtEffect = value => {
      const n = Number(value || 0);
      return Math.abs(n) <= 0.005 ? 'No effect on the score now.' : `Effect on the score: ${this.formatSigned(n, 2)}.`;
    };

    const bp6h = it.bp_h1_6h !== null && it.bp_h1_6h !== undefined ? it.bp_h1_6h : it.bp_h1;
    const z726h =
      it.bp_h1_z72_6h !== null && it.bp_h1_z72_6h !== undefined ? it.bp_h1_z72_6h : it.bp_h1_z72;

    const factors6h = [
      {
        label: 'Buy pressure',
        raw: bp6h !== null && bp6h !== undefined ? `${Number(bp6h).toFixed(1)}%` : '—',
        contrib: c6.bp_h1,
        tip: `Share of bids near the best price over the last 45 minutes, compared with the 30-day average of similar items. More bids lean bullish. ${fmtEffect(c6.bp_h1)}`,
      },
      {
        label: 'Depth balance',
        raw: this.formatSigned(it.bp_slope, 1, 'pp'),
        contrib: c6.slope,
        tip: `Buy pressure near the best price minus buy pressure deeper in the book. More demand near the price leans bullish. ${fmtEffect(c6.slope)}`,
      },
      {
        label: 'Pressure vs usual',
        raw: this.formatSigned(z726h, 2),
        contrib: c6.z72,
        tip: `Buy pressure of the last 45 minutes against its own last 72 hours. Above usual leans bullish. ${fmtEffect(c6.z72)}`,
      },
      {
        label: '6h order flow',
        raw: this.formatSigned(it.ofi_6h, 2),
        contrib: c6.ofi6,
        tip: `Change of bids and asks near the price over 6 hours. Positive means bids grew faster than asks. ${fmtEffect(c6.ofi6)}`,
      },
    ];

    const factors24h = [
      {
        label: 'Pressure vs usual',
        raw: this.formatSigned(it.bp_h1_z72, 2),
        contrib: c24.z72,
        tip: `Buy pressure of the last 1.5 hours against its own last 72 hours. Above usual leans bullish. ${fmtEffect(c24.z72)}`,
      },
      {
        label: '24h order flow',
        raw: this.formatSigned(it.ofi_24h, 2),
        contrib: c24.ofi24,
        tip: `Change of bids and asks near the price over 24 hours. Positive means bids grew faster than asks. ${fmtEffect(c24.ofi24)}`,
      },
      {
        label: 'Price vs 7d average',
        raw: this.formatSigned(it.dist_ma_7d_pct, 1, '%'),
        contrib: c24.neg_d7,
        tip: `Distance from the 7-day average price. Far above leans bearish, far below leans bullish. ${fmtEffect(c24.neg_d7)}`,
      },
    ];

    if (f24.model_type !== 'book+7d') {
      factors24h.push(
        {
          label: 'Production, 3 days',
          raw: this.formatSigned(it.pp_chg_72h_pct, 1, '%'),
          contrib: c24.neg_pp3,
          tip: `Change of production by all companies over 3 days. Falling output leans bullish, rising output leans bearish. ${fmtEffect(c24.neg_pp3)}`,
        },
        {
          label: 'Profit vs other items',
          raw: this.formatSigned(it.rel_max_pp_pct, 1, '%'),
          contrib: c24.neg_rel,
          tip: `Profit against the median item. A higher margin attracts producers and leans bearish. ${fmtEffect(c24.neg_rel)}`,
        }
      );
    }

    return [factors6h, factors24h];
  }

  renderDetails(it, meta) {
    const code = encodeURIComponent(it.code), link = (path, title) => `<a href="#${path}?item=${code}" class="drawer-quick-link">${title} ↗</a>`;
    const fact = (label, value) => `<div class="perf-row"><span>${label}</span><span>${value}</span></div>`;
    const wall = (btc, hours) => `${formatBtcShort(btc || 0)} ₿ · clears in ${escapeHtml(this.formatClearHrs(hours))}`;
    const share = n => Number.isFinite(n) ? `${Math.round(n)}% buyers` : '—';
    const [six, day] = this.factors(it);
    const card = (title, f, flow, bars) => `<div><h4>${title} <b class="${tone(f?.tier)}">${tierArrow(f?.tier)}</b>
        <small>Score ${this.formatSigned(f?.score, 2)} · Order flow ${this.formatSigned(flow, 2)}</small></h4>
      <div class="factor-bars-list">${this.renderFactorBars(bars)}</div></div>`;
    return `<div class="signal-levels"><div><p><b>24h</b> ${levelText(it.forecast_24h)}</p><p><b>6h</b> ${levelText(it.forecast_6h)}</p></div>
        <a class="action" data-history="${escapeHtml(it.code)}" href="#analytics/signals?item=${code}&horizon=${this.chartState.horizon}">Signal history</a></div>
      ${this.renderRoom(it)}
      <div class="signal-facts">
        ${fact('Bid · Ask', `<b class="text-buy">${formatPrice(it.best_bid)}</b> · <b class="text-sell">${formatPrice(it.best_ask)}</b> · ${formatSpreadPct(it.best_bid, it.best_ask, it.spread_pct)}`)}
        ${fact('Buy pressure', share(it.bp_h1))}
        ${fact('Bid wall', wall(it.buy_w2_btc, it.clear_buy_hrs))}
        ${fact('Ask wall', wall(it.sell_w2_btc, it.clear_sell_hrs))}
        ${fact('Volume, last hour', `${formatBtcShort(it.vol_1h_btc || 0)} ₿ · ${Number(it.vol_spike_x || 0).toFixed(1)}× average`)}
        ${fact('Trades, last hour', share(it.taker_buy_pct_1h))}</div>
      <details class="signal-why" data-why="${escapeHtml(it.code)}" ${this.reasons.has(it.code) ? 'open' : ''}><summary>Why this signal</summary>
        <div class="signal-reasons">${card('24h', it.forecast_24h, it.ofi_24h, day)}${card('6h', it.forecast_6h, it.ofi_6h, six)}</div>
        ${it.forecast_24h?.model_type === 'book+7d' ? '<small>No production data for this item, so its 24h signal uses the order book and the 7-day average only.</small>' : ''}</details>
      <div class="drawer-cross-links">${store.watchButton(it.code)}${link('market/orderbook', 'Order Book')}${link('market/trades', 'Trades')}
        ${meta.pp > 0 ? link('profitability', 'Profitability') + link('companies/items', 'Companies') : ''}</div>`;
  }
}
