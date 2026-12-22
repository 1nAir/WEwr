import { store } from '../store.js';
import { buildLinearTimeTicks, escapeHtml, formatPrice, renderItemName } from '../utils/format.js';

const CANONICAL_LINE_ORDER = [
  'fish', 'cookedFish',
  'livestock', 'steak',
  'grain', 'bread',
  'coca', 'cocain',
  'petroleum', 'oil',
  'lead', 'lightAmmo', 'ammo', 'heavyAmmo',
  'iron', 'steel',
  'limestone', 'concrete',
  'wood', 'paper',
  'case1', 'case2', 'scraps',
];

const liveForecastCharts = new Set();

function resizeForecastCharts() {
  for (const w of liveForecastCharts) {
    if (!w.mountEl || !w.mountEl.isConnected) {
      liveForecastCharts.delete(w);
      continue;
    }
    if (w.chartInstance) w.chartInstance.resize();
  }
}

if (typeof document !== 'undefined') {
  const sched = () => {
    requestAnimationFrame(resizeForecastCharts);
    setTimeout(resizeForecastCharts, 300);
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sched();
  });
  window.addEventListener('pageshow', sched);
  window.addEventListener('orientationchange', sched);
}

/**
 * Single-Item Live Forecast History Chart for Market -> Analytics.
 * Strictly plots recorded live entries from `analytics_history.json` (forecast_log.json.gz):
 * - Mode 1 (`price`): Mid Price (₿) + live Forecast Score + shaded Strong ↑↑/↓↓ zones
 *   + forward outcome verification in tooltip (+6h / +24h).
 * - Mode 2 (`compare`): Forecast emitted H hours ago vs Actual realized H-hour price move (%),
 *   with both Y-axes symmetrically locked to y = 0 for honest visual accuracy inspection.
 */
export class ForecastHistoryChart {
  constructor({
    mountEl,
    initialItem = null,
    initialPeriod = '7d',
    initialHorizon = '24h',
    initialMode = 'price',
    onStateChange = null,
  }) {
    this.mountEl = mountEl;
    this.selectedItem = initialItem;
    this.activePeriod = initialPeriod;
    this.activeHorizon = initialHorizon; // '24h' | '6h'
    this.activeMode = initialMode; // 'price' | 'compare'
    this.onStateChange = onStateChange;

    this.periods = [
      { key: '24h', label: '24H', hours: 24 },
      { key: '3d', label: '3D', hours: 72 },
      { key: '7d', label: '7D', hours: 168 },
      { key: '30d', label: '30D', hours: 720 },
      { key: 'all', label: 'All Time', hours: 0 },
    ];

    this.historyData = null;
    this.chartInstance = null;
    this.currentViewMeta = []; // per-point rich tooltip payload
    this.currentSlicedLabels = [];
    liveForecastCharts.add(this);
  }

  destroy() {
    if (this.chartInstance) {
      this.chartInstance.destroy();
      this.chartInstance = null;
    }
    liveForecastCharts.delete(this);
  }

  emitState() {
    if (typeof this.onStateChange === 'function') {
      this.onStateChange({
        item: this.selectedItem,
        period: this.activePeriod,
        horizon: this.activeHorizon,
        mode: this.activeMode,
      });
    }
  }

  setData(historyData, fallbackItem = null) {
    if (this.chartInstance) {
      this.chartInstance.destroy();
      this.chartInstance = null;
    }
    this.historyData = historyData;

    const codes = this.getAvailableItemCodes();
    if (!this.selectedItem || !codes.includes(this.selectedItem)) {
      this.selectedItem =
        fallbackItem && codes.includes(fallbackItem) ? fallbackItem : codes[0] || null;
    }
    this.renderShell();
    this.updateChart();
  }

  selectItem(code) {
    const codes = this.getAvailableItemCodes();
    if (!code || !codes.includes(code) || code === this.selectedItem) return;
    this.hideExternalTooltip();
    this.resetScrubBadge();
    this.selectedItem = code;
    this.emitState();
    this.syncTitleAndChips();
    this.updateChart();
  }

  getAvailableItemCodes() {
    const itemsMap = (this.historyData && this.historyData.items) || {};
    const prodLines = store.meta && store.meta.production_lines;
    const orderedRef = prodLines ? Object.values(prodLines).flat() : CANONICAL_LINE_ORDER;
    const orderIdx = new Map(orderedRef.map((c, idx) => [c, idx]));

    return Object.keys(itemsMap).sort((a, b) => {
      const idxA = orderIdx.has(a) ? orderIdx.get(a) : 999;
      const idxB = orderIdx.has(b) ? orderIdx.get(b) : 999;
      return idxA - idxB;
    });
  }

  getTierBadge(tier) {
    switch (Number(tier)) {
      case 2:
        return { arrows: '↑↑', text: 'Strong Bull', cls: 'text-buy' };
      case 1:
        return { arrows: '↑', text: 'Bullish', cls: 'text-buy' };
      case -1:
        return { arrows: '↓', text: 'Bearish', cls: 'text-sell' };
      case -2:
        return { arrows: '↓↓', text: 'Strong Bear', cls: 'text-sell' };
      default:
        return { arrows: '•', text: 'Neutral', cls: 'text-muted' };
    }
  }

  formatSigned(val, decimals = 2, suffix = '') {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
    const raw = Number(val);
    const eps = 0.5 * Math.pow(10, -decimals);
    const n = Math.abs(raw) < eps ? 0 : raw;
    return `${n > 0 ? '+' : ''}${n.toFixed(decimals)}${suffix}`;
  }

  formatAxisSigned(val, decimals = 1, suffix = '') {
    const n = Number(val);
    if (!Number.isFinite(n)) return '';
    if (Math.abs(n) < 0.5 * Math.pow(10, -decimals)) {
      return suffix === '%' ? '0%' : (0).toFixed(decimals);
    }
    return `${n > 0 ? '+' : ''}${n.toFixed(decimals)}${suffix}`;
  }

  snapSymScoreBound(rawMax) {
    const m = Math.max(2.0, Number(rawMax) || 2.0);
    if (m <= 2.0) return 2.0;
    if (m <= 3.0) return 3.0;
    return Math.ceil(m);
  }

  snapSymMoveBound(rawMax) {
    const m = Math.max(1.0, Number(rawMax) || 1.0);
    const steps = [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50];
    for (const s of steps) {
      if (m <= s) return s;
    }
    return Math.ceil(m / 10) * 10;
  }

  formatMidDisplay(val) {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
    const n = Number(val);
    // Preserve 4th decimal (e.g. 0.1025 ₿) for sub-0.5 ₿ items whose mid falls on a half-tick
    if (n > 0 && n < 0.5 && Math.abs(n * 1000 - Math.round(n * 1000)) > 0.05) {
      return n.toFixed(4);
    }
    return formatPrice(n);
  }

  formatLogSpan(labels) {
    if (!labels || labels.length < 2) return 'Live Log';
    const hrs = (labels[labels.length - 1] - labels[0]) / 3600;
    if (hrs < 48) return `Live Log • ${hrs.toFixed(1)}h`;
    return `Live Log • ${(hrs / 24).toFixed(1)}d`;
  }

  /**
   * Binary search for nearest timestamp in sorted `labels` within `maxTolSec`.
   */
  findNearestByTime(labels, targetTs, maxTolSec = 2400) {
    const n = labels.length;
    if (!n) return -1;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (labels[mid] < targetTs) lo = mid + 1;
      else hi = mid;
    }
    let bestIdx = -1;
    let bestErr = Infinity;
    for (const cand of [lo - 1, lo]) {
      if (cand >= 0 && cand < n) {
        const err = Math.abs(labels[cand] - targetTs);
        if (err <= maxTolSec && err < bestErr) {
          bestErr = err;
          bestIdx = cand;
        }
      }
    }
    return bestIdx;
  }

  getLatestScoreAndTier(code) {
    const it = this.historyData?.items?.[code];
    if (!it) return { score: null, tier: 0 };
    const sArr = this.activeHorizon === '6h' ? it.s6 : it.s24;
    const tArr = this.activeHorizon === '6h' ? it.t6 : it.t24;
    if (!Array.isArray(sArr)) return { score: null, tier: 0 };
    for (let i = sArr.length - 1; i >= 0; i--) {
      if (sArr[i] !== null && sArr[i] !== undefined) {
        return { score: Number(sArr[i]), tier: Number(tArr?.[i] ?? 0) };
      }
    }
    return { score: null, tier: 0 };
  }

  getThresholdsForItem(code) {
    const calGroup = this.historyData?.cal_groups?.[code] || 'craft';
    const hKey = this.activeHorizon === '6h' ? 'h6' : 'h24';
    const th = this.historyData?.thresholds?.[calGroup]?.[hKey];
    if (Array.isArray(th) && th.length === 4) {
      return { q07: Number(th[0]), q18: Number(th[1]), q82: Number(th[2]), q93: Number(th[3]) };
    }
    return null;
  }

  renderShell() {
    if (!this.mountEl) return;

    const labels = this.historyData?.labels || [];
    const codes = this.getAvailableItemCodes();

    if (!this.historyData || !labels.length || !codes.length) {
      this.mountEl.innerHTML = `
        <div class="chart-panel" style="padding:20px;text-align:center">
          <div style="font-size:0.88rem;font-weight:600;color:var(--text-primary);margin-bottom:4px">
            Live Forecast History
          </div>
          <div class="text-muted" style="font-size:0.78rem">
            Live history chart will appear automatically once the next 10-minute data update publishes <code>analytics_history.json</code>.
          </div>
        </div>
      `;
      return;
    }

    const periodBtns = this.periods
      .map(
        (p) => `
        <button type="button" class="filter-pill ${p.key === this.activePeriod ? 'active' : ''}" data-fhc-period="${p.key}">
          ${escapeHtml(p.label)}
        </button>`
      )
      .join('');

    const horizonBtns = [
      { key: '24h', label: '24h Sig' },
      { key: '6h', label: '6h Sig' },
    ]
      .map(
        (h) => `
        <button type="button" class="filter-pill ${h.key === this.activeHorizon ? 'active' : ''}" data-fhc-horizon="${h.key}">
          ${escapeHtml(h.label)}
        </button>`
      )
      .join('');

    const modeBtns = [
      { key: 'price', label: 'Price & Signals' },
      { key: 'compare', label: 'Forecast vs Actual %' },
    ]
      .map(
        (m) => `
        <button type="button" class="filter-pill ${m.key === this.activeMode ? 'active' : ''}" data-fhc-mode="${m.key}">
          ${escapeHtml(m.label)}
        </button>`
      )
      .join('');

    const chipsHtml = codes
      .map((code) => {
        const meta = store.getItemMeta(code);
        const isSelected = code === this.selectedItem;
        const { score, tier } = this.getLatestScoreAndTier(code);
        const valCls = tier >= 1 ? 'text-buy' : tier <= -1 ? 'text-sell' : 'text-muted';
        return `
          <button
            type="button"
            class="chart-item-chip ${isSelected ? 'is-selected' : 'is-radio-dim'}"
            data-fhc-item="${escapeHtml(code)}"
            style="--chip-color: ${escapeHtml(meta.color)}"
            title="Inspect live forecast history for ${escapeHtml(meta.name)}"
          >
            <span class="chart-chip-bar" style="background:${escapeHtml(meta.color)}"></span>
            <img src="assets/${escapeHtml(code)}.webp" alt="" class="chart-chip-icon" loading="lazy" />
            <span class="chart-chip-name">${renderItemName(meta)}</span>
            <span class="chart-chip-val mono ${valCls}" data-fhc-chip-val="${escapeHtml(code)}">
              ${score !== null ? this.formatSigned(score, 2) : '—'}
            </span>
          </button>
        `;
      })
      .join('');

    this.mountEl.innerHTML = `
      <div class="chart-panel">
        <div class="chart-header">
          <div class="chart-title-group">
            <div class="chart-title fhc-title" data-role="fhc-title"></div>
            <span class="chart-scrub-badge mono" data-role="scrub-time">${escapeHtml(this.formatLogSpan(labels))}</span>
          </div>
          <div class="chart-controls">
            <div class="filter-pills" data-role="periods">${periodBtns}</div>
            <div class="filter-pills" data-role="horizons">${horizonBtns}</div>
            <div class="filter-pills" data-role="modes">${modeBtns}</div>
          </div>
        </div>

        <div class="fhc-legend-bar" data-role="legend-bar"></div>
        <div class="fhc-mobile-readout" data-role="mobile-readout" hidden></div>

        <div class="chart-canvas-container" data-role="canvas-wrap">
          <canvas data-role="canvas"></canvas>
          <div class="fhc-empty-overlay" data-role="empty-overlay" hidden></div>
          <div class="chart-html-tooltip" data-role="html-tooltip" hidden></div>
        </div>

        <div class="chart-chips-grid" data-role="chips-grid">
          ${chipsHtml}
        </div>
      </div>
    `;

    this.syncTitleAndChips();
    this.bindEvents();
  }

  syncTitleAndChips() {
    const titleEl = this.mountEl.querySelector('[data-role="fhc-title"]');
    if (titleEl && this.selectedItem) {
      const meta = store.getItemMeta(this.selectedItem);
      titleEl.innerHTML = `
        <img src="assets/${escapeHtml(this.selectedItem)}.webp" alt="" class="fhc-title-icon" />
        <span>Forecast History — ${escapeHtml(meta.name)}</span>
      `;
    }

    this.mountEl.querySelectorAll('[data-fhc-item]').forEach((el) => {
      const code = el.dataset.fhcItem;
      const isSelected = code === this.selectedItem;
      el.classList.toggle('is-selected', isSelected);
      el.classList.toggle('is-radio-dim', !isSelected);

      const valEl = el.querySelector(`[data-fhc-chip-val="${CSS.escape(code)}"]`);
      if (valEl) {
        const { score, tier } = this.getLatestScoreAndTier(code);
        valEl.textContent = score !== null ? this.formatSigned(score, 2) : '—';
        valEl.classList.remove('text-buy', 'text-sell', 'text-muted');
        valEl.classList.add(tier >= 1 ? 'text-buy' : tier <= -1 ? 'text-sell' : 'text-muted');
      }
    });
  }

  updateLegend() {
    const legendEl = this.mountEl.querySelector('[data-role="legend-bar"]');
    if (!legendEl) return;
    const hLabel = this.activeHorizon;

    if (this.activeMode === 'price') {
      legendEl.innerHTML = `
        <span class="fhc-legend-item"><span class="fhc-swatch line-price"></span>Mid Price (₿)</span>
        <span class="fhc-legend-item"><span class="fhc-swatch line-score"></span>${hLabel} Score</span>
        <span class="fhc-legend-item"><span class="fhc-swatch zone-strong-bull"></span>↑↑ Strong</span>
        <span class="fhc-legend-item"><span class="fhc-swatch zone-bull"></span>↑ Bull</span>
        <span class="fhc-legend-item"><span class="fhc-swatch zone-bear"></span>↓ Bear</span>
        <span class="fhc-legend-item"><span class="fhc-swatch zone-strong-bear"></span>↓↓ Strong</span>
      `;
    } else {
      legendEl.innerHTML = `
        <span class="fhc-legend-item"><span class="fhc-swatch line-move"></span>Actual ${hLabel} Move (%)</span>
        <span class="fhc-legend-item"><span class="fhc-swatch line-forecast"></span>Forecast (${hLabel} ago)</span>
        <span class="fhc-legend-item"><span class="fhc-swatch zone-strong-bull"></span>↑↑</span>
        <span class="fhc-legend-item"><span class="fhc-swatch zone-bull"></span>↑</span>
        <span class="fhc-legend-item"><span class="fhc-swatch zone-bear"></span>↓</span>
        <span class="fhc-legend-item"><span class="fhc-swatch zone-strong-bear"></span>↓↓</span>
        <span class="fhc-legend-note text-muted">Top strip = past forecast tier • aligned at 0</span>
      `;
    }
  }

  bindEvents() {
    this.mountEl.querySelectorAll('[data-fhc-period]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activePeriod = btn.dataset.fhcPeriod;
        this.mountEl
          .querySelectorAll('[data-fhc-period]')
          .forEach((b) => b.classList.toggle('active', b === btn));
        this.emitState();
        this.updateChart();
      });
    });

    this.mountEl.querySelectorAll('[data-fhc-horizon]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeHorizon = btn.dataset.fhcHorizon;
        this.mountEl
          .querySelectorAll('[data-fhc-horizon]')
          .forEach((b) => b.classList.toggle('active', b === btn));
        this.emitState();
        this.syncTitleAndChips();
        this.updateChart();
      });
    });

    this.mountEl.querySelectorAll('[data-fhc-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeMode = btn.dataset.fhcMode;
        this.mountEl
          .querySelectorAll('[data-fhc-mode]')
          .forEach((b) => b.classList.toggle('active', b === btn));
        this.emitState();
        this.updateChart();
      });
    });

    this.mountEl.querySelectorAll('[data-fhc-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectItem(btn.dataset.fhcItem);
      });
    });

    const canvasWrap = this.mountEl.querySelector('[data-role="canvas-wrap"]');
    if (canvasWrap) {
      canvasWrap.addEventListener('mouseleave', () => {
        this.hideExternalTooltip();
        this.resetScrubBadge();
      });
    }

    const mobileReadout = this.mountEl.querySelector('[data-role="mobile-readout"]');
    if (mobileReadout) {
      mobileReadout.addEventListener('click', (e) => {
        if (!e.target.closest('[data-action="close-readout"]')) return;
        if (this.chartInstance) {
          this.chartInstance.setActiveElements([]);
          if (this.chartInstance.tooltip) {
            this.chartInstance.tooltip.setActiveElements([], { x: 0, y: 0 });
          }
          this.chartInstance.update('none');
        }
        this.hideExternalTooltip();
        this.resetScrubBadge();
      });
    }
  }

  resetScrubBadge() {
    const scrubEl = this.mountEl.querySelector('[data-role="scrub-time"]');
    if (scrubEl) {
      scrubEl.textContent = this.formatLogSpan(this.historyData?.labels || []);
      scrubEl.classList.remove('is-scrubbing');
    }
  }

  hideExternalTooltip() {
    const tt = this.mountEl.querySelector('[data-role="html-tooltip"]');
    if (tt) tt.hidden = true;
    const mob = this.mountEl.querySelector('[data-role="mobile-readout"]');
    const leg = this.mountEl.querySelector('[data-role="legend-bar"]');
    if (mob) mob.hidden = true;
    if (leg) leg.hidden = false;
  }

  renderExternalTooltip(context) {
    const { chart, tooltip } = context;
    const tooltipEl = this.mountEl.querySelector('[data-role="html-tooltip"]');
    const mobileEl = this.mountEl.querySelector('[data-role="mobile-readout"]');
    const legendEl = this.mountEl.querySelector('[data-role="legend-bar"]');
    const scrubEl = this.mountEl.querySelector('[data-role="scrub-time"]');
    if (!tooltipEl) return;

    if (tooltip.opacity === 0 || !tooltip.dataPoints || !tooltip.dataPoints.length) {
      this.hideExternalTooltip();
      this.resetScrubBadge();
      return;
    }

    const idx = tooltip.dataPoints[0].dataIndex;
    const info = this.currentViewMeta[idx];
    if (!info) {
      this.hideExternalTooltip();
      return;
    }

    if (scrubEl) {
      scrubEl.textContent = `📍 ${this.currentSlicedLabels[idx] || ''}`;
      scrubEl.classList.add('is-scrubbing');
    }

    const hLabel = this.activeHorizon;
    const meta = store.getItemMeta(this.selectedItem);
    const isMobile = window.innerWidth <= 768;
    let rowsHtml = '';
    let mobileHtml = '';

    if (this.activeMode === 'price') {
      const tb = this.getTierBadge(info.tier);
      const scoreStr = info.score !== null ? ` (${this.formatSigned(info.score, 2)})` : '';
      let outcomeHtml = `<span class="text-muted">Pending…</span>`;

      if (info.fwdMovePct !== null) {
        const mv = info.fwdMovePct;
        const mvCls = mv > 0.001 ? 'text-buy' : mv < -0.001 ? 'text-sell' : 'text-muted';
        let verdict = '';
        if (info.tier > 0) {
          verdict = mv > 0.001 ? ' <span class="text-buy">✓</span>' : mv < -0.001 ? ' <span class="text-sell">✗</span>' : '';
        } else if (info.tier < 0) {
          verdict = mv < -0.001 ? ' <span class="text-buy">✓</span>' : mv > 0.001 ? ' <span class="text-sell">✗</span>' : '';
        }
        outcomeHtml = `<span class="${mvCls}">${this.formatSigned(mv, 2, '%')}</span> <span class="text-muted">(${this.formatMidDisplay(info.fwdMid)} ₿)</span>${verdict}`;
      } else if (info.soFarPct !== null && info.soFarHrs >= 0.2) {
        const mv = info.soFarPct;
        const mvCls = mv > 0.001 ? 'text-buy' : mv < -0.001 ? 'text-sell' : 'text-muted';
        outcomeHtml = `<span class="${mvCls}">${this.formatSigned(mv, 2, '%')}</span> <span class="text-muted">(+${info.soFarHrs.toFixed(1)}h so far)</span>`;
      }

      rowsHtml = `
        <div class="chart-tt-item">
          <span class="chart-tt-name">Mid Price</span>
          <span class="chart-tt-val mono">${info.mid !== null ? `${this.formatMidDisplay(info.mid)} ₿` : '—'}</span>
        </div>
        <div class="chart-tt-item">
          <span class="chart-tt-name">${hLabel} Forecast</span>
          <span class="chart-tt-val mono ${tb.cls}">${tb.arrows} ${tb.text}${scoreStr}</span>
        </div>
        <div class="chart-tt-item chart-tt-outcome">
          <span class="chart-tt-name">Outcome +${hLabel}</span>
          <span class="chart-tt-val mono">${outcomeHtml}</span>
        </div>
      `;

      mobileHtml = `
        <div class="fhc-mob-row mono">
          <span>Mid: <strong>${info.mid !== null ? `${this.formatMidDisplay(info.mid)} ₿` : '—'}</strong></span>
          <span class="${tb.cls}">${hLabel}: ${tb.arrows} ${tb.text}${scoreStr}</span>
        </div>
        <div class="fhc-mob-row mono">
          <span class="text-muted">Outcome +${hLabel}:</span>
          <span>${outcomeHtml}</span>
        </div>
      `;
    } else {
      const tb = this.getTierBadge(info.pastTier);
      const mv = info.actualMovePct;
      const mvCls = mv !== null && mv > 0.001 ? 'text-buy' : mv !== null && mv < -0.001 ? 'text-sell' : 'text-muted';
      let matchHtml = '';
      if (mv !== null && info.pastTier !== 0) {
        const matched =
          (info.pastTier > 0 && mv > 0.001) || (info.pastTier < 0 && mv < -0.001);
        const opposite =
          (info.pastTier > 0 && mv < -0.001) || (info.pastTier < 0 && mv > 0.001);
        if (matched) matchHtml = ' <span class="text-buy">✓ Match</span>';
        else if (opposite) matchHtml = ' <span class="text-sell">✗ Miss</span>';
        else matchHtml = ' <span class="text-muted">• Flat</span>';
      }

      rowsHtml = `
        <div class="chart-tt-item">
          <span class="chart-tt-name">Forecast (${hLabel} ago)</span>
          <span class="chart-tt-val mono ${tb.cls}">${tb.arrows} ${this.formatSigned(info.pastScore, 2)}</span>
        </div>
        <div class="chart-tt-item">
          <span class="chart-tt-name">Actual ${hLabel} Move</span>
          <span class="chart-tt-val mono ${mvCls}">${this.formatSigned(mv, 2, '%')}${matchHtml}</span>
        </div>
        <div class="chart-tt-item chart-tt-outcome">
          <span class="chart-tt-name">Price Path</span>
          <span class="chart-tt-val mono text-muted">${this.formatMidDisplay(info.pastMid)} → ${this.formatMidDisplay(info.mid)} ₿</span>
        </div>
      `;

      mobileHtml = `
        <div class="fhc-mob-row mono">
          <span class="${tb.cls}">Sig (${hLabel} ago): ${tb.arrows} ${this.formatSigned(info.pastScore, 2)}</span>
          <span class="${mvCls}">Move: ${this.formatSigned(mv, 2, '%')}${matchHtml}</span>
        </div>
        <div class="fhc-mob-row mono text-muted">
          <span>Path: ${this.formatMidDisplay(info.pastMid)} → ${this.formatMidDisplay(info.mid)} ₿</span>
        </div>
      `;
    }

    // On mobile, dock readout cleanly above the canvas so nothing obstructs the chart or Y-axis
    if (isMobile && mobileEl) {
      tooltipEl.hidden = true;
      mobileEl.innerHTML = `
        <div class="fhc-mob-body">${mobileHtml}</div>
        <button type="button" class="fhc-mob-close" data-action="close-readout" aria-label="Dismiss readout">✕</button>
      `;
      mobileEl.hidden = false;
      if (legendEl) legendEl.hidden = true;
      return;
    }

    if (mobileEl) mobileEl.hidden = true;
    if (legendEl) legendEl.hidden = false;

    tooltipEl.innerHTML = `
      <div class="chart-tt-header mono">${escapeHtml(meta.name)} • ${escapeHtml(this.currentSlicedLabels[idx] || '')}</div>
      <div class="chart-tt-grid one-col">${rowsHtml}</div>
    `;
    tooltipEl.hidden = false;

    const canvasWidth = chart.width || 600;
    const area = chart.chartArea || { left: 58, right: canvasWidth - 46, top: 8 };
    const midX = (area.left + area.right) / 2;
    const caretX = tooltip.caretX || 0;
    tooltipEl.style.top = `${Math.max(8, Math.round(area.top) + 6)}px`;
    if (caretX > midX) {
      tooltipEl.style.left = `${Math.round(area.left) + 10}px`;
      tooltipEl.style.right = 'auto';
    } else {
      tooltipEl.style.left = 'auto';
      tooltipEl.style.right = `${Math.max(10, Math.round(canvasWidth - area.right) + 10)}px`;
    }
  }

  updateChart() {
    if (!this.historyData || !this.selectedItem || !window.Chart) return;
    const rawLabels = this.historyData.labels || [];
    const itemObj = this.historyData.items?.[this.selectedItem];
    if (!rawLabels.length || !itemObj) return;

    this.hideExternalTooltip();
    this.resetScrubBadge();
    this.updateLegend();

    const canvas = this.mountEl.querySelector('[data-role="canvas"]');
    const emptyOverlay = this.mountEl.querySelector('[data-role="empty-overlay"]');
    if (!canvas) return;

    const pObj = this.periods.find((p) => p.key === this.activePeriod) || this.periods[2];
    const latestTs = rawLabels[rawLabels.length - 1];
    const cutoffTs = pObj.hours > 0 ? latestTs - pObj.hours * 3600 : 0;

    let startIdx = 0;
    if (cutoffTs > 0) {
      const found = rawLabels.findIndex((ts) => ts >= cutoffTs);
      startIdx = found >= 0 ? found : 0;
    }

    const horizonSec = this.activeHorizon === '6h' ? 6 * 3600 : 24 * 3600;
    const midArr = itemObj.mid || [];
    const scoreArr = this.activeHorizon === '6h' ? itemObj.s6 || [] : itemObj.s24 || [];
    const tierArr = this.activeHorizon === '6h' ? itemObj.t6 || [] : itemObj.t24 || [];
    const th = this.getThresholdsForItem(this.selectedItem);

    const fmtLabel = (ts, spanHrs) => {
      const d = new Date(ts * 1000);
      const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      if (spanHrs <= 26) return timeStr;
      const dateStr = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
      return `${dateStr}, ${timeStr}`;
    };

    const fmtTick = (tsVal, spanHrs) => {
      if (!Number.isFinite(tsVal)) return '';
      const d = new Date(tsVal * 1000);
      if (spanHrs <= 26) {
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      }
      return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    };

    const isMobile = typeof window !== 'undefined' && window.innerWidth <= 768;
    const maxXTicks = isMobile ? 4 : 7;

    // Destroy old chart instance before switching modes/axes cleanly
    if (this.chartInstance) {
      this.chartInstance.destroy();
      this.chartInstance = null;
    }

    const crosshairPlugin = {
      id: 'fhcCrosshair',
      afterDraw: (chart) => {
        if (chart.tooltip?._active && chart.tooltip._active.length) {
          const x = chart.tooltip._active[0].element.x;
          const { top, bottom } = chart.chartArea;
          const ctx = chart.ctx;
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(x, top);
          ctx.lineTo(x, bottom);
          ctx.lineWidth = 1;
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
          ctx.setLineDash([4, 4]);
          ctx.stroke();
          ctx.restore();
        }
      },
    };

    if (this.activeMode === 'price') {
      if (emptyOverlay) emptyOverlay.hidden = true;
      canvas.style.visibility = 'visible';

      const slicedTs = rawLabels.slice(startIdx).map((ts) => Number(ts));
      const xMin = slicedTs[0];
      const xMax = slicedTs[slicedTs.length - 1];
      const spanHrs = (xMax - xMin) / 3600;
      const slicedLabels = slicedTs.map((ts) => fmtLabel(ts, spanHrs));
      const pricePts = [];
      const scorePts = [];
      const priceVals = [];
      const scoreVals = [];
      const tiersSlice = [];
      const viewMeta = [];

      const latestMid = midArr[rawLabels.length - 1];

      for (let i = startIdx; i < rawLabels.length; i++) {
        const ts = Number(rawLabels[i]);
        const m = midArr[i] !== null && midArr[i] !== undefined ? Number(midArr[i]) : null;
        const s = scoreArr[i] !== null && scoreArr[i] !== undefined ? Number(scoreArr[i]) : null;
        const t = tierArr[i] !== null && tierArr[i] !== undefined ? Number(tierArr[i]) : 0;

        pricePts.push({ x: ts, y: m });
        scorePts.push({ x: ts, y: s });
        priceVals.push(m);
        scoreVals.push(s);
        tiersSlice.push(t);

        let fwdMovePct = null;
        let fwdMid = null;
        let soFarPct = null;
        let soFarHrs = 0;

        if (m !== null && m > 0) {
          const fwdIdx = this.findNearestByTime(rawLabels, ts + horizonSec, 2400);
          if (fwdIdx > i && midArr[fwdIdx] !== null && midArr[fwdIdx] !== undefined) {
            fwdMid = Number(midArr[fwdIdx]);
            fwdMovePct = ((fwdMid - m) / m) * 100;
          } else if (i < rawLabels.length - 1 && latestMid !== null && latestMid !== undefined) {
            soFarHrs = (latestTs - ts) / 3600;
            soFarPct = ((Number(latestMid) - m) / m) * 100;
          }
        }

        viewMeta.push({
          mid: m,
          score: s,
          tier: t,
          fwdMovePct,
          fwdMid,
          soFarPct,
          soFarHrs,
        });
      }

      this.currentSlicedLabels = slicedLabels;
      this.currentViewMeta = viewMeta;

      const validScores = scoreVals.filter((v) => v !== null);
      const rawMaxScore = Math.max(
        1.6,
        th ? Math.max(Math.abs(th.q07), Math.abs(th.q93)) * 1.2 : 1.6,
        ...validScores.map((v) => Math.abs(v) * 1.1)
      );
      const maxAbsScore = this.snapSymScoreBound(rawMaxScore);
      const scoreStep = maxAbsScore / 2;

      // Prevent tiny half-tick moves (e.g. Lead 0.1015-0.1025) from stretching 100% vertically
      // and pick adaptive decimals so adjacent Y-axis ticks are never duplicated.
      const validPrices = priceVals.filter((v) => v !== null && v > 0);
      let yPriceMin;
      let yPriceMax;
      let priceDecimals = 3;
      if (validPrices.length) {
        const minP = Math.min(...validPrices);
        const maxP = Math.max(...validPrices);
        const midP = 0.5 * (minP + maxP);
        const rawSpan = maxP - minP;
        const minVisualSpan = Math.max(midP * 0.016, 0.003);
        const effectiveSpan = Math.max(rawSpan, minVisualSpan);
        if (rawSpan < minVisualSpan) {
          const half = minVisualSpan / 2;
          yPriceMin = Math.max(0, midP - half);
          yPriceMax = midP + half;
        }
        priceDecimals = effectiveSpan < 0.012 ? 4 : effectiveSpan < 5.0 ? 3 : 2;
      }

      const signalZonesPlugin = {
        id: 'fhcSignalZones',
        beforeDatasetsDraw: (chart) => {
          const { ctx, chartArea, scales } = chart;
          const xScale = scales.x;
          const yScore = scales.yScore;
          if (!chartArea || !xScale || !yScore) return;

          ctx.save();
          // Merge contiguous runs of the same non-zero tier into single bands
          // (crisp edges, zero overlapping alpha, fast rendering up to 180d).
          const nPts = tiersSlice.length;
          const ribbonH = 4;
          let k = 0;
          while (k < nPts) {
            const tr = tiersSlice[k];
            if (tr === 0) {
              k++;
              continue;
            }
            const runStart = k;
            while (k + 1 < nPts && tiersSlice[k + 1] === tr) {
              k++;
            }
            const runEnd = k;
            k++;

            const xStart = xScale.getPixelForValue(slicedTs[runStart]);
            const xPrev = runStart > 0 ? xScale.getPixelForValue(slicedTs[runStart - 1]) : xStart;
            const xL =
              runStart > 0
                ? Math.max(chartArea.left, 0.5 * (xPrev + xStart))
                : Math.max(chartArea.left, xStart);

            const xEnd = xScale.getPixelForValue(slicedTs[runEnd]);
            const xNext = runEnd < nPts - 1 ? xScale.getPixelForValue(slicedTs[runEnd + 1]) : xEnd;
            const xR =
              runEnd < nPts - 1
                ? Math.min(chartArea.right, 0.5 * (xEnd + xNext))
                : Math.min(chartArea.right, xEnd);

            const w = Math.max(1.5, xR - xL);
            const isBull = tr > 0;
            const isStrong = Math.abs(tr) === 2;
            const rgb = isBull ? '16, 185, 129' : '244, 63, 94';

            ctx.fillStyle = `rgba(${rgb}, ${isStrong ? 0.18 : 0.065})`;
            ctx.fillRect(xL, chartArea.top, w, chartArea.bottom - chartArea.top);

            ctx.fillStyle = `rgba(${rgb}, ${isStrong ? 0.92 : 0.45})`;
            ctx.fillRect(xL, chartArea.top, w, ribbonH);
          }

          // Subtle horizontal reference lines on yScore (0, Bull/Bear q82/q18, Strong q93/q07)
          const drawRef = (val, color, dash) => {
            const y = yScore.getPixelForValue(val);
            if (y < chartArea.top || y > chartArea.bottom) return;
            ctx.beginPath();
            ctx.moveTo(chartArea.left, y);
            ctx.lineTo(chartArea.right, y);
            ctx.lineWidth = 1;
            ctx.strokeStyle = color;
            ctx.setLineDash(dash);
            ctx.stroke();
          };
          drawRef(0, 'rgba(148, 163, 184, 0.18)', [3, 3]);
          if (th) {
            drawRef(th.q82, 'rgba(16, 185, 129, 0.14)', [2, 4]);
            drawRef(th.q18, 'rgba(244, 63, 94, 0.14)', [2, 4]);
            drawRef(th.q93, 'rgba(16, 185, 129, 0.28)', [4, 4]);
            drawRef(th.q07, 'rgba(244, 63, 94, 0.28)', [4, 4]);
          }
          ctx.restore();
        },
      };

      // Entry-only dots when a Strong ↑↑ / ↓↓ zone begins (avoids beaded-necklace clutter)
      const pointRadii = tiersSlice.map((t, k) => {
        if (Math.abs(t) !== 2) return 0;
        const prevT = k > 0 ? tiersSlice[k - 1] : 0;
        return prevT !== t ? 3.8 : 0;
      });
      const pointColors = tiersSlice.map((t) =>
        t === 2 ? '#10b981' : t === -2 ? '#f43f5e' : '#f8fafc'
      );

      this.chartInstance = new window.Chart(canvas.getContext('2d'), {
        type: 'line',
        data: {
          datasets: [
            {
              label: 'Mid Price',
              yAxisID: 'yPrice',
              data: pricePts,
              borderColor: '#f8fafc',
              backgroundColor: '#f8fafc',
              borderWidth: 2.1,
              pointRadius: pointRadii,
              pointBackgroundColor: pointColors,
              pointBorderColor: '#0b0f17',
              pointBorderWidth: 1.5,
              pointHoverRadius: 4.5,
              tension: 0.2,
              spanGaps: true,
              order: 1,
            },
            {
              label: `${this.activeHorizon} Score`,
              yAxisID: 'yScore',
              data: scorePts,
              borderColor: 'rgba(129, 140, 248, 0.78)',
              backgroundColor: 'rgba(129, 140, 248, 0.15)',
              borderWidth: 1.5,
              borderDash: [4, 3],
              pointRadius: 0,
              pointHoverRadius: 3.5,
              tension: 0.25,
              spanGaps: true,
              order: 2,
            },
          ],
        },
        plugins: [signalZonesPlugin, crosshairPlugin],
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', axis: 'x', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: {
              enabled: false,
              external: (ctx) => this.renderExternalTooltip(ctx),
            },
          },
          scales: {
            x: {
              type: 'linear',
              min: xMin,
              max: xMax,
              afterBuildTicks: (axis) => {
                axis.ticks = buildLinearTimeTicks(axis.min, axis.max, maxXTicks);
              },
              grid: { color: 'rgba(255, 255, 255, 0.04)' },
              ticks: {
                color: '#64748b',
                maxRotation: 0,
                minRotation: 0,
                autoSkip: true,
                maxTicksLimit: maxXTicks,
                font: { family: 'JetBrains Mono', size: 10 },
                callback: (val) => fmtTick(val, spanHrs),
              },
            },
            yPrice: {
              type: 'linear',
              position: 'left',
              min: yPriceMin,
              max: yPriceMax,
              grace: yPriceMin === undefined ? '6%' : 0,
              grid: { color: 'rgba(255, 255, 255, 0.05)' },
              ticks: {
                color: '#e2e8f0',
                maxTicksLimit: 6,
                font: { family: 'JetBrains Mono', size: 10.5 },
                callback: (v) => `${Number(v).toFixed(priceDecimals)} ₿`,
              },
            },
            yScore: {
              type: 'linear',
              position: 'right',
              min: -maxAbsScore,
              max: maxAbsScore,
              grid: { drawOnChartArea: false },
              ticks: {
                color: '#818cf8',
                font: { family: 'JetBrains Mono', size: 10 },
                stepSize: scoreStep,
                callback: (v) => this.formatAxisSigned(v, 1),
              },
            },
          },
        },
      });
    } else {
      // Mode 2: Forecast (H ago) vs Actual H-hour Price Move (%)
      const slicedTs = [];
      const moveVals = [];
      const pastScoreVals = [];
      const movePts = [];
      const pastScorePts = [];
      const viewMeta = [];

      for (let i = startIdx; i < rawLabels.length; i++) {
        const ts = Number(rawLabels[i]);
        const pastIdx = this.findNearestByTime(rawLabels, ts - horizonSec, 2400);
        if (pastIdx < 0 || pastIdx >= i) continue;

        const mNow = midArr[i] !== null && midArr[i] !== undefined ? Number(midArr[i]) : null;
        const mPast =
          midArr[pastIdx] !== null && midArr[pastIdx] !== undefined ? Number(midArr[pastIdx]) : null;
        const sPast =
          scoreArr[pastIdx] !== null && scoreArr[pastIdx] !== undefined
            ? Number(scoreArr[pastIdx])
            : null;
        const tPast =
          tierArr[pastIdx] !== null && tierArr[pastIdx] !== undefined ? Number(tierArr[pastIdx]) : 0;

        if (mNow === null || mPast === null || mPast <= 0 || sPast === null) continue;
        const actualMovePct = ((mNow - mPast) / mPast) * 100;
        const moveRounded = Number(actualMovePct.toFixed(3));

        slicedTs.push(ts);
        moveVals.push(moveRounded);
        pastScoreVals.push(sPast);
        movePts.push({ x: ts, y: moveRounded });
        pastScorePts.push({ x: ts, y: sPast });
        viewMeta.push({
          mid: mNow,
          pastMid: mPast,
          actualMovePct,
          pastScore: sPast,
          pastTier: tPast,
        });
      }

      const xMin = slicedTs.length ? slicedTs[0] : 0;
      const xMax = slicedTs.length ? slicedTs[slicedTs.length - 1] : 0;
      const spanHrs = (xMax - xMin) / 3600;
      const slicedLabels = slicedTs.map((ts) => fmtLabel(ts, spanHrs));

      this.currentSlicedLabels = slicedLabels;
      this.currentViewMeta = viewMeta;

      if (slicedTs.length < 2) {
        canvas.style.visibility = 'hidden';
        if (emptyOverlay) {
          const spanHrs =
            rawLabels.length >= 2
              ? (rawLabels[rawLabels.length - 1] - rawLabels[0]) / 3600
              : 0;
          const needHrs = this.activeHorizon === '6h' ? 6 : 24;
          const altHint =
            this.activeHorizon === '24h'
              ? 'Switch to <strong>Price &amp; Signals</strong> or <strong>6h Sig</strong> in the meantime.'
              : 'Switch to <strong>Price &amp; Signals</strong> to inspect live signals right now.';
          emptyOverlay.innerHTML = `
            <div class="fhc-empty-title">Collecting live ${this.activeHorizon} verification history</div>
            <div class="fhc-empty-sub mono">${spanHrs.toFixed(1)}h / ${needHrs}h recorded so far</div>
            <div class="fhc-empty-hint">${altHint}</div>
          `;
          emptyOverlay.hidden = false;
        }
        return;
      }

      if (emptyOverlay) emptyOverlay.hidden = true;
      canvas.style.visibility = 'visible';

      const rawMaxMove = Math.max(1.0, ...moveVals.map((v) => Math.abs(v) * 1.15));
      const maxAbsMove = this.snapSymMoveBound(rawMaxMove);
      const moveStep = maxAbsMove / 2;
      const rawMaxScore = Math.max(
        1.5,
        th ? Math.max(Math.abs(th.q07), Math.abs(th.q93)) * 1.18 : 1.5,
        ...pastScoreVals.map((v) => Math.abs(v) * 1.15)
      );
      const maxAbsScore = this.snapSymScoreBound(rawMaxScore);
      const scoreStep = maxAbsScore / 2;

      const pastTiersSlice = viewMeta.map((m) => m.pastTier);

      const zeroLinePlugin = {
        id: 'fhcZeroLine',
        beforeDatasetsDraw: (chart) => {
          const { ctx, chartArea, scales } = chart;
          const xScale = scales.x;
          const yMove = scales.yMove;
          const yScore = scales.yScore;
          if (!chartArea || !yMove || !xScale) return;

          ctx.save();
          // Crisp 4px top regime ribbon merged by contiguous runs of shifted past forecast tier
          const nPts = pastTiersSlice.length;
          const ribbonH = 4;
          let k = 0;
          while (k < nPts) {
            const tr = pastTiersSlice[k];
            if (tr === 0) {
              k++;
              continue;
            }
            const runStart = k;
            while (k + 1 < nPts && pastTiersSlice[k + 1] === tr) {
              k++;
            }
            const runEnd = k;
            k++;

            const xStart = xScale.getPixelForValue(slicedTs[runStart]);
            const xPrev = runStart > 0 ? xScale.getPixelForValue(slicedTs[runStart - 1]) : xStart;
            const xL =
              runStart > 0
                ? Math.max(chartArea.left, 0.5 * (xPrev + xStart))
                : Math.max(chartArea.left, xStart);

            const xEnd = xScale.getPixelForValue(slicedTs[runEnd]);
            const xNext = runEnd < nPts - 1 ? xScale.getPixelForValue(slicedTs[runEnd + 1]) : xEnd;
            const xR =
              runEnd < nPts - 1
                ? Math.min(chartArea.right, 0.5 * (xEnd + xNext))
                : Math.min(chartArea.right, xEnd);

            const w = Math.max(1.5, xR - xL);
            const rgb = tr > 0 ? '16, 185, 129' : '244, 63, 94';
            ctx.fillStyle = `rgba(${rgb}, ${Math.abs(tr) === 2 ? 0.92 : 0.45})`;
            ctx.fillRect(xL, chartArea.top, w, ribbonH);
          }

          // Center zero line (shared across both axes)
          const y0 = yMove.getPixelForValue(0);
          ctx.beginPath();
          ctx.moveTo(chartArea.left, y0);
          ctx.lineTo(chartArea.right, y0);
          ctx.lineWidth = 1.2;
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
          ctx.stroke();

          // Bull/Bear & Strong threshold guide lines on yScore
          if (yScore && th) {
            const drawTh = (val, color, dash) => {
              const y = yScore.getPixelForValue(val);
              if (y < chartArea.top + ribbonH || y > chartArea.bottom) return;
              ctx.beginPath();
              ctx.moveTo(chartArea.left, y);
              ctx.lineTo(chartArea.right, y);
              ctx.lineWidth = 1;
              ctx.strokeStyle = color;
              ctx.setLineDash(dash);
              ctx.stroke();
            };
            drawTh(th.q82, 'rgba(16, 185, 129, 0.16)', [2, 4]);
            drawTh(th.q18, 'rgba(244, 63, 94, 0.16)', [2, 4]);
            drawTh(th.q93, 'rgba(16, 185, 129, 0.30)', [4, 4]);
            drawTh(th.q07, 'rgba(244, 63, 94, 0.30)', [4, 4]);
          }
          ctx.restore();
        },
      };

      // Entry-only dots when shifted past forecast enters Strong ↑↑ / ↓↓
      const fcPointRadii = pastTiersSlice.map((t, k) => {
        if (Math.abs(t) !== 2) return 0;
        const prevT = k > 0 ? pastTiersSlice[k - 1] : 0;
        return prevT !== t ? 3.5 : 0;
      });
      const fcPointColors = pastTiersSlice.map((t) =>
        t === 2 ? '#10b981' : t === -2 ? '#f43f5e' : '#fbbf24'
      );

      this.chartInstance = new window.Chart(canvas.getContext('2d'), {
        type: 'line',
        data: {
          datasets: [
            {
              label: `Actual ${this.activeHorizon} Move (%)`,
              yAxisID: 'yMove',
              data: movePts,
              borderColor: '#10b981',
              borderWidth: 2,
              segment: {
                borderColor: (ctx) =>
                  ctx.p1.parsed.y >= 0 ? '#10b981' : '#f43f5e',
              },
              fill: {
                target: 'origin',
                above: 'rgba(16, 185, 129, 0.14)',
                below: 'rgba(244, 63, 94, 0.14)',
              },
              pointRadius: 0,
              pointHoverRadius: 4,
              tension: 0.2,
              order: 2,
            },
            {
              label: `Forecast (${this.activeHorizon} ago)`,
              yAxisID: 'yScore',
              data: pastScorePts,
              borderColor: '#fbbf24',
              backgroundColor: '#fbbf24',
              borderWidth: 2,
              pointRadius: fcPointRadii,
              pointBackgroundColor: fcPointColors,
              pointBorderColor: fcPointColors,
              pointHoverRadius: 4.5,
              tension: 0.25,
              order: 1,
            },
          ],
        },
        plugins: [zeroLinePlugin, crosshairPlugin],
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', axis: 'x', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: {
              enabled: false,
              external: (ctx) => this.renderExternalTooltip(ctx),
            },
          },
          scales: {
            x: {
              type: 'linear',
              min: xMin,
              max: xMax,
              afterBuildTicks: (axis) => {
                axis.ticks = buildLinearTimeTicks(axis.min, axis.max, maxXTicks);
              },
              grid: { color: 'rgba(255, 255, 255, 0.04)' },
              ticks: {
                color: '#64748b',
                maxRotation: 0,
                minRotation: 0,
                autoSkip: true,
                maxTicksLimit: maxXTicks,
                font: { family: 'JetBrains Mono', size: 10 },
                callback: (val) => fmtTick(val, spanHrs),
              },
            },
            yMove: {
              type: 'linear',
              position: 'left',
              min: -maxAbsMove,
              max: maxAbsMove,
              grid: { color: 'rgba(255, 255, 255, 0.05)' },
              ticks: {
                color: '#cbd5e1',
                font: { family: 'JetBrains Mono', size: 10.5 },
                stepSize: moveStep,
                callback: (v) => this.formatAxisSigned(v, 1, '%'),
              },
            },
            yScore: {
              type: 'linear',
              position: 'right',
              min: -maxAbsScore,
              max: maxAbsScore,
              grid: { drawOnChartArea: false },
              ticks: {
                color: '#fbbf24',
                font: { family: 'JetBrains Mono', size: 10 },
                stepSize: scoreStep,
                callback: (v) => this.formatAxisSigned(v, 1),
              },
            },
          },
        },
      });
    }
  }
}
