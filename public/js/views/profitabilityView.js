import { store } from '../store.js';
import { formatInt, formatPrice, formatPPPrice, escapeHtml } from '../utils/format.js';
import { refreshHistory } from '../utils/dom.js';
import { ItemTableView } from '../components/itemTable.js';
import { ownHistory } from '../components/ownHistory.js';

/**
 * Profitability: net profit for 1 PP, and per day once the player enters their PP.
 */
export class ProfitabilityView extends ItemTableView {
  rowAttr = 'item-row';
  listWidth = 572;
  sortKey = 'profitability';
  sortFields = ['min_pp', 'max_pp', 'forecast_24h'];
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
    return Number.isFinite(value) && store.prefs.pp ? `${Math.abs(value) < 100 ? value.toFixed(1) : formatInt(value)}` : '';
  }

  renderToolbar() {
    // No type="text": this field must not hold back new data the way a search field does.
    return `<div class="table-tools"><div class="pills" role="group" aria-label="Items" data-role="pills"></div>
      <label class="pp-day" title="PP you spend on production in a day. Adds the profit in ₿ per day, before taxes and wages."><span class="desktop-only">My PP per day</span><span class="mobile-only">PP/day</span>
        <input inputmode="numeric" autocomplete="off" maxlength="11" name="pp_per_day" placeholder="—" value="${store.prefs.pp ? formatInt(store.prefs.pp) : ''}"></label></div>`;
  }

  bindControls() {
    const input = this.mountEl.querySelector('.pp-day input');
    input.addEventListener('input', () => {
      const pp = Number(input.value.replace(/\D/g, '').slice(0, 9)) || null;
      if (pp === store.prefs.pp) return;
      store.save({ pp });
      this.redraw();
    });
    const tidy = () => { input.value = store.prefs.pp ? formatInt(store.prefs.pp) : ''; };
    input.addEventListener('blur', tidy);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
  }

  // ---- Table -----------------------------------------------------------------------------------

  columns() {
    const long = text => `<span class="full-only">${text}</span>`;
    if (this.mobile.matches) {
      return [
        { label: 'Item · 24h', field: 'forecast_24h', width: 29, align: 'left' },
        { label: 'Bid / Ask', width: 31 },
        { label: 'Min<span class="unit"> ₿/PP</span>', field: 'min_pp', width: 20 },
        { label: 'Max<span class="unit"> ₿/PP</span>', field: 'max_pp', width: 20 },
      ];
    }
    const day = !!store.prefs.pp;
    return [
      { label: 'Item', width: day ? 29 : 30, align: 'left' },
      { label: day ? '24h' : `24h${long(' forecast')}`, field: 'forecast_24h', width: day ? 13 : 16, align: 'left', title: 'Sort by the 24h price forecast' },
      { label: `Bid / Ask${long(' (₿)')}`, width: day ? 23 : 26, title: 'Average of the 3 best orders' },
      { label: `Min${long(' ₿/PP')}`, field: 'min_pp', width: day ? 12 : 14, title: 'Profit for 1 PP when you trade right now' },
      { label: `Max${long(' ₿/PP')}`, field: 'max_pp', width: day ? 12 : 14, title: 'Profit for 1 PP with your own orders' },
      ...(day ? [{ label: '₿/day', width: 11, title: `Min for ${formatInt(store.prefs.pp)} PP, before taxes and wages` }] : []),
    ];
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
      // min_pp and max_pp are rounded, while ₿/day is not, so equal rows would look out of order
      const exact = it => Number(it[this.sortField.replace('_pp', '_net_profit')]) / it.pp || Number(it[this.sortField]) || 0;
      const cmp = exact(itemA) - exact(itemB);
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

  renderHotVolume(f24) {
    if (!f24?.is_hot_anomaly) return '';
    const value = Number(f24.vol_spike_x) || 0, times = `${value.toFixed(value < 10 ? 1 : 0)}×`;
    return `<span class="hot-vol-pill" title="Volume of the last hour: ${times} the usual hour">🔥<b> ${times}</b></span>`;
  }

  renderForecast24hBadge(f24, compactMobile = false) {
    if (!f24 || f24.score === null || f24.score === undefined) return '';
    const t = this.getTierMeta(f24.tier);
    const scoreStr = this.formatSigned(f24.score, 2);
    const tipParts = [
      `24h price forecast: ${f24.label || t.short} (${scoreStr})`,
      `Pressure vs usual: ${this.formatSigned(f24.bp_h1_z72, 2)}`,
      `24h order flow: ${this.formatSigned(f24.ofi_24h, 2)}`,
      `Price vs 7d average: ${this.formatSigned(f24.dist_ma_7d_pct, 1, '%')}`,
      `Production, 3 days: ${this.formatSigned(f24.pp_chg_72h_pct, 1, '%')}`,
      `Profit vs other items: ${this.formatSigned(f24.rel_max_pp_pct, 1, '%')}`,
    ];
    return `
      <div class="prof-forecast-line">
        <span class="forecast-badge ${t.cls}" title="${escapeHtml(tipParts.join(' • '))}">
          ${compactMobile ? '<span class="forecast-horizon">24h</span>' : ''}
          <span class="forecast-arrows">${t.arrows}</span>
          ${compactMobile ? '' : `<span class="forecast-word">${t.short}</span>`}
        </span>
        ${compactMobile ? '' : this.renderHotVolume(f24)}
      </div>
    `;
  }

  renderForecast24hDrawerSection(code, f24) {
    if (!f24 || f24.score === null || f24.score === undefined) return '';
    const t = this.getTierMeta(f24.tier);
    const comp = f24.components || {};
    const fmtEffect = (c) => {
      const n = Number(c || 0);
      return Math.abs(n) <= 0.005 ? 'No effect on the score now.' : `Effect on the score: ${this.formatSigned(n, 2)}.`;
    };

    const factors = [
      {
        key: 'z72',
        label: 'Pressure vs usual',
        raw: this.formatSigned(f24.bp_h1_z72, 2),
        contrib: comp.z72,
        tip: `Buy pressure of the last 1.5 hours against its own last 72 hours. Above usual leans bullish. ${fmtEffect(comp.z72)}`,
      },
      {
        key: 'ofi24',
        label: '24h order flow',
        raw: this.formatSigned(f24.ofi_24h, 2),
        contrib: comp.ofi24,
        tip: `Change of bids and asks near the price over 24 hours. Positive means bids grew faster than asks. ${fmtEffect(comp.ofi24)}`,
      },
      {
        key: 'neg_d7',
        label: 'Price vs 7d average',
        raw: this.formatSigned(f24.dist_ma_7d_pct, 1, '%'),
        contrib: comp.neg_d7,
        tip: `Distance from the 7-day average price. Far above leans bearish, far below leans bullish. ${fmtEffect(comp.neg_d7)}`,
      },
      {
        key: 'neg_pp3',
        label: 'Production, 3 days',
        raw: this.formatSigned(f24.pp_chg_72h_pct, 1, '%'),
        contrib: comp.neg_pp3,
        tip: `Change of production by all companies over 3 days. Falling output leans bullish, rising output leans bearish. ${fmtEffect(comp.neg_pp3)}`,
      },
      {
        key: 'neg_rel',
        label: 'Profit vs other items',
        raw: this.formatSigned(f24.rel_max_pp_pct, 1, '%'),
        contrib: comp.neg_rel,
        tip: `Profit against the median item. A higher margin attracts producers and leans bearish. ${fmtEffect(comp.neg_rel)}`,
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

    const label = escapeHtml(f24.label || t.short), bars = `<div class="factor-bars-list">${barsHtml}</div>`;
    if (!this.wide.matches) {
      return `<details class="more" data-more="why:${escapeHtml(code)}" ${this.openMore.has('why:' + code) ? 'open' : ''}>
        <summary>24h forecast: ${t.arrows} ${label} · Why</summary>${bars}</details>`;
    }
    return `
      <div class="drawer-forecast-card">
        <div class="drawer-forecast-title">
          <span>24h price forecast</span>
          <span class="forecast-badge ${t.cls}">
            <span class="forecast-arrows">${t.arrows}</span>
            <span>${label}</span>
            <span class="mono" style="opacity:0.85">(${this.formatSigned(f24.score, 2)})</span>
          </span>
        </div>
        ${bars}
      </div>
    `;
  }

  renderCells(code, it) {
    const mobile = this.mobile.matches;
    const profit = (scenario, tone) => {
      const value = it[`${scenario}_pp`], day = mobile && this.perDay(it, scenario);
      return `<td class="text-right"><span class="metric-primary ${value >= 0 ? tone : 'text-sell'}">${formatPPPrice(value)}</span>
        ${day ? `<span class="metric-sub nowrap">${day} ₿</span>` : ''}</td>`;
    };
    return `${this.itemCell(code, mobile ? this.renderForecast24hBadge(it.forecast_24h, true) : '')}
      ${mobile ? '' : `<td>${this.renderForecast24hBadge(it.forecast_24h, false)}</td>`}
      <td class="text-right"><div class="bid-ask-inline mono">
        <span class="text-buy" title="Average of the 3 best buy orders">${formatPrice(it.bid)}</span><span class="text-muted">/</span>
        <span class="text-sell" title="Average of the 3 best sell orders">${formatPrice(it.ask)}</span></div>
        ${mobile ? this.renderHotVolume(it.forecast_24h) : ''}</td>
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
      ${this.renderForecast24hDrawerSection(code, it.forecast_24h)}
      ${this.wide.matches ? '<div class="own-history"></div>' : ''}`;
  }

  // ---- History of the chosen item --------------------------------------------------------------

  renderSide() {
    super.renderSide();
    this.fillOwnHistory();
  }

  get ownBox() { return this.mountEl.querySelector('.side:not([hidden]) .own-history'); }

  /** Both charts read the same file. Without it the details stay as they are. */
  fillOwnHistory() {
    const box = this.ownBox, history = store.cache.get(this.historyFile);
    if (!box) return;
    if (history) ownHistory(box, history, this.current);
    else store.fetchSlice(this.historyFile).then(data => {
      if (this.ownBox) ownHistory(this.ownBox, data, this.current);
    }, () => { box.hidden = true; });
  }

  refreshChart() {
    this.stopHistory?.();
    this.stopHistory = refreshHistory(store, this.historyFile, this.historyMount, history => {
      this.chartWidget?.refreshData(history);
      this.fillOwnHistory();
    }, { now: !!this.ownBox });
  }

  onClick(target) {
    if (!target.closest('[data-own-all]')) return super.onClick(target);
    this.showTab('history');
    this.mountEl.querySelector('[data-side-tab=history]').focus({ preventScroll: true });
    return true;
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
