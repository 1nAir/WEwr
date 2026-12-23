import { store } from '../store.js';
import { formatPrice, formatPPPrice, escapeHtml, renderItemName } from '../utils/format.js';
import { observeOnce, keepPlace, refreshHistory } from '../utils/dom.js';
import { renderSparklineSvg } from '../components/sparkline.js';
import { HistoryChartWidget } from '../components/historyChart.js';

/**
 * View Module: Section 1 — Profitability (Dry 1 PP Production Calculation).
 */
export class ProfitabilityView {
  constructor(mountEl) {
    this.mountEl = mountEl;
    this.mobile = matchMedia('(max-width: 768px)');
    this.mobile.addEventListener('change', () => {
      // Only the rows differ. The chart stays, also in full screen.
      if (this.data) keepPlace(this.mountEl, () => this.renderTableRows());
    });
    this.data = null;
    this.sortField = 'min_pp'; // 'min_pp' | 'max_pp' | 'forecast_24h'
    this.sortDesc = true;
    this.expandedItems = new Set();
    this.chartWidget = null;
  }

  async init(forceRefresh = false) {
    await store.ensureMeta(forceRefresh);
    this.data = await store.fetchSlice('profitability.json', forceRefresh);
    this.render();
  }

  refresh(data) {
    this.data = data;
    keepPlace(this.mountEl, () => this.renderTableRows());
    this.stopHistory?.();
    this.stopHistory = refreshHistory(store, 'profitability_history.json',
      this.mountEl.querySelector('#profitability-history-mount'), history => this.chartWidget?.refreshData(history));
  }

  focusItem(code) {
    if (!code || !this.data?.items?.[code]) return;
    this.expandedItems.add(code);
    this.renderTableRows();
    const row = this.mountEl?.querySelector(`[data-item-row="${CSS.escape(code)}"]`);
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  render() {
    this.cancelObserver?.();
    this.stopHistory?.();
    this.chartWidget?.destroy();
    this.chartWidget = null;
    if (!this.mountEl || !this.data) return;

    this.mountEl.innerHTML = `
      <div class="table-card">
        <table class="terminal-table prof-table">
          <thead>
            <tr>
              <th tabindex="0" aria-sort="${this.sortField === 'forecast_24h' ? (this.sortDesc ? 'descending' : 'ascending') : 'none'}" class="prof-col-item ${this.sortField === 'forecast_24h' ? 'sorted' : ''}" data-mobile-sort="forecast_24h" style="text-align:left">
                <span class="desktop-only">Item</span>
                <span class="mobile-only">Item · 24h ${this.renderSortArrow('forecast_24h')}</span>
              </th>
              <th tabindex="0" aria-sort="${this.sortField === 'forecast_24h' ? (this.sortDesc ? 'descending' : 'ascending') : 'none'}" class="desktop-only-col sortable ${this.sortField === 'forecast_24h' ? 'sorted' : ''}" data-sort="forecast_24h" style="text-align:left" title="Sort by 24h Price Forecast score">
                24h Forecast ${this.renderSortArrow('forecast_24h')}
              </th>
              <th style="text-align:right">
                <span class="desktop-only">Top 3 Bid / Ask (₿)</span>
                <span class="mobile-only">Top 3<br>Bid / Ask</span>
              </th>
              <th tabindex="0" aria-sort="${this.sortField === 'min_pp' ? (this.sortDesc ? 'descending' : 'ascending') : 'none'}" class="sortable ${this.sortField === 'min_pp' ? 'sorted' : ''}" data-sort="min_pp" style="text-align:right">
                Min ₿/PP ${this.renderSortArrow('min_pp')}
              </th>
              <th tabindex="0" aria-sort="${this.sortField === 'max_pp' ? (this.sortDesc ? 'descending' : 'ascending') : 'none'}" class="sortable ${this.sortField === 'max_pp' ? 'sorted' : ''}" data-sort="max_pp" style="text-align:right">
                Max ₿/PP ${this.renderSortArrow('max_pp')}
              </th>
            </tr>
          </thead>
          <tbody data-role="tbody"></tbody>
        </table>
      </div>

      <div id="profitability-history-mount">
        <div class="skeleton-loader">Scroll to load Profitability History Chart...</div>
      </div>
    `;

    this.renderTableRows();
    this.bindEvents();
    this.setupLazyChart();
  }

  renderSortArrow(field) {
    if (this.sortField !== field) return '';
    return `<span class="sort-arrow">${this.sortDesc ? '↓' : '↑'}</span>`;
  }

  getSortedCodes() {
    const itemsMap = (this.data && this.data.items) || {};

    return Object.keys(itemsMap).sort((a, b) => {
      const itemA = itemsMap[a];
      const itemB = itemsMap[b];
      if (this.sortField === 'forecast_24h') {
        const sA = itemA.forecast_24h?.score;
        const sB = itemB.forecast_24h?.score;
        const cmp = Number.isFinite(sA) && Number.isFinite(sB) ? Math.abs(sA) - Math.abs(sB) : 0;
        if (Number.isFinite(sA) !== Number.isFinite(sB)) return Number.isFinite(sA) ? -1 : 1;
        if (cmp) return this.sortDesc ? -cmp : cmp;
        return (itemB.min_pp || 0) - (itemA.min_pp || 0) || a.localeCompare(b);
      }
      const cmp = (Number(itemA[this.sortField]) || 0) - (Number(itemB[this.sortField]) || 0);
      return this.sortDesc ? -cmp : cmp;
    });
  }

  getTierMeta(tier) {
    switch (Number(tier)) {
      case 2:
        return { arrows: '↑↑', short: 'Strong', cls: 'tier-2' };
      case 1:
        return { arrows: '↑', short: 'Bull', cls: 'tier-1' };
      case -1:
        return { arrows: '↓', short: 'Bear', cls: 'tier--1' };
      case -2:
        return { arrows: '↓↓', short: 'Strong', cls: 'tier--2' };
      default:
        return { arrows: '•', short: 'Neutral', cls: 'tier-0' };
    }
  }

  formatSigned(val, decimals = 1, suffix = '') {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
    const raw = Number(val);
    const eps = 0.5 * Math.pow(10, -decimals);
    const n = Math.abs(raw) < eps ? 0 : raw;
    return `${n > 0 ? '+' : ''}${n.toFixed(decimals)}${suffix}`;
  }

  renderForecast24hBadge(f24, compactMobile = false) {
    if (!f24 || f24.score === null || f24.score === undefined) return '';
    const t = this.getTierMeta(f24.tier);
    const scoreStr = this.formatSigned(f24.score, 2);
    const tipParts = [
      `24h Price Forecast: ${f24.label || t.short} (${scoreStr})`,
      `Pressure vs usual: ${this.formatSigned(f24.bp_h1_z72, 2)}`,
      `24h OFI: ${this.formatSigned(f24.ofi_24h, 2)}`,
      `vs 7d Avg: ${this.formatSigned(f24.dist_ma_7d_pct, 1, '%')}`,
      `3d ΔPP/hr: ${this.formatSigned(f24.pp_chg_72h_pct, 1, '%')}`,
      `Rel Margin: ${this.formatSigned(f24.rel_max_pp_pct, 1, '%')}`,
    ];
    const hotHtml = f24.is_hot_anomaly
      ? `<span class="hot-vol-pill" title="Abnormal 1h volume spike: ${Number(f24.vol_spike_x || 0).toFixed(1)}× normal hourly rate">🔥 ${Number(f24.vol_spike_x || 0).toFixed(1)}×</span>`
      : '';

    return `
      <div class="prof-forecast-line">
        <span class="forecast-badge ${t.cls}" title="${escapeHtml(tipParts.join(' • '))}">
          ${compactMobile ? '<span class="forecast-horizon">24h</span>' : ''}
          <span class="forecast-arrows">${t.arrows}</span>
          ${compactMobile ? '' : `<span class="forecast-word">${t.short}</span>`}
        </span>
        ${hotHtml}
      </div>
    `;
  }

  renderForecast24hDrawerSection(code, f24) {
    if (!f24 || f24.score === null || f24.score === undefined) return '';
    const t = this.getTierMeta(f24.tier);
    const comp = f24.components || {};
    const fmtEffect = (c) => {
      const n = Number(c || 0);
      if (n > 0.005) return `Net score effect: ${this.formatSigned(n, 2)} (bullish vs 30d group norm).`;
      if (n < -0.005) return `Net score effect: ${this.formatSigned(n, 2)} (bearish vs 30d group norm).`;
      return 'Net score effect: 0.00 (neutral vs 30d group norm).';
    };

    const factors = [
      {
        key: 'z72',
        label: 'Pressure vs usual',
        raw: this.formatSigned(f24.bp_h1_z72, 2),
        contrib: comp.z72,
        tip: `Buy Pressure compared with its own last 72 hours. Higher means stronger buying than usual. ${fmtEffect(comp.z72)}`,
      },
      {
        key: 'ofi24',
        label: '24h Order Flow',
        raw: this.formatSigned(f24.ofi_24h, 2),
        contrib: comp.ofi24,
        tip: `Net 24h change in near-book Buy vs Sell depth. Positive = bids built faster than asks. ${fmtEffect(comp.ofi24)}`,
      },
      {
        key: 'neg_d7',
        label: 'vs 7d Avg',
        raw: this.formatSigned(f24.dist_ma_7d_pct, 1, '%'),
        contrib: comp.neg_d7,
        tip: `Mean-reversion factor vs 7-day average price, standardized against the 30d group mean. Far above avg leans bearish; far below leans bullish. ${fmtEffect(comp.neg_d7)}`,
      },
      {
        key: 'neg_pp3',
        label: '3d Supply ΔPP',
        raw: this.formatSigned(f24.pp_chg_72h_pct, 1, '%'),
        contrib: comp.neg_pp3,
        tip: `3-day global production change, standardized against the 30d group trend. Falling output tightens supply (bullish); rising output adds supply (bearish). ${fmtEffect(comp.neg_pp3)}`,
      },
      {
        key: 'neg_rel',
        label: 'Rel Margin',
        raw: this.formatSigned(f24.rel_max_pp_pct, 1, '%'),
        contrib: comp.neg_rel,
        tip: `Profitability vs market median, standardized against the 30d group mean. High margin attracts new producers (bearish); low margin trims supply (bullish). ${fmtEffect(comp.neg_rel)}`,
      },
    ];

    const barsHtml = factors
      .map((f) => {
        const c = Number(f.contrib || 0);
        const pct = Math.min(100, Math.round((Math.abs(c) / 0.65) * 100));
        const dirClass = c > 0.005 ? 'pos' : c < -0.005 ? 'neg' : 'neu';
        const valClass = c > 0.005 ? 'text-buy' : c < -0.005 ? 'text-sell' : 'text-muted';
        return `
          <div class="factor-bar-row has-popover" tabindex="0" data-stop-prop="1">
            <div class="factor-bar-label">
              <span>${escapeHtml(f.label)}</span>
              <span class="mono text-muted">${escapeHtml(f.raw)}</span>
            </div>
            <div class="factor-bar-track">
              <div class="factor-bar-mid"></div>
              <div class="factor-bar-fill ${dirClass}" style="width:${pct / 2}%"></div>
            </div>
            <div class="factor-bar-contrib mono ${valClass}">${this.formatSigned(c, 2)}</div>
            <div class="factor-popover" role="tooltip">${escapeHtml(f.tip || '')}</div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="drawer-forecast-card">
        <div class="drawer-forecast-header">
          <div class="drawer-forecast-title">
            <span>24h Price Forecast</span>
            <span class="forecast-badge ${t.cls}">
              <span class="forecast-arrows">${t.arrows}</span>
              <span>${escapeHtml(f24.label || t.short)}</span>
              <span class="mono" style="opacity:0.85">(${this.formatSigned(f24.score, 2)})</span>
            </span>
          </div>
        </div>
        <div class="factor-bars-list">
          ${barsHtml}
        </div>
      </div>
    `;
  }

  renderTableRows() {
    const tbody = this.mountEl.querySelector('[data-role="tbody"]');
    if (!tbody) return;

    const itemsMap = this.data.items || {};
    const codes = this.getSortedCodes();

    const isMobile = this.mobile.matches;
    const colSpan = isMobile ? 4 : 5;

    if (!codes.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="${colSpan}" class="text-center text-muted" style="padding:28px">
            No items available.
          </td>
        </tr>
      `;
      return;
    }

    const rowsHtml = [];
    for (const code of codes) {
      const it = itemsMap[code];
      const meta = store.getItemMeta(code);
      const isExpanded = this.expandedItems.has(code);

      const minPPClass = it.min_pp >= 0 ? 'text-pp' : 'text-sell';
      const maxPPClass = it.max_pp >= 0 ? 'text-buy' : 'text-sell';

      rowsHtml.push(`
        <tr tabindex="0" aria-expanded="${isExpanded}" class="item-row ${isExpanded ? 'expanded' : ''}" data-item-row="${escapeHtml(code)}">
          <td>
            <div class="product-cell">
              <span class="expand-caret">▶</span>
              <img src="assets/${escapeHtml(code)}.webp" alt="" class="item-icon" loading="lazy" />
              <div class="item-title-group">
                <div class="item-name-line">
                  ${renderItemName(meta)}
                </div>
                <div class="mobile-only">${this.renderForecast24hBadge(it.forecast_24h, true)}</div>
              </div>
            </div>
          </td>
          <td class="desktop-only-col">
            ${this.renderForecast24hBadge(it.forecast_24h, false)}
          </td>
          <td class="text-right">
            <div class="bid-ask-inline mono">
              <span class="text-buy" title="Top-3 Buy Order Avg (Bid)">${formatPrice(it.bid)}</span>
              <span class="text-muted">/</span>
              <span class="text-sell" title="Top-3 Sell Order Avg (Ask)">${formatPrice(it.ask)}</span>
            </div>
          </td>
          <td class="text-right">
            <span class="metric-primary ${minPPClass}">${formatPPPrice(it.min_pp)}</span>
          </td>
          <td class="text-right">
            <span class="metric-primary ${maxPPClass}">${formatPPPrice(it.max_pp)}</span>
          </td>
        </tr>
      `);

      if (isExpanded) {
        rowsHtml.push(this.renderExpandedDrawer(code, it, meta));
      }
    }

    tbody.innerHTML = rowsHtml.join('');

    tbody.querySelectorAll('[data-item-row]').forEach((row) => {
      row.addEventListener('click', () => {
        const code = row.dataset.itemRow;
        if (this.expandedItems.has(code)) {
          this.expandedItems.delete(code);
        } else {
          this.expandedItems.add(code);
        }
        const focused=document.activeElement===row;
        this.renderTableRows();
        if (focused) tbody.querySelector(`[data-item-row="${CSS.escape(code)}"]`)?.focus({preventScroll:true});
      });
    });

    tbody.querySelectorAll('[data-stop-prop]').forEach((el) => {
      el.addEventListener('click', (e) => e.stopPropagation());
    });
  }

  renderExpandedDrawer(code, it, meta) {
    const spark = it.sparkline_7d || {};
    const sparkSvg = renderSparklineSvg({
      labels: spark.labels,
      seriesA: spark.min_pp || [],
      seriesB: spark.max_pp || [],
      colorA: '#38bdf8',
      colorB: '#10b981',
    });

    const ingredientsMinHtml =
      it.ingredients && it.ingredients.length
        ? it.ingredients
            .map(
              (ing) => `
              <div class="formula-line sub-ingredient">
                <span>− ${ing.qty} × ${escapeHtml(ing.name)} <span class="text-muted mono">(@ ${formatPrice(ing.ask_price)} ₿ Top-3 Sell)</span></span>
                <span class="mono text-sell">−${formatPrice(ing.cost_min_scenario)} ₿</span>
              </div>`
            )
            .join('')
        : `<div class="formula-line sub-ingredient"><span class="text-muted">No raw ingredients required (Base Resource)</span><span class="mono">0.000 ₿</span></div>`;

    const ingredientsMaxHtml =
      it.ingredients && it.ingredients.length
        ? it.ingredients
            .map(
              (ing) => `
              <div class="formula-line sub-ingredient">
                <span>− ${ing.qty} × ${escapeHtml(ing.name)} <span class="text-muted mono">(@ ${formatPrice(ing.bid_price)} ₿ Top-3 Buy)</span></span>
                <span class="mono text-sell">−${formatPrice(ing.cost_max_scenario)} ₿</span>
              </div>`
            )
            .join('')
        : `<div class="formula-line sub-ingredient"><span class="text-muted">No raw ingredients required (Base Resource)</span><span class="mono">0.000 ₿</span></div>`;

    const hasIngredients = Boolean(it.ingredients && it.ingredients.length);
    const minBadgeText = hasIngredients
      ? 'Fast Trade (Sell to Buyers • Buy from Sellers)'
      : 'Fast Trade (Sell to Buyers)';
    const maxBadgeText = hasIngredients
      ? 'Own Orders (Place Sell Order • Buy via Buy Orders)'
      : 'Own Orders (Place Sell Order)';

    const encCode = encodeURIComponent(code);
    const crossLinksHtml = `
      <div class="drawer-cross-links">
        ${store.watchButton(code)}
        <a href="#market/orderbook?item=${encCode}" class="drawer-quick-link" data-stop-prop="1">Order Book ↗</a>
        <a href="#market/trades?item=${encCode}" class="drawer-quick-link" data-stop-prop="1">Trades ↗</a>
        <a href="#analytics/signals?item=${encCode}" class="drawer-quick-link" data-stop-prop="1">Analytics ↗</a>
        <a href="#companies/items?item=${encCode}" class="drawer-quick-link" data-stop-prop="1">Companies ↗</a>
      </div>
    `;

    const isMobile = this.mobile.matches;
    const colSpan = isMobile ? 4 : 5;

    return `
      <tr class="drawer-row">
        <td colspan="${colSpan}">
          <div class="drawer-container">
            <div class="drawer-top-strip">
              <div class="drawer-meta-info">
                <div class="drawer-meta-title">
                  <span>${escapeHtml(meta.name)}</span>
                </div>
                <div class="drawer-meta-subtitle">
                  Buy Orders (Bid): <span class="text-buy nowrap">${formatPrice(it.bid)} ₿</span> •
                  Sell Orders (Ask): <span class="text-sell nowrap">${formatPrice(it.ask)} ₿</span> •
                  Avg: <span class="nowrap">${formatPrice(it.avg)} ₿</span>
                </div>
              </div>

              <div class="sparkline-box" title="7-Day Profitability Trend (Solid: Min ₿/PP, Dashed: Max ₿/PP)">
                <div class="sparkline-labels">
                  <span class="text-pp nowrap">Min ₿/PP: ${formatPPPrice(it.min_pp)}</span>
                  <span class="text-buy nowrap">Max ₿/PP: ${formatPPPrice(it.max_pp)}</span>
                </div>
                <div class="sparkline-canvas-wrap">
                  ${sparkSvg}${spark.span_hours < 164 ? `<small>${spark.span_hours}h available</small>` : ''}
                </div>
              </div>
            </div>

            <div class="recipe-grid">
              <!-- Min ₿/PP Card -->
              <div class="recipe-card conservative">
                <div class="recipe-card-header">
                  <span class="recipe-card-title text-pp">Fast · Min ₿/PP</span>
                  <span class="recipe-card-badge">${minBadgeText}</span>
                </div>
                <div class="formula-line">
                  <span>Sell 1 × ${escapeHtml(meta.name)} <span class="text-muted mono">(Top-3 Buy)</span></span>
                  <span class="mono text-buy">+${formatPrice(it.bid)} ₿</span>
                </div>
                ${ingredientsMinHtml}
                <div class="formula-line total-line">
                  <span>Net Profit per 1 Unit</span>
                  <span class="mono ${it.min_net_profit >= 0 ? 'text-buy' : 'text-sell'}">
                    ${it.min_net_profit >= 0 ? '+' : ''}${formatPrice(it.min_net_profit)} ₿
                  </span>
                </div>
                <div class="formula-result-banner">
                  <span class="text-secondary">${formatPrice(it.min_net_profit)} ₿ ÷ ${it.pp} PP</span>
                  <strong class="text-pp">${formatPPPrice(it.min_pp)} ₿/PP</strong>
                </div>
              </div>

              <!-- Max ₿/PP Card -->
              <div class="recipe-card optimistic">
                <div class="recipe-card-header">
                  <span class="recipe-card-title text-buy">Own · Max ₿/PP</span>
                  <span class="recipe-card-badge">${maxBadgeText}</span>
                </div>
                <div class="formula-line">
                  <span>Sell 1 × ${escapeHtml(meta.name)} <span class="text-muted mono">(Top-3 Sell)</span></span>
                  <span class="mono text-buy">+${formatPrice(it.ask)} ₿</span>
                </div>
                ${ingredientsMaxHtml}
                <div class="formula-line total-line">
                  <span>Net Profit per 1 Unit</span>
                  <span class="mono ${it.max_net_profit >= 0 ? 'text-buy' : 'text-sell'}">
                    ${it.max_net_profit >= 0 ? '+' : ''}${formatPrice(it.max_net_profit)} ₿
                  </span>
                </div>
                <div class="formula-result-banner">
                  <span class="text-secondary">${formatPrice(it.max_net_profit)} ₿ ÷ ${it.pp} PP</span>
                  <strong class="text-buy">${formatPPPrice(it.max_pp)} ₿/PP</strong>
                </div>
              </div>
            </div>

            ${this.renderForecast24hDrawerSection(code, it.forecast_24h)}
            ${crossLinksHtml}
          </div>
        </td>
      </tr>
    `;
  }

  bindEvents() {
    this.mountEl.querySelectorAll('th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const field = th.dataset.sort;
        if (this.sortField === field) {
          this.sortDesc = !this.sortDesc;
        } else {
          this.sortField = field;
          this.sortDesc = true;
        }
        this.render();
        this.mountEl.querySelector(`th[data-sort="${field}"]`)?.focus({preventScroll:true});
      });
    });

    const mobileSortTh = this.mountEl.querySelector('th[data-mobile-sort]');
    if (mobileSortTh) {
      mobileSortTh.addEventListener('click', () => {
        if (window.innerWidth > 768) return;
        const field = mobileSortTh.dataset.mobileSort;
        if (this.sortField === field) {
          this.sortDesc = !this.sortDesc;
        } else {
          this.sortField = field;
          this.sortDesc = true;
        }
        this.render();
        this.mountEl.querySelector('th[data-mobile-sort]')?.focus({preventScroll:true});
      });
    }
  }

  setupLazyChart() {
    const chartMount = this.mountEl.querySelector('#profitability-history-mount');
    if (!chartMount) return;

    const load = async () => {
      try {
        const histData = await store.fetchSlice('profitability_history.json');
        if (!chartMount.isConnected) return;
        this.chartWidget = new HistoryChartWidget({
          mountEl: chartMount,
          title: 'Profitability History',
          layout: 'rail',
          unit: '₿ per PP',
          state: this.chartState ||= {},
          metrics: [
            {
              key: 'min_pp',
              label: 'Min ₿/PP',
              short: 'Min',
              yFormatter: (v) => `${Number(v).toFixed(3)} ₿`,
              itemFormatter: (v) => Number(v).toFixed(3),
            },
            {
              key: 'max_pp',
              label: 'Max ₿/PP',
              short: 'Max',
              yFormatter: (v) => `${Number(v).toFixed(3)} ₿`,
              itemFormatter: (v) => Number(v).toFixed(3),
            },
          ],
          defaultMetric: 'min_pp',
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
    let pending;
    const ensure = () => pending ||= load().then(ok => {
      if (!ok) pending=null;
      return ok;
    });
    this.cancelObserver = observeOnce(chartMount, ensure);
  }
}
