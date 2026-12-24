import { store } from '../store.js';
import {
  formatPrice,
  formatInt,
  formatMoney,
  formatBtcShort,
  formatCompact,
  escapeHtml,
  formatDateRange,
  delta,
  pct,
} from '../utils/format.js';
import { keepPlace, renderKeepingFocus, syncParams } from '../utils/dom.js';
import { binLabel, priceBins } from '../utils/prices.js';
import { ItemTableView } from '../components/itemTable.js';

const WINDOWS = { '24h': '24H', '7d': '7D', '30d': '30D', all: 'All' };
const MAX_PRICES = 500; // A year of a rare item has thousands of prices

/** Market → Trades: completed trades by item and period, and the prices they happened at. */
export class TradesView extends ItemTableView {
  rowAttr = 'trade-row';
  listWidth = 540;
  sortKey = 'trades';
  sortFields = ['total_pp', 'total_money', 'vwap'];
  historyFile = 'trades_history.json';
  historyId = 'trades-history-mount';
  tableClass = 'trades-table';

  constructor(mountEl) {
    super(mountEl);
    this.restoreSort('total_money');
    this.activeWindow = '24h'; // '24h' | '7d' | '30d' | 'all'
    this.showFullProfile = new Set();
    this.volumeUnit = 'PP';
  }

  async init(forceRefresh = false) {
    await store.ensureMeta(forceRefresh);
    this.data = await store.fetchSlice('trades.json', forceRefresh);
    this.render();
  }

  refresh(data) {
    this.data = data;
    keepPlace(this.mountEl, () => this.render(true));
    this.refreshChart();
  }

  items() { return this.getActivePeriodBlock().items; }

  /** F5 and a shared link open the same period and item. */
  syncUrl() {
    syncParams({ window: this.activeWindow === '24h' ? null : this.activeWindow });
    super.syncUrl();
  }

  focusItem(code, windowKey = null) {
    if (Object.hasOwn(WINDOWS, windowKey || '') && this.activeWindow !== windowKey) {
      this.activeWindow = windowKey;
      this.render(true);
    }
    super.focusItem(code);
    this.syncUrl(); // The link may have left the period out
  }

  getActivePeriodBlock() {
    if (!this.data) return { items: {}, summary: {} };
    const periods = this.data.periods || {};
    if (periods[this.activeWindow]) {
      const p = periods[this.activeWindow];
      return {
        summary: {
          archived:p.archived_items,
          comparison: p.comparison,
          total_market_money: p.total_market_money || 0,
          total_market_pp: p.total_market_pp || 0,
          total_market_units: p.total_market_units || 0,
          total_market_tx: p.total_market_tx || 0,
        },
        items: p.items || {},
      };
    }
    return {
      summary: this.data.summary || {},
      items: this.data.items || {},
    };
  }

  comparison(obj, label = '') {
    const value = obj?.comparison?.turnover_delta_pct;
    if (this.activeWindow==='all' || !Number.isFinite(value)) return '';
    return `<span class="metric-sub ${value>0?'text-buy':value<0?'text-sell':''}">${value>0?'+':''}${value.toFixed(1)}%${label && ` ${label}`}</span>`;
  }

  /** Named once in the column header, and only while the rows really compare. */
  comparedWith() {
    const rows = Object.values(this.getActivePeriodBlock().items);
    return rows.some(it => this.comparison(it)) ? `vs prev ${this.activeWindow}` : '';
  }

  renderTop() {
    const { summary } = this.getActivePeriodBlock();
    const total = (value, tone, label, title = '') => `<span ${title ? `title="${title}"` : ''}><b class="${tone}">${value}</b> ${label}</span>`;
    return `<div class="table-top">
        <div class="segments" role="group" aria-label="Period">${Object.entries(WINDOWS).map(([key, label]) =>
          `<button type="button" data-window="${key}" aria-pressed="${key === this.activeWindow}">${label}</button>`).join('')}</div>
        ${this.renderPeriodBadge(this.activeWindow)}
        <div class="table-tools"><div class="pills" role="group" aria-label="Items" data-role="pills"></div>
          <button type="button" class="quiet" data-volume-unit title="Show volume in ${this.volumeUnit === 'PP' ? 'pieces' : 'PP'}">${this.volumeUnit} ⇄</button>
          <button type="button" class="quiet" data-action="jump-history">History ↓</button></div>
        <div class="totals">
          ${total(`${formatCompact(summary.total_market_money || 0)} ₿`, 'text-btc', `turnover ${this.comparison(summary)}`, `${formatMoney(summary.total_market_money)} ₿`)}
          ${total(`${formatCompact(summary.total_market_pp || 0)} PP`, 'text-buy', 'traded', `${formatInt(summary.total_market_units)} pcs with cases and scraps`)}
          ${total(formatInt(summary.total_market_tx || 0), 'text-pp', 'trades')}</div>
      </div>
      ${summary.archived ? `<details class="trades-archived-bar"><summary>Archived items · ${summary.archived.codes_count} · ${pct(summary.archived.market_share_pct)} of market</summary><div>${formatMoney(summary.archived.total_money)} ₿ · ${formatInt(summary.archived.total_units)} pcs · ${formatInt(summary.archived.tx_count)} trades</div></details>` : ''}`;
  }

  renderToolbar() { return ''; }

  renderPeriodBadge(windowKey) {
    if (windowKey === '24h') return '';
    const periods = (this.data && this.data.periods) || {};
    const block = periods[windowKey] || {};
    const count = block.days_count || 0;
    const target = block.target_days || 0;
    const isPartial = Boolean(block.is_partial);
    const rangeText = formatDateRange(block.start_date, block.end_date);
    const tooltip = `Data available: ${block.start_date || ''} to ${block.end_date || ''} (${count} day${count === 1 ? '' : 's'})`;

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

  columns() {
    const compared = this.comparedWith(), mobile = this.mobile.matches;
    return [
      { label: 'Item', width: mobile ? 30 : 33, align: 'left' },
      { label: mobile ? 'Qty' : 'Volume', field: 'total_pp', width: mobile ? 23 : 22 },
      { label: mobile ? 'Value ₿' : 'Turnover (₿)', field: 'total_money', width: mobile ? 24 : 23, note: compared },
      { label: 'VWAP (₿)', field: 'vwap', width: mobile ? 23 : 22, title: 'Average price weighted by volume. POC is the price with the largest volume.' },
    ];
  }

  renderHeader(column) {
    const html = super.renderHeader(column);
    return column.note ? html.replace('</th>', `<small class="th-note">${column.note}</small></th>`) : html;
  }

  getSortedCodes() {
    const items = this.items(), order = this.sortDesc ? -1 : 1, pp = this.volumeUnit === 'PP';
    return Object.keys(items).sort((a, b) => {
      const x = items[a], y = items[b];
      if (this.sortField !== 'total_pp') return order * ((Number(x[this.sortField]) || 0) - (Number(y[this.sortField]) || 0));
      const hasA = store.getItemMeta(a).pp > 0, hasB = store.getItemMeta(b).pp > 0;
      if (pp && hasA !== hasB) return hasA ? -1 : 1; // Pieces do not compare with PP: last in both directions
      return order * (pp && hasA ? x.total_pp - y.total_pp : x.total_units - y.total_units);
    });
  }

  emptyText() { return 'No trade data available.'; }

  renderCells(code, it) {
    const meta = store.getItemMeta(code), pp = this.volumeUnit === 'PP' && meta.pp > 0;
    const count = this.mobile.matches ? formatCompact : formatInt; // Long periods have millions of pieces
    const volume = value => formatCompact(value, this.mobile.matches && (value >= 1e8 || (value >= 1e5 && value < 1e6)) ? 0 : 1);
    return `${this.itemCell(code)}
      <td class="text-right"><span class="metric-primary text-buy nowrap">${pp ? `${volume(it.total_pp)} PP` : `${volume(it.total_units)} pcs`}</span>
        ${pp && meta.pp > 1 ? `<span class="metric-sub nowrap">${count(it.total_units)}<span class="long"> pcs</span></span>` : ''}</td>
      <td class="text-right"><span class="metric-primary text-btc">${formatCompact(it.total_money)} ₿</span>
        ${this.comparison(it) || `<span class="metric-sub nowrap">${count(it.tx_count)}<span class="long"> trades</span><span class="short"> tx</span></span>`}</td>
      <td class="text-right"><span class="metric-primary text-pp">${formatPrice(it.vwap)} ₿</span>
        <span class="metric-sub nowrap"><span class="unit">POC </span>${formatPrice(it.poc_price)}</span></td>`;
  }

  links(code) {
    const board = mode => `#market/leaderboards?mode=${mode}&item=${encodeURIComponent(code)}&window=${this.activeWindow}`;
    return `${this.itemLinks(code, ['signal', 'book', 'profit'])}<a href="${board('trade_buyers')}">Top buyers</a><a href="${board('trade_sellers')}">Top sellers</a>`;
  }

  renderDetails(code, it) {
    const fact = (label, value, tone = '') => `<p><span>${label}</span><b class="${tone}">${value}</b></p>`;
    const people = side => {
      const count = it.active_participants_24h?.[side], held = it[`top3_${side}_money_share_pct`];
      return [count != null && formatInt(count), Number.isFinite(held) && `top 3 hold ${held}%`].filter(Boolean).join(' · ') || '—';
    };
    const profile = it.price_profile || [], full = this.showFullProfile.has(code) && profile.length > 1;
    const more = Math.min(MAX_PRICES, profile.length);
    return `<div class="fact-grid">
        ${fact('Average price (VWAP)', `${formatPrice(it.vwap)} ₿`, 'text-pp')}
        ${fact('Price now', Number.isFinite(it.mid_vs_vwap_pct) ? `${delta(it.mid_vs_vwap_pct)} to average` : '—')}
        ${fact('Range', `${formatPrice(it.min_price)} – ${formatPrice(it.max_price)}`)}
        ${fact('Share of market', pct(it.market_share_pct))}
        ${fact('Buyers', people('buyers'))}${fact('Sellers', people('sellers'))}</div>
      <div><div class="caption"><span>Where it traded</span>${profile.length > 1 ? `<button type="button" class="quiet" data-toggle-profile="${escapeHtml(code)}" aria-expanded="${full}">${
        full ? 'Show the chart' : more < profile.length ? `${more} largest of ${formatInt(profile.length)} prices` : `All ${profile.length} prices`}</button>` : ''}</div>
      ${!profile.length ? '<p class="text-muted">No prices for this period.</p>' : full ? this.renderPrices(profile) : this.renderBins(profile)}</div>`;
  }

  renderBins(profile) {
    const bins = priceBins(profile), top = Math.max(...bins.map(b => b.share));
    return `<div class="bars">${bins.map(b => `<span>${binLabel(b)}</span><i class="${b.share === top ? 'top' : ''}" style="width:${Math.max(0.6, (b.share / top) * 100).toFixed(1)}%"></i>
      <span>${b.share > 0 && b.share < 1 ? '&lt;1' : b.share.toFixed(0)}%</span>`).join('')}</div>`;
  }

  renderPrices(profile) {
    const rows = [...profile].sort((a, b) => b.units - a.units).slice(0, MAX_PRICES), top = rows[0];
    const total = profile.reduce((sum, r) => sum + r.units, 0);
    return `<table class="fact-table prices"><thead><tr><th>Price ₿</th><th>Pieces</th><th>Value ₿</th><th>Share</th></tr></thead><tbody>${
      rows.sort((a, b) => b.price - a.price).map(r => `<tr class="${r === top ? 'top' : ''}"><td>${formatPrice(r.price)}</td><td>${formatInt(r.units)}</td><td>${formatMoney(r.money)}</td><td>${
        r.units / total < 0.001 ? '&lt;0.1' : ((r.units / total) * 100).toFixed(1)}%</td></tr>`).join('')}</tbody></table>`;
  }

  onClick(target) {
    if (super.onClick(target)) return true;
    const period = target.closest('[data-window]'), unit = target.closest('[data-volume-unit]'), prices = target.closest('[data-toggle-profile]');
    if (period) {
      this.activeWindow = period.dataset.window;
      renderKeepingFocus(this.mountEl, period, () => keepPlace(this.mountEl, () => this.render(true)));
      this.syncUrl();
    } else if (unit) {
      this.volumeUnit = this.volumeUnit === 'PP' ? 'pcs' : 'PP';
      renderKeepingFocus(this.mountEl, unit, () => keepPlace(this.mountEl, () => this.render(true)));
    } else if (prices) {
      const code = prices.dataset.toggleProfile;
      if (!this.showFullProfile.delete(code)) this.showFullProfile.add(code);
      renderKeepingFocus(this.mountEl, prices, () => this.renderTableRows());
    } else if (target.closest('[data-action="jump-history"]')) this.showHistory();
    else return false;
    return true;
  }

  async showHistory() {
    const mount = this.historyMount;
    if (!this.chartWidget) await this.loadChart();
    if (mount.isConnected) (mount.querySelector('.chart-panel') || mount).scrollIntoView({ block: 'start' });
  }

  ownChart() {
    return { title: 'Average price, last 7 days', span: 7 * 86400, lines: [{ key: 'hourly_vwap', tone: 'text-pp' }], format: v => `${formatPrice(v)} ₿` };
  }

  chartOptions() {
    const compact = v => formatCompact(v);
    return {
      title: 'Trades History',
      metrics: [
        { key: 'hourly_money', label: 'Turnover (₿)', log: true, yFormatter: v => `${formatBtcShort(v)} ₿`, itemFormatter: v => formatBtcShort(v) },
        { key: 'hourly_pp', label: 'Volume (PP)', log: true, yFormatter: compact, itemFormatter: compact },
        { key: 'hourly_units', label: 'Volume (pcs)', log: true, yFormatter: compact },
        { key: 'hourly_vwap', label: 'VWAP (₿)', yFormatter: v => (Number(v) === 0 ? '0 ₿' : `${formatPrice(v)} ₿`), itemFormatter: v => formatPrice(v) },
        { key: 'hourly_tx', label: 'Trades', log: true, yFormatter: compact, itemFormatter: compact },
      ],
      defaultMetric: 'hourly_money',
      includeCases: true,
      yFormatter: compact,
    };
  }
}
