import { store } from '../store.js';
import {
  formatPrice,
  formatInt,
  formatMoney,
  formatCompact,
  formatVolume,
  formatBtcShort,
  formatPct,
  formatSpreadPct,
  escapeHtml,
} from '../utils/format.js';
import { renderKeepingFocus } from '../utils/dom.js';
import { ItemTableView } from '../components/itemTable.js';

const COMPACT_TIER_LIMIT = 8;
const BUY_PRESSURE_HALF_LIFE = 0.01;

/**
 * Market → Order Book.
 * - Buy Pressure (%) is the distance-weighted order book imbalance (H=1%).
 * - The Buy column counts ₿, the Sell column counts PP (pieces for items without PP).
 * - A click on a price in the ladder shows what a trade down to it, or up to it, gives.
 */
export class OrderBookView extends ItemTableView {
  rowAttr = 'ob-row';
  listWidth = 500;
  sortKey = 'orderbook';
  sortFields = ['buy_pressure', 'spread', 'buy_btc', 'sell_pp'];
  historyFile = 'orderbook_history.json';
  historyId = 'orderbook-history-mount';
  tableClass = 'ob-table';

  constructor(mountEl) {
    super(mountEl);
    this.restoreSort('sell_pp');
    this.mobileBookMode = new Map(); // code -> 'buy' | 'sell' | 'both'
    this.showFullBuyLadder = new Set();
    this.showFullSellLadder = new Set();
    this.buySimSelection = new Map(); // code -> tierIndex
    this.sellSimSelection = new Map(); // code -> tierIndex
  }

  async init(forceRefresh = false) {
    await store.ensureMeta(forceRefresh);
    this.data = await store.fetchSlice('orderbook.json', forceRefresh);
    this.render();
  }

  refresh(data) {
    // A simulated order is tied to its price. The tier number shifts with the new book.
    for (const [side, picks] of [['buy', this.buySimSelection], ['sell', this.sellSimSelection]]) {
      for (const [code, tier] of picks) {
        const price = this.data.items[code]?.[side]?.ladder?.[tier]?.p;
        const next = (data.items[code]?.[side]?.ladder || [])
          .findLastIndex(row => side === 'buy' ? row.p >= price - 1e-9 : row.p <= price + 1e-9);
        if (next < 0) picks.delete(code);
        else picks.set(code, next);
      }
    }
    this.data = data;
    this.redraw();
    this.refreshChart();
  }

  columns() {
    return [
      { label: '<span class="desktop-only">Item · </span>Pressure', field: 'buy_pressure', width: this.mobile.matches ? 27 : 36, align: 'left', title: 'Buy Pressure: the share of bids near the best price' },
      { label: 'Spread', field: 'spread', width: this.mobile.matches ? 30 : 23, title: 'Between the best bid and the best ask' },
      { label: 'Buy<span class="long"> (₿)</span>', field: 'buy_btc', width: 21, title: 'Money in buy orders' },
      { label: 'Sell<span class="long"> (PP)</span>', field: 'sell_pp', width: this.mobile.matches ? 22 : 20, title: 'Goods in sell orders' },
    ];
  }

  /**
   * Buy Demand is always primary in ₿ (money left on market), with PP/units as auxiliary sub-info.
   */
  formatBuyDisplay(buyObj, ppPerUnit) {
    const btc = Number(buyObj?.total_money_btc || 0);
    const pp = Number(buyObj?.total_pp || 0);
    const units = Number(buyObj?.total_units || 0);

    const main = `${formatCompact(btc)} ₿`;
    const sub = ppPerUnit > 0 ? `${formatCompact(pp)}<span class="long"> PP</span>` : `${formatCompact(units)}<span class="long"> pcs</span>`;
    return { main, sub };
  }

  /**
   * Sell Supply is always primary in PP (goods on market; or units for 0-PP items),
   * with ~₿ value (and units as auxiliary info) underneath.
   */
  formatSellDisplay(sellObj, ppPerUnit) {
    const btc = Number(sellObj?.total_value_btc || 0);
    const pp = Number(sellObj?.total_pp || 0);
    const units = Number(sellObj?.total_units || 0);

    if (ppPerUnit === 0) {
      return {
        main: `${formatVolume(units, this.mobile.matches)} pcs`,
        subHtml: `~${escapeHtml(formatBtcShort(btc))} ₿`,
      };
    }
    if (ppPerUnit === 1) {
      return {
        main: formatCompact(pp),
        subHtml: `~${escapeHtml(formatBtcShort(btc))} ₿`,
      };
    }
    return {
      main: formatCompact(pp),
      subHtml: `~${escapeHtml(formatBtcShort(btc))} ₿<span class="desktop-only full-only"> • ${escapeHtml(formatCompact(units))} pcs</span>`,
    };
  }

  getSortedCodes() {
    const itemsMap = (this.data && this.data.items) || {};

    return Object.keys(itemsMap).sort((a, b) => {
      const itA = itemsMap[a];
      const itB = itemsMap[b];
      const metaA = store.getItemMeta(a);
      const metaB = store.getItemMeta(b);
      let cmp = 0;

      if (this.sortField === 'buy_pressure') {
        const bpA = this.computeBuyPressure(itA).pctExact;
        const bpB = this.computeBuyPressure(itB).pctExact;

        cmp = bpA - bpB;
        if (cmp === 0) {
          cmp = (metaA?.name || a).localeCompare(metaB?.name || b);
        }
      } else if (this.sortField === 'spread') {
        cmp = Math.max(0, Number(itA.spread_pct) || 0) - Math.max(0, Number(itB.spread_pct) || 0);
      } else if (this.sortField === 'buy_btc') {
        const mA = Number(itA.buy?.total_money_btc || 0);
        const mB = Number(itB.buy?.total_money_btc || 0);
        cmp = mA - mB;
        if (cmp === 0) {
          cmp = (Number(itA.buy?.total_pp) || 0) - (Number(itB.buy?.total_pp) || 0);
        }
        if (cmp === 0) {
          cmp = (Number(itA.buy?.total_units) || 0) - (Number(itB.buy?.total_units) || 0);
        }
      } else if (this.sortField === 'sell_pp') {
        // Pieces do not compare with PP: last in both directions
        if ((metaA.pp > 0) !== (metaB.pp > 0)) return metaA.pp > 0 ? -1 : 1;
        const ppA = Number(itA.sell?.total_pp || 0);
        const ppB = Number(itB.sell?.total_pp || 0);
        cmp = ppA - ppB;
        if (cmp === 0) {
          cmp = (Number(itA.sell?.total_units) || 0) - (Number(itB.sell?.total_units) || 0);
        }
        if (cmp === 0) {
          cmp = (Number(itA.sell?.total_value_btc) || 0) - (Number(itB.sell?.total_value_btc) || 0);
        }
      }
      return this.sortDesc ? -cmp : cmp;
    });
  }

  /**
   * Computes exponentially distance-weighted ₿ depth from the top-of-book price:
   * w(d) = 0.5 ** (d / halfLife), where:
   * - Buy (Bids):  d = max(0, (best_bid - price) / best_bid)
   * - Sell (Asks): d = max(0, (price - best_ask) / best_ask)
   * With halfLife = 0.01 (1%):
   *   0% -> 100%, 0.5% -> 71%, 1% -> 50%, 2% -> 25%, 3% -> 12.5%, 5% -> 3.1%.
   */
  computeWeightedDepthMoney(
    sideData,
    bestPrice,
    isBuy,
    halfLife = BUY_PRESSURE_HALF_LIFE
  ) {
    const rawLadder = sideData?.ladder || [];
    if (!rawLadder.length || !(bestPrice > 0) || !(halfLife > 0)) return 0;

    const maxDist = halfLife * 40; // 0.5 ** 40 < 1e-12
    let totalWeighted = 0;

    for (const row of rawLadder) {
      const p = Number(row.p || 0);
      const qty = Number(row.q || 0);
      if (qty <= 0 || p <= 0) continue;
      const money = Number(row.m ?? p * qty);
      if (money <= 0) continue;
      let dist = isBuy ? (bestPrice - p) / bestPrice : (p - bestPrice) / bestPrice;
      if (dist < 0) dist = 0;
      if (dist > maxDist) continue;
      totalWeighted += money * Math.pow(0.5, dist / halfLife);
    }

    return totalWeighted;
  }

  /**
   * Computes Buy Pressure (%) = Weighted Order Book Imbalance in [0, 100].
   */
  computeBuyPressure(item) {
    const buyWeighted = this.computeWeightedDepthMoney(item.buy, item.best_bid, true);
    const sellWeighted = this.computeWeightedDepthMoney(item.sell, item.best_ask, false);
    const totalWeighted = buyWeighted + sellWeighted;
    const pctExact = totalWeighted > 0 ? (buyWeighted / totalWeighted) * 100 : 50;
    return {
      buyWeighted,
      sellWeighted,
      pctExact,
      pct: Math.round(pctExact),
    };
  }

  renderCells(code, it) {
    const meta = store.getItemMeta(code), buy = this.formatBuyDisplay(it.buy, meta.pp), sell = this.formatSellDisplay(it.sell, meta.pp);
    const { pct } = this.computeBuyPressure(it);
    const spread = it.best_bid > 0 && it.best_ask > 0;
    return `${this.itemCell(code, `<div class="liquidity-group" title="Buy Pressure ${pct}%">
        <div class="liquidity-bar-track"><div class="liquidity-bar-buy" style="width:${pct}%"></div><div class="liquidity-bar-sell"></div></div>
        <span class="liquidity-pct ${pct >= 50 ? 'text-buy' : 'text-sell'}">${pct}%</span></div>`)}
      <td class="text-right">${spread ? `
        <span class="metric-primary ${it.spread_pct > 5 ? 'spread-wide' : 'spread-normal'}">${formatSpreadPct(it.best_bid, it.best_ask, it.spread_pct)}</span>
        <span class="metric-sub mono ob-bid-ask-line nowrap"><span class="text-buy">${formatPrice(it.best_bid)}</span><span class="text-muted">·</span><span class="text-sell">${formatPrice(it.best_ask)}</span></span>`
        : '<span class="metric-primary text-muted">—</span>'}</td>
      <td class="text-right"><span class="metric-primary text-buy nowrap">${escapeHtml(buy.main)}</span><span class="metric-sub nowrap">${buy.sub}</span></td>
      <td class="text-right"><span class="metric-primary text-sell nowrap">${escapeHtml(sell.main).replace(' pcs', '<small> pcs</small>')}</span><span class="metric-sub">${sell.subHtml}</span></td>`;
  }

  links(code) { return this.itemLinks(code, ['signal', 'trades', 'profit', 'companies']); }

  sideTitle(code, it) {
    return `${super.sideTitle(code)}<span class="side-price">Bid <span class="text-buy">${formatPrice(it.best_bid)}</span> · Ask <span class="text-sell">${formatPrice(it.best_ask)}</span> · ${formatSpreadPct(it.best_bid, it.best_ask, it.spread_pct)}</span>`;
  }

  /** The ladders are long, so on a phone the links go first. */
  renderDrawer(code, it) {
    return `<div class="side-links">${this.links(code)}</div>${this.renderDetails(code, it)}`;
  }

  renderDetails(code, it) {
    const pp = store.getItemMeta(code).pp, mode = this.mobileBookMode.get(code) || 'buy';
    const column = (side, bestPrice) => this.renderBookSideColumn({ code, side, sideData: it[side], bestPrice, ppPerUnit: pp });
    const button = (key, label) => `<button type="button" class="book-switch-btn ${mode === key ? 'active' : ''}" aria-pressed="${mode === key}"
      data-switch-code="${escapeHtml(code)}" data-mode="${key}">${label}</button>`;
    return `<div class="mobile-book-switcher">
        ${button('buy', `Buy (${formatBtcShort(it.buy?.total_money_btc)} ₿)`)}
        ${button('sell', `Sell (${formatCompact(pp > 0 ? it.sell?.total_pp : it.sell?.total_units)})`)}
        ${button('both', 'Split')}</div>
      ${mode === 'both' ? `<div class="mobile-only">${this.renderMobileSplitTBook(code, it)}</div>` : ''}
      <div class="orderbook-dual-grid ${mode === 'both' ? 'desktop-only' : ''}" data-mobile-mode="${mode}">${column('buy', it.best_bid)}${column('sell', it.best_ask)}</div>`;
  }

  renderBookSideColumn({ code, side, sideData, bestPrice, ppPerUnit }) {
    const isBuy = side === 'buy';
    const rawLadder = sideData?.ladder || [];

    // Partition regular tiers vs extreme outlier tiers (<0.5x Bid or >=2x Ask)
    const normalTiers = [];
    const outlierTiers = [];
    const thresholdPrice = bestPrice > 0 ? (isBuy ? bestPrice * 0.5 : bestPrice * 2.0) : 0;

    for (const row of rawLadder) {
      if (bestPrice > 0) {
        if (isBuy && row.p < thresholdPrice - 1e-9) {
          outlierTiers.push(row);
          continue;
        }
        if (!isBuy && row.p >= thresholdPrice - 1e-9) {
          outlierTiers.push(row);
          continue;
        }
      }
      normalTiers.push(row);
    }

    const isFull = isBuy
      ? this.showFullBuyLadder.has(code)
      : this.showFullSellLadder.has(code);

    const selectedSimIdx = isBuy
      ? this.buySimSelection.get(code)
      : this.sellSimSelection.get(code);

    // New data can move the selected price beyond COMPACT_TIER_LIMIT, it stays visible
    const effectiveLimit =
      selectedSimIdx !== undefined && selectedSimIdx !== null
        ? Math.max(COMPACT_TIER_LIMIT, selectedSimIdx + 1)
        : COMPACT_TIER_LIMIT;

    const visibleTiers = isFull
      ? normalTiers
      : normalTiers.slice(0, effectiveLimit);

    const regularTotalUnits = normalTiers.reduce(
      (sum, r) => sum + Number(r.q || 0),
      0
    );

    // Build ladder rows with cumulative market depth shading + inline Buyout/Sellout simulator card
    let runningCumQty = 0;
    let runningCumMoney = 0;
    let runningCost = 0; // The money of a price is rounded in the file, that alone looked like a slip
    const ladderRowsParts = [];

    visibleTiers.forEach((row, idx) => {
      const qty = Number(row.q || 0);
      const tierMoney = Number(row.m ?? row.p * qty);
      runningCumQty += qty;
      runningCumMoney += tierMoney;
      runningCost += row.p * qty;

      const depthPct =
        regularTotalUnits > 0
          ? Math.min(100, Math.round((runningCumQty / regularTotalUnits) * 100))
          : 0;

      const isSwept =
        selectedSimIdx !== undefined &&
        selectedSimIdx !== null &&
        idx <= selectedSimIdx;
      const isTarget =
        selectedSimIdx !== undefined &&
        selectedSimIdx !== null &&
        idx === selectedSimIdx;

      const rowClasses = ['ladder-row'];
      if (isSwept) {
        rowClasses.push(isBuy ? 'is-swept-buy' : 'is-swept-sell');
      }
      if (isTarget) {
        rowClasses.push(isBuy ? 'is-target-buy' : 'is-target-sell');
      }

      // Cumulative market volume fill gradient across the full row
      const fillRgba = isBuy
        ? 'rgba(16, 185, 129, 0.18)'
        : 'rgba(244, 63, 94, 0.2)';
      const rowBgStyle = isSwept
        ? ''
        : `style="background: linear-gradient(to right, ${fillRgba} ${depthPct}%, transparent ${depthPct}%);"`;

      const checkmarkHtml = isSwept
        ? `<span class="sim-checkmark ${isBuy ? 'text-buy' : 'text-sell'}">✓</span>`
        : '';

      ladderRowsParts.push(`
        <tr
          class="${rowClasses.join(' ')}"
          tabindex="0"
          ${rowBgStyle}
          data-ladder-tier="${idx}"
          data-ladder-code="${escapeHtml(code)}"
          data-ladder-side="${side}"
          title="Click to simulate ${isBuy ? 'selling down to' : 'buying up to'} ${formatPrice(row.p)} ₿ (Cumulative: ${depthPct}% of book)"
        >
          <td class="${isBuy ? 'text-buy' : 'text-sell'}" style="font-weight:600">
            ${checkmarkHtml}${formatPrice(row.p)}
          </td>
          <td class="text-right">${formatInt(qty)}</td>
          <td class="text-right text-secondary">${formatMoney(tierMoney)}</td>
        </tr>
      `);

      // Inline Buyout / Sellout Summary Row directly underneath the target row
      if (isTarget) {
        const sharePct =
          regularTotalUnits > 0 ? (runningCumQty / regularTotalUnits) * 100 : 0;
        const avgExec = runningCumQty > 0 ? runningCost / runningCumQty : 0;

        ladderRowsParts.push(`
          <tr class="depth-buyout-summary-row ${isBuy ? 'summary-buy' : 'summary-sell'}">
            <td colspan="3" style="padding: 2px 6px 6px;">
              <div class="depth-buyout-card ${isBuy ? 'card-buy' : 'card-sell'}">
                <div class="depth-buyout-card-header">
                  <div class="depth-buyout-card-title">
                    <strong>${isBuy ? 'Sell to bids down to' : 'Buy from asks up to'} ${formatPrice(row.p)} ₿:</strong>
                    <span class="text-muted mono" style="font-size:max(11px,0.7rem)"><span class="nowrap">Avg: ${formatPrice(avgExec)} ₿</span> · <span class="nowrap">Slip ${bestPrice ? (Math.abs(avgExec/bestPrice-1)*100).toFixed(2)+'%' : '—'}</span></span>
                  </div>
                  <button
                    type="button"
                    class="depth-buyout-close-btn"
                    data-reset-sim="${escapeHtml(code)}"
                    data-side="${side}"
                  >✕ Clear</button>
                </div>
                <div class="depth-buyout-stats-grid">
                  <div class="depth-buyout-stat-box">
                    <div class="depth-buyout-stat-label">${isBuy ? 'You get' : 'You pay'}</div>
                    <div class="depth-buyout-stat-val text-btc">${formatMoney(runningCumMoney)} ₿</div>
                  </div>
                  <div class="depth-buyout-stat-box">
                    <div class="depth-buyout-stat-label">${isBuy ? 'You sell' : 'You buy'}</div>
                    <div class="depth-buyout-stat-val text-buy">${formatInt(runningCumQty)}</div>
                    ${ppPerUnit > 1 ? `<div class="depth-buyout-stat-sub">(${formatCompact(runningCumQty * ppPerUnit)} PP)</div>` : ''}
                  </div>
                  <div class="depth-buyout-stat-box">
                    <div class="depth-buyout-stat-label">${isBuy ? 'Of all bids' : 'Of all asks'}</div>
                    <div class="depth-buyout-stat-val text-pp">${formatPct(sharePct, 1)}</div>
                  </div>
                </div>
              </div>
            </td>
          </tr>
        `);
      }
    });

    // Grouped 2x+ / 2x- outlier row inside the ladder table (like in v1)
    if (outlierTiers.length > 0 && thresholdPrice > 0) {
      const groupedQty = outlierTiers.reduce((s, t) => s + Number(t.q || 0), 0);
      const groupedCost = isBuy
        ? outlierTiers.reduce((s, t) => s + Number(t.m ?? t.p * t.q), 0)
        : groupedQty * thresholdPrice;
      const badgeLabel = `${outlierTiers.length} ${outlierTiers.length === 1 ? 'price' : 'prices'}`;

      ladderRowsParts.push(`
        <tr class="depth-ladder-grouped-row">
          <td style="font-weight:700;color:var(--color-btc-bright)">
            <span>${isBuy ? '&lt;' : '≥'} ${formatPrice(thresholdPrice)}</span>
            <span class="depth-grouped-badge" title="${isBuy ? 'Bids below half of the best bid' : 'Asks at twice the best ask and above'}">${badgeLabel}</span>
          </td>
          <td class="text-right" style="font-weight:700">${formatInt(groupedQty)}</td>
          <td class="text-right text-secondary" style="font-weight:600"><span title="${isBuy ? 'Total bids' : 'Floor of quantity × 2 × best ask. Listed value '+formatMoney(outlierTiers.reduce((n,t)=>n+t.p*t.q,0))+' ₿'}">${isBuy?formatMoney(groupedCost):'≥ '+formatInt(Math.floor(groupedCost))}</span></td>
        </tr>
      `);
    }

    const expandBtnHtml =
      normalTiers.length > COMPACT_TIER_LIMIT
        ? `
          <button
            type="button"
            class="ladder-expand-btn"
            data-toggle-ladder="${escapeHtml(code)}"
            data-side="${side}"
          >
            ${
              isFull
                ? `▲ Show the top ${COMPACT_TIER_LIMIT} prices`
                : `▼ Show all ${normalTiers.length} prices`
            }
          </button>
        `
        : '';

    const colSummaryText = isBuy
      ? `<span class="nowrap">${formatMoney(sideData?.total_money_btc)} ₿</span> • <span class="nowrap">${ppPerUnit > 0 ? `${formatCompact(sideData?.total_pp)} PP` : `${formatCompact(sideData?.total_units)} pcs`}</span>`
      : `<span class="nowrap">${ppPerUnit > 0 ? `${formatInt(sideData?.total_pp)} PP` : `${formatInt(sideData?.total_units)} pcs`}</span> • <span class="nowrap">~${formatMoney(sideData?.total_value_btc)} ₿</span>`;

    const lbHref = `#market/leaderboards?mode=${isBuy ? 'live_buy' : 'live_sell'}&item=${encodeURIComponent(code)}`;

    return `
      <div class="orderbook-column ${isBuy ? 'buy-col' : 'sell-col'}">
        <div class="ob-col-header">
          <div class="ob-col-title ${isBuy ? 'text-buy' : 'text-sell'}">
            <span>${isBuy ? 'Buy orders' : 'Sell orders'}</span>
          </div>
          <div class="ob-col-summary">
            ${colSummaryText}
          </div>
        </div>

        <div class="ob-concentration-bar">
          <span class="text-muted">Top 3 hold <strong class="text-secondary mono">${formatPct(sideData?.top3_share_pct, 1)}</strong></span>
          <a href="${lbHref}">Who is ${isBuy ? 'buying' : 'selling'}</a>
        </div>

        <table class="ladder-table">
          <thead>
            <tr>
              <th style="text-align:left;width:45%">${isBuy ? 'Bid ₿' : 'Ask ₿'}</th>
              <th style="text-align:right;width:26%">Quantity</th>
              <th style="text-align:right;width:29%">Total ₿</th>
            </tr>
          </thead>
          <tbody>
            ${
              ladderRowsParts.join('') ||
              `<tr><td colspan="3" class="text-center text-muted" style="padding:16px">Order book empty</td></tr>`
            }
          </tbody>
        </table>
        ${expandBtnHtml}
      </div>
    `;
  }

  renderMobileSplitTBook(code, it) {
    const bestBid = it.best_bid || 0;
    const bestAsk = it.best_ask || 0;
    const bidLimit = bestBid > 0 ? bestBid * 0.5 : 0;
    const askLimit = bestAsk > 0 ? bestAsk * 2.0 : 0;

    const normalBuy = (it.buy?.ladder || []).filter(
      (r) => bidLimit === 0 || r.p >= bidLimit - 1e-9
    );
    const normalSell = (it.sell?.ladder || []).filter(
      (r) => askLimit === 0 || r.p < askLimit - 1e-9
    );

    const buyLadder = normalBuy.slice(0, 10);
    const sellLadder = normalSell.slice(0, 10);
    const maxRows = Math.max(buyLadder.length, sellLadder.length, 1);

    const totalBuyQty = buyLadder.reduce((s, r) => s + Number(r.q || 0), 0) || 1;
    const totalSellQty = sellLadder.reduce((s, r) => s + Number(r.q || 0), 0) || 1;
    const sharedMax = Math.max(totalBuyQty,totalSellQty);
    let cumBuy = 0;
    let cumSell = 0;

    const rows = [];
    for (let i = 0; i < maxRows; i++) {
      const b = buyLadder[i];
      const s = sellLadder[i];
      if (b) cumBuy += Number(b.q || 0);
      if (s) cumSell += Number(s.q || 0);
      const bPct = b ? Math.min(100, Math.round((cumBuy / sharedMax) * 100)) : 0;
      const sPct = s ? Math.min(100, Math.round((cumSell / sharedMax) * 100)) : 0;

      rows.push(`
        <tr>
          <td class="text-right text-secondary" style="${b ? `background: linear-gradient(to left, rgba(16, 185, 129, 0.14) ${bPct}%, transparent ${bPct}%)` : ''}">${b ? formatCompact(b.q) : '—'}</td>
          <td class="text-right text-buy split-divider" style="font-weight:600">${b ? formatPrice(b.p) : '—'}</td>
          <td class="text-sell" style="font-weight:600">${s ? formatPrice(s.p) : '—'}</td>
          <td class="text-right text-secondary" style="${s ? `background: linear-gradient(to right, rgba(244, 63, 94, 0.16) ${sPct}%, transparent ${sPct}%)` : ''}">${s ? formatCompact(s.q) : '—'}</td>
        </tr>
      `);
    }

    return `
      <small>Bars add up the pieces. Choose Buy or Sell to try a trade.</small>
      <table class="split-t-book">
        <thead>
          <tr>
            <th style="text-align:right">Bid Qty</th>
            <th class="split-divider" style="text-align:right;color:var(--color-buy-bright)">Bid ₿</th>
            <th style="text-align:left;color:var(--color-sell-bright)">Ask ₿</th>
            <th style="text-align:right">Ask Qty</th>
          </tr>
        </thead>
        <tbody>
          ${rows.join('')}
        </tbody>
      </table>
    `;
  }

  /** The first Esc clears the calculation of the chosen item, the next one closes the details. */
  onEscape() {
    const code = this.current, seen = !this.wide.matches || !this.showsHistory;
    if (!seen || ![this.buySimSelection, this.sellSimSelection].map(picks => picks.delete(code)).some(Boolean)) return super.onEscape();
    const row = document.activeElement?.closest?.('.ladder-row');
    renderKeepingFocus(this.mountEl, row, () => this.renderTableRows());
  }

  onClick(target) {
    if (super.onClick(target)) return true;
    const mode = target.closest('[data-switch-code]'), ladder = target.closest('[data-toggle-ladder]');
    const tier = target.closest('[data-ladder-tier]'), reset = target.closest('[data-reset-sim]');
    if (mode) this.mobileBookMode.set(mode.dataset.switchCode, mode.dataset.mode);
    else if (ladder) {
      const code = ladder.dataset.toggleLadder, buy = ladder.dataset.side === 'buy';
      const open = buy ? this.showFullBuyLadder : this.showFullSellLadder, picks = buy ? this.buySimSelection : this.sellSimSelection;
      if (!open.delete(code)) open.add(code);
      else if (picks.get(code) >= COMPACT_TIER_LIMIT) picks.delete(code); // Its price is folded away too
    } else if (tier) {
      const code = tier.dataset.ladderCode, index = Number(tier.dataset.ladderTier);
      const picks = tier.dataset.ladderSide === 'buy' ? this.buySimSelection : this.sellSimSelection;
      if (picks.get(code) === index) picks.delete(code);
      else picks.set(code, index);
    } else if (reset) (reset.dataset.side === 'buy' ? this.buySimSelection : this.sellSimSelection).delete(reset.dataset.resetSim);
    else return false;
    renderKeepingFocus(this.mountEl, mode || ladder || tier || reset, () => this.renderTableRows());
    return true;
  }

  chartOptions() {
    const percent = v => `${v.toFixed(2)}%`;
    return {
      title: 'Order Book History',
      metrics: [
        {
          key: 'buy_pressure_pct',
          label: 'Buy Pressure (%)',
          presetSort: 'extreme50',
          tangled: true,
          getSeries: series => series.buy_pressure_pct || series.liquidity_pct || [],
          yMin: 0,
          yMax: 100,
          refLine: 50,
          yFormatter: v => `${Math.round(Number(v))}%`,
          itemFormatter: v => `${Number(v).toFixed(1)}%`,
        },
        { key: 'buy_money_btc', label: 'Buy Demand (₿)', log: true, yFormatter: v => `${formatBtcShort(v)} ₿`, itemFormatter: v => formatBtcShort(v) },
        { key: 'total_pp', label: 'Sell (PP)', log: true },
        { key: 'total_units', label: 'Sell (pcs)', log: true },
        { key: 'spread_pct', label: 'Spread (%)', tangled: true, yFormatter: percent, itemFormatter: percent },
      ],
      defaultMetric: 'buy_pressure_pct',
      includeCases: true,
      yFormatter: v => formatCompact(v),
    };
  }
}
