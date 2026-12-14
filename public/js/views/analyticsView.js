import { store } from '../store.js';
import {
  formatPrice,
  formatCompact,
  formatPct,
  escapeHtml,
  renderItemName,
} from '../utils/format.js';

/**
 * View Module: Market Subtab 4 — Market Analytics & Price Outlook Screener.
 * Displays all 23 WarEra market items with audited 6h tactical timing, 24h
 * directional outlook, volume-anomaly radar, near-book wall depth (in ₿ + clear time),
 * 3-day company production shifts, and full per-factor decomposition drawers.
 */
export class AnalyticsView {
  constructor(mountEl) {
    this.mountEl = mountEl;
    this.data = null;
    this.loadError = null;
    this.filter = 'all'; // 'all' | 'strong' | 'hot' | 'raw' | 'craft' | 'cases'
    this.sortField = 'abs_24h'; // 'abs_24h' | 'score_24h' | 'score_6h' | 'vol_spike_x' | 'pp_chg_72h_pct' | 'spread_pct'
    this.sortDesc = true;
    this.expandedItems = new Set();
    this._mobileMq = window.matchMedia ? window.matchMedia('(max-width: 768px)') : null;
    if (this._mobileMq && this._mobileMq.addEventListener) {
      this._mobileMq.addEventListener('change', () => {
        if (this.data) this.renderTableRows();
      });
    }
  }

  getColSpan() {
    return this._mobileMq && this._mobileMq.matches ? 4 : 6;
  }

  async init(forceRefresh = false) {
    await store.ensureMeta(forceRefresh);
    this.loadError = null;
    try {
      this.data = await store.fetchSlice('analytics.json', forceRefresh);
    } catch (err) {
      this.data = null;
      this.loadError = err?.message || 'Analytics data unavailable';
    }
    this.render();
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
    const n = Number(val);
    return `${n >= 0 ? '+' : ''}${n.toFixed(decimals)}${suffix}`;
  }

  formatClearHrs(hrs) {
    if (hrs === null || hrs === undefined || !Number.isFinite(Number(hrs))) return '—';
    const h = Number(hrs);
    if (h >= 100) return '>99h';
    return `~${h.toFixed(1)}h`;
  }

  renderSortArrow(field) {
    if (this.sortField !== field) return '';
    return `<span class="sort-arrow">${this.sortDesc ? '↓' : '↑'}</span>`;
  }

  getAllItemsList() {
    const itemsMap = (this.data && this.data.items) || {};
    return Object.values(itemsMap);
  }

  getFilterCounts() {
    const all = this.getAllItemsList();
    let strong = 0;
    let hot = 0;
    let raw = 0;
    let craft = 0;
    let cases = 0;
    for (const it of all) {
      const t24 = Math.abs(Number(it.forecast_24h?.tier || 0));
      const t6 = Math.abs(Number(it.forecast_6h?.tier || 0));
      if (t24 === 2 || t6 === 2) strong += 1;
      if (it.is_hot_anomaly) hot += 1;
      if (it.group === 'raw') raw += 1;
      else if (it.group === 'cases') cases += 1;
      else craft += 1;
    }
    return { all: all.length, strong, hot, raw, craft, cases };
  }

  getFilteredSortedItems() {
    const all = this.getAllItemsList();
    const filtered = all.filter((it) => {
      if (this.filter === 'strong') {
        return (
          Math.abs(Number(it.forecast_24h?.tier || 0)) === 2 ||
          Math.abs(Number(it.forecast_6h?.tier || 0)) === 2
        );
      }
      if (this.filter === 'hot') return Boolean(it.is_hot_anomaly);
      if (this.filter === 'raw') return it.group === 'raw';
      if (this.filter === 'craft') return it.group === 'craft';
      if (this.filter === 'cases') return it.group === 'cases';
      return true;
    });

    const numOr = (val, fallback) =>
      val !== null && val !== undefined && Number.isFinite(Number(val))
        ? Number(val)
        : fallback;

    return filtered.sort((a, b) => {
      let cmp = 0;
      if (this.sortField === 'abs_24h') {
        const a24 = Math.abs(numOr(a.forecast_24h?.score, -1));
        const b24 = Math.abs(numOr(b.forecast_24h?.score, -1));
        cmp = a24 - b24;
        if (cmp === 0) {
          cmp =
            Math.abs(numOr(a.forecast_6h?.score, -1)) -
            Math.abs(numOr(b.forecast_6h?.score, -1));
        }
      } else if (this.sortField === 'score_24h') {
        cmp = numOr(a.forecast_24h?.score, -999) - numOr(b.forecast_24h?.score, -999);
      } else if (this.sortField === 'score_6h') {
        cmp = numOr(a.forecast_6h?.score, -999) - numOr(b.forecast_6h?.score, -999);
      } else if (this.sortField === 'vol_spike_x') {
        cmp = numOr(a.vol_spike_x, -1) - numOr(b.vol_spike_x, -1);
      } else if (this.sortField === 'pp_chg_72h_pct') {
        cmp = numOr(a.pp_chg_72h_pct, -999) - numOr(b.pp_chg_72h_pct, -999);
      } else if (this.sortField === 'spread_pct') {
        cmp = numOr(a.spread_pct, 999) - numOr(b.spread_pct, 999);
      }

      if (cmp === 0) {
        const metaA = store.getItemMeta(a.code);
        const metaB = store.getItemMeta(b.code);
        return (metaA?.name || a.code).localeCompare(metaB?.name || b.code);
      }
      return this.sortDesc ? -cmp : cmp;
    });
  }

  render() {
    if (!this.mountEl) return;

    const itemsCount = Object.keys(this.data?.items || {}).length;
    if (this.loadError || !this.data || itemsCount === 0) {
      this.mountEl.innerHTML = `
        <div class="table-card" style="padding:28px 20px;text-align:center">
          <div style="font-size:0.95rem;font-weight:600;color:var(--text-primary);margin-bottom:6px">
            Market Analytics is initializing
          </div>
          <div class="text-muted" style="font-size:0.82rem;max-width:480px;margin:0 auto">
            Forecast &amp; order-flow analytics will appear automatically after the next scheduled 15-minute data build.
          </div>
        </div>
      `;
      return;
    }

    const pulse = this.data.market_pulse || {};
    const cal = this.data.calibration || {};
    const counts = this.getFilterCounts();

    const battleX = pulse.battle_intensity_x;
    const battleBadgeHtml =
      battleX !== null && battleX !== undefined
        ? `<span class="pulse-ratio-badge ${battleX >= 1.5 ? 'hot' : ''}">${Number(battleX).toFixed(1)}×</span>`
        : '';

    const hotCodes = pulse.hot_anomalies || [];
    const hotChipsHtml = hotCodes.length
      ? hotCodes
          .slice(0, 6)
          .map((code) => {
            const it = this.data.items[code];
            const meta = store.getItemMeta(code);
            if (!it) return '';
            const takerStr =
              it.taker_buy_pct_1h !== null && it.taker_buy_pct_1h !== undefined
                ? ` · ${Math.round(it.taker_buy_pct_1h)}% Buy`
                : '';
            return `
              <button type="button" class="hot-anomaly-chip" data-jump-item="${escapeHtml(code)}" title="Click to inspect ${escapeHtml(meta.name)} (${formatCompact(it.vol_1h_btc)} ₿ in last 1h)">
                <img src="assets/${escapeHtml(code)}.webp" alt="" class="hot-chip-icon" />
                <span>${escapeHtml(meta.short || meta.name)}</span>
                <span class="mono text-btc">${Number(it.vol_spike_x).toFixed(1)}×</span>
                <span class="mono text-muted desktop-only">${takerStr}</span>
              </button>
            `;
          })
          .join('')
      : `<div class="text-muted" style="font-size:0.76rem">Quiet tape — no item ≥ 2.5× hourly vol</div>`;

    const calDays = Number(cal.window_days || 0);
    const calLabel = calDays >= 29.5 ? '30d Rolling Cal' : `Cal: ${calDays.toFixed(1)}d`;

    this.mountEl.innerHTML = `
      <div class="analytics-stack">
      <!-- Top Market Pulse Strip -->
      <div class="analytics-pulse-grid">
        <div class="pulse-card">
          <div class="pulse-card-label">⚔️ Battle Pulse</div>
          <div class="pulse-card-main">
            <span>${pulse.active_battles !== null && pulse.active_battles !== undefined ? `${pulse.active_battles} Active` : '—'}</span>
            ${battleBadgeHtml}
          </div>
          <div class="pulse-card-sub mono">
            Hits 1h: ${pulse.hits_1h !== null && pulse.hits_1h !== undefined ? formatCompact(pulse.hits_1h) : '—'}
            ${pulse.hits_24h_avg_hr ? `(${formatCompact(pulse.hits_24h_avg_hr)}/hr)` : ''}
            ${pulse.active_bounty_pool !== null && pulse.active_bounty_pool !== undefined ? ` • Pool ${formatCompact(pulse.active_bounty_pool)} ₿` : ''}
          </div>
        </div>

        <div class="pulse-card pulse-card-clickable" data-quick-filter="strong" title="Filter Strong Signals">
          <div class="pulse-card-label">🎯 Strong 24h Setups</div>
          <div class="pulse-card-main mono">
            <span class="text-buy">↑↑ ${pulse.strong_bull_24h || 0}</span>
            <span class="text-dim">/</span>
            <span class="text-sell">↓↓ ${pulse.strong_bear_24h || 0}</span>
          </div>
          <div class="pulse-card-sub mono">
            6h Timing: <span class="text-buy">↑↑ ${pulse.strong_bull_6h || 0}</span> / <span class="text-sell">↓↓ ${pulse.strong_bear_6h || 0}</span>
          </div>
        </div>

        <div class="pulse-card pulse-card-hot">
          <div class="pulse-card-label">🔥 Volume Anomalies (Vol 1h ≥ 2.5×)</div>
          <div class="hot-anomalies-row">
            ${hotChipsHtml}
          </div>
        </div>
      </div>

      <!-- Filter Toolbar -->
      <div class="section-toolbar">
        <div class="filter-pills" role="tablist">
          ${this.renderFilterPill('all', 'All', counts.all)}
          ${this.renderFilterPill('strong', 'Strong', counts.strong)}
          ${this.renderFilterPill('hot', '🔥 Hot Vol', counts.hot)}
          ${this.renderFilterPill('raw', 'Raw', counts.raw)}
          ${this.renderFilterPill('craft', 'Crafted', counts.craft)}
          ${this.renderFilterPill('cases', 'Cases', counts.cases)}
        </div>
        <div class="toolbar-right">
          <span class="period-badge" title="Per-group calibration (Raw 7 / Craft 13; Cases use Craft thresholds)">${escapeHtml(calLabel)}</span>
        </div>
      </div>

      <!-- Main Analytics Screener Table -->
      <div class="table-card">
        <table class="terminal-table analytics-table">
          <thead>
            <tr>
              <th class="sortable ${this.sortField === 'abs_24h' ? 'sorted' : ''}" data-sort="abs_24h" style="width:24%;text-align:left" title="Sort by strongest 24h signal magnitude |score|">
                Item ${this.renderSortArrow('abs_24h')}
              </th>
              <th class="sortable ${this.sortField === 'score_6h' ? 'sorted' : ''}" data-sort="score_6h" style="width:13%;text-align:center" title="6h Tactical Timing score (Buy Pressure H=1%, Slope, 72h Z, 6h OFI)">
                6h ${this.renderSortArrow('score_6h')}
              </th>
              <th class="sortable ${this.sortField === 'score_24h' ? 'sorted' : ''}" data-sort="score_24h" style="width:15%;text-align:center" title="24h Primary Directional Outlook (Book + Macro Production)">
                24h ${this.renderSortArrow('score_24h')}
              </th>
              <th class="sortable ${this.sortField === 'vol_spike_x' ? 'sorted' : ''}" data-sort="vol_spike_x" style="width:22%;text-align:right" title="Sort by 1h Volume Spike ratio vs 24h hourly average; subline shows near-book wall depth in ₿ and clear time">
                Flow &amp; Wall ${this.renderSortArrow('vol_spike_x')}
              </th>
              <th class="sortable desktop-only-col ${this.sortField === 'pp_chg_72h_pct' ? 'sorted' : ''}" data-sort="pp_chg_72h_pct" style="width:14%;text-align:right" title="3-day company production change (ΔPP/hr) and price distance vs 7d avg">
                3d Supply ${this.renderSortArrow('pp_chg_72h_pct')}
              </th>
              <th class="sortable desktop-only-col ${this.sortField === 'spread_pct' ? 'sorted' : ''}" data-sort="spread_pct" style="width:12%;text-align:right" title="Current Bid-Ask spread %">
                Spread ${this.renderSortArrow('spread_pct')}
              </th>
            </tr>
          </thead>
          <tbody data-role="analytics-tbody"></tbody>
        </table>
      </div>
      </div>
    `;

    this.renderTableRows();
    this.bindToolbarEvents();
  }

  renderFilterPill(id, label, count) {
    const active = this.filter === id ? 'active' : '';
    return `
      <button type="button" class="filter-pill ${active}" data-filter="${id}">
        <span>${label}</span>
        <span class="count-tag">${count}</span>
      </button>
    `;
  }

  renderSignalCell(forecast, showWordOnDesktop = false) {
    if (!forecast || forecast.score === null || forecast.score === undefined) {
      return `<span class="text-muted mono">—</span>`;
    }
    const t = this.getTierMeta(forecast.tier);
    return `
      <div class="analytics-signal-cell">
        <span class="forecast-badge ${t.cls}">
          <span class="forecast-arrows">${t.arrows}</span>
          ${showWordOnDesktop ? `<span class="forecast-word desktop-only">${t.short}</span>` : ''}
        </span>
        <span class="analytics-score-sub mono">${this.formatSigned(forecast.score, 2)}</span>
      </div>
    `;
  }

  renderTableRows() {
    const tbody = this.mountEl.querySelector('[data-role="analytics-tbody"]');
    if (!tbody) return;

    const items = this.getFilteredSortedItems();
    const colSpan = this.getColSpan();
    if (!items.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="${colSpan}" class="text-center text-muted" style="padding:28px">
            No items match the selected filter.
          </td>
        </tr>
      `;
      return;
    }

    const rowsHtml = [];
    for (const it of items) {
      const code = it.code;
      const meta = store.getItemMeta(code);
      const isExpanded = this.expandedItems.has(code);
      const f6 = it.forecast_6h || {};
      const f24 = it.forecast_24h || {};

      // Flow line: 1h Vol (×norm) + Taker Buy %
      const vol1hStr = `${formatCompact(it.vol_1h_btc || 0)} ₿`;
      const spikeX = Number(it.vol_spike_x || 0);
      const spikeCls = it.is_hot_anomaly ? 'text-btc' : spikeX >= 1.5 ? 'text-primary' : 'text-muted';
      const takerVal = it.taker_buy_pct_1h;
      const takerHtml =
        takerVal !== null && takerVal !== undefined
          ? ` <span class="${takerVal >= 60 ? 'text-buy' : takerVal <= 40 ? 'text-sell' : 'text-muted'}">${Math.round(takerVal)}%B</span>`
          : '';

      // Wall line: show near-book wall in ₿ + clear time on the side opposing the 24h direction
      const isBearish24 = Number(f24.tier || 0) < 0;
      const wallLabel = isBearish24 ? 'Bid' : 'Ask';
      const wallBtc = isBearish24 ? Number(it.buy_w2_btc || 0) : Number(it.sell_w2_btc || 0);
      const wallHrs = isBearish24 ? it.clear_buy_hrs : it.clear_sell_hrs;
      const wallThinWarn = wallBtc > 0 && wallBtc < 25000;
      const wallTip = `Near-book walls (H=2%): Buy ${formatCompact(it.buy_w2_btc)} ₿ (${this.formatClearHrs(it.clear_buy_hrs)}) / Sell ${formatCompact(it.sell_w2_btc)} ₿ (${this.formatClearHrs(it.clear_sell_hrs)}) • 6h OFI: ${this.formatSigned(it.ofi_6h, 2)}`;

      // 3d Supply (ΔPP/hr) + 7d Avg deviation
      const pp3 = it.pp_chg_72h_pct;
      let pp3Cls = 'text-muted';
      if (pp3 !== null && pp3 !== undefined) {
        if (pp3 >= 1.0) pp3Cls = 'text-sell'; // rising supply -> bearish pressure
        else if (pp3 <= -1.0) pp3Cls = 'text-buy'; // falling supply -> bullish pressure
      }
      const d7 = it.dist_ma_7d_pct;
      const d7Cls =
        d7 !== null && d7 !== undefined
          ? d7 <= -2.0
            ? 'text-buy'
            : d7 >= 2.0
              ? 'text-sell'
              : 'text-muted'
          : 'text-muted';

      const hasSpread = it.best_bid > 0 && it.best_ask > 0;
      const spreadCls = (it.spread_pct || 0) > 5.0 ? 'spread-wide' : 'spread-normal';

      const hotTag = it.is_hot_anomaly
        ? `<span class="hot-vol-pill" title="1h volume spike: ${spikeX.toFixed(1)}× normal hourly volume">🔥 ${spikeX.toFixed(1)}×</span>`
        : '';
      const modelTag =
        f24.model_type === 'book+7d'
          ? `<span class="model-tag-pill" title="No company production — uses L2-scaled 3-factor Book+7d model calibrated on Crafted thresholds">Book+7d</span>`
          : '';

      rowsHtml.push(`
        <tr class="item-row ${isExpanded ? 'expanded' : ''}" data-an-row="${escapeHtml(code)}">
          <td>
            <div class="product-cell">
              <span class="expand-caret">▶</span>
              <img src="assets/${escapeHtml(code)}.webp" alt="" class="item-icon" loading="lazy" />
              <div class="item-title-group">
                <div class="item-name-line">
                  ${renderItemName(meta)}
                </div>
                ${
                  hotTag || modelTag
                    ? `<div class="item-sub-line">${hotTag}${modelTag}</div>`
                    : `<div class="item-sub-line">BP ${it.bp_h1 !== null && it.bp_h1 !== undefined ? `${Math.round(it.bp_h1)}%` : '—'}</div>`
                }
              </div>
            </div>
          </td>
          <td class="text-center">
            ${this.renderSignalCell(f6, false)}
          </td>
          <td class="text-center">
            ${this.renderSignalCell(f24, true)}
          </td>
          <td class="text-right" title="${escapeHtml(wallTip)}">
            <span class="metric-primary mono" style="font-size:0.82rem">
              ${escapeHtml(vol1hStr)} <span class="${spikeCls}" style="font-size:0.74rem">(${spikeX.toFixed(1)}×)</span>${takerHtml}
            </span>
            <span class="metric-sub mono">
              ${wallLabel} <span class="${wallThinWarn ? 'text-btc' : 'text-secondary'}">${formatCompact(wallBtc)} ₿</span> · ${escapeHtml(this.formatClearHrs(wallHrs))}
            </span>
          </td>
          <td class="text-right desktop-only-col">
            <span class="metric-primary mono ${pp3Cls}" style="font-size:0.84rem">
              ${pp3 !== null && pp3 !== undefined ? this.formatSigned(pp3, 1, '%') : '—'}
            </span>
            <span class="metric-sub mono ${d7Cls}" title="Current mid price vs 7-day average">
              7d: ${d7 !== null && d7 !== undefined ? this.formatSigned(d7, 1, '%') : '—'}
            </span>
          </td>
          <td class="text-right desktop-only-col">
            ${
              hasSpread
                ? `
                  <span class="metric-primary ${spreadCls}" style="font-size:0.84rem">${formatPct(it.spread_pct, 1)}</span>
                  <span class="metric-sub mono">
                    <span class="text-buy">${formatPrice(it.best_bid)}</span><span class="text-muted">↔</span><span class="text-sell">${formatPrice(it.best_ask)}</span>
                  </span>
                `
                : `<span class="metric-primary text-muted">—</span>`
            }
          </td>
        </tr>
      `);

      if (isExpanded) {
        rowsHtml.push(this.renderExpandedDrawer(code, it, meta));
      }
    }

    tbody.innerHTML = rowsHtml.join('');
    tbody.querySelectorAll('[data-an-row]').forEach((row) => {
      row.addEventListener('click', () => {
        const code = row.dataset.anRow;
        if (this.expandedItems.has(code)) {
          this.expandedItems.delete(code);
        } else {
          this.expandedItems.add(code);
        }
        this.renderTableRows();
      });
    });
  }

  renderFactorBars(factors) {
    return factors
      .map((f) => {
        const c = Number(f.contrib || 0);
        const pct = Math.min(100, Math.round((Math.abs(c) / 0.65) * 100));
        const dirCls = c > 0.005 ? 'pos' : c < -0.005 ? 'neg' : 'neu';
        const valCls = c > 0.005 ? 'text-buy' : c < -0.005 ? 'text-sell' : 'text-muted';
        return `
          <div class="factor-bar-row">
            <div class="factor-bar-label">
              <span>${escapeHtml(f.label)}</span>
              <span class="mono text-muted">${escapeHtml(f.raw)}</span>
            </div>
            <div class="factor-bar-track">
              <div class="factor-bar-mid"></div>
              <div class="factor-bar-fill ${dirCls}" style="width:${pct / 2}%"></div>
            </div>
            <div class="factor-bar-contrib mono ${valCls}">${this.formatSigned(c, 2)}</div>
          </div>
        `;
      })
      .join('');
  }

  renderExpandedDrawer(code, it, meta) {
    const f6 = it.forecast_6h || {};
    const f24 = it.forecast_24h || {};
    const t6 = this.getTierMeta(f6.tier);
    const t24 = this.getTierMeta(f24.tier);
    const c6 = f6.components || {};
    const c24 = f24.components || {};

    const factors6h = [
      {
        label: 'Buy Pressure (H=1%)',
        raw: it.bp_h1 !== null && it.bp_h1 !== undefined ? `${Number(it.bp_h1).toFixed(1)}%` : '—',
        contrib: c6.bp_h1,
      },
      {
        label: 'Book Slope (H1−H5)',
        raw: this.formatSigned(it.bp_slope, 1, 'pp'),
        contrib: c6.slope,
      },
      {
        label: '72h Pressure Z',
        raw: this.formatSigned(it.bp_h1_z72, 2),
        contrib: c6.z72,
      },
      {
        label: '6h Order Flow (OFI)',
        raw: this.formatSigned(it.ofi_6h, 2),
        contrib: c6.ofi6,
      },
    ];

    const factors24h = [
      {
        label: '72h Pressure Z',
        raw: this.formatSigned(it.bp_h1_z72, 2),
        contrib: c24.z72,
      },
      {
        label: '24h Order Flow (OFI)',
        raw: this.formatSigned(it.ofi_24h, 2),
        contrib: c24.ofi24,
      },
      {
        label: 'vs 7d Avg (Reversion)',
        raw: this.formatSigned(it.dist_ma_7d_pct, 1, '%'),
        contrib: c24.neg_d7,
      },
    ];

    if (f24.model_type !== 'book+7d') {
      factors24h.push(
        {
          label: '3d Supply ΔPP/hr',
          raw: this.formatSigned(it.pp_chg_72h_pct, 1, '%'),
          contrib: c24.neg_pp3,
        },
        {
          label: 'Relative Margin',
          raw: this.formatSigned(it.rel_max_pp_pct, 1, '%'),
          contrib: c24.neg_rel,
        }
      );
    }

    const calGroupLabel = it.cal_group === 'raw' ? 'Raw (7)' : 'Craft (13)';
    const modelLabel = f24.model_type === 'book+7d' ? 'Book+7d (L2)' : 'Book + Macro';

    return `
      <tr class="drawer-row">
        <td colspan="${this.getColSpan()}">
          <div class="drawer-container">
            <div class="drawer-top-strip">
              <div class="drawer-meta-info">
                <div class="drawer-meta-title">
                  <span>${escapeHtml(meta.name)} Analytics</span>
                  <span class="pp-badge">Bid: ${formatPrice(it.best_bid)} ₿</span>
                  <span class="pp-badge">Ask: ${formatPrice(it.best_ask)} ₿</span>
                  <span class="pp-badge">Spread: ${it.spread_pct !== null && it.spread_pct !== undefined ? formatPct(it.spread_pct, 1) : '—'}</span>
                </div>
                <div class="drawer-meta-subtitle">
                  Calibration: <span class="text-primary">${calGroupLabel}</span> •
                  24h Model: <span class="text-primary">${modelLabel}</span> •
                  Buy Pressure (H=1%): <span class="${(it.bp_h1 || 50) >= 50 ? 'text-buy' : 'text-sell'} mono">${it.bp_h1 !== null && it.bp_h1 !== undefined ? `${Number(it.bp_h1).toFixed(1)}%` : '—'}</span>
                </div>
              </div>
            </div>

            <!-- Wall Depth & Order Flow Diagnostics -->
            <div class="analytics-diag-grid">
              <div class="analytics-diag-box">
                <div class="analytics-diag-label">Buy Wall (H=2%)</div>
                <div class="analytics-diag-val text-buy mono">${formatCompact(it.buy_w2_btc || 0)} ₿</div>
                <div class="analytics-diag-sub mono">Clear: ${escapeHtml(this.formatClearHrs(it.clear_buy_hrs))}</div>
              </div>
              <div class="analytics-diag-box">
                <div class="analytics-diag-label">Sell Wall (H=2%)</div>
                <div class="analytics-diag-val text-sell mono">${formatCompact(it.sell_w2_btc || 0)} ₿</div>
                <div class="analytics-diag-sub mono">Clear: ${escapeHtml(this.formatClearHrs(it.clear_sell_hrs))}</div>
              </div>
              <div class="analytics-diag-box">
                <div class="analytics-diag-label">1h Volume &amp; Taker</div>
                <div class="analytics-diag-val text-btc mono">${formatCompact(it.vol_1h_btc || 0)} ₿ (${Number(it.vol_spike_x || 0).toFixed(1)}×)</div>
                <div class="analytics-diag-sub mono">Taker Buy: ${it.taker_buy_pct_1h !== null && it.taker_buy_pct_1h !== undefined ? `${Number(it.taker_buy_pct_1h).toFixed(0)}%` : '—'} • Avg ${formatCompact(it.vol_24h_avg_hr || 0)}/hr</div>
              </div>
              <div class="analytics-diag-box">
                <div class="analytics-diag-label">Order Flow (OFI)</div>
                <div class="analytics-diag-val mono">
                  <span class="${(it.ofi_6h || 0) >= 0 ? 'text-buy' : 'text-sell'}">6h: ${this.formatSigned(it.ofi_6h, 2)}</span>
                </div>
                <div class="analytics-diag-sub mono">
                  24h: <span class="${(it.ofi_24h || 0) >= 0 ? 'text-buy' : 'text-sell'}">${this.formatSigned(it.ofi_24h, 2)}</span>
                </div>
              </div>
            </div>

            <!-- Factor Contribution Breakdown -->
            <div class="analytics-factors-grid">
              <div class="drawer-forecast-card">
                <div class="drawer-forecast-header">
                  <div class="drawer-forecast-title">
                    <span>6h Timing</span>
                    <span class="forecast-badge ${t6.cls}">
                      <span class="forecast-arrows">${t6.arrows}</span>
                      <span>${escapeHtml(f6.label || t6.short)}</span>
                      <span class="mono" style="opacity:0.85">(${this.formatSigned(f6.score, 2)})</span>
                    </span>
                  </div>
                </div>
                <div class="factor-bars-list">
                  ${this.renderFactorBars(factors6h)}
                </div>
              </div>

              <div class="drawer-forecast-card">
                <div class="drawer-forecast-header">
                  <div class="drawer-forecast-title">
                    <span>24h Outlook</span>
                    <span class="forecast-badge ${t24.cls}">
                      <span class="forecast-arrows">${t24.arrows}</span>
                      <span>${escapeHtml(f24.label || t24.short)}</span>
                      <span class="mono" style="opacity:0.85">(${this.formatSigned(f24.score, 2)})</span>
                    </span>
                  </div>
                </div>
                <div class="factor-bars-list">
                  ${this.renderFactorBars(factors24h)}
                </div>
              </div>
            </div>
          </div>
        </td>
      </tr>
    `;
  }

  bindToolbarEvents() {
    this.mountEl.querySelectorAll('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filter = btn.dataset.filter;
        this.render();
      });
    });

    this.mountEl.querySelectorAll('[data-quick-filter]').forEach((card) => {
      card.addEventListener('click', () => {
        const target = card.dataset.quickFilter;
        this.filter = this.filter === target ? 'all' : target;
        this.render();
      });
    });

    this.mountEl.querySelectorAll('[data-jump-item]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const code = chip.dataset.jumpItem;
        this.filter = 'all';
        this.expandedItems.add(code);
        this.render();
        const row = this.mountEl.querySelector(`[data-an-row="${CSS.escape(code)}"]`);
        if (row) {
          row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    });

    this.mountEl.querySelectorAll('th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const field = th.dataset.sort;
        if (this.sortField === field) {
          this.sortDesc = !this.sortDesc;
        } else {
          this.sortField = field;
          this.sortDesc = field !== 'spread_pct';
        }
        this.render();
      });
    });
  }
}
