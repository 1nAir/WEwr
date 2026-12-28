import { store } from '../store.js';
import { escapeHtml, renderItemName } from '../utils/format.js';
import { WIDE, chartLibrary, holdStill, keepPlace, observeOnce, refreshHistory, renderKeepingFocus, syncParams } from '../utils/dom.js';
import { isOlder } from '../utils/freshness.js';
import { HistoryChartWidget } from './historyChart.js';
import { ownHeight, ownHistory } from './ownHistory.js';

/**
 * A table of items with details and a history chart. Profitability, Order Book, Trades and Companies share it.
 * On a wide screen a row picks the item and its details stay on the right, on others they open under the row.
 * The chart is below the table. On a wide screen the History tab of the details brings it up next to the table.
 * Until a row is picked, the wide screen shows the first one, unless the user has closed the details.
 * The chosen item, `store.state.item`, is the same on all of these screens.
 * With ownChart() the details start with the recent history of that item.
 *
 * A subclass sets the fields below and writes items(), getSortedCodes(), columns(), renderCells() and renderDetails().
 */
export class ItemTableView {
  rowAttr = 'item-row'; // Rows carry data-<rowAttr>="<code>"
  listWidth = 520; // Of the list next to the details, px
  sortKey = '';
  sortFields = [];
  historyFile = '';
  historyId = '';
  tableClass = '';

  constructor(mountEl) {
    this.mountEl = mountEl;
    this.data = null;
    this.sortField = '';
    this.sortDesc = true;
    this.expandedItems = new Set(); // Open rows of a narrow screen
    this.first = null; // The row a wide screen opens by itself. It is not a choice, so the address does not name it
    this.drawn = null; // The item whose details are on screen
    this.unwatched = null; // Left Mine a moment ago, its details stay so a slip can be undone
    this.openMore = new Set(); // <details> left open by the user
    this.chartWidget = null;
    this.historyMount = null; // The element of the chart, it moves between the tab and the place below the table
    this.mobile = matchMedia('(max-width: 768px)');
    this.wide = matchMedia(WIDE);
    // The chart stays, also in full screen: only the table differs.
    this.mobile.addEventListener('change', () => this.redraw());
    this.wide.addEventListener('change', () => {
      if (!this.wide.matches && this.selected) this.openRows().add(this.selected);
      this.redraw();
    });
    window.addEventListener('resize', () => {
      this.ownFit = null;
      if (this.wide.matches) this.fillOwn();
    });
    mountEl?.addEventListener('click', e => {
      if (e.target.closest(`#${this.historyId}`)) return;
      this.onClick(e.target);
    });
    mountEl?.addEventListener('keydown', e => {
      const direction = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (!direction || !this.wide.matches || !this.current || !e.target.matches('tr.item-row')) return;
      e.preventDefault();
      this.step(direction);
    });
    // Runs before the layers above the page handle Esc, so it sees what is open.
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !this.mountEl?.offsetParent || e.target.matches?.('input,select,textarea')) return;
      if (document.querySelector('.chart-expanded, #modal-guide:not([hidden])') || this.mountEl.querySelector('.multi-panel:not([hidden])')) return;
      this.onEscape();
    }, true);
    // `toggle` does not bubble
    mountEl?.addEventListener('toggle', e => {
      const key = e.target.dataset?.more;
      if (key) this.openMore[e.target.open ? 'add' : 'delete'](key);
    }, true);
  }

  /** Items on this screen by code. */
  items() { return this.data?.items || {}; }
  openRows() { return this.expandedItems; }
  get selected() { return Object.hasOwn(this.items(), store.state.item || '') ? store.state.item : null; }
  set selected(code) { store.state.item = code; }
  /** The chosen item, unless Mine hides it here. It stays chosen for the other screens. */
  get current() {
    if (this.selected && this.stays(this.selected)) return this.selected;
    return this.wide.matches && !store.prefs.detailsClosed && Object.hasOwn(this.items(), this.first || '') && this.stays(this.first) ? this.first : null;
  }
  stays(code) { return this.inList(code) || code === this.unwatched; }
  /** Fresh data must not swap the details being read, so the first row stays while it is in the list. */
  pickFirst() {
    const codes = this.visibleCodes();
    if (codes.length && !codes.includes(this.first) && !(this.first && this.first === this.unwatched)) this.first = codes[0];
  }
  get showsHistory() { return !!this.historyMount && store.prefs.sideTab === 'history'; }
  isOpen(code) { return this.wide.matches ? this.current === code : this.openRows().has(code); }

  restoreSort(defaultField) {
    const [field, desc] = store.prefs.sort?.[this.sortKey] || [];
    const known = this.sortFields.includes(field);
    this.sortField = known ? field : defaultField;
    this.sortDesc = known ? desc !== false : true;
  }

  // ---- The chosen item -------------------------------------------------------------------------

  row(code) { return this.mountEl.querySelector(`[data-${this.rowAttr}="${CSS.escape(code)}"]`); }

  anchored(code, render) { holdStill(() => this.row(code), render); }

  toggle(code, row) {
    const open = this.isOpen(code), rows = this.openRows();
    if (this.wide.matches) this.choose(this.selected === code && open ? null : code);
    else if (open) {
      rows.delete(code);
      if (this.selected === code) this.selected = null;
    } else {
      rows.add(code);
      this.selected = code;
    }
    this.anchored(code, () => renderKeepingFocus(this.mountEl, row, () => this.renderTableRows()));
    this.syncUrl();
  }

  /** Closed details stay closed on every screen until a row is picked again. */
  choose(code) {
    this.selected = code;
    if (store.prefs.detailsClosed !== !code) store.save({ detailsClosed: !code });
  }

  /** Arrow keys walk through the table. */
  step(direction) {
    const codes = this.visibleCodes(), at = codes.indexOf(this.current);
    const next = codes[at < 0 ? (direction > 0 ? 0 : codes.length - 1) : at + direction];
    if (!next) return;
    this.choose(next);
    this.renderTableRows();
    this.syncUrl();
    const row = this.row(next);
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest' });
  }

  close() {
    const code = this.current;
    this.choose(null);
    if (code) this.anchored(code, () => this.renderTableRows());
    if (code) this.row(code)?.focus({ preventScroll: true });
    this.syncUrl();
  }

  /** Esc closes the details on a wide screen. */
  onEscape() { if (this.wide.matches && this.current) this.close(); }

  /** A link to an item opens it, even when the list was narrowed to Mine. */
  focusItem(code) {
    if (!code || !Object.hasOwn(this.items(), code)) return;
    this.selected = code;
    this.openRows().add(code);
    if (this.mineOnly() && !store.prefs.favorites.includes(code)) store.save({ mineOnly: false });
    this.redraw();
    this.row(code)?.scrollIntoView({ block: this.wide.matches ? 'nearest' : 'center' });
  }

  /** F5 and a shared link open the same item. */
  syncUrl() {
    const code = this.selected;
    syncParams({ item: code && this.inList(code) && this.isOpen(code) ? code : null });
  }

  /** Back on this screen: another one may have changed the item, Mine or My Market. */
  resume() {
    this.unwatched = null;
    if (this.selected && !this.wide.matches) this.openRows().add(this.selected);
    if (this.shown !== this.signature()) this.redraw();
    this.chartWidget?.syncPeriod();
    this.fillOwn();
  }

  signature() { return JSON.stringify([this.current, this.mineOnly(), store.prefs.favorites, store.prefs.sideTab]); }

  // ---- My Market filter ------------------------------------------------------------------------

  mineCount() { return store.prefs.favorites.filter(code => Object.hasOwn(this.items(), code)).length; }
  mineOnly() { return !!store.prefs.mineOnly && this.mineCount() > 0; }
  inList(code) { return !this.mineOnly() || store.prefs.favorites.includes(code); }
  visibleCodes() { return this.getSortedCodes().filter(code => this.inList(code)); }

  setMine(on, button) {
    if (on && !this.mineCount()) {
      location.hash = '#favorites';
      return;
    }
    store.save({ mineOnly: on });
    this.unwatched = null;
    renderKeepingFocus(this.mountEl, button, () => this.redraw());
    this.syncUrl();
  }

  /**
   * The star of `code` was pressed. The details stay until the next visit, on a phone the row too, so a slip can be undone.
   * Without the last star there is no Mine: all rows come back. And a star pressed among all rows never leaves only Mine, that is what the button is for.
   */
  onPreferences(code) {
    if (!this.data) return;
    const over = !!this.drawnMine !== this.mineOnly();
    if (over) store.save({ mineOnly: false });
    if (this.drawn && !this.inList(this.drawn)) this.unwatched = this.drawn;
    if (over || (this.wide.matches && store.prefs.mineOnly)) this.anchored(code, () => this.redraw());
    else this.renderPills();
    this.syncUrl();
  }

  renderPills() {
    const box = this.mountEl.querySelector('[data-role="pills"]'), mine = this.mineOnly();
    if (!box) return;
    const focused = box.contains(document.activeElement) && document.activeElement.dataset.mine;
    const pill = (on, active, label) => `<button type="button" class="filter-pill ${active ? 'active' : ''}" data-mine="${on}" aria-pressed="${active}">${label}</button>`;
    box.innerHTML = pill('0', !mine, `All ${Object.keys(this.items()).length}`) + pill('1', mine, `★ Mine${this.mineCount() ? ' ' + this.mineCount() : ''}`);
    if (focused) box.querySelector(`[data-mine="${focused}"]`).focus({ preventScroll: true });
  }

  // ---- Drawing ---------------------------------------------------------------------------------

  /** Above both columns, and above the list only. */
  renderTop() { return ''; }
  renderToolbar() { return '<div class="table-tools"><div class="pills" role="group" aria-label="Items" data-role="pills"></div></div>'; }

  render(keepChart = false) {
    this.stopHistory?.();
    const keep = keepChart && this.chartWidget;
    if (!keep) {
      this.cancelObserver?.();
      this.chartWidget?.destroy();
      this.chartWidget = null;
    }
    if (!this.mountEl || !this.data) return;
    if (this.selected && !this.wide.matches) this.openRows().add(this.selected);
    if (!keep) {
      this.historyMount = this.chartOptions() && document.createElement('div');
      if (this.historyMount) Object.assign(this.historyMount, { id: this.historyId, innerHTML: '<div class="skeleton-loader">Loading history…</div>' });
    }
    this.mountEl.innerHTML = `${this.renderTop()}
      <div class="split" style="--list:${this.listWidth}px">
        <div class="split-list">${this.renderToolbar()}<div class="table-card" data-role="table"></div></div>
        <aside class="side" aria-label="Details" hidden><div class="side-head"></div><div class="side-body"></div></aside>
      </div>
      <div data-role="history"></div>`;
    this.bindControls?.();
    this.renderTable();
    if (this.historyMount && !keep) this.setupLazyChart();
  }

  /** Everything except the chart and the controls above the table. */
  redraw() {
    if (this.data && this.mountEl.querySelector('[data-role="table"]')) keepPlace(this.mountEl, () => this.renderTable());
  }

  renderTable() {
    this.mountEl.querySelector('[data-role="table"]').innerHTML = `<table class="terminal-table ${this.tableClass}">
      <thead><tr>${this.columns().map(c => this.renderHeader(c)).join('')}</tr></thead><tbody></tbody></table>`;
    this.renderTableRows();
  }

  renderHeader({ field, label, width, align = 'right', title = '' }) {
    const on = field && this.sortField === field, order = on ? (this.sortDesc ? 'descending' : 'ascending') : 'none';
    return `<th style="${width ? `width:${width}%;` : ''}text-align:${align}" ${title ? `title="${escapeHtml(title)}"` : ''}
      ${field ? `tabindex="0" data-sort="${field}" aria-sort="${order}" class="sortable ${on ? 'sorted' : ''}"` : ''}>${label}${
      on ? ` <span class="sort-arrow">${this.sortDesc ? '↓' : '↑'}</span>` : ''}</th>`;
  }

  sortBy(field, header) {
    this.sortDesc = this.sortField !== field || !this.sortDesc;
    this.sortField = field;
    this.first = null;
    store.saveSort(this.sortKey, field, this.sortDesc);
    renderKeepingFocus(this.mountEl, header, () => this.renderTable());
  }

  renderTableRows() {
    const tbody = this.mountEl.querySelector('[data-role="table"] tbody');
    if (!tbody) return;
    this.pickFirst();
    const items = this.items(), wide = this.wide.matches, columns = this.columns().length;
    tbody.innerHTML = this.visibleCodes().map(code => {
      const open = this.isOpen(code);
      const state = wide ? (open ? 'aria-current="true"' : '') : `aria-expanded="${open}"`;
      return `<tr tabindex="0" ${state} class="item-row ${open ? (wide ? 'selected' : 'expanded') : ''}" data-${this.rowAttr}="${escapeHtml(code)}">${this.renderCells(code, items[code], open)}</tr>${
        open && !wide ? `<tr class="drawer-row"><td colspan="${columns}"><div class="drawer-container">${this.renderDrawer(code, items[code])}</div></td></tr>` : ''}`;
    }).join('') || `<tr><td colspan="${columns}" class="text-center text-muted" style="padding:28px">${this.emptyText()}</td></tr>`;
    this.renderPills();
    this.renderSide();
    this.shown = this.signature();
    this.drawn = this.current;
    this.drawnMine = this.mineOnly();
    this.followChart();
  }

  followChart() { this.chartWidget?.follow(this.current, this.current === this.selected); }

  emptyText() { return 'No items available.'; }

  itemCell(code, sub = '') {
    return `<td><div class="product-cell"><span class="expand-caret">▶</span>
      <img src="assets/${escapeHtml(code)}.webp" alt="" class="item-icon" loading="lazy" />
      <div class="item-title-group"><div class="item-name-line">${renderItemName(store.getItemMeta(code))}</div>${sub}</div></div></td>`;
  }

  renderDrawer(code, item) {
    return `${this.ownBox(code)}${this.renderDetails(code, item)}<div class="side-links">${this.links(code)}</div>`;
  }

  /** The name, prices and links of the chosen item stay on top of its details. */
  sideTitle(code) {
    return `<img src="assets/${escapeHtml(code)}.webp" alt=""><b>${escapeHtml(store.getItemMeta(code).name)}</b>`;
  }

  renderSide() {
    const side = this.mountEl.querySelector('.side'), code = this.wide.matches ? this.current : null;
    if (!side) return;
    const scroll = side.dataset.code === code ? side.scrollTop : 0;
    side.hidden = !code;
    side.closest('.split').classList.toggle('has-side', !!code);
    side.dataset.code = code || '';
    const history = !!code && this.showsHistory, item = this.items()[code], body = side.querySelector('.side-body');
    const tab = (key, label) => `<button type="button" data-side-tab="${key}" aria-pressed="${history === (key === 'history')}">${label}</button>`;
    side.querySelector('.side-head').innerHTML = code ? `${this.sideTitle(code, item)}<span class="side-row">
      ${this.historyMount ? `<span class="segments" role="group" aria-label="View">${tab('details', 'Details')}${tab('history', 'History')}</span>` : ''}
      <span class="side-links">${this.links(code)}</span></span><button type="button" class="side-close" data-close-side title="Close (Esc)" aria-label="Close details">✕</button>` : '';
    body.innerHTML = code && !history ? this.ownBox(code) + this.renderDetails(code, item) : '';
    body.hidden = history;
    side.classList.toggle('has-chart', history);
    this.placeHistory(side, history);
    this.fillOwn();
    side.scrollTop = scroll;
  }

  /** Options of ownHistory(), or null for a screen without that chart. */
  ownChart() { return null; }
  ownBox(code) { return this.ownChart() ? `<div class="own-history" data-own="${escapeHtml(code)}"></div>` : ''; }
  /** One in the card of a wide screen, else one in every open row. */
  get ownBoxes() { return [...this.mountEl?.querySelectorAll('.own-history') || []]; }

  /** The details of the same item can grow when a list is opened, its chart keeps the height. */
  fitOwn(box) {
    if (this.ownFit?.code !== box.dataset.own) {
      const height = ownHeight(box);
      if (!height) return false;
      this.ownFit = { code: box.dataset.own, height };
    }
    box.style.setProperty('--own', `${this.ownFit.height}px`);
    return true;
  }

  /** Both charts read the same file. Without it the details stay as they are. */
  fillOwn() {
    const boxes = this.ownBoxes.filter(box => !box.closest('.side') || this.fitOwn(box)), history = store.cache.get(this.historyFile);
    if (!boxes.length) return;
    if (history) boxes.forEach(box => ownHistory(box, history, box.dataset.own, this.ownChart()));
    else {
      store.fetchSlice(this.historyFile).then(() => {
        if (!boxes[0].isConnected) return;
        this.fillOwn();
        this.catchUp();
      }, () => boxes.forEach(box => { box.hidden = true; }));
    }
  }

  /** One chart: in the card while its History tab is open, else below the table. */
  placeHistory(side, inside) {
    const below = this.mountEl.querySelector('[data-role="history"]'), home = inside ? side : below;
    below.hidden = inside;
    this.mountEl.classList.toggle('history-in-tab', inside);
    if (inside) {
      // The tab ends at the bottom of the window before the page is scrolled.
      side.style.setProperty('--side-top', `${Math.round(side.parentElement.getBoundingClientRect().top + window.scrollY)}px`);
    }
    if (!this.historyMount || (this.historyMount.parentElement === home && home.offsetParent)) return;
    home.append(this.historyMount);
    this.chartWidget?.fit();
  }

  showTab(key, button = null) {
    store.save({ sideTab: key });
    renderKeepingFocus(this.mountEl, button, () => this.renderSide());
    this.shown = this.signature();
  }

  /** From the chart of one item to the chart of all of them. */
  showAll(code) {
    if (this.wide.matches) {
      this.showTab('history');
      this.mountEl.querySelector('[data-side-tab=history]').focus({ preventScroll: true });
      return;
    }
    this.selected = code; // Other rows can be open too
    this.followChart();
    this.syncUrl();
    this.showHistory();
  }

  async showHistory() {
    const mount = this.historyMount;
    if (!this.chartWidget) await this.loadChart();
    if (mount.isConnected) (mount.querySelector('.chart-panel') || mount).scrollIntoView({ block: 'start' });
  }

  /** `screens` are the other places to look at the same item. */
  itemLinks(code, screens) {
    const item = encodeURIComponent(code), made = store.getItemMeta(code).pp > 0;
    const all = { signal: ['analytics/signals', 'Signal'], book: ['market/orderbook', 'Order Book'], trades: ['market/trades', 'Trades'],
      profit: ['profitability', 'Profitability'], companies: ['companies/items', 'Companies'] };
    return store.watchButton(code) + screens.filter(s => made || !['profit', 'companies'].includes(s))
      .map(s => `<a href="#${all[s][0]}?item=${item}">${all[s][1]}</a>`).join('');
  }

  // ---- Events ----------------------------------------------------------------------------------

  /** Returns true when the click was used. */
  onClick(target) {
    const sort = target.closest('th[data-sort]'), mine = target.closest('[data-mine]'), tab = target.closest('[data-side-tab]'), row = target.closest(`tr[data-${this.rowAttr}]`);
    if (sort) this.sortBy(sort.dataset.sort, sort);
    else if (mine) this.setMine(mine.dataset.mine === '1', mine);
    else if (tab) this.showTab(tab.dataset.sideTab, tab);
    else if (target.closest('[data-close-side]')) this.close();
    else if (target.closest('[data-own-all]')) this.showAll(target.closest('.own-history').dataset.own);
    else if (row) this.toggle(row.getAttribute(`data-${this.rowAttr}`), row);
    else return false;
    return true;
  }

  // ---- History chart ---------------------------------------------------------------------------

  /** Options of HistoryChartWidget, or null for a screen without a chart. */
  chartOptions() { return null; }

  /** A chance to bring the table up to date before its chart appears. */
  async beforeChart() {}

  refreshChart() {
    this.stopHistory?.();
    this.stopHistory = refreshHistory(store, this.historyFile, this.historyMount, history => {
      if (this.chartWidget?.historyData !== history) this.chartWidget?.refreshData(history);
      this.fillOwn();
    }, { minTs: this.data.timestamp, now: this.ownBoxes.some(box => !box.hidden), held: this.chartWidget?.historyData, tried: () => this.chartWidget?.showValues() });
  }

  /** The chart says how old it is. */
  historyLate() { return store.behind(this.historyFile, this.data.timestamp); }

  /** The history did not come together with the table: ask for it again. */
  catchUp() {
    const history = store.cache.get(this.historyFile) || this.chartWidget?.historyData;
    if (isOlder(this.historyFile, history, this.data.timestamp)) this.refreshChart();
    else store.late.delete(this.historyFile);
  }

  setupLazyChart() {
    const mount = this.historyMount;
    let pending;
    const load = async () => {
      try {
        await this.beforeChart();
        if (!mount.isConnected) return true;
        const [history] = await Promise.all([store.fetchSlice(this.historyFile), chartLibrary()]);
        if (!mount.isConnected) return true;
        this.chartWidget = new HistoryChartWidget({ mountEl: mount, state: this.chartState ||= {}, late: () => this.historyLate(), ...this.chartOptions() });
        this.followChart();
        this.chartWidget.setData(history);
        this.catchUp();
        if (history.labels?.at(-1) - this.data.timestamp > 120) window.dispatchEvent(new Event('newer-data'));
        return true;
      } catch {
        if (!mount.isConnected) return true;
        this.chartWidget?.destroy();
        this.chartWidget = null;
        mount.innerHTML = '<button class="action" type="button">Retry history</button>';
        mount.firstChild.onclick = this.loadChart;
        return false;
      }
    };
    this.loadChart = () => pending ||= load().then(ok => {
      if (!ok) pending = null;
      return ok;
    });
    this.cancelObserver = observeOnce(mount, this.loadChart);
  }
}
