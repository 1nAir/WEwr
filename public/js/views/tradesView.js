import { store } from '../store.js';
import {
  formatPrice,
  formatInt,
  formatMoney,
  formatBtcShort,
  formatCompact,
  formatPct,
  escapeHtml,
  renderItemName,
  formatDateRange,
  delta,
  pct,
} from '../utils/format.js';
import { observeOnce, renderKeepingFocus, keepPlace, refreshHistory, syncParams } from '../utils/dom.js';
import { renderSparklineSvg } from '../components/sparkline.js';
import { HistoryChartWidget } from '../components/historyChart.js';

/**
 * View Module: Market Subtab 2 — Executed Market Transactions & Volume Profile (POC).
 */
export class TradesView {
  constructor(mountEl) {
    this.mountEl = mountEl;
    this.data = null;
    this.activeWindow = '24h'; // '24h' | '7d' | '30d' | 'all'
    this.sortField = 'total_money'; // 'total_pp' | 'total_money' | 'vwap'
    this.sortDesc = true;
    this.expandedItems = new Set();
    this.showFullProfile = new Set();
    this.chartWidget = null;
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
    this.stopHistory = refreshHistory(store, 'trades_history.json',
      this.mountEl.querySelector('#trades-history-mount'), history => this.chartWidget?.refreshData(history));
  }

  /** F5 and a shared link open the same period. */
  syncUrl() {
    syncParams({ window: this.activeWindow === '24h' ? null : this.activeWindow });
  }

  focusItem(code, windowKey = null) {
    let needsFullRender = false;
    if (windowKey && ['24h', '7d', '30d', 'all'].includes(windowKey) && this.activeWindow !== windowKey) {
      this.activeWindow = windowKey;
      needsFullRender = true;
    }
    if (code) {
      this.expandedItems.add(code);
    }
    if (needsFullRender) {
      this.render();
    } else if (code) {
      this.renderTableRows();
    }
    if (code) {
      const row = this.mountEl?.querySelector(`[data-trade-row="${CSS.escape(code)}"]`);
      if (row) {
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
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

  render(keepChart = false) {
    this.stopHistory?.();
    const chart = keepChart && this.chartWidget && this.mountEl.querySelector('#trades-history-mount');
    if (!chart) {
      this.cancelObserver?.();
      this.chartWidget?.destroy();
      this.chartWidget = null;
    }
    if (!this.mountEl || !this.data) return;
    const { summary } = this.getActivePeriodBlock();

    const windows = [
      { key: '24h', label: '24 Hours', short: '24H' },
      { key: '7d', label: '7 Days', short: '7D' },
      { key: '30d', label: '30 Days', short: '30D' },
      { key: 'all', label: 'All Time', short: 'All' },
    ];

    const windowBtnsHtml = windows
      .map(
        (w) => `
        <button type="button" class="filter-pill ${w.key === this.activeWindow ? 'active' : ''}" data-window="${w.key}">
          <span class="desktop-only">${escapeHtml(w.label)}</span>
          <span class="mobile-only">${escapeHtml(w.short)}</span>
        </button>`
      )
      .join('');

    this.mountEl.innerHTML = `
      <!-- KPI Ribbon -->
      <div class="kpi-ribbon trades-kpi-ribbon">
        <div class="kpi-card">
          <span class="kpi-label">${escapeHtml(this.activeWindow.toUpperCase())} Traded Volume</span>
          <span class="kpi-value text-buy">${formatCompact(summary.total_market_pp || 0)} PP</span>
          <span class="kpi-sub">${formatInt(summary.total_market_units || 0)} pcs traded</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">${escapeHtml(this.activeWindow.toUpperCase())} Market Turnover</span>
          <span class="kpi-value text-btc">${formatCompact(summary.total_market_money || 0)} ₿</span>
          <details class="kpi-sub"><summary>${this.comparison(summary, `vs prev ${this.activeWindow}`) || 'Exact value'}</summary>${formatMoney(summary.total_market_money)} ₿</details>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">${escapeHtml(this.activeWindow.toUpperCase())} Trades Executed</span>
          <span class="kpi-value text-pp">${formatInt(summary.total_market_tx || 0)}</span>
          <span class="kpi-sub">Completed transactions</span>
        </div>
      </div>

      ${summary.archived ? `<details class="trades-archived-bar"><summary>Archived items · ${summary.archived.codes_count} · ${pct(summary.archived.market_share_pct)} of market</summary><div>${formatMoney(summary.archived.total_money)} ₿ · ${formatInt(summary.archived.total_units)} pcs · ${formatInt(summary.archived.tx_count)} trades</div></details>` : ''}

      <!-- Compact Time Window Pills -->
      <div class="analytics-filter-bar trades-window-bar" role="tablist">
        <div class="trades-window-pills">
          ${windowBtnsHtml}
          ${this.renderPeriodBadge(this.activeWindow)}
        </div>
        <button type="button" class="filter-pill" data-volume-unit aria-label="Switch volume unit">${this.volumeUnit} ⇄</button>
        <button type="button" class="filter-pill quick-jump-pill" data-action="jump-history" title="Jump to Market Transactions History chart">
          📈 History ↓
        </button>
      </div>

      <!-- Trades Commodity Table (4 lock-aligned columns on all screens) -->
      <div class="table-card">
        <table class="terminal-table">
          <thead>
            <tr>
              <th style="width:30%;text-align:left">Product</th>
              <th tabindex="0" aria-sort="${this.sortField === 'total_pp' ? (this.sortDesc ? 'descending' : 'ascending') : 'none'}" class="sortable ${this.sortField === 'total_pp' ? 'sorted' : ''}" data-sort="total_pp" style="width:23%;text-align:right">
                <span class="desktop-only">Traded Volume</span>
                <span class="mobile-only">Qty</span>
                ${this.renderSortArrow('total_pp')}
              </th>
              <th tabindex="0" aria-sort="${this.sortField === 'total_money' ? (this.sortDesc ? 'descending' : 'ascending') : 'none'}" class="sortable ${this.sortField === 'total_money' ? 'sorted' : ''}" data-sort="total_money" style="width:24%;text-align:right">
                <span class="desktop-only">Turnover (₿)</span><span class="mobile-only">Value ₿</span> ${this.renderSortArrow('total_money')}
                ${this.comparedWith() ? `<small class="th-note">${this.comparedWith()}</small>` : ''}
              </th>
              <th tabindex="0" aria-sort="${this.sortField === 'vwap' ? (this.sortDesc ? 'descending' : 'ascending') : 'none'}" class="sortable ${this.sortField === 'vwap' ? 'sorted' : ''}" data-sort="vwap" style="width:23%;text-align:right">
                VWAP (₿) ${this.renderSortArrow('vwap')}
              </th>
            </tr>
          </thead>
          <tbody data-role="tbody"></tbody>
        </table>
      </div>

      <div id="trades-history-mount">
        <div class="skeleton-loader">Scroll to load Market Transactions History Chart...</div>
      </div>
    `;

    this.renderTableRows();
    this.bindEvents();
    if (chart) this.mountEl.querySelector('#trades-history-mount').replaceWith(chart);
    else this.setupLazyChart();
  }

  renderSortArrow(field) {
    if (this.sortField !== field) return '';
    return `<span class="sort-arrow">${this.sortDesc ? '↓' : '↑'}</span>`;
  }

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
          ⚠️ ${count}d / ${target}d<span class="desktop-only">${rangeText ? ` (${rangeText})` : ''}</span>
        </span>
      `;
    }

    return `
      <span class="period-badge desktop-only" title="${escapeHtml(tooltip)}">
        ${rangeText ? escapeHtml(rangeText) : `${target}d`}
      </span>
    `;
  }

  renderTableRows() {
    const tbody = this.mountEl.querySelector('[data-role="tbody"]');
    if (!tbody) return;

    const { items } = this.getActivePeriodBlock();

    const codes = Object.keys(items).sort((a, b) => {
      const itA = items[a];
      const itB = items[b];
      let cmp = 0;
      if (this.sortField === 'total_pp') {
        const pp = this.volumeUnit === 'PP';
        if (pp) {
          const hasA = store.getItemMeta(a).pp>0, hasB = store.getItemMeta(b).pp>0;
          if (hasA !== hasB) return hasA ? -1 : 1; // Pieces do not compare with PP: last in both directions
        }
        cmp = pp && store.getItemMeta(a).pp>0 ? itA.total_pp-itB.total_pp : itA.total_units-itB.total_units;
      } else {
        cmp = (Number(itA[this.sortField]) || 0) - (Number(itB[this.sortField]) || 0);
      }
      return this.sortDesc ? -cmp : cmp;
    });

    if (!codes.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="4" class="text-center text-muted" style="padding:28px">
            No trade data available.
          </td>
        </tr>
      `;
      return;
    }

    const rowsHtml = [];
    for (const code of codes) {
      const it = items[code];
      const meta = store.getItemMeta(code);
      const isExpanded = this.expandedItems.has(code);

      const pp = this.volumeUnit === 'PP';
      const volPrimary = !pp ? `${formatCompact(it.total_units)} pcs` :
        meta.pp>0 ? `${formatCompact(it.total_pp)} PP` : `${formatCompact(it.total_units)} pcs`;
      const volSub = pp && meta.pp > 1 ? `${formatInt(it.total_units)} pcs` : '';

      rowsHtml.push(`
        <tr tabindex="0" aria-expanded="${isExpanded}" class="item-row ${isExpanded ? 'expanded' : ''}" data-trade-row="${escapeHtml(code)}">
          <td>
            <div class="product-cell">
              <span class="expand-caret">▶</span>
              <img src="assets/${escapeHtml(code)}.webp" alt="" class="item-icon" loading="lazy" />
              <div class="item-title-group">
                <div class="item-name-line">
                  ${renderItemName(meta)}
                </div>
              </div>
            </div>
          </td>
          <td class="text-right">
            <span class="metric-primary text-buy">${escapeHtml(volPrimary)}</span>
            ${volSub ? `<span class="metric-sub">${escapeHtml(volSub)}</span>` : ''}
          </td>
          <td class="text-right">
            <span class="metric-primary text-btc">${formatCompact(it.total_money)} ₿</span>
            ${this.comparison(it) || `<span class="metric-sub">${formatInt(it.tx_count)} trades</span>`}
          </td>
          <td class="text-right">
            <span class="metric-primary text-pp">${formatPrice(it.vwap)} ₿</span>
            <span class="metric-sub nowrap">POC: ${formatPrice(it.poc_price)}<span class="desktop-only"> ₿</span></span>
          </td>
        </tr>
      `);

      if (isExpanded) {
        rowsHtml.push(this.renderExpandedTradeDrawer(code, it, meta));
      }
    }

    tbody.innerHTML = rowsHtml.join('');

    tbody.querySelectorAll('[data-trade-row]').forEach((row) => {
      row.addEventListener('click', () => {
        const code = row.dataset.tradeRow;
        if (this.expandedItems.has(code)) {
          this.expandedItems.delete(code);
        } else {
          this.expandedItems.add(code);
        }
        renderKeepingFocus(tbody, row, () => this.renderTableRows());
      });
    });

    tbody.querySelectorAll('[data-toggle-profile]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const code = btn.dataset.toggleProfile;
        if (this.showFullProfile.has(code)) {
          this.showFullProfile.delete(code);
        } else {
          this.showFullProfile.add(code);
        }
        renderKeepingFocus(tbody, btn, () => this.renderTableRows());
      });
    });

    tbody.querySelectorAll('[data-stop-prop]').forEach((el) => {
      el.addEventListener('click', (e) => e.stopPropagation());
    });
  }

  renderExpandedTradeDrawer(code, it, meta) {
    const sparkMap = (this.data && this.data.sparklines_7d) || {};
    const spark = sparkMap[code] || {};
    const sparkSvg = renderSparklineSvg({
      labels: spark.labels, seriesA: spark.vwap || [],
      colorA: '#38bdf8',
    });

    const profile = it.price_profile || [];

    const PROFILE_COMPACT_LIMIT = 12;
    const isFullProf = this.showFullProfile.has(code);
    let visibleProfile = profile;
    if (!isFullProf && profile.length > PROFILE_COMPACT_LIMIT) {
      const topByVol = [...profile]
        .sort((a, b) => (Number(b.units) || 0) - (Number(a.units) || 0))
        .slice(0, PROFILE_COMPACT_LIMIT);
      visibleProfile = topByVol.sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0));
    }

    const maxShare = Math.max(1, ...profile.map((r) => Number(r.share_pct) || 0));
    const profileRowsHtml = visibleProfile
      .map((lvl) => {
        const isPoc =
          it.poc_price > 0 && Math.abs(lvl.price - it.poc_price) < 0.0005;
        const barW = Math.min(100, Math.max(2, Math.round((lvl.share_pct / maxShare) * 100)));
        return `
          <tr class="ladder-row">
            <td class="text-pp" style="font-weight:600">
              <div class="vp-price-cell">
                <span class="nowrap">${formatPrice(lvl.price)} ₿</span>
                ${isPoc ? `<span class="poc-badge" title="Point of Control — Highest Traded Volume Level">★ POC</span>` : ''}
              </div>
            </td>
            <td class="text-right">${formatInt(lvl.units)}</td>
            <td class="text-right text-btc nowrap">${formatMoney(lvl.money)} ₿</td>
            <td class="text-right dom-fill-cell">
              <div class="dom-fill-bar ${isPoc ? 'sell-bar' : 'buy-bar'}" style="width:${barW}%;background:${isPoc ? 'rgba(245,158,11,0.22)' : 'rgba(56,189,248,0.14)'}"></div>
              <span style="position:relative;z-index:2">${formatPct(lvl.share_pct, 1)}</span>
            </td>
          </tr>
        `;
      })
      .join('');

    const profileExpandBtnHtml =
      profile.length > PROFILE_COMPACT_LIMIT
        ? `
          <button
            type="button"
            class="ladder-expand-btn"
            data-toggle-profile="${escapeHtml(code)}"
          >
            ${
              isFullProf
                ? `▲ Collapse to Top ${PROFILE_COMPACT_LIMIT} price tiers`
                : `▼ Show all ${profile.length} price tiers (+${profile.length - visibleProfile.length} more)`
            }
          </button>
        `
        : '';

    const encCode = encodeURIComponent(code);
    const encWin = encodeURIComponent(this.activeWindow);
    const crossLinksHtml = `
      <div class="drawer-cross-links">
        ${store.watchButton(code)}
        ${meta.pp > 0 ? `<a href="#profitability?item=${encCode}" class="drawer-quick-link" data-stop-prop="1">Profitability ↗</a>` : ''}
        <a href="#market/orderbook?item=${encCode}" class="drawer-quick-link" data-stop-prop="1">Order Book ↗</a>
        <a href="#analytics/signals?item=${encCode}" class="drawer-quick-link" data-stop-prop="1">Analytics ↗</a>
        ${meta.pp > 0 ? `<a href="#companies/items?item=${encCode}" class="drawer-quick-link" data-stop-prop="1">Companies ↗</a>` : ''}
      </div>
    `;
    const lbLinksBarHtml = `
      <div class="ob-concentration-bar">
        <span class="text-muted">Trader Leaderboards (${escapeHtml(this.activeWindow.toUpperCase())})</span>
        <div class="drawer-cross-links" style="margin-top:0">
          <a href="#market/leaderboards?mode=trade_buyers&item=${encCode}&window=${encWin}" class="drawer-quick-link" data-stop-prop="1">Top Buyers ↗</a>
          <a href="#market/leaderboards?mode=trade_sellers&item=${encCode}&window=${encWin}" class="drawer-quick-link" data-stop-prop="1">Top Sellers ↗</a>
        </div>
      </div>
    `;

    return `
      <tr class="drawer-row">
        <td colspan="4">
          <div class="drawer-container">
            <div class="drawer-top-strip">
              <div class="drawer-meta-info">
                <div class="drawer-meta-title">
                  <span>${escapeHtml(meta.name)} — ${escapeHtml(this.activeWindow.toUpperCase())} Trades</span>
                  <span class="pp-badge">VWAP: ${formatPrice(it.vwap)} ₿</span>
                  <span class="pp-badge">POC: ${formatPrice(it.poc_price)} ₿</span>
                </div>
                <div class="drawer-meta-subtitle">
                  Range: <span class="nowrap">${formatPrice(it.min_price)} – ${formatPrice(it.max_price)} ₿</span> •
                  Volume: <span class="nowrap">${
                    meta.pp > 1
                      ? `${formatInt(it.total_pp)} PP (${formatInt(it.total_units)} pcs)`
                      : meta.pp === 1
                      ? `${formatInt(it.total_pp)} PP`
                      : `${formatInt(it.total_units)} pcs`
                  }</span> •
                  Turnover: <span class="nowrap">${formatMoney(it.total_money)} ₿</span> across ${formatInt(it.tx_count)} trades
                </div>
                <div class="signal-times">
                  Market share ${pct(it.market_share_pct)} · Current Mid vs VWAP ${delta(it.mid_vs_vwap_pct)} / <span class="nowrap">POC ${delta(it.mid_vs_poc_pct)}</span>
                  <br>Top 3 by value · Buyers ${pct(it.top3_buyers_money_share_pct)} · Sellers ${pct(it.top3_sellers_money_share_pct)}
                  ${it.active_participants_24h ? `<br>Active · ${formatInt(it.active_participants_24h.buyers)} buyers · ${formatInt(it.active_participants_24h.sellers)} sellers · ${formatInt(it.active_participants_24h.unique)} unique`:''}
                </div>
              </div>

              <div class="sparkline-box" title="7d VWAP Price Trend">
                <div class="sparkline-labels">
                  <span class="text-pp">VWAP: ${formatPrice(it.vwap)} ₿</span>
                  <span class="text-btc">7D trend</span>
                </div>
                <div class="sparkline-canvas-wrap">
                  ${sparkSvg}${spark.span_hours < 164 ? `<small>${spark.span_hours}h available</small>` : ''}
                </div>
              </div>
            </div>

            ${lbLinksBarHtml}

            <!-- Full-Width Volume Profile -->
            <div class="orderbook-column">
              <div class="ob-col-header">
                <span class="ob-col-title text-secondary">Volume Profile</span>
                <span class="ob-col-summary nowrap">POC: <strong class="text-btc">${formatPrice(it.poc_price)} ₿</strong></span>
              </div>
              <table class="ladder-table vp-table">
                <thead>
                  <tr>
                    <th style="text-align:left">Price (₿)</th>
                    <th style="text-align:right">Qty</th>
                    <th style="text-align:right">Value ₿</th>
                    <th style="text-align:right">Share %</th>
                  </tr>
                </thead>
                <tbody>
                  ${
                    profileRowsHtml ||
                    `<tr><td colspan="4" class="text-center text-muted" style="padding:14px">No volume profile data</td></tr>`
                  }
                </tbody>
              </table>
              ${profileExpandBtnHtml}
            </div>
            ${crossLinksHtml}
          </div>
        </td>
      </tr>
    `;
  }

  bindEvents() {
    this.mountEl.querySelectorAll('[data-window]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeWindow = btn.dataset.window;
        renderKeepingFocus(this.mountEl, btn, () => this.render());
        this.syncUrl();
      });
    });

    this.mountEl.querySelectorAll('th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const field = th.dataset.sort;
        if (this.sortField === field) {
          this.sortDesc = !this.sortDesc;
        } else {
          this.sortField = field;
          this.sortDesc = true;
        }
        renderKeepingFocus(this.mountEl, th, () => this.render());
      });
    });

    this.mountEl.querySelector('[data-volume-unit]').onclick = (event) => {
      this.volumeUnit = this.volumeUnit === 'PP' ? 'pcs' : 'PP';
      renderKeepingFocus(this.mountEl, event.currentTarget, () => this.render());
    };
    const jumpBtn = this.mountEl.querySelector('[data-action="jump-history"]');
    if (jumpBtn) {
      jumpBtn.addEventListener('click', () => {
        const target = this.mountEl.querySelector('#trades-history-mount');
        if (this.chartWidget) target.querySelector('.chart-panel').scrollIntoView({block:'start'});
        else this.loadChart();
      });
    }
  }

  setupLazyChart() {
    const chartMount = this.mountEl.querySelector('#trades-history-mount');
    if (!chartMount) return;

    let pending;
    const load = async () => {
      try {
        const histData = await store.fetchSlice('trades_history.json');
        if (!chartMount.isConnected) return;
        this.chartWidget = new HistoryChartWidget({
          mountEl: chartMount,
          title: 'Market Transactions History',
          state: this.chartState ||= {},
          metrics: [
            {
              key: 'hourly_money',
              label: 'Turnover (₿)',
              yFormatter: (v) => `${formatBtcShort(v)} ₿`,
              itemFormatter: (v) => `${formatBtcShort(v)}`,
            },
            {
              key: 'hourly_pp',
              label: 'Volume (PP)',
              yFormatter: (v) => formatCompact(v),
              itemFormatter: (v) => formatCompact(v),
            },
            {
              key: 'hourly_units',
              label: 'Volume (pcs)',
              yFormatter: v => formatCompact(v),
            },
            {
              key: 'hourly_vwap',
              label: 'VWAP (₿)',
              yFormatter: (v) => (Number(v) === 0 ? '0 ₿' : `${formatPrice(v)} ₿`),
              itemFormatter: (v) => formatPrice(v),
            },
            {
              key: 'hourly_tx',
              label: 'Trades',
              yFormatter: (v) => formatCompact(v),
              itemFormatter: (v) => formatCompact(v),
            },
          ],
          defaultMetric: 'hourly_money',
          includeCases: true,
          yFormatter: (v) => formatCompact(v),
        });
        this.chartWidget.setData(histData);
      } catch {
        if (!chartMount.isConnected) return;
        this.chartWidget?.destroy();
        this.chartWidget = null;
        chartMount.innerHTML = '<button class="action" type="button">Retry history</button>';
        chartMount.firstChild.onclick = ensure;
        return false;
      }
      return true;
    };
    const ensure = () => pending ||= load().then(ok => {
      if (!ok) pending=null;
      return ok;
    });
    this.cancelObserver = observeOnce(chartMount, ensure);
    this.loadChart = async () => {
      await ensure();
      if (chartMount.isConnected) (chartMount.querySelector('.chart-panel') || chartMount).scrollIntoView({block:'start'});
    };
  }
}
