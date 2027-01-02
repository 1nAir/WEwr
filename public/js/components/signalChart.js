import { signalPlot } from './signalPlot.js';
import { bindFullscreen } from './chartActions.js';
import { itemMenu } from './itemMenu.js';
import { store } from '../store.js';
import { signalsOf, spreadRow } from '../contracts.js';
import { WIDE, refocus, syncParams } from '../utils/dom.js';
import { arrowText, midText, strengthText, tone } from '../utils/series.js';
import {
  PERIODS, ROOMS, changeText, countedOf, dealOf, extremesOf, lateText, momentsOf, outcomeOf, periodFor, rangeStart, signalAt, signalCounter, spreadText, stamp, stepSignal, tradeOf,
} from '../utils/signals.js';

/**
 * Price and signals of one item, with the result of a selected signal below.
 * One instance serves the screen for its whole life: `mountAt` moves it to a new place.
 * `late` tells whether the history is older than the screen because its file did not come.
 */
export class SignalChart {
  constructor({ item = null, period = '3d', onStateChange = null, late = null }) {
    Object.assign(this, { item, period, onStateChange, late });
    this.title = 'Signal history';
    this.chosen = null;     // Selected signal of this item
    this.linked = null;     // Time of a link: the start of a signal or any other moment
    this.details = false;
    this.historyData = null;
  }

  mountAt(mountEl, historyData, fallback = null) {
    if (mountEl !== this.mountEl) this.destroy(); // In the same place full screen stays open
    this.mountEl = mountEl;
    this.setData(historyData, fallback);
  }

  destroy() {
    this.closeFull?.();
    this.plot?.destroy();
  }

  /** Fresh data keeps the item, the period and the selected signal while it is on the chart. */
  setData(historyData, fallback = null) {
    this.historyData = historyData;
    const codes = this.codes();
    if (!codes.includes(this.item)) this.item = codes.includes(fallback) ? fallback : codes[0] || null;
    if (!this.mountEl.querySelector('.sig-chart') || this.shell !== this.item + codes) this.renderShell();
    this.dropGone();
    this.updateChart();
  }

  codes() {
    const known = Object.keys(this.historyData?.items || {});
    const lines = Object.values(store.meta?.production_lines || {}).flat();
    const place = code => { const i = lines.indexOf(code); return i < 0 ? lines.length : i; };
    return known.sort((a, b) => place(a) - place(b));
  }

  changed() {
    this.onStateChange?.({ item: this.item, period: this.period });
  }

  /** A reload must open what is on screen now, not the link it started from. */
  syncUrl() {
    const params = new URLSearchParams(location.hash.split('?')[1]);
    const named = ['item', 'period'].filter(name => params.has(name));
    syncParams({ ts: null, horizon: null, ...Object.fromEntries(named.map(name => [name, this[name]])) });
  }

  forget() {
    this.chosen = this.linked = null;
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
    this.dropGone();
    this.updateChart();
  }

  get hours() { return PERIODS.find(p => p.key === this.period).hours; }

  /** A signal or a moment that is not on the chart after a new period or fresh data closes: its card would tell about nothing there. */
  dropGone() {
    const { labels } = this.historyData;
    if (!labels.length) return;
    this.findChosen();
    const until = this.chosen ? this.chosen.end : this.early ? null : this.linked, from = rangeStart(labels, this.hours);
    if (!until || until >= from) return;
    this.forget();
    if (this.plot?.held()?.ts < from) this.plot.select(null); // The cursor stood there too
    if (this.mountEl.getClientRects().length) this.syncUrl(); // Another screen has its own address
  }

  close() {
    this.forget();
    this.syncUrl();
    this.plot.select(null);
    this.updateNav();
    this.renderResult();
  }

  /** Opens a link, `ts` is optional: the start of a signal or any moment. The address already says all of this. */
  jump({ item, ts, period }) {
    this.forget();
    if (this.codes().includes(item)) this.item = item;
    this.period = period;
    if (ts) {
      this.linked = ts;
      this.findChosen();
      this.period = periodFor(this.chosen?.start ?? ts, this.historyData.labels.at(-1), this.period);
    }
    this.changed();
    this.renderShell();
    this.updateChart();
    this.mountEl.scrollIntoView({ block: matchMedia(WIDE).matches ? 'nearest' : 'start' });
  }

  /** The link is newer than this history: a table and its chart come from different files. */
  get early() { return this.linked > this.historyData.labels.at(-1); }

  /** The same signal in the newer file, or the one of the link when it was not there before. */
  findChosen() {
    const signals = signalsOf(this.historyData, this.item);
    this.chosen = this.chosen ? signals.find(s => s.start === this.chosen.start) || null
      : this.linked && !this.early ? signalAt(signals, this.linked) : null;
  }

  select(signal) {
    this.linked = null;
    this.chosen = signal;
    this.syncUrl();
    this.plot?.select(signal);
    this.updateNav();
    this.renderResult();
  }

  renderShell() {
    const focused = this.mountEl.contains(document.activeElement) ? document.activeElement.dataset.fhc : null, full = !!this.closeFull;
    this.closeFull?.();
    this.plot?.destroy();
    this.plot = null;
    const codes = this.codes();
    this.shell = this.item + codes;
    if (!codes.length || !this.historyData.labels.length) {
      this.mountEl.innerHTML = '<div class="chart-panel"><p class="text-muted">Signal history appears after the next update.</p></div>';
      return;
    }
    this.mountEl.innerHTML = `<div class="chart-panel sig-chart">
      <div class="sig-top">
        ${itemMenu({ name: 'signal_item', value: this.item, groups: [{ codes }] })}<span class="sig-late"></span>
        <button type="button" class="action sig-full" data-fhc="full"></button>
      </div>
      <div class="sig-readout"><time></time><span></span><b></b></div>
      <div class="history-plot"></div>
      <div class="sig-range">
        <div class="segments" role="group" aria-label="Period">${PERIODS.map(p =>
          `<button type="button" data-fhc="period-${p.key}" data-period="${p.key}" aria-pressed="${p.key === this.period}">${p.label}</button>`).join('')}</div>
        <div class="sig-nav"><button type="button" class="action" data-fhc="prev" aria-label="Previous signal">‹</button>
          <span aria-live="polite"></span><button type="button" class="action" data-fhc="next" aria-label="Next signal">›</button></div>
      </div>
      <div class="sig-result" aria-live="polite"></div></div>`;
    const find = q => this.mountEl.querySelector(q);
    find('.item-menu').onchange = e => this.selectItem(e.target.value);
    this.mountEl.querySelectorAll('[data-period]').forEach(el => el.onclick = () => {
      this.setPeriod(el.dataset.period);
      store.save({ chartPrefs: { signals: { period: this.period } } });
      this.changed();
      // The period does not touch the selected signal, so its link stays valid.
      if (!this.chosen) this.syncUrl();
    });
    find('[data-fhc=prev]').onclick = () => this.step(-1);
    find('[data-fhc=next]').onclick = () => this.step(1);
    bindFullscreen(this, find('.sig-full'));
    if (full) find('.sig-full').click(); // Another item was chosen there
    if (focused) refocus(find(`[data-fhc="${focused}"]`));
  }

  updateChart() {
    const box = this.mountEl.querySelector('.history-plot');
    if (!box) return;
    this.mountEl.querySelectorAll('[data-period]').forEach(el => el.setAttribute('aria-pressed', String(el.dataset.period === this.period)));
    this.findChosen();
    this.plot = signalPlot(box, this.historyData, this.item, this.hours, {
      selected: this.chosen,
      onCursor: point => this.readout(point),
      onSelect: signal => this.select(signal),
    });
    // A volume spike can be inside of a signal, the cursor stands on the spike until the user moves it
    if (this.linked >= this.plot?.from && !this.plot.resumed && !this.early && this.linked !== this.chosen?.start) this.plot.goTo(this.linked);
    this.updateNav();
    this.renderResult();
    this.markLate();
  }

  markLate() {
    const box = this.mountEl?.querySelector('.sig-late');
    if (box) box.textContent = this.late?.() ? lateText(this.historyData.labels.at(-1)) : '';
  }

  /** The sample under the cursor. At rest it is where the price came to in the selected signal, the same as its line. */
  readout({ ts, missing, mid, ticks, level, waits, rest, line }) {
    const box = this.mountEl.querySelector('.sig-readout'), s = rest && Number.isFinite(this.chosen?.last) && this.chosen;
    const [time, price, signal] = box.children, spread = spreadText(mid, ticks), [change, color] = s ? changeText(s.last * s.side, s.side) : [];
    time.textContent = stamp(ts);
    // The two prices can be missing among old thinned samples, the result is always known
    const prices = line ? `<b>${line.map(([, value]) => midText(value)).join(' → ')}</b>` : `From <b>${midText(s?.price)}</b>`;
    price.innerHTML = s ? `${prices} · <b class="${color || 'text-muted'}">${change}</b>`
      : missing ? 'No data at this time' : `Price <b>${midText(mid)}</b>${spread && ` · spread ${spread}`}`;
    signal.className = waits ? 'text-muted' : tone(level);
    signal.textContent = level == null ? '' : waits ? 'quiet' : arrowText(level);
    signal.title = level == null ? '' : waits ? 'Quiet signal' : strengthText(level);
    if (this.plot && !this.chosen) this.updateNav();
  }

  updateNav() {
    if (!this.plot) return;
    const { signals } = this.plot, at = this.chosen?.start ?? this.plot.cursorTime();
    this.mountEl.querySelector('.sig-nav span').textContent = signalCounter(signals, this.chosen);
    this.mountEl.querySelector('[data-fhc=prev]').disabled = !stepSignal(signals, at, -1);
    this.mountEl.querySelector('[data-fhc=next]').disabled = !stepSignal(signals, at, 1);
  }

  step(direction) {
    const signal = stepSignal(this.plot.signals, this.chosen?.start ?? this.plot.cursorTime(), direction);
    if (signal) this.select(signal);
  }

  /** How it went from any moment while the arrow was on, not only from its start. */
  moments(s) {
    const now = this.historyData.labels.at(-1), found = momentsOf(s, now);
    if (!found || found.parts.length < 2 && s.lit === s.start) return '';
    const { share, open, parts } = found, on = s.lit === now;
    const key = [[1, 'with the arrow first'], [0, 'did not'], [2, open ? 'too early' : 'no data'], [3, 'pause']].filter(([state]) => parts.some(p => p.state === state));
    return `<p class="any-moment">Counted from any moment while it ${on ? 'is' : 'was'} on, the price went with the arrow first <b class="${share >= 0.5 ? 'text-buy' : ''}">${Math.round(100 * share)}%</b> of the time${open ? ' so far' : ''}.</p>
      <div class="any-bar" aria-hidden="true">${parts.map(p => `<i data-state="${p.state}" style="left:${p.left.toFixed(2)}%;width:${p.width.toFixed(2)}%"></i>`).join('')}</div>
      <div class="any-ends"><span>${stamp(s.start)}</span><span>${on ? 'now' : stamp(s.lit)}</span></div>
      <div class="any-key" aria-hidden="true">${key.map(([state, label]) => `<span><i data-state="${state}"></i>${label}</span>`).join('')}</div>`;
  }

  renderResult() {
    const panel = this.mountEl.querySelector('.sig-result'), s = this.chosen;
    if (!panel) return;
    if (!s) {
      // A volume spike links to a moment without a signal
      panel.innerHTML = !this.linked ? '' : `<p>${this.early ? 'The chart does not have this moment yet. It updates by itself.' : 'No signal at this time'}</p>`;
      return;
    }
    const line = (label, value) => `<div class="perf-row"><span>${label}</span><span>${value}</span></div>`;
    const { labels, items, live_from } = this.historyData, row = items[this.item], level = s.side * s.level;
    const [outcome, color] = outcomeOf(s), counted = countedOf(s, labels, row.mid);
    const trade = tradeOf(s, dealOf(s, labels, row.mid, spreadRow(row, labels.length)));
    panel.innerHTML = `<button type="button" class="action sig-close" data-fhc="close" aria-label="Close signal details">×</button>
      <article><strong><span class="${tone(level)}">${arrowText(level)}</span> ${strengthText(level)} · ${stamp(s.start)}</strong>
        <p class="sig-outcome ${color}">${outcome}</p>
        ${trade ? `<p>${trade[0]}: <b class="${trade[2]}">${trade[1]}</b></p>` : ''}
        ${this.moments(s)}
        ${s.start < live_from ? '<p class="sig-before">Counted afterwards with the rules of today.</p>' : ''}</article>
      <button type="button" class="sig-more" data-fhc="more" aria-expanded="${this.details}">Details</button>
      <div class="sig-facts" ${this.details ? '' : 'hidden'}>
        ${counted ? line('Price', counted.map(([, price]) => midText(price)).join(' → ')) : line('Price at start', midText(s.price))}
        ${extremesOf(s).map(([label, value]) => line(label, value)).join('')}
        ${s.best > s.level ? line('Highest strength', arrowText(s.side * s.best)) : ''}
        ${[0, 1, 2].includes(s.room) ? line('Room to profit at start', ROOMS[s.room]) : ''}
        ${s.moved ? line('First move by 0.5%', stamp(s.moved)) : ''}
        ${line('Last on', s.lit === labels.at(-1) ? 'now' : stamp(s.lit))}
        ${s.end ? line('Closed', stamp(s.end)) : ''}
        <small>A move counts when the best Bid and the best Ask both shift by 0.5% to one side and hold it for two updates. Everything is counted from the update after the start to the update after the close.</small></div>`;
    panel.querySelector('.sig-close').onclick = () => {
      this.close();
      this.plot.focus();
    };
    panel.querySelector('.sig-more').onclick = e => {
      this.details = !this.details;
      e.currentTarget.setAttribute('aria-expanded', String(this.details));
      panel.querySelector('.sig-facts').hidden = !this.details;
    };
  }
}
