import { ForecastHistoryChart } from '../components/forecastHistoryChart.js';
import { age, tier } from './favoritesView.js';
import { store } from '../store.js';
import { PERIODS, readPref } from '../utils/signals.js';
import { keepPlace, refreshHistory } from '../utils/dom.js';
import {
  formatPrice,
  formatBtcShort,
  formatSpreadPct,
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
    this.historyData = null;
    this.loadError = null;
    this.filter = 'all'; // 'all' | 'strong' | 'hot'
    this.sortField = 'score_24h'; // 'abs_24h' | 'score_24h' | 'score_6h' | 'vol_spike_x'
    this.sortDesc = true;
    this.expandedItems = new Set();
    this.historyChart = null;
    this.chartState = {
      item: null,
      ...readPref(store.prefs.chartPrefs, 'signals', {
        period: ['7d', PERIODS.map(p => p.key)], horizon: ['24h', ['6h', '24h']],
      }),
    };
  }

  async init(forceRefresh = false) {
    await store.ensureMeta(forceRefresh);
    this.loadError = null;
    this.pendingJump = null;
    this.data = await store.fetchSlice('analytics.json', forceRefresh);
    this.historyData = null;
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
      }, data.timestamp);
  }

  async loadHistory() {
    const data = this.data;
    try {
      const history = await store.fetchSlice('analytics_history.json');
      if (data !== this.data) return;
      this.historyData = history;
      this.mountHistoryChart();
      if (store.state.section === 'analytics' && store.state.analyticsSubtab === 'signals') {
        if (this.pendingJump) this.jump();
        else if (this.scrollAfterLoad) this.historyChart?.mountEl.scrollIntoView({block:'start'});
      }
      this.scrollAfterLoad = false;
    } catch {
      const mount = this.mountEl.querySelector('#analytics-history-chart-mount');
      if (!mount || data !== this.data) return;
      mount.innerHTML = '<button class="action">Retry signal history</button>';
      mount.firstChild.onclick = () => this.loadHistory();
    }
  }

  jump() {
    if (!this.pendingJump || !this.historyChart) return;
    this.historyChart.jump(...this.pendingJump);
    this.pendingJump = null;
  }

  focusItem(code, params = new URLSearchParams()) {
    if (!this.data?.items?.[code]) return;
    this.chartState.item = code;
    if (['24h','3d','7d','30d','all'].includes(params.get('period'))) this.chartState.period=params.get('period');
    this.filter = 'all';
    const h = params.get('horizon'), linked = ['6h','24h'].includes(h);
    if (!linked) this.expandedItems.add(code);
    if (this.historyChart) {
      this.historyChart.forget();
      Object.assign(this.historyChart, { item: code, period: this.chartState.period });
    }
    this.render();
    if (linked) {
      this.pendingJump = [h, Number(params.get('ts'))];
      this.jump();
    } else {
      this.pendingJump = null;
      this.mountEl.querySelector(`[data-an-row="${CSS.escape(code)}"]`)?.scrollIntoView({block:'center'});
    }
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
    const badge = n => {
      const { cls, arrows } = this.getTierMeta(n);
      return `<span class="forecast-badge ${cls}">${arrows}</span>`;
    };
    const lines = this.recentChanges(it).map(({ horizon, f }) => {
      const from = f.prev_tier, to = f.tier;
      const label = !to ? 'Faded' : !from ? 'New' : from * to < 0 ? 'Reversed' :
        Math.abs(to) > Math.abs(from) ? 'Stronger' : 'Weaker';
      return `<div class="signal-transition">
        <span>${horizon}</span>
        <span class="signal-path">${badge(from)} → ${badge(to)}</span>
        <span>${label}</span>
        <b class="mono ${to > 0 ? 'text-buy' : to < 0 ? 'text-sell' : 'text-muted'}">${this.formatSigned(f.score, 2)}</b>
        <time>${age(f)}</time>
      </div>`;
    }).join('');
    return `<tr tabindex="0" aria-expanded="${expanded}" class="item-row ${expanded ? 'expanded' : ''}" data-an-row="${escapeHtml(it.code)}">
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
    for (const it of all) {
      const t24 = Math.abs(Number(it.forecast_24h?.tier || 0));
      const t6 = Math.abs(Number(it.forecast_6h?.tier || 0));
      if (t24 === 2 || t6 === 2) strong += 1;
      if (it.is_hot_anomaly) hot += 1;
    }
    return { all: all.length, strong, hot, changed: all.filter(it=>this.changed(it)).length };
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
      if (this.filter === 'changed') return this.changed(it);
      if (this.filter === 'hot') return Boolean(it.is_hot_anomaly);
      return true;
    });

    if (this.filter === 'changed') {
      const latest = it => this.recentChanges(it)[0].f.tier_age_sec;
      return filtered.sort((a, b) => latest(a) - latest(b) || a.code.localeCompare(b.code));
    }

    const value = it => this.sortField === 'vol_spike_x' ? it.vol_spike_x :
      it[this.sortField === 'score_6h' ? 'forecast_6h' : 'forecast_24h']?.score;
    return filtered.sort((a,b) => {
      const x = value(a), y = value(b);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return Number(Number.isFinite(y)) - Number(Number.isFinite(x));
      const cmp = Math.abs(x) - Math.abs(y);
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
            Forecast &amp; order-flow analytics will appear automatically after the next scheduled 10-minute data build.
          </div>
        </div>
      `;
      return;
    }

    const pulse = this.data.market_pulse || {};
    const counts = this.getFilterCounts();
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
              <button type="button" class="hot-anomaly-chip" data-jump-item="${escapeHtml(code)}" title="Click to inspect ${escapeHtml(meta.name)} (${formatBtcShort(it.vol_1h_btc)} ₿ in last 1h)">
                <img src="assets/${escapeHtml(code)}.webp" alt="" class="hot-chip-icon" />
                <span>${escapeHtml(meta.short || meta.name)}</span>
                <span class="mono text-btc">${Number(it.vol_spike_x).toFixed(1)}×</span>
                <span class="mono text-muted desktop-only">${takerStr}</span>
              </button>
            `;
          })
          .join('')
      : '';

    this.mountEl.innerHTML = `
      <div class="analytics-stack">
      <div class="signal-summary">
        <button type="button" data-quick-filter="strong" aria-pressed="${this.filter === 'strong'}">
          <span class="pulse-card-label">Strong signals</span>
          ${['6h','24h'].map(h => `<span class="mono">${h}
            <b class="text-buy">↑↑ ${pulse['strong_bull_'+h] || 0}</b>
            <b class="text-sell">↓↓ ${pulse['strong_bear_'+h] || 0}</b>
          </span>`).join('')}
        </button>
        <button type="button" class="filter-pill quick-jump-pill" data-action="jump-analytics-history">History ↓</button>
      </div>
      ${hotChipsHtml ? `<div class="hot-anomalies-row" aria-label="Hot volume">${hotChipsHtml}</div>` : ''}
      <div class="analytics-filter-bar signal-filters" role="group" aria-label="Filter signals">
        ${this.renderFilterPill('all', 'All', counts.all)}
        ${this.renderFilterPill('strong', 'Strong', counts.strong)}
        ${this.renderFilterPill('hot', 'Hot Vol', counts.hot)}
        ${this.renderFilterPill('changed', 'Changes 1h', counts.changed)}
      </div>

      <!-- Main Analytics Screener Table (4 lock-aligned columns on all screens) -->
      <div class="table-card">
        <table class="terminal-table analytics-table">
          <thead ${this.filter === 'changed' ? 'hidden' : ''}>
            <tr>
              <th style="width:32%;text-align:left">
                Item
              </th>
              <th tabindex="0" aria-sort="${this.sortField === 'score_6h' ? (this.sortDesc ? 'descending' : 'ascending') : 'none'}" class="sortable ${this.sortField === 'score_6h' ? 'sorted' : ''}" data-sort="score_6h" style="width:18%;text-align:center" title="6h Tactical Timing score (Buy Pressure H=1%, Slope, 72h Z, 6h OFI)">
                |6h| ${this.renderSortArrow('score_6h')}
              </th>
              <th tabindex="0" aria-sort="${this.sortField === 'score_24h' ? (this.sortDesc ? 'descending' : 'ascending') : 'none'}" class="sortable ${this.sortField === 'score_24h' ? 'sorted' : ''}" data-sort="score_24h" style="width:20%;text-align:center" title="24h Primary Price Forecast (Order Book + Production Fundamentals)">
                |24h| ${this.renderSortArrow('score_24h')}
              </th>
              <th tabindex="0" aria-sort="${this.sortField === 'vol_spike_x' ? (this.sortDesc ? 'descending' : 'ascending') : 'none'}" class="sortable ${this.sortField === 'vol_spike_x' ? 'sorted' : ''}" data-sort="vol_spike_x" style="width:30%;text-align:right" title="Sort by 1h Volume Spike vs 24h hourly average; subline shows near-book wall depth (₿) and time to clear">
                <span class="desktop-only">Vol 1h &amp; Wall</span>
                <span class="mobile-only">Vol &amp; Wall</span>
                ${this.renderSortArrow('vol_spike_x')}
              </th>
            </tr>
          </thead>
          <tbody data-role="analytics-tbody"></tbody>
        </table>
      </div>

      <!-- Live Forecast History Chart (Single-Item Dual-Mode from forecast_log) -->
      <div id="analytics-history-chart-mount"></div>
      </div>
    `;

    this.renderTableRows();
    this.bindToolbarEvents();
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
      onStateChange: state => { Object.assign(this.chartState, state); },
    });
    this.historyChart.mountAt(chartMount, this.historyData, topItem);
  }

  renderFilterPill(id, label, count) {
    const active = this.filter === id ? 'active' : '';
    return `
      <button type="button" class="filter-pill ${active}" aria-pressed="${Boolean(active)}" data-filter="${id}" title="${id==='strong'?'Strong 6h or 24h':label}">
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
        ${forecast.tier ? `<small>${age(forecast)}</small>` : ''}
      </div>
    `;
  }

  renderTableRows() {
    const tbody = this.mountEl.querySelector('[data-role="analytics-tbody"]');
    if (!tbody) return;

    const items = this.getFilteredSortedItems();
    if (!items.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="4" class="text-center text-muted" style="padding:28px">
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
      if (this.filter === 'changed') {
        rowsHtml.push(this.renderChangeRow(it, meta, isExpanded));
        if (isExpanded) rowsHtml.push(this.renderExpandedDrawer(code, it, meta));
        continue;
      }
      const f6 = it.forecast_6h || {};
      const f24 = it.forecast_24h || {};

      // Flow line: 1h Vol · spike ratio · Taker Buy %
      const vol1hStr = `${formatBtcShort(it.vol_1h_btc || 0)} ₿`;
      const spikeX = Number(it.vol_spike_x || 0);
      const spikeCls = it.is_hot_anomaly ? 'text-btc' : spikeX >= 1.5 ? 'text-primary' : 'text-muted';
      const takerVal = it.taker_buy_pct_1h;
      const takerHtml =
        takerVal !== null && takerVal !== undefined
          ? `<span class="desktop-only"> <span class="text-dim">·</span> <span class="${takerVal >= 60 ? 'text-buy' : takerVal <= 40 ? 'text-sell' : 'text-muted'}" style="font-size:0.75rem">${Math.round(takerVal)}% Buy</span></span>`
          : '';

      // Match forecast_wall in My Market, including the Ask tie-break at Neutral.
      const bidWall = f24.tier < 0 || (!f24.tier &&
        (it.clear_buy_hrs ?? -1) > (it.clear_sell_hrs ?? -1));
      const wallLabel = bidWall ? 'Bid' : 'Ask';
      const wallSideCls = bidWall ? 'text-buy' : 'text-sell';
      const wallBtc = bidWall ? it.buy_w2_btc : it.sell_w2_btc;
      const wallHrs = bidWall ? it.clear_buy_hrs : it.clear_sell_hrs;
      const wallTip = `1h Vol: ${formatBtcShort(it.vol_1h_btc || 0)} ₿ (${spikeX.toFixed(1)}× avg)${takerVal !== null && takerVal !== undefined ? ` • Taker Buy: ${Math.round(takerVal)}%` : ''} • Walls (H=2%): Bid ${formatBtcShort(it.buy_w2_btc)} ₿ (${this.formatClearHrs(it.clear_buy_hrs)}) / Ask ${formatBtcShort(it.sell_w2_btc)} ₿ (${this.formatClearHrs(it.clear_sell_hrs)})`;

      const hotTag = it.is_hot_anomaly
        ? `<span class="hot-vol-pill" title="1h volume spike: ${spikeX.toFixed(1)}× normal hourly volume">🔥 ${spikeX.toFixed(1)}×</span>`
        : '';

      const bp6h = it.bp_h1_6h !== null && it.bp_h1_6h !== undefined ? it.bp_h1_6h : it.bp_h1;
      const z726h =
        it.bp_h1_z72_6h !== null && it.bp_h1_z72_6h !== undefined ? it.bp_h1_z72_6h : it.bp_h1_z72;
      const tip6h = `6h Timing (${this.formatSigned(f6.score, 2)}) • BP H=1%: ${bp6h !== null && bp6h !== undefined ? `${Number(bp6h).toFixed(1)}%` : '—'} • Slope: ${this.formatSigned(it.bp_slope, 1, 'pp')} • 72h Z: ${this.formatSigned(z726h, 2)} • 6h OFI: ${this.formatSigned(it.ofi_6h, 2)}`;
      const tip24hParts = [
        `24h Forecast (${this.formatSigned(f24.score, 2)})`,
        `72h Z: ${this.formatSigned(it.bp_h1_z72, 2)}`,
        `24h OFI: ${this.formatSigned(it.ofi_24h, 2)}`,
        `vs 7d Avg: ${this.formatSigned(it.dist_ma_7d_pct, 1, '%')}`,
      ];
      if (f24.model_type !== 'book+7d') {
        tip24hParts.push(
          `3d Supply: ${this.formatSigned(it.pp_chg_72h_pct, 1, '%')}`,
          `Rel Margin: ${this.formatSigned(it.rel_max_pp_pct, 1, '%')}`
        );
      }

      rowsHtml.push(`
        <tr tabindex="0" aria-expanded="${isExpanded}" class="item-row ${isExpanded ? 'expanded' : ''}" data-an-row="${escapeHtml(code)}">
          <td>
            <div class="product-cell">
              <span class="expand-caret">▶</span>
              <img src="assets/${escapeHtml(code)}.webp" alt="" class="item-icon" loading="lazy" />
              <div class="item-title-group">
                <div class="item-name-line">
                  ${renderItemName(meta)}
                </div>
                ${hotTag ? `<div class="item-sub-line">${hotTag}</div>` : ''}
              </div>
            </div>
          </td>
          <td class="text-center" title="${escapeHtml(tip6h)}">
            ${this.renderSignalCell(f6, true)}
          </td>
          <td class="text-center" title="${escapeHtml(tip24hParts.join(' • '))}">
            ${this.renderSignalCell(f24, true)}
          </td>
          <td class="text-right" title="${escapeHtml(wallTip)}">
            <span class="metric-primary mono" style="font-size:0.82rem">
              ${escapeHtml(vol1hStr)} <span class="text-dim">·</span> <span class="${spikeCls}" style="font-size:0.75rem">${spikeX.toFixed(1)}×</span>${takerHtml}
            </span>
            <span class="metric-sub mono">
              ${wallHrs == null ? 'Wall —' : `<span class="${wallSideCls}">${wallLabel}</span> ${escapeHtml(formatBtcShort(wallBtc))} ₿ · ${escapeHtml(this.formatClearHrs(wallHrs))}`}
            </span>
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
          this.chartState.item = code;
          if (this.historyChart) this.historyChart.selectItem(code);
        }
        const focused=document.activeElement===row;
        this.renderTableRows();
        if (focused) tbody.querySelector(`[data-an-row="${CSS.escape(code)}"]`)?.focus({preventScroll:true});
      });
    });

    tbody.querySelectorAll('[data-stop-prop]').forEach((el) => {
      el.addEventListener('click', (e) => e.stopPropagation());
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

  renderExpandedDrawer(code, it, meta) {
    const f6 = it.forecast_6h || {};
    const f24 = it.forecast_24h || {};
    const t6 = this.getTierMeta(f6.tier);
    const t24 = this.getTierMeta(f24.tier);
    const c6 = f6.components || {};
    const c24 = f24.components || {};

    const fmtEffect = (c) => {
      const n = Number(c || 0);
      if (n > 0.005) return `Net score effect: ${this.formatSigned(n, 2)} (bullish vs 30d group norm).`;
      if (n < -0.005) return `Net score effect: ${this.formatSigned(n, 2)} (bearish vs 30d group norm).`;
      return 'Net score effect: 0.00 (neutral vs 30d group norm).';
    };

    const bp6h = it.bp_h1_6h !== null && it.bp_h1_6h !== undefined ? it.bp_h1_6h : it.bp_h1;
    const z726h =
      it.bp_h1_z72_6h !== null && it.bp_h1_z72_6h !== undefined ? it.bp_h1_z72_6h : it.bp_h1_z72;

    const factors6h = [
      {
        label: 'Buy Pressure (45m)',
        raw: bp6h !== null && bp6h !== undefined ? `${Number(bp6h).toFixed(1)}%` : '—',
        contrib: c6.bp_h1,
        tip: `45m-smoothed near-spread Buy Pressure (H=1%), standardized vs 30d group baseline. Higher buy share leans bullish. ${fmtEffect(c6.bp_h1)}`,
      },
      {
        label: 'Book Slope (45m)',
        raw: this.formatSigned(it.bp_slope, 1, 'pp'),
        contrib: c6.slope,
        tip: `45m-smoothed gap between immediate (H=1%) and deeper (H=5%) Buy Pressure, standardized vs 30d group baseline. Steeper spread demand leans bullish. ${fmtEffect(c6.slope)}`,
      },
      {
        label: '72h Pressure Z (45m)',
        raw: this.formatSigned(z726h, 2),
        contrib: c6.z72,
        tip: `45m-smoothed Buy Pressure (H=1%) vs its own 72h baseline. Higher Z = stronger buying demand than usual. ${fmtEffect(c6.z72)}`,
      },
      {
        label: '6h Order Flow (45m)',
        raw: this.formatSigned(it.ofi_6h, 2),
        contrib: c6.ofi6,
        tip: `Net 6h shift in near-book Buy vs Sell depth (45m-smoothed), standardized vs 30d group baseline. Positive = bids built faster than asks. ${fmtEffect(c6.ofi6)}`,
      },
    ];

    const factors24h = [
      {
        label: '72h Pressure Z (1.5h)',
        raw: this.formatSigned(it.bp_h1_z72, 2),
        contrib: c24.z72,
        tip: `1.5h-smoothed Buy Pressure (H=1%) vs its own 72h baseline. Higher Z = stronger buying demand than usual. ${fmtEffect(c24.z72)}`,
      },
      {
        label: '24h Order Flow (1.5h)',
        raw: this.formatSigned(it.ofi_24h, 2),
        contrib: c24.ofi24,
        tip: `Net 24h change in near-book Buy vs Sell depth (1.5h-smoothed), standardized vs 30d group baseline. Positive = bids built faster than asks. ${fmtEffect(c24.ofi24)}`,
      },
      {
        label: 'vs 7d Avg (Reversion)',
        raw: this.formatSigned(it.dist_ma_7d_pct, 1, '%'),
        contrib: c24.neg_d7,
        tip: `Mean-reversion factor vs 7-day average price, standardized vs 30d group mean. Far above avg leans bearish; far below leans bullish. ${fmtEffect(c24.neg_d7)}`,
      },
    ];

    if (f24.model_type !== 'book+7d') {
      factors24h.push(
        {
          label: '3d Supply ΔPP/hr',
          raw: this.formatSigned(it.pp_chg_72h_pct, 1, '%'),
          contrib: c24.neg_pp3,
          tip: `3-day global company production change, standardized vs 30d group trend. Falling output tightens supply (bullish); rising output adds supply (bearish). ${fmtEffect(c24.neg_pp3)}`,
        },
        {
          label: 'Relative Margin',
          raw: this.formatSigned(it.rel_max_pp_pct, 1, '%'),
          contrib: c24.neg_rel,
          tip: `Profitability vs market median, standardized vs 30d group mean. Higher margin attracts producers (bearish); lower margin trims supply (bullish). ${fmtEffect(c24.neg_rel)}`,
        }
      );
    }

    const noProdNote =
      f24.model_type === 'book+7d'
        ? ' • <span class="text-muted" title="No company production data — 24h forecast uses order book + 7d average only">Book + 7d Avg (no production data)</span>'
        : '';

    const encCode = encodeURIComponent(code);
    const crossLinksHtml = `
      <div class="drawer-cross-links drawer-top-actions">
        ${store.watchButton(code)}
        ${meta.pp > 0 ? `<a href="#profitability?item=${encCode}" class="drawer-quick-link" data-stop-prop="1">Profitability ↗</a>` : ''}
        <a href="#market/orderbook?item=${encCode}" class="drawer-quick-link" data-stop-prop="1">Order Book ↗</a>
        <a href="#market/trades?item=${encCode}" class="drawer-quick-link" data-stop-prop="1">Trades ↗</a>
        ${meta.pp > 0 ? `<a href="#companies/items?item=${encCode}" class="drawer-quick-link" data-stop-prop="1">Companies ↗</a>` : ''}
      </div>
    `;

    return `
      <tr class="drawer-row">
        <td colspan="4">
          <div class="drawer-container">
            <div class="drawer-top-strip">
              <div class="drawer-meta-info">
                <div class="drawer-meta-title">
                  <span>${escapeHtml(meta.name)} Analytics</span>
                  <span class="pp-badge">Bid: ${formatPrice(it.best_bid)} ₿</span>
                  <span class="pp-badge">Ask: ${formatPrice(it.best_ask)} ₿</span>
                  <span class="pp-badge">Spread: ${formatSpreadPct(it.best_bid, it.best_ask, it.spread_pct)}</span>
                </div>
                <div class="drawer-meta-subtitle">
                  Live Buy Pressure (H=1%): <span class="${(it.bp_h1 || 50) >= 50 ? 'text-buy' : 'text-sell'} mono nowrap">${it.bp_h1 !== null && it.bp_h1 !== undefined ? `${Number(it.bp_h1).toFixed(1)}%` : '—'}</span>${noProdNote}
                </div>
              </div>
              ${crossLinksHtml}
              <div class="signal-times">${[f6,f24].map((f,i)=>`<div>${i?'24h':'6h'} · Previous ${f.prev_tier==null?'—':tier(f.prev_tier)}
                · Level ${age(f)} · Direction ${age(f,'dir')} · <span class="nowrap">Started ${f.tier_started_ts?new Date(f.tier_started_ts*1000).toLocaleString():'—'}</span></div>`).join('')}</div>
            </div>

            <!-- Wall Depth & Order Flow Diagnostics -->
            <div class="analytics-diag-grid">
              <div class="analytics-diag-box">
                <div class="analytics-diag-label">Buy Wall (H=2%)</div>
                <div class="analytics-diag-val text-buy mono">${formatBtcShort(it.buy_w2_btc || 0)} ₿</div>
                <div class="analytics-diag-sub mono">Clear: ${escapeHtml(this.formatClearHrs(it.clear_buy_hrs))}</div>
              </div>
              <div class="analytics-diag-box">
                <div class="analytics-diag-label">Sell Wall (H=2%)</div>
                <div class="analytics-diag-val text-sell mono">${formatBtcShort(it.sell_w2_btc || 0)} ₿</div>
                <div class="analytics-diag-sub mono">Clear: ${escapeHtml(this.formatClearHrs(it.clear_sell_hrs))}</div>
              </div>
              <div class="analytics-diag-box">
                <div class="analytics-diag-label">1h Volume &amp; Taker</div>
                <div class="analytics-diag-val text-btc mono">${formatBtcShort(it.vol_1h_btc || 0)} ₿ (${Number(it.vol_spike_x || 0).toFixed(1)}×)</div>
                <div class="analytics-diag-sub mono">Taker Buy: ${it.taker_buy_pct_1h !== null && it.taker_buy_pct_1h !== undefined ? `${Number(it.taker_buy_pct_1h).toFixed(0)}%` : '—'} • <span class="nowrap">Avg ${formatBtcShort(it.vol_24h_avg_hr || 0)}/hr</span></div>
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
                    <span>24h Forecast</span>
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

  refreshTable() {
    const root = this.mountEl;
    root.querySelector('.analytics-table thead').hidden = this.filter === 'changed';
    root.querySelectorAll('[data-quick-filter]').forEach(btn=>{
      btn.setAttribute('aria-pressed',String(btn.dataset.quickFilter===this.filter));
    });
    root.querySelectorAll('[data-filter]').forEach(btn => {
      const on = btn.dataset.filter === this.filter;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    root.querySelectorAll('th[data-sort]').forEach(th => {
      const on = th.dataset.sort === this.sortField;
      th.classList.toggle('sorted', on);
      th.setAttribute('aria-sort', on ? (this.sortDesc ? 'descending' : 'ascending') : 'none');
      th.querySelector('.sort-arrow')?.remove();
      if (on) th.insertAdjacentHTML('beforeend', this.renderSortArrow(this.sortField));
    });
    this.renderTableRows();
  }

  bindToolbarEvents() {
    this.mountEl.querySelectorAll('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filter = btn.dataset.filter;
        this.refreshTable();
      });
    });

    this.mountEl.querySelectorAll('[data-quick-filter]').forEach((card) => {
      card.addEventListener('click', () => {
        const target = card.dataset.quickFilter;
        this.filter = this.filter === target ? 'all' : target;
        this.refreshTable();
      });
    });

    this.mountEl.querySelectorAll('[data-jump-item]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const code = chip.dataset.jumpItem;
        this.filter = 'all';
        this.chartState.item = code;
        this.expandedItems.add(code);
        this.refreshTable();
        this.historyChart?.selectItem(code);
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
          this.sortDesc = true;
        }
        this.refreshTable();
      });
    });

    const jumpBtn = this.mountEl.querySelector('[data-action="jump-analytics-history"]');
    if (jumpBtn) {
      jumpBtn.addEventListener('click', () => {
        const target = this.mountEl.querySelector('#analytics-history-chart-mount');
        if (this.historyChart || target?.querySelector('button')) target.scrollIntoView({block:'start'});
        else this.scrollAfterLoad = true;
      });
    }
  }
}
