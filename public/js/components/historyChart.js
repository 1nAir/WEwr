import { chartActions } from './chartActions.js';
import { store } from '../store.js';
import { buildLinearTimeTicks, escapeHtml, renderItemName } from '../utils/format.js';

const CANONICAL_LINE_ORDER = [
  'fish', 'cookedFish',
  'livestock', 'steak',
  'grain', 'bread',
  'coca', 'cocaine',
  'petroleum', 'oil',
  'lead', 'lightAmmo', 'ammo', 'heavyAmmo',
  'iron', 'steel',
  'limestone', 'concrete',
  'wood', 'paper',
  'case1', 'case2', 'case3', 'scraps',
];

/**
 * Reusable Historical Chart.js Manager:
 * - Period Filters (24H, 3D, 7D, All Time) & Metric Switchers
 * - Custom Vertical Crosshair + Multi-Column Desktop Floating Tooltip (never clipped)
 * - Mobile Touch Scrubbing Readout + Interactive Icon Chip Grid with Live Values
 *   sorted by Production Line, with a single Toggle All switch placed first.
 */
/**
 * Android Chrome can leave Chart.js canvases stuck at a tiny size after the tab is
 * backgrounded and restored (ResizeObserver captures transient zero/partial layout).
 * A single shared listener force-resizes every live chart when the page becomes visible.
 */
const liveChartWidgets = new Set();

function resizeAllLiveCharts() {
  for (const widget of liveChartWidgets) {
    if (!widget.mountEl || !widget.mountEl.isConnected) {
      liveChartWidgets.delete(widget);
      continue;
    }
    if (widget.chartInstance) widget.chartInstance.resize();
  }
}

function scheduleChartResize() {
  requestAnimationFrame(resizeAllLiveCharts);
  setTimeout(resizeAllLiveCharts, 300);
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleChartResize();
  });
  window.addEventListener('pageshow', scheduleChartResize);
  window.addEventListener('orientationchange', scheduleChartResize);
}

export class HistoryChartWidget {
  constructor({
    mountEl,
    title,
    periods = [
      { key: '24h', label: '24H', hours: 24 },
      { key: '3d', label: '3D', hours: 72 },
      { key: '7d', label: '7D', hours: 168 },
      { key: '30d', label: '30D', hours: 720 },
      { key: 'all', label: 'All Time', hours: 0 },
    ],
    metrics = [],
    defaultPeriod = '24h',
    defaultMetric = '',
    includeCases = false,
    historyKey = 'items',
    customEntities = null,
    defaultVisibleCount = 0,
    defaultVisibleSort = 'order', // 'order' | 'extreme50' | 'top'
    yFormatter = (v) => v,
  }) {
    this.mountEl = mountEl;
    this.title = title;
    this.periods = periods;
    this.metrics = metrics;
    const pref = store.prefs.chartPrefs[title];
    this.activePeriod = periods.some(p=>p.key===pref?.period) ? pref.period : defaultPeriod;
    this.activeMetric = defaultMetric || (metrics[0] && metrics[0].key) || '';
    if (metrics.some(m=>m.key===pref?.metric)) this.activeMetric = pref.metric;
    this.includeCases = includeCases;
    this.historyKey = historyKey;
    this.customEntities = customEntities;
    this.defaultVisibleCount = defaultVisibleCount;
    this.defaultVisibleSort = defaultVisibleSort;
    this.yFormatter = yFormatter;

    this.historyData = null;
    this.chartInstance = null;
    this.hiddenItems = new Set();
    this.activeHoverIndex = null;
    this.currentSlicedLabels = [];
    this.currentDatasets = [];
    liveChartWidgets.add(this);
  }

  destroy() {
    this.cleanActions?.();
    if (this.chartInstance) {
      this.chartInstance.destroy();
      this.chartInstance = null;
    }
    liveChartWidgets.delete(this);
  }

  applyDefaultVisiblePreset() {
    if (this.defaultVisibleCount <= 0) return;
    let codes = this.getAvailableItemCodes();
    const mDef = this.getActiveMetricDef();
    const sortMode =
      mDef && mDef.presetSort ? mDef.presetSort : this.defaultVisibleSort;

    if (sortMode === 'extreme50' || sortMode === 'top') {
      const ranks = new Map(codes.map(code => {
        const value = this.getLatestValueForCode(code);
        if (!Number.isFinite(value)) return [code, null];
        return [code, sortMode === 'extreme50' ? Math.abs(value - 50) : value];
      }));
      codes = [...codes].sort((a, b) => {
        const x = ranks.get(a), y = ranks.get(b);
        if (x == null || y == null) return Number(x == null) - Number(y == null);
        return y - x;
      });
    }
    this.hiddenItems.clear();
    codes.slice(this.defaultVisibleCount).forEach((c) => this.hiddenItems.add(c));
  }

  setData(historyData) {
    if (this.chartInstance) {
      this.chartInstance.destroy();
      this.chartInstance = null;
    }
    this.historyData = historyData;
    if (this.defaultVisibleCount > 0) {
      this.applyDefaultVisiblePreset();
    }
    this.renderShell();
    this.updateChart();
  }

  /** Newer snapshot: period, metric and chosen lines stay. */
  refreshData(historyData) {
    this.historyData = historyData;
    this.updateChart();
  }

  getSeriesMap() {
    return (this.historyData && this.historyData[this.historyKey]) || {};
  }

  getEntityMeta(code) {
    if (this.customEntities && this.customEntities[code]) {
      return this.customEntities[code];
    }
    return store.getItemMeta(code);
  }

  getAvailableItemCodes() {
    const itemsMap = this.getSeriesMap();
    if (this.customEntities) {
      return Object.keys(this.customEntities).filter((code) => code in itemsMap);
    }
    const prodLines = store.meta && store.meta.production_lines;
    const orderedRef = prodLines
      ? Object.values(prodLines).flat()
      : CANONICAL_LINE_ORDER;
    const orderIdx = new Map(orderedRef.map((c, idx) => [c, idx]));

    return Object.keys(itemsMap)
      .filter((code) => {
        const meta = this.getEntityMeta(code);
        return meta.pp > 0 || (this.includeCases && !['total_pp','hourly_pp'].includes(this.activeMetric));
      })
      .sort((a, b) => {
        const idxA = orderIdx.has(a) ? orderIdx.get(a) : 999;
        const idxB = orderIdx.has(b) ? orderIdx.get(b) : 999;
        return idxA - idxB;
      });
  }

  getActiveMetricDef() {
    return (
      this.metrics.find((m) => m.key === this.activeMetric) ||
      this.metrics[0] ||
      null
    );
  }

  resolveItemSeries(seriesObj, meta) {
    if (!seriesObj) return [];
    const mDef = this.getActiveMetricDef();
    if (mDef && typeof mDef.getSeries === 'function') {
      return mDef.getSeries(seriesObj, meta) || [];
    }
    return seriesObj[this.activeMetric] || [];
  }

  formatAxisVal(v) {
    const mDef = this.getActiveMetricDef();
    if (mDef && typeof mDef.yFormatter === 'function') {
      return mDef.yFormatter(v);
    }
    return this.yFormatter(v);
  }

  formatItemVal(v, meta) {
    const mDef = this.getActiveMetricDef();
    if (mDef && typeof mDef.itemFormatter === 'function') {
      return mDef.itemFormatter(v, meta);
    }
    if (mDef && typeof mDef.yFormatter === 'function') {
      return mDef.yFormatter(v);
    }
    return this.yFormatter(v);
  }

  getLatestValueForCode(code) {
    const itemsMap = this.getSeriesMap();
    const meta = this.getEntityMeta(code);
    const arr = this.resolveItemSeries(itemsMap[code], meta);
    for (let i = arr.length - 1; i >= 0; i--) {
      const v = arr[i];
      if (v !== null && v !== undefined) {
        return Number(v);
      }
    }
    return null;
  }

  isolateEntity(code) {
    const allCodes = this.getAvailableItemCodes();
    if (!allCodes.includes(code)) return;
    allCodes.forEach((c) => {
      if (c !== code) this.hiddenItems.add(c);
    });
    this.hiddenItems.delete(code);
    this.syncChipClasses();
    this.updateChart();
  }

  renderShell() {
    this.cleanActions?.();
    if (!this.mountEl) return;

    const periodBtns = this.periods
      .map(
        (p) => `
        <button type="button" class="filter-pill ${p.key === this.activePeriod ? 'active' : ''}" data-period="${p.key}">
          ${escapeHtml(p.label)}
        </button>`
      )
      .join('');

    const metricBtns = this.metrics
      .map(
        (m) => `
        <button type="button" class="filter-pill ${m.key === this.activeMetric ? 'active' : ''}" data-metric="${m.key}">
          ${escapeHtml(m.label)}
        </button>`
      )
      .join('');

    const itemCodes = this.getAvailableItemCodes();
    const allHidden = itemCodes.length > 0 && this.hiddenItems.size >= itemCodes.length;

    const toggleAllBtnHtml = `
      <button
        type="button"
        class="chart-item-chip chart-toggle-all-chip ${allHidden ? 'is-hidden' : ''}"
        data-action="toggle-all"
        title="Click to toggle all items ON / OFF"
      >
        <span class="chart-chip-bar" style="background:var(--accent-primary)"></span>
        <span class="chart-chip-name">⚡ Toggle All</span>
      </button>
    `;

    const topPresetBtnHtml =
      this.defaultVisibleCount > 0
        ? `
      <button
        type="button"
        class="chart-item-chip chart-preset-chip"
        data-action="preset-top"
        title="Show Top ${this.defaultVisibleCount} items for the active metric"
      >
        <span class="chart-chip-bar" style="background:var(--color-btc)"></span>
        <span class="chart-chip-name">Top ${this.defaultVisibleCount}</span>
      </button>
    `
        : '';

    const chipsHtml = itemCodes
      .map((code) => {
        const meta = this.getEntityMeta(code);
        const isHidden = this.hiddenItems.has(code);
        const latestVal = this.getLatestValueForCode(code);
        const iconOrBadgeHtml = meta.iconUrl
          ? `<img src="${escapeHtml(meta.iconUrl)}" alt="" class="chart-chip-icon" loading="lazy" onerror="this.onerror=null;this.src='assets/guide.webp';" />`
          : meta.badgeText
            ? `<span class="country-code-badge chart-chip-badge">${escapeHtml(meta.badgeText)}</span>`
            : `<img src="assets/${escapeHtml(code)}.webp" alt="" class="chart-chip-icon" loading="lazy" />`;
        return `
          <button
            type="button"
            class="chart-item-chip ${isHidden ? 'is-hidden' : ''}"
            data-item-code="${escapeHtml(code)}"
            style="--chip-color: ${escapeHtml(meta.color)}"
            title="Click to toggle • Double-click to isolate ${escapeHtml(meta.name)}"
          >
            <span class="chart-chip-bar" style="background:${escapeHtml(meta.color)}"></span>
            ${iconOrBadgeHtml}
            <span class="chart-chip-name">${renderItemName(meta)}</span>
            <span class="chart-chip-val mono" data-chip-val="${escapeHtml(code)}">
              ${latestVal != null ? escapeHtml(this.formatItemVal(latestVal, meta)) : '—'}
            </span>
          </button>
        `;
      })
      .join('');

    this.mountEl.innerHTML = `
      <div class="chart-panel">
        <div class="chart-header">
          <div class="chart-title-group">
            <div class="chart-title">${escapeHtml(this.title)}</div>
            <span class="chart-scrub-badge mono" data-role="scrub-time">Latest Snapshot</span>
          </div>
          <div class="chart-controls">
            <div class="filter-pills" data-role="periods">${periodBtns}</div>
            <div class="filter-pills" data-role="metrics">${metricBtns}</div>
          </div>
        </div>

        <div class="chart-canvas-container" data-role="canvas-wrap">
          <canvas data-role="canvas"></canvas>
          <div class="chart-html-tooltip" data-role="html-tooltip" hidden></div>
        </div>

        <!-- Compact Interactive Item Chips with Live Scrubbed Values -->
        <div class="chart-chips-grid ${itemCodes.length > 25 ? 'is-scrollable' : ''}" data-role="chips-grid">
          ${toggleAllBtnHtml}
          ${topPresetBtnHtml}
          ${chipsHtml}
        </div>
      </div>
    `;

    this.bindEvents();
    chartActions(this);
  }

  savePreference() {
    store.save({chartPrefs: {...store.prefs.chartPrefs,
      [this.title]: {metric:this.activeMetric,period:this.activePeriod}}});
  }

  bindEvents() {
    this.mountEl.querySelectorAll('[data-period]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activePeriod = btn.dataset.period;
        this.savePreference();
        this.mountEl
          .querySelectorAll('[data-period]')
          .forEach((b) => b.classList.toggle('active', b === btn));
        this.updateChart();
      });
    });

    this.mountEl.querySelectorAll('[data-metric]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const expanded = !!this.closeFull;
        this.activeMetric = btn.dataset.metric;
        this.savePreference();
        this.solo = false;
        this.restore = null;
        this.setData(this.historyData);
        if (expanded) this.mountEl.querySelector('[aria-label="Fullscreen"]').click();
        this.updateChipValues(null);
      });
    });

    const btnToggleAll = this.mountEl.querySelector('[data-action="toggle-all"]');
    if (btnToggleAll) {
      btnToggleAll.addEventListener('click', () => {
        const allCodes = this.getAvailableItemCodes();
        if (this.hiddenItems.size < allCodes.length) {
          allCodes.forEach((c) => this.hiddenItems.add(c));
        } else {
          this.hiddenItems.clear();
        }
        this.syncChipClasses();
        this.updateChart();
      });
    }

    const btnTopPreset = this.mountEl.querySelector('[data-action="preset-top"]');
    if (btnTopPreset) {
      btnTopPreset.addEventListener('click', () => {
        this.applyDefaultVisiblePreset();
        this.syncChipClasses();
        this.updateChart();
      });
    }

    this.mountEl.querySelectorAll('[data-item-code]').forEach((el) => {
      const code = el.dataset.itemCode;
      el.addEventListener('click', () => {
        if (this.hiddenItems.has(code)) {
          this.hiddenItems.delete(code);
        } else {
          this.hiddenItems.add(code);
        }
        this.syncChipClasses();
        this.updateChart();
      });

      el.addEventListener('dblclick', (e) => {
        e.preventDefault();
        const allCodes = this.getAvailableItemCodes();
        allCodes.forEach((c) => {
          if (c !== code) this.hiddenItems.add(c);
        });
        this.hiddenItems.delete(code);
        this.syncChipClasses();
        this.updateChart();
      });
    });

    const canvasWrap = this.mountEl.querySelector('[data-role="canvas-wrap"]');
    if (canvasWrap) {
      canvasWrap.addEventListener('mouseleave', () => {
        this.hideExternalTooltip();
        this.updateChipValues(null);
      });
    }
  }

  syncChipClasses() {
    this.mountEl.querySelectorAll('[data-item-code]').forEach((el) => {
      el.classList.toggle('is-hidden', this.hiddenItems.has(el.dataset.itemCode));
    });
    const btnToggleAll = this.mountEl.querySelector('[data-action="toggle-all"]');
    if (btnToggleAll) {
      const allCodes = this.getAvailableItemCodes();
      btnToggleAll.classList.toggle(
        'is-hidden',
        allCodes.length > 0 && this.hiddenItems.size >= allCodes.length
      );
    }
  }

  updateChipValues(dataIndex = null) {
    const scrubTimeEl = this.mountEl.querySelector('[data-role="scrub-time"]');
    if (dataIndex === null || !this.currentSlicedLabels.length) {
      if (scrubTimeEl) {
        scrubTimeEl.textContent = 'Latest Snapshot';
        scrubTimeEl.classList.remove('is-scrubbing');
      }
      for (const ds of this.currentDatasets) {
        const valEl = this.mountEl.querySelector(`[data-chip-val="${ds.itemCode}"]`);
        if (!valEl) continue;
        const meta = this.getEntityMeta(ds.itemCode);
        let lastVal = null;
        for (let i = ds.data.length - 1; i >= 0; i--) {
          const pt = ds.data[i];
          const v = pt && typeof pt === 'object' ? pt.y : pt;
          if (v !== null && v !== undefined) {
            lastVal = v;
            break;
          }
        }
        valEl.textContent = lastVal !== null ? this.formatItemVal(lastVal, meta) : '—';
      }
      return;
    }

    if (scrubTimeEl) {
      scrubTimeEl.textContent = `📍 ${this.currentSlicedLabels[dataIndex] || ''}`;
      scrubTimeEl.classList.add('is-scrubbing');
    }

    for (const ds of this.currentDatasets) {
      const valEl = this.mountEl.querySelector(`[data-chip-val="${ds.itemCode}"]`);
      if (!valEl) continue;
      const meta = this.getEntityMeta(ds.itemCode);
      const pt = ds.data[dataIndex];
      const v = pt && typeof pt === 'object' ? pt.y : pt;
      valEl.textContent = v !== null && v !== undefined ? this.formatItemVal(v, meta) : '—';
    }
  }

  hideExternalTooltip() {
    const tooltipEl = this.mountEl.querySelector('[data-role="html-tooltip"]');
    if (tooltipEl) {
      tooltipEl.hidden = true;
    }
  }

  renderExternalTooltip(context) {
    const { chart, tooltip } = context;
    const tooltipEl = this.mountEl.querySelector('[data-role="html-tooltip"]');
    if (!tooltipEl) return;

    if (tooltip.opacity === 0 || !tooltip.dataPoints || !tooltip.dataPoints.length) {
      tooltipEl.hidden = true;
      this.updateChipValues(null);
      return;
    }

    const dataIndex = tooltip.dataPoints[0].dataIndex;
    this.updateChipValues(dataIndex);

    const isMobile = window.innerWidth <= 768;
    const extractY = (dp) => {
      if (dp.raw && typeof dp.raw === 'object') return dp.raw.y;
      if (dp.parsed && dp.parsed.y !== undefined) return dp.parsed.y;
      return dp.raw;
    };
    const visiblePoints = tooltip.dataPoints
      .map((dp) => ({ dp, val: extractY(dp) }))
      .filter((entry) => entry.val !== null && entry.val !== undefined && Number.isFinite(Number(entry.val)))
      .sort((a, b) => Number(b.val) - Number(a.val));

    // On mobile, if more than 4 lines are active, don't cover the chart with a big box —
    // the live values update directly in the commodity chips below and header badge above!
    if (isMobile && visiblePoints.length > 4) {
      tooltipEl.hidden = true;
      return;
    }

    const title = this.currentSlicedLabels[dataIndex] || '';
    const rowsHtml = visiblePoints
      .map(({ dp, val }) => {
        const code = dp.dataset.itemCode;
        const meta = this.getEntityMeta(code);
        return `
          <div class="chart-tt-item">
            <span class="chart-tt-left">
              <span class="chart-tt-dot" style="background:${escapeHtml(meta.color)}"></span>
              <span class="chart-tt-name">${escapeHtml(meta.short || meta.name)}</span>
            </span>
            <span class="chart-tt-val mono">${escapeHtml(this.formatItemVal(val, meta))}</span>
          </div>
        `;
      })
      .join('');

    const useTwoCols = !isMobile && visiblePoints.length > 6;
    tooltipEl.innerHTML = `
      <div class="chart-tt-header mono">${escapeHtml(title)}</div>
      <div class="chart-tt-grid ${useTwoCols ? 'two-cols' : 'one-col'}">
        ${rowsHtml}
      </div>
    `;
    tooltipEl.hidden = false;

    const canvasWidth = chart.width || 600;
    const area = chart.chartArea || { left: 56, right: canvasWidth - 14, top: 8, bottom: (chart.height || 300) - 24 };
    const midX = (area.left + area.right) / 2;
    const caretX = tooltip.caretX || 0;
    const maxH = Math.max(120, Math.round(area.bottom - area.top - 14));
    tooltipEl.style.maxHeight = `${maxH}px`;

    if (isMobile) {
      tooltipEl.style.left = `${Math.max(8, Math.round(area.left) + 6)}px`;
      tooltipEl.style.right = 'auto';
      tooltipEl.style.top = `${Math.max(6, Math.round(area.top) + 4)}px`;
    } else if (caretX > midX) {
      tooltipEl.style.left = `${Math.round(area.left) + 10}px`;
      tooltipEl.style.right = 'auto';
      tooltipEl.style.top = `${Math.max(8, Math.round(area.top) + 6)}px`;
    } else {
      tooltipEl.style.left = 'auto';
      tooltipEl.style.right = `${Math.max(10, Math.round(canvasWidth - area.right) + 10)}px`;
      tooltipEl.style.top = `${Math.max(8, Math.round(area.top) + 6)}px`;
    }
  }

  updateChart() {
    if (!this.historyData || !window.Chart) return;
    const rawLabels = this.historyData.labels || [];
    const itemsMap = this.getSeriesMap();
    if (!rawLabels.length) return;

    this.hideExternalTooltip();

    const pObj = this.periods.find((p) => p.key === this.activePeriod) || this.periods[0];
    const latestTs = rawLabels[rawLabels.length - 1];
    const cutoffTs = pObj.hours > 0 ? latestTs - pObj.hours * 3600 : 0;

    let startIdx = 0;
    if (cutoffTs > 0) {
      const found = rawLabels.findIndex((ts) => ts >= cutoffTs);
      startIdx = found >= 0 ? found : Math.max(0, rawLabels.length - 48);
    }

    const tools = this.mountEl.querySelector('.chart-actions');
    tools.querySelector('small')?.remove();
    if (this.activeMetric === 'buy_pressure_pct' && !pObj.hours) {
      const first = rawLabels.findIndex((_,i)=>Object.values(itemsMap).some(s=>Number.isFinite(s.buy_pressure_pct?.[i])));
      if (first>=0) {
        startIdx = first;
        const badge = document.createElement('small');
        badge.textContent = 'From ' + new Date(rawLabels[first]*1000).toLocaleDateString();
        tools.prepend(badge);
      }
    }
    const slicedTimestamps = rawLabels.slice(startIdx).map((ts) => Number(ts));
    const xMin = slicedTimestamps[0];
    const xMax = slicedTimestamps[slicedTimestamps.length - 1];
    const spanHrs = (xMax - xMin) / 3600;
    const slicedLabels = slicedTimestamps.map((ts) => {
      const d = new Date(ts * 1000);
      const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      if (spanHrs <= 26) {
        return timeStr;
      }
      const dateStr = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
      return `${dateStr}, ${timeStr}`;
    });

    const isMobile = typeof window !== 'undefined' && window.innerWidth <= 768;
    const maxXTicks = isMobile ? 4 : 7;
    const formatTick = (tsVal) => {
      if (!Number.isFinite(tsVal)) return '';
      const d = new Date(tsVal * 1000);
      if (spanHrs <= 26) {
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      }
      return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    };

    const datasets = [];
    const orderedCodes = this.getAvailableItemCodes();
    for (const code of orderedCodes) {
      const seriesObj = itemsMap[code];
      if (!seriesObj) continue;
      const meta = this.getEntityMeta(code);
      if (!this.customEntities && !this.includeCases && meta.pp === 0) continue;
      const rawSeries = this.resolveItemSeries(seriesObj, meta);
      if (!rawSeries.length) continue;

      const slicedPoints = rawSeries.slice(startIdx).map((v, k) => ({
        x: slicedTimestamps[k],
        y: ((v === 0 && ['hourly_vwap','min_pp','max_pp'].includes(this.activeMetric))) || v === null || v === undefined ? null : Number(v),
      }));

      datasets.push({
        label: meta.name,
        itemCode: code,
        data: slicedPoints,
        borderColor: meta.color,
        backgroundColor: meta.color,
        borderWidth: 1.8,
        pointRadius: 0,
        pointHoverRadius: 4,
        tension: 0.25,
        spanGaps: false,
        hidden: this.hiddenItems.has(code),
      });
    }

    this.currentSlicedLabels = slicedLabels;
    this.currentDatasets = datasets;
    this.updateChipValues(null);

    const canvas = this.mountEl.querySelector('[data-role="canvas"]');
    if (!canvas) return;

    const mDef = this.getActiveMetricDef();
    const yMin = mDef && mDef.yMin !== undefined ? mDef.yMin : undefined;
    const yMax = mDef && mDef.yMax !== undefined ? mDef.yMax : undefined;
    const yStepSize = mDef && mDef.yStepSize !== undefined ? mDef.yStepSize : undefined;

    if (this.chartInstance) {
      this.chartInstance.data.datasets = datasets;
      this.chartInstance.options.scales.x.min = xMin;
      this.chartInstance.options.scales.x.max = xMax;
      this.chartInstance.options.scales.x.afterBuildTicks = (axis) => {
        axis.ticks = buildLinearTimeTicks(axis.min, axis.max, maxXTicks);
      };
      this.chartInstance.options.scales.x.ticks.maxTicksLimit = maxXTicks;
      this.chartInstance.options.scales.x.ticks.callback = (val) => formatTick(val);
      this.chartInstance.options.scales.y.min = yMin;
      this.chartInstance.options.scales.y.max = yMax;
      this.chartInstance.options.scales.y.ticks.stepSize = yStepSize;
      this.chartInstance.options.scales.y.ticks.callback = (v) => this.formatAxisVal(v);
      this.chartInstance.update('none');
      return;
    }

    const refLinePlugin = {
      id: 'metricRefLine',
      beforeDatasetsDraw: (chart) => {
        const activeDef = this.getActiveMetricDef();
        if (!activeDef || activeDef.refLine === undefined) return;
        const yScale = chart.scales.y;
        const area = chart.chartArea;
        if (!yScale || !area) return;
        const y = yScale.getPixelForValue(activeDef.refLine);
        if (y < area.top || y > area.bottom) return;
        const ctx = chart.ctx;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(area.left, y);
        ctx.lineTo(area.right, y);
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
        ctx.setLineDash([5, 4]);
        ctx.stroke();
        ctx.restore();
      },
    };

    const crosshairPlugin = {
      id: 'verticalCrosshair',
      afterDraw: (chart) => {
        if (chart.tooltip?._active && chart.tooltip._active.length) {
          const activePoint = chart.tooltip._active[0];
          const ctx = chart.ctx;
          const x = activePoint.element.x;
          const topY = chart.scales.y.top;
          const bottomY = chart.scales.y.bottom;

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(x, topY);
          ctx.lineTo(x, bottomY);
          ctx.lineWidth = 1;
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
          ctx.setLineDash([4, 4]);
          ctx.stroke();
          ctx.restore();
        }
      },
    };

    this.chartInstance = new window.Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        datasets,
      },
      plugins: [refLinePlugin, crosshairPlugin],
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'index',
          axis: 'x',
          intersect: false,
        },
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
              callback: (val) => formatTick(val),
            },
          },
          y: {
            min: yMin,
            max: yMax,
            grid: { color: 'rgba(255, 255, 255, 0.05)' },
            ticks: {
              color: '#94a3b8',
              stepSize: yStepSize,
              font: { family: 'JetBrains Mono', size: 11 },
              callback: (v) => this.formatAxisVal(v),
            },
          },
        },
      },
    });
  }
}
