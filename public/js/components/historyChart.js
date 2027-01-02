import { bindFullscreen } from './chartActions.js';
import { store } from '../store.js';
import { buildLinearTimeTicks, escapeHtml, exactText, renderItemName } from '../utils/format.js';
import { WIDE } from '../utils/dom.js';
import { change, niceTicks, priceDomain } from '../utils/series.js';
import { PERIODS, lateText, stamp } from '../utils/signals.js';
import {
  dashesOf, defaultCodes, fade, lastOf, logDomain, logTicks, spreadLabels, rankRows, changeOf,
} from '../utils/multiLine.js';

const LABEL_LIMIT = 8;   // More lines than this need the full ranking instead of end labels
const ROW = 22;
const LINK = 14;         // Room between the plot and the ranking for the connecting lines
const MARK = 16;         // Picture of the item at the end of its line, when the names are above the plot
const query = text => typeof matchMedia === 'function' ? matchMedia(text) : { matches: false };
const PHONE = query('(max-width:600px) and (orientation:portrait)');
const PHONE_SIDE = query('(max-width:960px) and (max-height:500px) and (orientation:landscape)');
const SPLIT = query(WIDE);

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
    widget.fit();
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

/**
 * History of many items on one plot. Every line has a button on the right with its name and value.
 * - layout 'rail': all items, ranked from top to bottom.
 * - layout 'labels': a few chosen items, each button sits next to the end of its line. A phone has them above the plot.
 * `state` belongs to the view, so the chosen lines survive a rebuild of the chart.
 * `late` tells whether the history is older than the table because its file did not come.
 */
export class HistoryChartWidget {
  constructor({
    mountEl, title, layout = 'labels', unit = '', metrics = [], defaultMetric = '', includeCases = false,
    yFormatter = v => v, state = {}, late = null,
  }) {
    Object.assign(this, { mountEl, title, layout, unit, metrics, includeCases, yFormatter, state, late });
    state.selected ||= new Set(); // Highlighted lines
    state.shown ||= 'auto';       // 'auto', 'mine', 'all' or a Set picked by hand
    const pref = store.prefs.chartPrefs[title];
    // One period for the history of every screen. `pref.period` is from the time when each had its own.
    this.activePeriod = [store.prefs.historyPeriod, pref?.period].find(key => PERIODS.some(p => p.key === key)) || '24h';
    this.activeMetric = [pref?.metric, defaultMetric].find(key => metrics.some(m => m.key === key)) || metrics[0].key;
    this.historyData = null;
    this.chartInstance = null;
    this.cursor = null;           // Time under the pointer
    this.hovered = null;
    this.rows = new Map();        // code → button
    this.lines = [];
    liveChartWidgets.add(this);
  }

  destroy() {
    this.closeFull?.();
    this.stop?.abort();
    this.chartInstance?.destroy();
    this.chartInstance = null;
    liveChartWidgets.delete(this);
  }

  /** Its place on the page may have another size. On a closed screen there is no size: the lines would slide in from the left later. */
  fit() {
    if (this.mountEl.getClientRects().length) this.chartInstance?.resize();
  }

  setData(historyData) {
    this.chartInstance?.destroy();
    this.chartInstance = null;
    this.historyData = historyData;
    this.renderShell();
    this.updateChart();
  }

  /** Newer snapshot: period, metric, chosen and highlighted lines stay. */
  refreshData(historyData) {
    this.historyData = historyData;
    this.updateChart();
  }

  /** The item open on the screen stands out. One `chosen` by the user is also drawn when the list leaves it out. */
  follow(code = null, chosen = true) {
    const { state } = this;
    if ((state.followed || null) === code && state.chosen === chosen) return;
    if (state.followed !== code) {
      state.selected.delete(state.followed);
      state.asked = false; // Its highlight was not asked for in the chart
    }
    state.followed = code;
    state.chosen = chosen;
    state.dropped = false; // Its box was cleared by hand, so it stays away until another item is chosen
    if (code) state.selected.add(code);
    if (this.historyData) this.updateChart();
  }

  get metric() {
    return this.metrics.find(m => m.key === this.activeMetric);
  }

  series(code) {
    const item = this.historyData?.items?.[code];
    if (!item) return [];
    return this.metric.getSeries?.(item, store.getItemMeta(code)) || item[this.activeMetric] || [];
  }

  /** Items that have this metric, in production line order. */
  codes() {
    const order = Object.values(store.meta?.production_lines || {}).flat();
    const place = code => { const i = order.indexOf(code); return i < 0 ? order.length : i; };
    const cases = this.includeCases && !['total_pp', 'hourly_pp'].includes(this.activeMetric);
    return Object.keys(this.historyData?.items || {})
      .filter(code => cases || store.getItemMeta(code).pp > 0)
      .sort((a, b) => place(a) - place(b));
  }

  mine(codes = this.codes()) {
    return store.prefs.favorites.filter(code => codes.includes(code));
  }

  top(codes = this.codes()) {
    const rank = this.metric.presetSort === 'extreme50' ? v => Math.abs(v - 50) : v => v;
    return defaultCodes(codes, code => lastOf(this.series(code)), rank);
  }

  /** The chosen item joins every list of lines. */
  joins(code) {
    return code === this.state.followed && this.state.chosen && !this.state.dropped;
  }

  /** Lines that cross all the time can be read together only when one of them stands out. */
  get tangled() {
    return !!this.metric.tangled;
  }

  /** Lines for a visitor without own items: a phone has no room for all of them. */
  usual(codes) {
    const few = PHONE.matches || PHONE_SIDE.matches || (this.tangled && !(SPLIT.matches && codes.includes(this.state.followed)));
    return few ? this.top(codes) : codes;
  }

  shownCodes() {
    const codes = this.codes(), { shown } = this.state;
    if (this.layout === 'rail' || shown === 'all') return codes;
    const mine = this.mine(codes);
    const picked = shown instanceof Set ? [...shown]
      : mine.length ? mine : this.usual(codes);
    return codes.filter(code => picked.includes(code) || this.joins(code));
  }

  axisText(v) {
    return exactText(String((this.metric.yFormatter || this.yFormatter)(v)), v);
  }

  valueText(v) {
    return (this.metric.itemFormatter || this.metric.yFormatter || this.yFormatter)(v);
  }

  changeText(v) {
    const text = String(this.valueText(Math.abs(v)));
    return Number(text.replace(/[^\d.]/g, '')) ? (v > 0 ? '+' : '−') + text : '0';
  }

  savePreference() {
    store.save({ chartPrefs: { [this.title]: { metric: this.activeMetric } } });
  }

  /** The period may have been changed on another screen. */
  syncPeriod() {
    const period = store.prefs.historyPeriod;
    if (period === this.activePeriod || !PERIODS.some(p => p.key === period)) return;
    this.activePeriod = period;
    if (this.historyData) this.updateChart();
  }

  renderShell() {
    this.closeFull?.();
    this.stop?.abort();
    this.stop = new AbortController();
    this.rows.clear();
    const rail = this.layout === 'rail';
    const metrics = rail
      ? `<div class="segments" role="group" aria-label="Metric">${this.metrics.map(m =>
        `<button type="button" data-metric="${m.key}">${escapeHtml(m.short || m.label)}</button>`).join('')}</div>`
      : `<select class="multi-metric" name="history_metric" aria-label="Metric">${this.metrics.map(m =>
        `<option value="${m.key}">${escapeHtml(m.label)}</option>`).join('')}</select>`;
    const items = rail
      ? `<div class="segments" role="group" aria-label="Highlight">
          <button type="button" data-light="all"></button><button type="button" data-light="mine">★ Mine</button></div>`
      : `<div class="multi-items"><button type="button" class="action" data-items aria-expanded="false"></button>
          <div class="multi-panel" hidden></div></div>`;
    this.mountEl.innerHTML = `<div class="chart-panel multi-chart is-${this.layout}">
      <div class="multi-top"><div class="chart-title">${escapeHtml(this.title)}</div>
        <span class="multi-note" data-note></span>
        <button type="button" class="action sig-full" data-full></button></div>
      <div class="multi-tools">${metrics}${items}</div>
      <div class="multi-plot"><div class="multi-canvas"><canvas role="img"></canvas></div>
        <div class="multi-rail"></div><p class="multi-empty" hidden></p></div>
      <div class="segments multi-range" role="group" aria-label="Period">${PERIODS.map(p =>
        `<button type="button" data-period="${p.key}">${p.label}</button>`).join('')}</div></div>`;
    this.bindEvents();
    bindFullscreen(this, this.mountEl.querySelector('[data-full]'));
    for (const screen of [PHONE, PHONE_SIDE]) {
      screen.addEventListener?.('change', () => { if (this.historyData) this.updateChart(); }, { signal: this.stop.signal });
    }
  }

  bindEvents() {
    const { signal } = this.stop, $ = selector => this.mountEl.querySelector(selector);
    const on = (el, type, handler) => el?.addEventListener(type, handler, { signal });
    const setMetric = key => {
      this.activeMetric = key;
      this.savePreference();
      this.closePanel?.();
      this.updateChart();
    };
    this.mountEl.querySelectorAll('[data-metric]').forEach(btn => on(btn, 'click', () => setMetric(btn.dataset.metric)));
    on($('.multi-metric'), 'change', e => setMetric(e.target.value));
    this.mountEl.querySelectorAll('[data-period]').forEach(btn => on(btn, 'click', () => {
      this.activePeriod = btn.dataset.period;
      store.save({ historyPeriod: this.activePeriod });
      this.updateChart();
    }));
    this.mountEl.querySelectorAll('[data-light]').forEach(btn => on(btn, 'click', () => {
      if (btn.dataset.light === 'mine' && !this.mine().length) return this.chooseItems();
      this.state.selected = new Set(btn.dataset.light === 'mine' ? this.mine() : []);
      this.state.asked = true;
      this.paint();
    }));
    if ($('[data-items]')) this.bindPanel(on, signal);

    let favorites = store.prefs.favorites.join();
    on(window, 'preferences', () => {
      if (favorites === (favorites = store.prefs.favorites.join())) return;
      if (this.layout === 'rail') this.paint(); else this.updateChart();
    });

    const canvas = $('canvas'), rail = $('.multi-rail');
    const track = e => this.setCursor(e.offsetX);
    on(canvas, 'pointerdown', track);
    on(canvas, 'pointermove', track);
    on(canvas, 'pointerleave', e => { if (e.pointerType === 'mouse') this.setCursor(null); });
    on(document, 'pointerdown', e => { if (this.cursor != null && e.target !== canvas) this.setCursor(null); });

    const hover = code => { if (code !== this.hovered) { this.hovered = code; this.paint(); } };
    const rowOf = e => e.target.closest('[data-line]')?.dataset.line || null;
    on(rail, 'pointerover', e => { if (e.pointerType === 'mouse') hover(rowOf(e)); });
    on(rail, 'pointerleave', () => hover(null));
    on(rail, 'focusin', e => { if (e.target.matches(':focus-visible')) hover(rowOf(e)); });
    on(rail, 'focusout', () => hover(null));
    on(rail, 'click', e => {
      const code = rowOf(e);
      if (!code) return;
      const picked = this.selection();
      if (!picked.delete(code)) picked.add(code);
      this.state.selected = picked;
      this.state.asked = code === this.state.followed;
      this.paint();
    });
  }

  bindPanel(on, signal) {
    const button = this.mountEl.querySelector('[data-items]'), panel = this.mountEl.querySelector('.multi-panel');
    const toggle = open => {
      panel.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
      if (!open) return;
      this.fillPanel(panel);
      this.placePanel(button, panel);
    };
    this.closePanel = () => { if (!panel.hidden) toggle(false); };
    on(button, 'click', () => toggle(panel.hidden));
    // On the document: after a click past the list the focus is not in it any more
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || panel.hidden || !panel.offsetParent) return;
      e.stopPropagation(); // Full screen stays open
      toggle(false);
      button.focus();
    }, { capture: true, signal });
    on(document, 'pointerdown', e => { if (!button.parentElement.contains(e.target)) this.closePanel(); });
    on(panel, 'click', e => {
      const preset = e.target.closest('[data-shown]')?.dataset.shown;
      if (!preset) return;
      if (preset === 'mine' && !this.mine().length) return this.chooseItems();
      this.state.shown = preset;
      this.updateChart();
      this.fillPanel(panel);
      panel.querySelector(`[data-shown=${preset}]`).focus({ preventScroll: true });
    });
    on(panel, 'change', e => {
      const codes = new Set(this.state.shown instanceof Set ? this.state.shown : this.shownCodes());
      if (e.target.checked) codes.add(e.target.value); else codes.delete(e.target.value);
      this.state.dropped = !codes.has(this.state.followed);
      this.state.shown = codes;
      this.updateChart();
      this.markPresets(panel);
    });
  }

  /** The list stays inside the window: above the button when there is more room, and never taller than it. */
  placePanel(button, panel) {
    const box = button.getBoundingClientRect();
    const header = this.closeFull ? 0 : Math.max(0, document.querySelector('.terminal-header')?.getBoundingClientRect().bottom || 0);
    const below = window.innerHeight - box.bottom - 12, above = box.top - header - 12, up = below < 300 && above > below;
    panel.classList.toggle('is-up', up);
    panel.style.maxHeight = `${Math.min(300, up ? above : below)}px`;
  }

  fillPanel(panel) {
    const shown = this.shownCodes();
    const presets = [['mine', '★ Mine'], ['all', 'All']];
    panel.innerHTML = `<div class="segments">${presets.map(([key, label]) =>
      `<button type="button" data-shown="${key}">${label}</button>`).join('')}</div>
      <div class="multi-list">${this.codes().map(code => {
    const meta = store.getItemMeta(code);
    return `<label><input type="checkbox" value="${escapeHtml(code)}" ${shown.includes(code) ? 'checked' : ''}/>
      ${this.icon(code, meta)}<span>${renderItemName(meta)}</span></label>`;
  }).join('')}</div>`;
    this.markPresets(panel);
  }

  markPresets(panel) {
    const codes = this.codes(), shown = this.shownCodes(), mine = this.mine(codes);
    const same = list => {
      const want = codes.filter(code => list.includes(code) || this.joins(code));
      return want.length === shown.length && want.every(code => shown.includes(code));
    };
    const pressed = { mine: mine.length && same(mine), all: same(codes) };
    panel.querySelectorAll('[data-shown]').forEach(btn => btn.setAttribute('aria-pressed', String(!!pressed[btn.dataset.shown])));
    this.markMine(panel.querySelector('[data-shown=mine]'), mine);
  }

  chooseItems() { location.hash = '#favorites'; }

  markMine(button, mine) {
    button.title = mine.length ? '' : 'Choose items in My Market';
  }

  icon(code, meta) {
    return `<img src="${escapeHtml(meta.iconUrl || `assets/${code}.webp`)}" alt="" width="14" height="14"/>`;
  }

  /** Highlighted lines that are on screen now. */
  selection() {
    return new Set(this.lines.map(line => line.code).filter(code => this.state.selected.has(code)));
  }

  /** First index of the active period and a note when a series starts later than the file. */
  start(labels) {
    const { hours } = PERIODS.find(p => p.key === this.activePeriod);
    if (hours) return [labels.findIndex(ts => ts >= labels.at(-1) - hours * 3600), ''];
    if (this.activeMetric !== 'buy_pressure_pct') return [0, ''];
    const items = Object.values(this.historyData.items || {});
    const first = labels.findIndex((_, i) => items.some(item => Number.isFinite(item.buy_pressure_pct?.[i])));
    return first > 0 ? [first, 'From ' + new Date(labels[first] * 1000).toLocaleDateString('en-GB', { month: 'short', day: 'numeric' })] : [0, ''];
  }

  updateChart() {
    const labels = this.historyData?.labels || [], codes = this.codes();
    const [from, note] = labels.length ? this.start(labels) : [0, ''];
    const noZero = ['hourly_vwap', 'min_pp', 'max_pp'].includes(this.activeMetric);
    this.times = labels.slice(from).map(Number);
    this.lines = rankRows(this.shownCodes().map(code => {
      const values = this.series(code).slice(from).map(v => v == null || (v === 0 && noZero) ? null : Number(v));
      return { code, meta: store.getItemMeta(code), values, last: lastOf(values), change: changeOf(values) };
    }));

    // Items differ a thousand times, so equal steps would press the small ones to the bottom
    this.logRange = this.metric.log ? logDomain(this.lines.flatMap(line => line.values)) : null;
    this.note = [note || this.unit, this.logRange && 'log scale'].filter(Boolean).join(' · ');
    const ranked = this.layout === 'rail' || this.lines.length > LABEL_LIMIT;
    const plot = this.mountEl.querySelector('.multi-plot');
    plot.classList.toggle('is-ranked', ranked);
    plot.style.setProperty('--rows', this.lines.length);
    this.ranked = ranked;
    this.stacked = !ranked && PHONE.matches;
    plot.classList.toggle('is-stacked', this.stacked);
    this.hovered = null;
    const problem = !window.Chart ? 'The chart could not load. Reload the page.'
      : !this.lines.length ? 'Choose items to see their history.' : !this.times.length ? 'No history yet.' : '';
    const empty = plot.querySelector('.multi-empty');
    empty.hidden = !problem;
    empty.textContent = problem;
    plot.querySelector('.multi-rail').hidden = !!problem; // Without the plot the names have no places
    this.renderRows();
    this.syncControls(codes);
    if (window.Chart && this.times.length) this.draw();
    this.paint();
    this.fit(); // The plot can be taller or shorter now
  }

  syncControls(codes) {
    const press = (name, value) => this.mountEl.querySelectorAll(`[data-${name}]`).forEach(btn =>
      btn.setAttribute('aria-pressed', String(btn.dataset[name] === value)));
    press('metric', this.activeMetric);
    press('period', this.activePeriod);
    const select = this.mountEl.querySelector('.multi-metric');
    if (select) select.value = this.activeMetric;
    const all = this.mountEl.querySelector('[data-light=all]'), items = this.mountEl.querySelector('[data-items]');
    if (all) all.textContent = `All ${codes.length}`;
    if (items) items.textContent = `Items · ${this.lines.length} ▾`;
  }

  /** Buttons are reused, so the focus stays on the same item. */
  renderRows() {
    const rail = this.mountEl.querySelector('.multi-rail'), focused = document.activeElement;
    const next = new Map(this.lines.map(({ code, meta }) => {
      let row = this.rows.get(code);
      if (!row) {
        row = document.createElement('button');
        row.type = 'button';
        row.className = 'multi-row';
        row.dataset.line = code;
        row.title = meta.name;
        row.style.setProperty('--line', meta.color);
        row.innerHTML = `<i></i>${this.icon(code, meta)}<span>${renderItemName(meta)}</span><b></b><small></small>`;
        row.querySelector('img').onload = () => { if (this.stacked) this.chartInstance?.draw(); };
      }
      return [code, row];
    }));
    this.rows = next;
    rail.replaceChildren(...next.values());
    if (rail.contains(focused) && focused !== document.activeElement) focused.focus({ preventScroll: true });
  }

  /** A logarithmic axis has no zero, its bottom stands for it. */
  endOf(scale, value) { return scale.getPixelForValue(this.logRange ? Math.max(value, scale.min) : value); }

  /** Puts every button next to its place in the plot, or only the picture when the buttons are above it. Runs after each layout of the chart. */
  placeRows(chart) {
    const { top, bottom } = chart.chartArea, count = this.lines.length;
    const height = this.ranked ? (bottom - top) / count : ROW;
    const centers = this.ranked
      ? this.lines.map((_, i) => top + height * (i + 0.5))
      : spreadLabels(this.lines.map(l => l.last == null ? bottom : this.endOf(chart.scales.y, l.last)), this.stacked ? MARK : ROW, top, bottom);
    this.lines.forEach((line, i) => {
      line.y = centers[i];
      const { style } = this.rows.get(line.code);
      style.top = this.stacked ? '' : `${centers[i] - height / 2}px`;
      style.height = this.stacked ? '' : `${height}px`;
    });
  }

  /** Colors, dashes and values. Nothing moves here. */
  paint() {
    const picked = this.selection(), order = Object.values(store.meta?.production_lines || {});
    const dashes = dashesOf(picked, order);
    const strong = code => picked.has(code) || code === this.hovered;
    const soft = picked.size === 1 && picked.has(this.state.followed) && !this.state.asked; // Nobody asked to hide the others
    const auto = soft && !this.state.chosen; // The screen opened its first row by itself
    const quiet = code => !strong(code) && (picked.size > 0 || this.hovered);
    const crowd = this.tangled && this.lines.length > LABEL_LIMIT;
    const others = !soft ? (picked.size ? 0.14 : 0.3) : crowd ? 0.2 : this.state.chosen ? 0.45 : 1;
    for (const line of this.lines) {
      const row = this.rows.get(line.code), { color } = line.meta;
      line.link = fade(color, strong(line.code) ? 0.9 : 0.2);
      line.dash = dashes.get(line.code) || [];
      row.setAttribute('aria-pressed', String(picked.has(line.code)));
      row.classList.toggle('is-dim', picked.size > 0 && !soft && !strong(line.code));
      row.classList.toggle('is-dashed', line.dash.length > 0);
      if (line.dataset) {
        Object.assign(line.dataset, {
          borderColor: quiet(line.code) ? fade(color, others) : color,
          borderWidth: line.code === this.hovered ? 3 : picked.has(line.code) ? 2.2 : 1.6,
          borderDash: line.dash,
          order: line.code === this.hovered ? 0 : picked.has(line.code) ? 1 : 2,
        });
      }
    }
    if (this.layout === 'rail') {
      const mine = this.mine();
      const isMine = !auto && picked.size > 0 && picked.size === mine.length && mine.every(code => picked.has(code));
      const button = this.mountEl.querySelector('[data-light=mine]');
      button.setAttribute('aria-pressed', String(isMine));
      this.mountEl.querySelector('[data-light=all]').setAttribute('aria-pressed', String(!picked.size || auto));
      this.markMine(button, mine);
    }
    this.chartInstance?.update('none');
    this.showValues();
  }

  setCursor(x) {
    const chart = this.chartInstance;
    if (!chart || !this.times.length) return;
    let time = null;
    if (x != null) {
      const at = chart.scales.x.getValueForPixel(x);
      time = this.times.reduce((best, ts) => Math.abs(ts - at) < Math.abs(best - at) ? ts : best);
    }
    if (time === this.cursor) return;
    this.cursor = time;
    this.showValues();
    chart.draw();
  }

  /** Values at the cursor, or the latest ones. The order of the rows stays. */
  showValues() {
    const at = this.cursor == null ? -1 : this.times.indexOf(this.cursor);
    if (at < 0) this.cursor = null;
    for (const { code, values, last, change: total } of this.lines) {
      const value = at < 0 ? last : values[at] ?? null;
      const moved = at < 0 ? total : value == null ? null : changeOf(values.slice(0, at + 1));
      const [text, delta] = [this.rows.get(code).querySelector('b'), this.rows.get(code).querySelector('small')];
      text.textContent = value == null ? '—' : this.valueText(value);
      delta.textContent = moved == null ? '' : this.changeText(moved);
      delta.className = this.layout !== 'rail' || delta.textContent === '0' ? '' : moved > 0 ? 'text-buy' : 'text-sell';
    }
    const note = this.mountEl.querySelector('[data-note]'), late = at < 0 && this.late?.();
    note.classList.toggle('is-moment', at >= 0);
    note.classList.toggle('is-late', !!late);
    note.textContent = at >= 0 ? stamp(this.cursor) : late ? lateText(this.historyData.labels.at(-1)) : this.note;
  }

  domain() {
    const { yMin, yMax } = this.metric;
    if (this.logRange) return this.logRange;
    if (yMin !== undefined) return [yMin, yMax];
    const range = priceDomain(this.lines.flatMap(line => { const { lo, hi } = change(line.values); return [lo, hi]; }));
    if (!range) return [0, 1];
    const pad = (range[1] - range[0]) * 0.04;
    return [range[0] >= 0 ? Math.max(0, range[0] - pad) : range[0] - pad, range[1] + pad];
  }

  draw() {
    const [min, max] = this.domain(), times = this.times;
    const short = times.at(-1) - times[0] <= 26 * 3600;
    const datasets = this.lines.map(line => line.dataset = {
      label: line.meta.name,
      data: line.values.map((y, i) => ({ x: times[i], y: this.logRange && y != null ? Math.max(y, min) : y })),
      pointRadius: 0,
      pointHoverRadius: 0,
      tension: 0,
      spanGaps: false,
    });
    const x = {
      type: 'linear', min: times[0], max: times.at(-1),
      afterBuildTicks: axis => {
        const width = axis.width || axis.maxWidth, at = ts => (ts - axis.min) / (axis.max - axis.min) * width;
        axis.ticks = buildLinearTimeTicks(axis.min, axis.max, width < 280 ? 4 : width < 420 ? 5 : 7).filter(t => at(t.value) > 18 && at(t.value) < width - 18);
      },
      afterFit: axis => { axis.height = 24; },
      border: { display: false },
      grid: { display: false },
      ticks: {
        color: '#8b98b0', maxRotation: 0, font: { family: 'Inter, sans-serif', size: 11 },
        callback: ts => {
          const d = new Date(ts * 1000);
          return short ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
            : d.toLocaleDateString('en-GB', { month: 'short', day: 'numeric' });
        },
      },
    };
    const y = {
      type: this.logRange ? 'logarithmic' : 'linear', min, max,
      afterBuildTicks: axis => {
        if (this.logRange) {
          axis.ticks = logTicks(axis.min, axis.max).map(value => ({ value }));
          return;
        }
        const sets = [4, 5, 6, 7].map(count => niceTicks(axis.min, axis.max, count).ticks);
        const off = ticks => Math.abs(ticks.length - 4.5);
        axis.ticks = sets.reduce((best, ticks) => off(ticks) <= off(best) ? ticks : best).map(value => ({ value }));
      },
      border: { display: false },
      grid: { color: 'rgba(255,255,255,.06)', drawTicks: false },
      ticks: {
        mirror: true, padding: 0, labelOffset: -8, z: 1, color: '#a9b4c8', autoSkip: false,
        showLabelBackdrop: true, backdropColor: 'rgba(13,18,29,.88)', backdropPadding: { x: 3, y: 1 },
        font: { family: 'Inter, sans-serif', size: 11 }, callback: v => this.axisText(v),
      },
    };
    const padding = { top: 16, right: this.stacked ? MARK + 8 : LINK };
    this.mountEl.querySelector('canvas').setAttribute('aria-label', `${this.title}, ${this.metric.label}: ${this.lines.length} items`);
    if (this.chartInstance) {
      this.chartInstance.data.datasets = datasets;
      this.chartInstance.options.scales = { x, y };
      this.chartInstance.options.layout.padding = padding;
      return; // paint() follows and updates once
    }
    this.chartInstance = new window.Chart(this.mountEl.querySelector('canvas').getContext('2d'), {
      type: 'line',
      data: { datasets },
      plugins: [{ id: 'multiLine', afterLayout: chart => this.placeRows(chart), beforeDatasetsDraw: chart => this.drawRefLine(chart), afterDraw: chart => this.drawLinks(chart) }],
      options: {
        responsive: true,
        maintainAspectRatio: false,
        events: [], // The widget follows the pointer itself
        layout: { padding },
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: { x, y },
      },
    });
  }

  drawRefLine({ ctx, chartArea: area, scales }) {
    if (this.metric.refLine === undefined) return;
    const y = scales.y.getPixelForValue(this.metric.refLine);
    this.stroke(ctx, 'rgba(148,163,184,.4)', [5, 4], [[area.left, y], [area.right, y]]);
  }

  drawLinks({ ctx, chartArea: area, scales }) {
    for (const { code, last, y, link } of this.lines) {
      if (last == null || y == null) continue;
      this.stroke(ctx, link, [], [[area.right, this.endOf(scales.y, last)], [area.right + (this.stacked ? 7 : LINK), y]]);
      if (this.stacked) this.drawMark(ctx, this.rows.get(code), area.right + 8, y - MARK / 2);
    }
    if (this.cursor == null) return;
    const x = scales.x.getPixelForValue(this.cursor);
    this.stroke(ctx, 'rgba(214,222,239,.55)', [], [[x, area.top], [x, area.bottom]]);
  }

  drawMark(ctx, row, x, y) {
    const img = row.querySelector('img');
    if (!img.complete || !img.naturalWidth) return;
    ctx.save();
    ctx.globalAlpha = row.classList.contains('is-dim') ? 0.3 : 1;
    ctx.drawImage(img, x, y, MARK, MARK);
    ctx.restore();
  }

  stroke(ctx, color, dash, [from, to]) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(...from);
    ctx.lineTo(...to);
    ctx.lineWidth = 1;
    ctx.strokeStyle = color;
    ctx.setLineDash(dash);
    ctx.stroke();
    ctx.restore();
  }
}
