import { store } from '../store.js';
import { signalNow } from '../contracts.js';
import { formatDay, formatInt, formatPrice, formatPPPrice, escapeHtml, wholePart } from '../utils/format.js';
import { arrowText, tone } from '../utils/series.js';
import { nowText, signalCell } from '../utils/signals.js';
import { ItemTableView } from '../components/itemTable.js';
import { signalWhy } from '../components/signalWhy.js';

/**
 * Profitability: net profit for 1 PP, and per day once the player enters their PP.
 */
export class ProfitabilityView extends ItemTableView {
  rowAttr = 'item-row';
  listWidth = 572;
  sortKey = 'profitability';
  sortFields = ['min_pp', 'max_pp', 'signal'];
  historyFile = 'profitability_history.json';
  historyId = 'profitability-history-mount';
  tableClass = 'prof-table';

  constructor(mountEl) {
    super(mountEl);
    this.restoreSort('min_pp');
  }

  async init(forceRefresh = false) {
    await store.ensureMeta(forceRefresh);
    this.data = await store.fetchSlice('profitability.json', forceRefresh);
    this.render();
  }

  refresh(data) {
    this.data = data;
    this.redraw();
    this.refreshChart();
  }

  // ---- PP per day ------------------------------------------------------------------------------

  /** ₿ a day from the player's PP. Taxes and wages are not included. */
  perDay(it, scenario) {
    const value = (it[`${scenario}_net_profit`] / it.pp) * store.prefs.pp;
    return Number.isFinite(value) && store.prefs.pp ? formatDay(value) : '';
  }

  renderToolbar() {
    // No type="text": this field must not hold back new data the way a search field does.
    return `<div class="table-tools"><div class="pills" role="group" aria-label="Items" data-role="pills"></div>
      <label class="pp-day" title="PP you spend on production in a day. Adds the profit in ₿ per day, before taxes and wages."><span class="desktop-only">My PP per day</span><span class="mobile-only">PP/day</span>
        <input inputmode="numeric" autocomplete="off" maxlength="11" name="pp_per_day" placeholder="0" value="${store.prefs.pp ? formatInt(store.prefs.pp) : ''}"></label></div>`;
  }

  bindControls() {
    const input = this.mountEl.querySelector('.pp-day input'), digits = text => text.replace(/\D/g, '').slice(0, 9);
    const save = () => {
      const pp = Number(digits(input.value)) || null;
      if (pp === store.prefs.pp) return;
      store.save({ pp });
      this.redraw();
    };
    // Whole numbers only: a point, a comma or a letter does not stay. The site puts its commas when the field is left
    const read = () => {
      const value = digits(input.value), caret = digits(input.value.slice(0, input.selectionStart)).length;
      if (value !== input.value) {
        input.value = value;
        input.setSelectionRange(caret, caret);
      }
      save();
    };
    // Of "300,7" only 300 gets in. The field never shows the point, so all that is typed from it on is kept here with the
    // field before it. Every key counts the whole number again, the digits before the point too: 1 and ",333" are thousands,
    // 1 and ",3333" is a fraction, the same as in a pasted number
    let typing = null;
    const here = () => [input.value, input.selectionStart, input.selectionEnd].join();
    const put = (e, text, typed = false) => {
      const from = typed && typing?.place === here() ? typing : { text: '', value: input.value, start: input.selectionStart, end: input.selectionEnd };
      const full = from.text + text;
      typing = null;
      if (!/\D/.test(full) && e.cancelable) return; // The browser puts digits in
      e.preventDefault();
      if (/\d/.test(full)) {
        input.value = from.value;
        input.setRangeText(wholePart(from.value.slice(0, from.start) + full), 0, from.end, 'end');
        read();
      }
      if (typed && /[.,]/.test(full)) typing = { ...from, text: full, place: here() };
    };
    input.addEventListener('input', e => {
      // Some keyboards put a text in without asking first. It is taken out and goes the way of the others
      const text = e.data || '', end = input.selectionStart, start = end - text.length;
      if ((typing || /\D/.test(text)) && text && input.value.slice(start, end) === text) {
        input.setRangeText('', start, end, 'end');
        save();
        put(e, text, true);
        return;
      }
      typing = null;
      read();
    });
    input.addEventListener('beforeinput', e => { if (e.data && e.inputType === 'insertText') put(e, e.data, true); });
    input.addEventListener('paste', e => put(e, e.clipboardData.getData('text')));
    input.addEventListener('drop', e => put(e, e.dataTransfer.getData('text')));
    const tidy = () => {
      typing = null;
      input.value = store.prefs.pp ? formatInt(store.prefs.pp) : '';
    };
    input.addEventListener('blur', tidy);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
  }

  /** The PP may have been changed in another tab of the browser. */
  signature() { return super.signature() + store.prefs.pp; }
  resume() {
    super.resume();
    const input = this.mountEl.querySelector('.pp-day input');
    if (input && input !== document.activeElement) input.value = store.prefs.pp ? formatInt(store.prefs.pp) : '';
  }

  // ---- Table -----------------------------------------------------------------------------------

  columns() {
    const long = text => `<span class="full-only">${text}</span>`;
    if (this.mobile.matches) {
      return [
        { label: 'Item · Signal', field: 'signal', width: 31, align: 'left' },
        { label: 'Bid / Ask', width: 29 },
        { label: 'Min<span class="unit"> ₿/PP</span>', field: 'min_pp', width: 20 },
        { label: 'Max<span class="unit"> ₿/PP</span>', field: 'max_pp', width: 20 },
      ];
    }
    const day = !!store.prefs.pp;
    return [
      { label: 'Item', width: day ? 27.3 : 28, align: 'left' },
      { label: 'Signal', field: 'signal', width: day ? 16 : 18, align: 'left', title: 'Where the price is likely to go. Sort by strength' },
      { label: `Bid / Ask${long(' (₿)')}`, width: day ? 20.4 : 26, title: 'Average of the 3 best orders' },
      { label: `Min${long(' ₿/PP')}`, field: 'min_pp', width: day ? 11.2 : 14, title: 'Profit for 1 PP when you trade right now' },
      { label: `Max${long(' ₿/PP')}`, field: 'max_pp', width: day ? 11.2 : 14, title: 'Profit for 1 PP with your own orders' },
      ...(day ? [{ label: 'Min ₿/day', width: 13.9, title: `Min for ${formatInt(store.prefs.pp)} PP, before taxes and wages` }] : []),
    ];
  }

  getSortedCodes() {
    const itemsMap = (this.data && this.data.items) || {};

    return Object.keys(itemsMap).sort((a, b) => {
      const itemA = itemsMap[a];
      const itemB = itemsMap[b];
      if (this.sortField === 'signal') {
        // Strong, regular, quiet, none. Missing ones stay last
        const [x, y] = [itemA, itemB].map(it => { const s = signalNow(it.signal); return s ? s.level + (s.side ? 1 : 0) : null; });
        if ((x === null) !== (y === null)) return x === null ? 1 : -1;
        return (this.sortDesc ? y - x : x - y) || (itemB.min_pp || 0) - (itemA.min_pp || 0) || a.localeCompare(b);
      }
      // min_pp and max_pp are rounded, while ₿/day is not, so equal rows would look out of order
      const exact = it => Number(it[this.sortField.replace('_pp', '_net_profit')]) / it.pp || Number(it[this.sortField]) || 0;
      const cmp = exact(itemA) - exact(itemB);
      return this.sortDesc ? -cmp : cmp;
    });
  }

  renderHotVolume(value) {
    if (!Number.isFinite(value)) return '';
    const times = `${value.toFixed(value < 10 ? 1 : 0)}×`;
    return `<span class="hot-vol-pill" title="Volume of the last hour: ${times} the usual hour">🔥<b> ${times}</b></span>`;
  }

  renderSignal(it) {
    return signalCell(signalNow(it.signal), this.data.timestamp, true);
  }

  /** The signal in words and what its score is made of. */
  renderSignalDetails(code, it) {
    const signal = signalNow(it.signal), why = signalWhy(signal);
    if (!signal) return '';
    const n = signal.side ? signal.side * (signal.level || signal.best) : 0, text = nowText(signal, this.data.timestamp);
    const arrows = n ? `<b class="${tone(n)} ${signal.level ? '' : 'pale'}">${arrowText(n)}</b> ` : '';
    if (!this.wide.matches) {
      return `<details class="more" data-more="why:${escapeHtml(code)}" ${this.openMore.has('why:' + code) ? 'open' : ''}>
        <summary>${arrows}${text}</summary>${why}</details>`;
    }
    return `<div class="signal-card"><h4>${arrows}<span>${text}</span>${this.renderHotVolume(it.hot_vol)}</h4>${why}</div>`;
  }

  renderCells(code, it) {
    const mobile = this.mobile.matches;
    const profit = (scenario, tone) => {
      const value = it[`${scenario}_pp`], day = mobile && this.perDay(it, scenario);
      return `<td class="text-right"><span class="metric-primary ${value >= 0 ? tone : 'text-sell'}">${formatPPPrice(value)}</span>
        ${day ? `<span class="metric-sub nowrap">${day} ₿</span>` : ''}</td>`;
    };
    return `${this.itemCell(code, mobile ? this.renderSignal(it) : '')}
      ${mobile ? '' : `<td><span class="signal-and-volume">${this.renderSignal(it)}${this.renderHotVolume(it.hot_vol)}</span></td>`}
      <td class="text-right"><div class="bid-ask-inline mono">
        <span class="text-buy" title="Average of the 3 best buy orders">${formatPrice(it.bid)}</span><span class="text-muted">/</span>
        <span class="text-sell" title="Average of the 3 best sell orders">${formatPrice(it.ask)}</span></div>
        ${mobile ? this.renderHotVolume(it.hot_vol) : ''}</td>
      ${profit('min', 'text-pp')}${profit('max', 'text-buy')}
      ${!mobile && store.prefs.pp ? `<td class="text-right"><span class="metric-primary ${it.min_pp >= 0 ? 'text-btc' : 'text-sell'}">${this.perDay(it, 'min')}</span></td>` : ''}`;
  }

  links(code) { return this.itemLinks(code, ['signal', 'book', 'trades', 'companies']); }

  sideTitle(code, it) {
    return `${super.sideTitle(code)}<span class="side-price">Bid <span class="text-buy">${formatPrice(it.bid)}</span> · Ask <span class="text-sell">${formatPrice(it.ask)}</span></span>`;
  }

  renderDetails(code, it) {
    const name = escapeHtml(store.getItemMeta(code).name);
    const line = (label, value) => `<p><span>${label}</span><b>${value}</b></p>`;
    const signed = value => `${value >= 0 ? '+' : '−'}${formatPrice(Math.abs(value))} ₿`;
    const recipe = (title, scenario, price, cost, tone) => {
      const profit = it[`${scenario}_net_profit`], day = this.perDay(it, scenario);
      return `<div class="fact-card"><h4><span>${title}</span><b class="${profit >= 0 ? tone : 'text-sell'}">${formatPPPrice(it[`${scenario}_pp`])} ₿/PP</b></h4>
        ${line(`Sell 1 × ${name}`, `+${formatPrice(price)} ₿`)}
        ${(it.ingredients || []).map(ing => line(`Buy ${ing.qty} × ${escapeHtml(ing.name)}${ing.qty > 1 ? ` <small>at ${formatPrice(ing[cost])}</small>` : ''}`,
          `−${formatPrice(ing[`cost_${scenario}_scenario`])} ₿`)).join('')}
        ${day ? line(`Profit ${signed(profit)} ÷ ${it.pp} PP`, `<span class="${profit >= 0 ? 'text-btc' : 'text-sell'}">${day} ₿/day</span>`) : line(`Profit for ${it.pp} PP`, signed(profit))}</div>`;
    };
    return `<div class="fact-cards">${recipe('Right now', 'min', it.bid, 'ask_price', 'text-pp')}${recipe('With own orders', 'max', it.ask, 'bid_price', 'text-buy')}</div>
      <p class="fact-note">Bid and Ask here are the average of the 3 best orders.</p>
      ${this.renderSignalDetails(code, it)}`;
  }

  // ---- History ---------------------------------------------------------------------------------

  ownChart() {
    return { title: 'Profit per PP, last 24h', format: formatPPPrice,
      lines: [{ key: 'min_pp', label: 'Min', tone: 'text-pp' }, { key: 'max_pp', label: 'Max', tone: 'text-buy' }] };
  }

  chartOptions() {
    const metric = (key, label, short) => ({ key, label, short, yFormatter: v => `${Number(v).toFixed(3)} ₿`, itemFormatter: v => Number(v).toFixed(3) });
    return {
      title: 'Profitability History',
      layout: 'rail',
      unit: '₿ per PP',
      metrics: [metric('min_pp', 'Min ₿/PP', 'Min'), metric('max_pp', 'Max ₿/PP', 'Max')],
      defaultMetric: 'min_pp',
    };
  }
}
