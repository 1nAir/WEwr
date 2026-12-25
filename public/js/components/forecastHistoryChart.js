import { signalPlot } from './signalPlot.js';
import { bindFullscreen } from './chartActions.js';
import { itemMenu } from './itemMenu.js';
import { store } from '../store.js';
import { WIDE, refocus, syncParams } from '../utils/dom.js';
import { escapeHtml } from '../utils/format.js';
import { midText, tierArrow, tierWord } from '../utils/series.js';
import {
  PERIODS, describeSignal, findMark, momentsOf, periodFor, rowsFor, signalCounter, signalList, spreadText, stamp, stepSignal, verdictOf,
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
    const params = new URLSearchParams(location.hash.split('?')[1]);
    const named = ['item', 'horizon', 'period'].filter(name => params.has(name));
    syncParams({ ts: null, ...Object.fromEntries(named.map(name => [name, this[name]])) });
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
        ${itemMenu({ name: 'signal_item', value: this.item, groups: [{ codes }] })}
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
    find('.item-menu').onchange = e => this.selectItem(e.target.value);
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
    if (focused) refocus(find(`[data-fhc="${focused}"]`));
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

  readout({ ts, missing, mid, ticks, tier }) {
    const box = this.mountEl.querySelector('.sig-readout');
    const [time, price, signal] = box.children;
    time.textContent = stamp(ts);
    price.innerHTML = missing ? 'No data at this time' : `Price <b>${midText(mid)}</b>${spreadText(mid, ticks)}`;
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
    // A volume spike links to a moment without a signal
    const lost = this.historyData.labels.includes(this.lost) ? 'No signal started or ended at this time' : 'Signal details unavailable';
    panel.innerHTML = this.lost ? `<p>${lost}</p>` : html;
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
      const verdicts = extra.verdicts?.[item]?.[horizon] || [];
      const moments = extra.moments?.[item]?.[horizon] || [];
      rows = (extra.items[item]?.[horizon] || []).map((row, i) => [...row, verdicts[i], moments[i]]);
    } catch (error) {
      if (!current()) return;
      const why = error?.code === 'SNAPSHOT_CHANGED' ? '<p>A newer snapshot is being published. Try again in a moment.</p>' : '';
      this.renderResult(why + '<button type="button" class="action">Retry signal details</button>')
        .querySelector('button').onclick = () => this.inspect();
      return;
    }
    this.showResult(rowsFor(rows, mark, this.marks()));
  }

  /** How often a trade paid when it started at any time while the signal was on, not only at its first arrow. */
  anyMoment(row) {
    const now = this.historyData.labels.at(-1), found = momentsOf(row, now);
    if (!found) return '';
    const { share, paid, on, open, from, to, parts } = found, percent = Math.round(share * 100) + '%';
    const key = [[1, `paid within ${this.horizon}`], [0, 'did not'], [2, open ? 'too early' : 'no data']].filter(([state]) => parts.some(p => p.state === state));
    return `<p class="any-moment">A trade at any moment while it ${on ? 'is' : 'was'} on ${open ? 'has paid' : 'paid'} <b class="${paid ? 'text-buy' : ''}">${percent}</b> of the time${open ? ' so far' : ''}.</p>
      <div class="any-bar" aria-hidden="true">${parts.map(p => `<i data-state="${p.state}" style="left:${p.left.toFixed(2)}%;width:${p.width.toFixed(2)}%"></i>`).join('')}</div>
      <div class="any-ends"><span>${stamp(from)}</span><span>${on ? 'now' : stamp(to)}</span></div>
      <div class="any-key" aria-hidden="true">${key.map(([state, label]) => `<span><i data-state="${state}"></i>${label}</span>`).join('')}</div>`;
  }

  showResult(rows) {
    const line = (label, value) => `<div class="perf-row"><span>${label}</span><span>${value}</span></div>`;
    const body = rows.map(row => {
      const [t, , , mid, , , , , , , , , , , parent] = row, verdict = verdictOf(row);
      const { title, outcome, tone: color, path } = describeSignal(row, this.horizon, this.historyData.labels.at(-1));
      return `<article><strong>${title}</strong><p class="sig-outcome ${color}">${outcome}</p>
        ${path ? `<p>${path}</p>` : ''}${this.anyMoment(row)}
        <div class="sig-facts" ${this.details ? '' : 'hidden'}>${line('Issued', stamp(t))}${line('Price at start', midText(mid))}
          ${parent != null && parent !== t ? line('Series started', stamp(parent)) : ''}
          ${verdict?.bestAt ? line('Best moment', stamp(verdict.bestAt)) : ''}${verdict?.faded ? line('Signal faded', stamp(verdict.faded)) : ''}
          ${verdict?.until ? line('Judged until', stamp(verdict.until)) : ''}</div></article>`;
    }).join('') || '<p>Signal details unavailable</p>';
    const panel = this.renderResult(`<button type="button" class="action sig-close" data-fhc="close" aria-label="Close signal details">×</button>${body}
      <button type="button" class="sig-more" data-fhc="more" aria-expanded="${this.details}">Details</button>
      <div class="sig-facts" ${this.details ? '' : 'hidden'}>
        <div class="segments" role="group" aria-label="Signals to step through"><button type="button" data-all="" aria-pressed="${!this.all}">Strong</button>
          <button type="button" data-all="1" aria-pressed="${this.all}">All signals</button></div>
        <small>Moves use the middle of Bid and Ask and count when they last for two updates. “After the spread” means a trade at market prices, without your own orders. A trade at any moment paid when it made 0.5% or more after the spread.</small></div>`);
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
