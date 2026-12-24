import { store } from '../store.js';
import {
  formatPrice,
  formatInt,
  formatMoney,
  formatCompact,
  formatPct,
  escapeHtml,
  renderItemName,
  formatDateRange,
  formatDateShort,
} from '../utils/format.js';
import { keepPlace, renderKeepingFocus, syncParams } from '../utils/dom.js';
import { renderEntityInline, renderTierPills } from '../components/entityBadge.js';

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

function fmtPcs(val) {
  const n = Number(val) || 0;
  return `${formatInt(n)} ${n === 1 ? 'pc' : 'pcs'}`;
}

/**
 * View Module: Market Subtab 3 — Top-25 Market Leaderboards.
 * Supports:
 * - Scope: All Commodities (or Specific Commodity selected from the wrapped multi-row pill grid)
 * - 4 Ranking Metrics: Live Sell, Live Buy, Top Buyers (₿), Top Sellers (₿)
 * - Time Window (for Realized Trades): 24h, 7d, 30d, all
 * - Expandable Multi-Commodity Breakdown Drawer per participant
 */
export class LeaderboardsView {
  constructor(mountEl) {
    this.mountEl = mountEl;
    this.mobile = matchMedia('(max-width: 768px)');
    this.mobile.addEventListener('change', () => {
      if (this.data) this.render();
    });
    this.data = null;
    this.scope = 'all'; // 'all' | 'item'
    this.selectedItem = 'steel';
    this.metric = 'live_sell'; // 'live_sell' | 'live_buy' | 'trade_buyers' | 'trade_sellers'
    this.window = '24h'; // '24h' | '7d' | '30d' | 'all'
    this.expandedRows = new Set();
    this.mobileItemsOpen = false;
  }

  async init(forceRefresh = false) {
    await store.ensureMeta(forceRefresh);
    this.data = await store.fetchSlice('leaderboards.json', forceRefresh);
    this.render();
  }

  refresh(data) {
    this.data = data;
    keepPlace(this.mountEl, () => this.render());
  }

  /** The address names the board on screen, so F5 and a shared link open the same one. */
  syncUrl() {
    const trades = this.isTradesMetric(), plain = this.scope === 'all' && this.metric === 'live_sell';
    syncParams({
      mode: plain ? null : this.metric,
      item: plain ? null : this.scope === 'all' ? 'all' : this.selectedItem,
      window: trades ? this.window : null,
    });
  }

  /** A click on a filter or a row: redraw, keep the keyboard focus, name the board in the address. */
  update(control) {
    renderKeepingFocus(this.mountEl, control, () => this.render());
    this.syncUrl();
  }

  applyDeepLink({ item = null, mode = null, window: winKey = null } = {}) {
    const board = () => [this.metric, this.window, this.scope, this.selectedItem].join();
    const before = board();
    if (mode && ['live_sell', 'live_buy', 'trade_buyers', 'trade_sellers'].includes(mode)) {
      this.metric = mode;
    }
    if (winKey && ['24h', '7d', '30d', 'all'].includes(winKey)) {
      this.window = winKey;
    }
    if (item === 'all') {
      this.scope = 'all';
    } else if (item && store.meta?.items?.[item]) {
      this.scope = 'item';
      this.selectedItem = item;
    }
    if (board() === before) return;
    this.mobileItemsOpen = false;
    this.expandedRows.clear();
    if (this.data) this.render();
  }

  renderPeriodBadge(windowKey) {
    if (windowKey === '24h') return '';
    const info = (this.data && this.data.periods_info && this.data.periods_info[windowKey]) || null;
    if (!info) return '';

    const count = info.days_count || 0;
    const target = info.target_days || 0;
    const isPartial = Boolean(info.is_partial);
    const rangeText = formatDateRange(info.start_date, info.end_date);
    const tooltip = `Data available: ${info.start_date || ''} to ${info.end_date || ''} (${count} day${count === 1 ? '' : 's'})`;

    if (windowKey === 'all') {
      return `
        <span class="period-badge" title="${escapeHtml(tooltip)}">
          ${count}d total<span class="desktop-only">${rangeText ? ` (${rangeText})` : ''}</span>
        </span>
      `;
    }

    if (isPartial) {
      return `
        <span class="period-badge badge-warning" title="${escapeHtml(tooltip)}">
          ⚠️ ${count}d / ${target}d<span class="desktop-only">${rangeText ? ` (${rangeText})` : ''}</span>
        </span>
      `;
    }

    return `
      <span class="period-badge desktop-only" title="${escapeHtml(tooltip)}">
        ${rangeText ? escapeHtml(rangeText) : `${target}d`}
      </span>
    `;
  }

  isTradesMetric() {
    return !this.metric.startsWith('live_');
  }

  getActiveLeaderboardList() {
    if (!this.data) return { list: [], primaryLabel: 'Value' };

    if (this.scope === 'all') {
      const block = this.data.global_pp || {};
      if (this.metric === 'live_sell') {
        return {
          primaryLabel: 'Active Sell (PP)',
          primaryFormat: (v) => `${formatInt(v)} PP`,
          secondaryFormat: (v, entry) =>
            v > 0 && v !== entry?.value ? fmtPcs(v) : '',
          list: block.live_depth?.top_sellers_pp || [],
        };
      }
      if (this.metric === 'live_buy') {
        return {
          primaryLabel: 'Locked Capital (₿)',
          primaryFormat: (v) => `${formatMoney(v)} ₿`,
          secondaryFormat: (v) => (v > 0 ? `${formatInt(v)} PP` : ''),
          list: block.live_depth?.top_buyers_pp || [],
        };
      }

      const tPeriod = (block.trades && block.trades[this.window]) || {};
      if (this.metric === 'trade_buyers') {
        return {
          primaryLabel: `Total Spent (${this.window.toUpperCase()})`,
          primaryFormat: (v) => `${formatMoney(v)} ₿`,
          secondaryFormat: (v) => (v > 0 ? `${formatInt(v)} PP` : ''),
          list: tPeriod.top_buyers || tPeriod.top_buyers_money || [],
        };
      }
      return {
        primaryLabel: `Total Earned (${this.window.toUpperCase()})`,
        primaryFormat: (v) => `${formatMoney(v)} ₿`,
        secondaryFormat: (v) => (v > 0 ? `${formatInt(v)} PP` : ''),
        list: tPeriod.top_sellers || tPeriod.top_sellers_money || [],
      };
    }

    // Specific Item Scope
    const itemMeta = store.getItemMeta(this.selectedItem);
    const block = (this.data.by_item && this.data.by_item[this.selectedItem]) || {};
    if (this.metric === 'live_sell') {
      return {
        primaryLabel: itemMeta.pp > 0 ? `${itemMeta.short || itemMeta.name} Supply (PP)` : `${itemMeta.short || itemMeta.name} (Units)`,
        primaryFormat: (v) =>
          itemMeta.pp > 0 ? `${formatInt(v * itemMeta.pp)} PP` : fmtPcs(v),
        secondaryFormat: (v, entry) =>
          itemMeta.pp > 1
            ? `${fmtPcs(entry?.value)} (${formatPct(v, 1)})`
            : `${formatPct(v, 1)} share`,
        list: block.live_depth?.top_sellers || [],
      };
    }
    if (this.metric === 'live_buy') {
      return {
        primaryLabel: `${itemMeta.short || itemMeta.name} Bids (₿)`,
        primaryFormat: (v) => `${formatMoney(v)} ₿`,
        secondaryFormat: (v) =>
          itemMeta.pp > 0 ? `${formatInt(v * itemMeta.pp)} PP` : fmtPcs(v),
        list: block.live_depth?.top_buyers || [],
      };
    }

    const tPeriod = (block.trades && block.trades[this.window]) || {};
    const isBuy = this.metric === 'trade_buyers';
    const list = isBuy
      ? tPeriod.top_buyers || tPeriod.top_buyers_money || []
      : tPeriod.top_sellers || tPeriod.top_sellers_money || [];

    return {
      primaryLabel: isBuy
        ? `Spent on ${itemMeta.short || itemMeta.name} (${this.window.toUpperCase()})`
        : `Earned on ${itemMeta.short || itemMeta.name} (${this.window.toUpperCase()})`,
      primaryFormat: (v) => `${formatMoney(v)} ₿`,
      secondaryFormat: (v) =>
        itemMeta.pp > 0 ? `${formatInt(v * itemMeta.pp)} PP` : fmtPcs(v),
      list,
    };
  }

  render() {
    if (!this.mountEl || !this.data) return;

    const prodLines = store.meta && store.meta.production_lines;
    const orderedRef = prodLines ? Object.values(prodLines).flat() : CANONICAL_LINE_ORDER;
    const orderIdx = new Map(orderedRef.map((c, idx) => [c, idx]));

    const allItemCodes = Object.keys((store.meta && store.meta.items) || {}).sort((a, b) => {
      const idxA = orderIdx.has(a) ? orderIdx.get(a) : 999;
      const idxB = orderIdx.has(b) ? orderIdx.get(b) : 999;
      if (idxA !== idxB) return idxA - idxB;
      return (store.getItemMeta(a)?.name || a).localeCompare(store.getItemMeta(b)?.name || b);
    });
    const itemPillsHtml = allItemCodes
      .map((code) => {
        const m = store.getItemMeta(code);
        const isActive = this.scope === 'item' && this.selectedItem === code;
        return `
          <button
            type="button"
            class="lb-item-chip ${isActive ? 'active' : ''}"
            data-select-item="${escapeHtml(code)}"
          >
            <img src="assets/${escapeHtml(code)}.webp" alt="" class="lb-chip-icon" />
            <span>${escapeHtml(m.short || m.name)}</span>
          </button>
        `;
      })
      .join('');

    const activeBoard = this.getActiveLeaderboardList();
    const allItemsSubNote =
      this.metric === 'live_sell'
        ? `<span class="count-tag">(excl. Cases &amp; Scraps)</span>`
        : '';

    const selectedMeta = this.scope === 'item' ? store.getItemMeta(this.selectedItem) : null;
    const mobileToggleLabel =
      this.scope === 'item' && selectedMeta
        ? `<img src="assets/${escapeHtml(this.selectedItem)}.webp" alt="" class="lb-chip-icon" /><span>Item: <strong>${escapeHtml(selectedMeta.name)}</strong></span>`
        : `<span>🌐 Item: <strong>All Items</strong></span>`;

    this.mountEl.innerHTML = `
      <!-- Clean Multi-Row Filter Bar (2x2 metrics + collapsible item picker on mobile) -->
      <div class="table-card lb-filter-card">
        <!-- Row 1: 4 Ranking Metrics + Time Window (for Trades) -->
        <div class="lb-filter-top-row">
          <div class="lb-metrics-grid">
            <button type="button" class="filter-pill ${this.metric === 'live_sell' ? 'active' : ''}" data-lb-metric="live_sell">
              🏷️ Live Sell
            </button>
            <button type="button" class="filter-pill ${this.metric === 'live_buy' ? 'active' : ''}" data-lb-metric="live_buy">
              🛒 Live Buy
            </button>
            <button type="button" class="filter-pill ${this.metric === 'trade_buyers' ? 'active' : ''}" data-lb-metric="trade_buyers">
              🛒 Top Buyers (₿)
            </button>
            <button type="button" class="filter-pill ${this.metric === 'trade_sellers' ? 'active' : ''}" data-lb-metric="trade_sellers">
              🏷️ Top Sellers (₿)
            </button>
          </div>

          ${
            this.isTradesMetric()
              ? `
              <div class="lb-window-pills">
                <button type="button" class="filter-pill ${this.window === '24h' ? 'active' : ''}" data-lb-window="24h">24H</button>
                <button type="button" class="filter-pill ${this.window === '7d' ? 'active' : ''}" data-lb-window="7d">7D</button>
                <button type="button" class="filter-pill ${this.window === '30d' ? 'active' : ''}" data-lb-window="30d">30D</button>
                <button type="button" class="filter-pill ${this.window === 'all' ? 'active' : ''}" data-lb-window="all">All Time</button>
                ${this.renderPeriodBadge(this.window)}
              </div>`
              : ''
          }
        </div>

        <!-- Mobile Collapsible Item Picker Toggle -->
        <button type="button" class="lb-mobile-item-toggle ${this.mobileItemsOpen ? 'open' : ''}" data-toggle-lb-items="1">
          <span class="lb-mobile-toggle-left">${mobileToggleLabel}</span>
          <span class="lb-mobile-toggle-caret">${this.mobileItemsOpen ? '▲ Hide' : '▼ Filter'}</span>
        </button>

        <!-- Row 2+: Alphabetical Commodity Pills (always visible on desktop, collapsible on mobile) -->
        <div class="lb-items-grid ${this.mobileItemsOpen ? 'mobile-open' : ''}">
          <button
            type="button"
            class="lb-item-chip ${this.scope === 'all' ? 'active' : ''}"
            data-scope="all"
          >
            <span>🌐 All Items</span>
            ${allItemsSubNote}
          </button>
          ${itemPillsHtml}
        </div>
      </div>

      <!-- Leaderboard Table Card (Starts directly with table header, no extra banner) -->
      <div class="table-card">
        <table class="terminal-table lb-table ${this.scope === 'all' ? 'lb-scope-all' : 'lb-scope-item'}">
          <thead>
            <tr>
              <th style="width:46px;text-align:center">#</th>
              <th style="text-align:left">Participant</th>
              ${this.scope === 'all' ? '<th class="desktop-only-col" style="width:32%;text-align:left">Top Items</th>' : ''}
              <th class="lb-val-col" style="text-align:right">${escapeHtml(activeBoard.primaryLabel)}</th>
            </tr>
          </thead>
          <tbody data-role="lb-tbody">
            ${this.renderLeaderboardRows(activeBoard)}
          </tbody>
        </table>
      </div>
    `;

    this.bindEvents();
  }

  renderTopItemsPreview(entry) {
    const breakdown = entry.by_item || [];
    if (!breakdown.length) return '<span class="text-muted mono" style="font-size:max(11px,0.74rem)">—</span>';

    const usePp = this.metric === 'live_sell';
    const scored = breakdown
      .map((b) => {
        const meta = store.getItemMeta(b.item);
        const weight = usePp
          ? Number(b.pp) > 0
            ? Number(b.pp)
            : meta.pp > 0
              ? (Number(b.units) || 0) * meta.pp
              : Number(b.units) || 0
          : Number(b.money) || 0;
        return { code: b.item, meta, weight };
      })
      .filter((x) => x.weight > 0)
      .sort((a, b) => b.weight - a.weight);

    const totalW = scored.reduce((s, x) => s + x.weight, 0) || 1;
    const top3 = scored.slice(0, 3);
    const extra = scored.length - top3.length;

    const pills = top3
      .map((x) => {
        const pct = Math.max(1, Math.round((x.weight / totalW) * 100));
        return `
          <span class="lb-top-item-pill" title="${escapeHtml(x.meta.name)}: ${pct}%">
            <img src="assets/${escapeHtml(x.code)}.webp" alt="" class="lb-top-item-icon" loading="lazy" />
            <span class="mono">${pct}%</span>
          </span>
        `;
      })
      .join('');

    return `
      <div class="lb-top-items-cell">
        ${pills}
        ${extra > 0 ? `<span class="lb-top-item-more mono">+${extra}</span>` : ''}
      </div>
    `;
  }

  renderLeaderboardRows(board) {
    const isMobile = this.mobile.matches;
    const colSpan = this.scope === 'all' && !isMobile ? 4 : 3;
    const list = board.list || [];
    if (!list.length) {
      return `
        <tr>
          <td colspan="${colSpan}" class="text-center text-muted" style="padding:28px">
            No participants found for this leaderboard filter.
          </td>
        </tr>
      `;
    }

    const rowsHtml = [];
    list.slice(0, 25).forEach((entry, idx) => {
      const rank = idx + 1;
      const rowKey = `${entry.id || idx}`;
      const isExpanded = this.expandedRows.has(rowKey);
      const rankClass = rank <= 3 ? `rank-${rank}` : '';

      const primaryStr = board.primaryFormat(entry.value, entry);
      const secondaryStr = board.secondaryFormat(entry.sub_value, entry);

      rowsHtml.push(`
        <tr tabindex="0" aria-expanded="${isExpanded}" class="item-row ${isExpanded ? 'expanded' : ''}" data-lb-row="${escapeHtml(rowKey)}">
          <td class="text-center">
            <span class="rank-badge ${rankClass}">#${rank}</span>
          </td>
          <td>
            <div class="lb-participant-cell">
              <span class="expand-caret">▶</span>
              ${renderEntityInline(entry, true)}
            </div>
          </td>
          ${this.scope === 'all' ? `<td class="desktop-only-col">${this.renderTopItemsPreview(entry)}</td>` : ''}
          <td class="text-right">
            <span class="metric-primary text-buy">${escapeHtml(primaryStr)}</span>
            ${secondaryStr ? `<span class="metric-sub">${escapeHtml(secondaryStr)}</span>` : ''}
          </td>
        </tr>
      `);

      if (isExpanded) {
        rowsHtml.push(this.renderParticipantBreakdown(entry, colSpan));
      }
    });

    return rowsHtml.join('');
  }

  renderParticipantBreakdown(entry, colSpan = 3) {
    const breakdown = entry.by_item || [];
    if (!breakdown.length) {
      return `
        <tr class="drawer-row">
          <td colspan="${colSpan}">
            <div class="drawer-container">
            <div class="lb-drawer-head"><strong style="overflow-wrap:anywhere">${escapeHtml(entry.name || 'Unknown')}</strong>
            ${this.scope === 'item' ? store.watchButton(this.selectedItem) : ''}</div>
              <span class="text-muted">No per-commodity breakdown available.</span>
            </div>
          </td>
        </tr>
      `;
    }

    const cardsHtml = breakdown
      .map((b) => {
        const code = b.item;
        const meta = store.getItemMeta(code);
        const ordersHtml = renderTierPills(b.orders, 6);

        const itemPp =
          b.pp > 0 ? b.pp : meta.pp > 0 ? (Number(b.units) || 0) * meta.pp : 0;
        const showPcs = itemPp === 0 || (meta.pp > 1 && b.units > 0 && b.units !== itemPp);

        return `
          <div class="lb-commodity-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
              <div style="display:flex;align-items:center;gap:6px">
                <img src="assets/${escapeHtml(code)}.webp" alt="" style="width:22px;height:22px;object-fit:contain" />
                <strong style="font-size:max(11px,0.82rem)">${renderItemName(meta)}</strong>
              </div>
              ${b.avg_price > 0 ? `<span class="text-muted mono nowrap" style="font-size:max(11px,0.7rem)">~${formatPrice(b.avg_price)} ₿</span>` : ''}
            </div>
            <div class="mono lb-commodity-stats">
              <span class="lb-commodity-vol">
                ${itemPp > 0 ? `<span class="text-pp">${formatInt(itemPp)} PP</span>` : ''}
                ${showPcs ? `<span class="text-secondary">${fmtPcs(b.units)}</span>` : ''}
              </span>
              ${b.money > 0 ? `<span class="text-btc nowrap">${formatMoney(b.money)} ₿</span>` : ''}
            </div>
            ${ordersHtml ? `<div class="order-pills-row">${ordersHtml}</div>` : ''}
          </div>
        `;
      })
      .join('');

    return `
      <tr class="drawer-row">
        <td colspan="${colSpan}">
          <div class="drawer-container">
            <div class="lb-drawer-head"><strong style="overflow-wrap:anywhere">${escapeHtml(entry.name || 'Unknown')}</strong>
            ${this.scope === 'item' ? store.watchButton(this.selectedItem) : ''}</div>
            <div class="top3-strip-label">
              <span>Commodity Breakdown (${breakdown.length} item${breakdown.length > 1 ? 's' : ''})</span>
            </div>
            <div class="lb-breakdown-grid">
              ${cardsHtml}
            </div>
          </div>
        </td>
      </tr>
    `;
  }

  bindEvents() {
    this.mountEl.querySelectorAll('[data-toggle-lb-items]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.mobileItemsOpen = !this.mobileItemsOpen;
        this.update(btn);
      });
    });

    this.mountEl.querySelectorAll('[data-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.scope = btn.dataset.scope;
        this.mobileItemsOpen = false;
        this.expandedRows.clear();
        this.update(btn);
      });
    });

    this.mountEl.querySelectorAll('[data-select-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.scope = 'item';
        this.selectedItem = btn.dataset.selectItem;
        this.mobileItemsOpen = false;
        this.expandedRows.clear();
        this.update(btn);
      });
    });

    this.mountEl.querySelectorAll('[data-lb-metric]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.metric = btn.dataset.lbMetric;
        this.expandedRows.clear();
        this.update(btn);
      });
    });

    this.mountEl.querySelectorAll('[data-lb-window]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.window = btn.dataset.lbWindow;
        this.expandedRows.clear();
        this.update(btn);
      });
    });

    this.mountEl.querySelectorAll('[data-lb-row]').forEach((row) => {
      row.addEventListener('click', () => {
        const key = row.dataset.lbRow;
        if (this.expandedRows.has(key)) {
          this.expandedRows.delete(key);
        } else {
          this.expandedRows.add(key);
        }
        this.update(row);
      });
    });
  }
}
