import { signalPlot } from './signalPlot.js';
import { bindFullscreen } from './chartActions.js';
import { store } from '../store.js';
import { WIDE } from '../utils/dom.js';
import { escapeHtml } from '../utils/format.js';
import { midText, tierArrow, tierWord } from '../utils/series.js';
import {
  PERIODS, describeSignal, findMark, periodFor, rowsFor, signalCounter, signalList, stamp, stepSignal,
} from '../utils/signals.js';

const tone = tier => tier > 0 ? 'text-buy' : tier < 0 ? 'text-sell' : 'text-muted';

/**
 * Price and signal of one item, with the result of a selected signal below.
 * One instance serves the screen for its whole life: `mountAt` moves it to a new place.
 */
export class ForecastHistoryChart {
  constructor({ item = null, period = '3d', horizon = '24h', onHistory, onStateChange = null }) {
    Object.assign(this, { item, period, horizon, onHistory, onStateChange });
    this.title = 'Signal history';
    this.mark = null;       // Selected signal: [ts, kind, tier, mid] of this item and horizon
    this.lost = null;       // Linked time that has no signal in the history
    this.all = false;       // The arrows walk through every signal, not only strong ones
    this.details = false;
    this.historyData = null;
  }

  mountAt(mountEl, historyData, fallback = null) {
    this.closeFull?.();
    this.plot?.destroy();
    this.mountEl = mountEl;
    this.setData(historyData, fallback);
  }

  destroy() {
    this.closeFull?.();
    this.plot?.destroy();
    this.token = null;
  }

  /** Fresh data keeps the item, the period and the selected signal. */
  setData(historyData, fallback = null) {
    this.historyData = historyData;
    const codes = this.codes();
    if (!codes.includes(this.item)) this.item = codes.includes(fallback) ? fallback : codes[0] || null;
    this.renderShell();
    this.updateChart();
    if (this.mark) this.inspect();
  }

  codes() {
    const known = Object.keys(this.historyData?.items || {});
    const lines = Object.values(store.meta?.production_lines || {}).flat();
    const place = code => { const i = lines.indexOf(code); return i < 0 ? lines.length : i; };
    return known.sort((a, b) => place(a) - place(b));
  }

  marks() {
    return this.historyData?.items?.[this.item]?.['m' + this.horizon.slice(0, -1)] || [];
  }

  changed() {
    this.onStateChange?.({ item: this.item, period: this.period, horizon: this.horizon });
  }

  remember() {
    store.save({ chartPrefs: { ...store.prefs.chartPrefs, signals: { period: this.period, horizon: this.horizon } } });
    this.changed();
    // The period does not touch the selected signal, so its link stays valid.
    if (!this.mark) this.syncUrl();
  }

  /** A reload must open what is on screen now, not the link it started from. */
  syncUrl() {
    const [path, query] = location.hash.split('?');
    const params = new URLSearchParams(query);
    params.delete('ts');
    for (const name of ['item', 'horizon', 'period']) if (params.has(name)) params.set(name, this[name]);
    const next = path + (params.size ? '?' + params : '');
    if (next !== location.hash) history.replaceState(null, '', next);
  }

  forget() {
    this.mark = this.lost = null;
    this.token = null;
  }

  selectItem(code) {
    if (code === this.item || !this.codes().includes(code)) return;
    this.forget();
    this.item = code;
    this.syncUrl();
    this.changed();
    this.renderShell();
    this.updateChart();
  }

  setPeriod(period) {
    this.period = period;
    this.updateChart();
  }

  /** Opens a link, `ts` is optional. The address already says all of this, so it stays as it is. */
  jump({ item, horizon, ts, period }) {
    this.forget();
    if (this.codes().includes(item)) this.item = item;
    this.horizon = horizon;
    this.period = period;
    if (ts) {
      this.mark = findMark(this.marks(), ts);
      if (!this.mark) this.lost = ts;
      this.period = periodFor(ts, this.historyData.labels.at(-1), this.period);
    }
    this.changed();
    this.renderShell();
    this.updateChart();
    if (this.mark) this.inspect();
    this.mountEl.scrollIntoView({ block: matchMedia(WIDE).matches ? 'nearest' : 'start' });
  }

  select(mark) {
    this.lost = null;
    this.mark = mark;
    this.syncUrl();
    this.plot?.select(mark);
    this.updateNav();
    this.inspect();
  }

  renderShell() {
    const focused = this.mountEl.contains(document.activeElement) ? document.activeElement.dataset.fhc : null;
    this.closeFull?.();
    this.plot?.destroy();
    this.plot = null;
    const codes = this.codes();
    if (!codes.length || !this.historyData.labels.length) {
      this.mountEl.innerHTML = '<div class="chart-panel"><p class="text-muted">Signal history appears after the next update.</p></div>';
      return;
    }
    const pill = (kind, value, label, on) =>
      `<button type="button" data-fhc="${kind}-${value}" data-${kind}="${value}" aria-pressed="${on}">${label}</button>`;
    this.mountEl.innerHTML = `<div class="chart-panel sig-chart">
      <div class="sig-top">
        <label class="item-pick"><img src="assets/${encodeURIComponent(this.item)}.webp" alt="" width="20" height="20">
          <select data-fhc="item" aria-label="Item">${codes.map(code =>
            `<option value="${escapeHtml(code)}" ${code === this.item ? 'selected' : ''}>${escapeHtml(store.getItemMeta(code).name)}</option>`).join('')}</select></label>
        <div class="segments" role="group" aria-label="Signal model">${['6h', '24h'].map(h => pill('horizon', h, h, h === this.horizon)).join('')}</div>
        <button type="button" class="action sig-full" data-fhc="full"></button>
      </div>
      <div class="sig-readout"><time></time><span></span><b></b></div>
      <div class="history-plot"></div>
      <div class="sig-range">
        <div class="segments" role="group" aria-label="Period">${PERIODS.map(p => pill('period', p.key, p.label, p.key === this.period)).join('')}</div>
        <div class="sig-nav"><button type="button" class="action" data-fhc="prev" aria-label="Previous signal">‹</button>
          <span aria-live="polite"></span><button type="button" class="action" data-fhc="next" aria-label="Next signal">›</button></div>
      </div>
      <div class="sig-result" aria-live="polite"></div></div>`;
    const find = q => this.mountEl.querySelector(q);
    find('select').onchange = e => this.selectItem(e.target.value);
    this.mountEl.querySelectorAll('[data-horizon]').forEach(el => el.onclick = () => {
      if (el.dataset.horizon === this.horizon) return;
      this.forget();
      this.horizon = el.dataset.horizon;
      this.remember();
      this.updateChart();
    });
    this.mountEl.querySelectorAll('[data-period]').forEach(el => el.onclick = () => {
      this.setPeriod(el.dataset.period);
      this.remember();
    });
    find('[data-fhc=prev]').onclick = () => this.step(-1);
    find('[data-fhc=next]').onclick = () => this.step(1);
    bindFullscreen(this, find('.sig-full'));
    if (focused) find(`[data-fhc="${focused}"]`)?.focus({ preventScroll: true });
  }

  updateChart() {
    const box = this.mountEl.querySelector('.history-plot');
    if (!box) return;
    for (const kind of ['horizon', 'period']) this.mountEl.querySelectorAll(`[data-${kind}]`).forEach(el =>
      el.setAttribute('aria-pressed', String(el.dataset[kind] === this[kind])));
    if (this.mark) this.mark = this.marks().find(m => m[0] === this.mark[0] && m[1] === this.mark[1]) || null;
    this.plot = signalPlot(box, this.historyData, this.item, this.horizon, PERIODS.find(p => p.key === this.period).hours, {
      selected: this.mark,
      onCursor: point => this.readout(point),
      onSelect: mark => this.select(mark),
    });
    if (this.lost) this.plot?.goTo(this.lost);
    this.updateNav();
    if (!this.mark) this.renderResult();
  }

  readout({ ts, missing, mid, tier }) {
    const box = this.mountEl.querySelector('.sig-readout');
    const [time, price, signal] = box.children;
    time.textContent = stamp(ts);
    price.innerHTML = missing ? 'No data at this time' : `Price <b>${midText(mid)}</b>`;
    signal.className = tone(tier);
    signal.textContent = missing || tier == null ? '' : tierArrow(tier);
    signal.title = missing || tier == null ? '' : tierWord(tier);
    if (this.plot && !this.mark) this.updateNav();
  }

  signals() {
    return signalList(this.marks(), this.plot.from, this.all);
  }

  updateNav() {
    if (!this.plot) return;
    const found = this.signals(), at = this.mark?.[0] ?? this.plot.cursorTime();
    this.mountEl.querySelector('.sig-nav span').textContent = signalCounter(found, this.mark);
    this.mountEl.querySelector('[data-fhc=prev]').disabled = !stepSignal(found.list, at, -1);
    this.mountEl.querySelector('[data-fhc=next]').disabled = !stepSignal(found.list, at, 1);
  }

  step(direction) {
    const mark = stepSignal(this.signals().list, this.mark?.[0] ?? this.plot.cursorTime(), direction);
    if (mark) this.select(mark);
  }

  renderResult(html = '') {
    const panel = this.mountEl.querySelector('.sig-result');
    panel.innerHTML = this.lost ? '<p>Signal details unavailable</p>' : html;
    return panel;
  }

  async inspect() {
    const mark = this.mark, token = this.token = Symbol(), { item, horizon } = this;
    const current = () => token === this.token && this.mountEl.isConnected;
    // The previous result stays readable until the next one is ready.
    if (!this.mountEl.querySelector('.sig-result').firstChild) this.renderResult('<p>Loading signal…</p>');
    let rows;
    try {
      const [base, extra] = await store.paired('analytics_history.json', 'signal_performance.json', this.historyData, {
        onRetry: () => { if (current()) this.renderResult('<p>Snapshot is updating…</p>'); },
      });
      if (!current()) return;
      if (base !== this.historyData) {
        this.historyData = base;
        this.onHistory?.(base);
        this.updateChart();
        if (!this.mark) return;
      }
      rows = extra.items[item]?.[horizon] || [];
    } catch (error) {
      if (!current()) return;
      const why = error?.code === 'SNAPSHOT_CHANGED' ? '<p>A newer snapshot is being published. Try again in a moment.</p>' : '';
      this.renderResult(why + '<button type="button" class="action">Retry signal details</button>')
        .querySelector('button').onclick = () => this.inspect();
      return;
    }
    this.showResult(rowsFor(rows, mark, this.marks()));
  }

  showResult(rows) {
    const line = (label, value) => `<div class="perf-row"><span>${label}</span><span>${value}</span></div>`;
    const body = rows.map(row => {
      const [t, , , mid, , , , , , ht, , lt, , , parent] = row;
      const { title, outcome, tone: color, path, late } = describeSignal(row, this.horizon);
      return `<article><strong>${title}</strong><p class="sig-outcome ${color}">${outcome}</p>
        ${path ? `<p>${path}</p>` : ''}${late ? `<p>${late}</p>` : ''}
        <div class="sig-facts" ${this.details ? '' : 'hidden'}>${line('Issued', stamp(t))}${line('Price at start', midText(mid))}
          ${parent != null && parent !== t ? line('Series started', stamp(parent)) : ''}
          ${ht ? line('Best moment', stamp(ht)) : ''}${lt ? line('Worst moment', stamp(lt)) : ''}</div></article>`;
    }).join('') || '<p>Signal details unavailable</p>';
    const panel = this.renderResult(`<button type="button" class="action sig-close" data-fhc="close" aria-label="Close signal details">×</button>${body}
      <button type="button" class="sig-more" data-fhc="more" aria-expanded="${this.details}">Details</button>
      <div class="sig-facts" ${this.details ? '' : 'hidden'}>
        <div class="segments" role="group" aria-label="Signals to step through"><button type="button" data-all="" aria-pressed="${!this.all}">Strong</button>
          <button type="button" data-all="1" aria-pressed="${this.all}">All signals</button></div>
        <small>Moves use the middle of Bid and Ask. The spread is not included.</small></div>`);
    panel.querySelector('.sig-close').onclick = () => {
      this.forget();
      this.syncUrl();
      this.plot.select(null);
      this.updateNav();
      this.renderResult();
      this.plot.focus();
    };
    panel.querySelector('.sig-more').onclick = e => {
      this.details = !this.details;
      e.currentTarget.setAttribute('aria-expanded', String(this.details));
      panel.querySelectorAll('.sig-facts').forEach(el => { el.hidden = !this.details; });
    };
    panel.querySelectorAll('[data-all]').forEach(el => el.onclick = () => {
      this.all = !!el.dataset.all;
      panel.querySelectorAll('[data-all]').forEach(b => b.setAttribute('aria-pressed', String(b === el)));
      this.updateNav();
    });
  }
}
