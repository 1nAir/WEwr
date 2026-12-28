import { store } from '../store.js';
import {
  formatInt,
  formatBtcShort,
  formatCompact,
  formatPct,
  escapeHtml,
} from '../utils/format.js';
import { keepPlace, renderKeepingFocus, syncParams } from '../utils/dom.js';
import { ItemTableView } from '../components/itemTable.js';

const COUNTRY_LIMIT = 25, REGION_LIMIT = 10;
/** Safari and Firefox may break a line after the slash. */
const PER_HOUR = '<span class="nowrap">₿/hr</span>';
/** Many countries have a tax like 23.5%. */
const taxText = value => formatPct(value, Number.isInteger(Number(value) || 0) ? 0 : 1);
const TABLES = {
  items: { rowAttr: 'comp-item-row', sortKey: 'companies', sortFields: ['market_vs_prod_pct', 'companies', 'pp_hr', 'wages_hr'], first: 'pp_hr', listWidth: 640 },
  countries: { rowAttr: 'comp-country-row', sortKey: 'countries', sortFields: ['name', 'companies', 'wages_hr', 'wage_tax_hr'], first: 'wages_hr', listWidth: 600 },
};

function formatMetric(val) {
  const n = Number(val) || 0;
  const abs = Math.abs(n);
  if (abs > 0 && abs < 50) {
    const rounded1 = Math.round(n * 10) / 10;
    return Number.isInteger(rounded1)
      ? rounded1.toLocaleString('en-US')
      : rounded1.toLocaleString('en-US', {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        });
  }
  return Math.round(n).toLocaleString('en-US');
}

/**
 * Returns bar and text RGB colors for Traded vs Output %:
 * - < 100%: Blue (--color-pp), dimming from 90% -> 100%
 * - >= 100%: Green (--color-buy), dimming from 110% -> 100%
 */
function getTradedPctColors(pct) {
  const n = Number(pct) || 0;
  const isOver100 = n >= 100;
  const baseBar = isOver100 ? [16, 185, 129] : [56, 189, 248];
  const baseText = isOver100 ? [52, 211, 153] : [125, 211, 252];

  const dist = Math.min(10, Math.abs(n - 100));
  const t = dist / 10; // 1.0 outside [90..110], 0.0 at 100%
  const barScale = 0.45 + 0.55 * t;
  const textScale = 0.75 + 0.25 * t; // Still readable at 100%

  const barRgb = baseBar.map((c) => Math.round(c * barScale)).join(', ');
  const textRgb = baseText.map((c) => Math.round(c * textScale)).join(', ');
  return {
    barColor: `rgb(${barRgb})`,
    textColor: `rgb(${textRgb})`,
  };
}

/**
 * Companies of players from level 15: output, wages and taxes, by item and by country.
 */
export class CompaniesView extends ItemTableView {
  historyFile = 'companies_history.json';
  historyId = 'companies-history-mount';

  constructor(mountEl) {
    super(mountEl);
    this.expandedCountries = new Set();
    this.expandedRegionCountries = new Set();
    this.country = null; // The chosen country on a wide screen
    this.countrySearchQuery = '';
    this.hideEmptyCountries = true;
    this.allCountries = false;
    this.useTable('items');
  }

  /** By Items and By Countries share the code and keep their own order, rows and choice. */
  useTable(subtab) {
    this.subtab = subtab;
    const { first, ...table } = TABLES[subtab];
    Object.assign(this, table);
    this.restoreSort(first);
  }

  async init(forceRefresh = false, initialSubtab = null) {
    if (Object.hasOwn(TABLES, initialSubtab || '')) this.useTable(initialSubtab);
    await store.ensureMeta(forceRefresh);
    this.data = await store.fetchSlice('companies.json', forceRefresh);
    this.loadedAt = Date.now();
    this.render();
  }

  /** Traded % changes with every market update, while the time of the file stays the same for an hour. */
  async beforeChart() {
    if (Date.now() - this.loadedAt < 300000) return;
    this.loadedAt = Date.now();
    const data = await store.replaceSlice('companies.json', this.data.timestamp);
    if (data && this.subtab === 'items') this.refresh(data);
  }

  refresh(data) {
    this.data = data;
    this.loadedAt = Date.now();
    keepPlace(this.mountEl, () => this.render(true));
    if (this.subtab === 'items') this.refreshChart();
    else store.cache.delete(this.historyFile);
  }

  setSubtab(subtab) {
    if (!Object.hasOwn(TABLES, subtab)) return;
    this.useTable(subtab);
    if (this.data) this.render();
  }

  items() { return (this.subtab === 'items' ? this.data?.by_items : this.data?.by_countries) || {}; }
  openRows() { return this.subtab === 'items' ? this.expandedItems : this.expandedCountries; }
  get selected() {
    if (this.subtab === 'items') return super.selected;
    return Object.hasOwn(this.items(), this.country || '') ? this.country : null;
  }
  set selected(code) {
    if (this.subtab === 'items') super.selected = code;
    else this.country = code;
  }

  mineOnly() { return this.subtab === 'items' && super.mineOnly(); }
  /** A country that the search or "Hide empty" took out of the list does not stay on the right either. */
  stays(code) { return this.subtab === 'items' ? super.stays(code) : this.fits(code); }
  syncUrl() {
    if (this.subtab === 'items') super.syncUrl();
    else syncParams({ item: null });
  }

  focusItem(code) {
    if (this.subtab !== 'items') this.setSubtab('items');
    super.focusItem(code);
  }

  sortBy(field, header) {
    // Names start from A
    if (field === 'name' && this.sortField !== 'name') Object.assign(this, { sortField: 'name', sortDesc: true });
    super.sortBy(field, header);
  }

  getCountryFlagUrl(c, cKey) {
    const rawCode = String((c && c.code) || cKey || '')
      .split('_')[0]
      .trim()
      .toLowerCase();
    const flagCode = rawCode === 'uk' ? 'gb' : rawCode;
    return flagCode
      ? `https://flagcdn.com/w40/${encodeURIComponent(flagCode)}.png`
      : 'assets/guide.webp';
  }

  getCountryWageTaxHr(c) {
    const taxes = (c && c.taxes) || {};
    const incRate = (Number(taxes.income) || 0) / 100;
    const mgrRate = (Number(taxes.manager) || 0) / 100;
    return (
      (Number(c?.emp_wages_hr) || 0) * incRate +
      (Number(c?.mgr_wages_hr) || 0) * mgrRate
    );
  }

  // ---- Above the table -------------------------------------------------------------------------

  renderTop() {
    const { summary = {}, by_countries: countries = {} } = this.data;
    const tax = Object.values(countries).reduce((sum, c) => sum + this.getCountryWageTaxHr(c), 0);
    const tab = (key, label) => `<button type="button" class="subnav-pill ${this.subtab === key ? 'active' : ''}" data-comp-subtab="${key}" ${
      this.subtab === key ? 'aria-current="page"' : ''}>${label}</button>`;
    const total = (value, tone, label, small) => `<span><b class="${tone}">${value}</b> ${label}<small>${small}</small></span>`;
    return `<div class="market-subnav-bar comp-subnav-bar"><div class="market-subnav-pills">${tab('items', 'By Items')}${tab('countries', 'By Countries')}</div></div>
      <div class="totals two-lines">
        ${total(formatInt(summary.total_companies), '', 'companies', `${formatInt(summary.eligible_players)} players 15+ lvl`)}
        ${total(formatMetric(summary.total_pp_hr), 'text-pp', 'PP/hr', `${formatMetric(summary.total_pp_24h)} PP / 24h`)}
        ${total(formatMetric(summary.total_wages_hr), 'text-btc', 'wages ₿/hr', `${formatMetric(summary.total_wages_24h)} ₿ / 24h`)}
        ${total(`+${formatMetric(tax)}`, 'text-buy', 'tax ₿/hr', `+${formatMetric(tax * 24)} ₿ / 24h`)}</div>`;
  }

  renderToolbar() {
    if (this.subtab === 'items') return super.renderToolbar();
    const empty = Object.values(this.items()).filter(c => !Number(c.companies)).length;
    return `<div class="countries-toolbar">
      <div class="search-box countries-search-box">
        <svg class="search-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <circle cx="8.5" cy="8.5" r="5.5" /><path d="M13 13l4 4" stroke-linecap="round" /></svg>
        <input type="text" name="country_search" aria-label="Search country" class="search-input" data-role="comp-country-search"
          placeholder="Search country…" value="${escapeHtml(this.countrySearchQuery)}" />
        <button type="button" class="search-clear-btn" data-action="clear-country-search" aria-label="Clear search" ${this.countrySearchQuery ? '' : 'hidden'}>✕</button>
      </div>
      ${empty ? `<button type="button" class="filter-pill ${this.hideEmptyCountries ? 'active' : ''}" data-action="toggle-empty-countries"
        aria-pressed="${this.hideEmptyCountries}" title="Countries without active companies"><span>Hide empty</span><span class="count-tag">${empty}</span></button>` : ''}</div>`;
  }

  bindControls() {
    this.mountEl.querySelector('[data-role="comp-country-search"]')?.addEventListener('input', e => this.search(e.target.value));
  }

  search(query) {
    this.countrySearchQuery = query;
    this.first = null; // The first one found
    this.mountEl.querySelector('[data-action="clear-country-search"]').hidden = !query;
    this.renderTableRows();
  }

  // ---- Table -----------------------------------------------------------------------------------

  columns() {
    const mobile = this.mobile.matches;
    return this.subtab === 'items' ? [
      { label: '<span class="desktop-only">Item · </span>Traded %', field: 'market_vs_prod_pct', width: 30, align: 'left', title: 'Traded in 24h against the output of 24h' },
      { label: 'Comp<span class="unit">anies</span>', field: 'companies', width: 22 },
      { label: mobile ? 'PP/hr' : 'Output (PP/hr)', field: 'pp_hr', width: 25 },
      { label: mobile ? 'Wages<span class="unit">/h</span>' : 'Wages (₿/hr)', field: 'wages_hr', width: 23 },
    ] : [
      { label: mobile ? 'Country · Tax' : 'Country &amp; Tax', field: 'name', width: mobile ? 38 : 44, align: 'left' },
      { label: mobile ? 'Comp.' : 'Companies', field: 'companies', width: 18 },
      { label: mobile ? 'Wages<span class="unit">/h</span>' : 'Wages (₿/hr)', field: 'wages_hr', width: mobile ? 22 : 21 },
      { label: mobile ? 'Tax/h' : 'Tax (₿/hr)', field: 'wage_tax_hr', width: mobile ? 22 : 17 },
    ];
  }

  /** A country against the search and "Hide empty". */
  fits(code) {
    const country = this.items()[code], query = this.countrySearchQuery.trim().toLowerCase();
    return !(this.hideEmptyCountries && !Number(country.companies)) &&
      (!query || code.toLowerCase().includes(query) || String(country.name || code).toLowerCase().includes(query));
  }

  getSortedCodes() {
    const rows = this.items(), countries = this.subtab === 'countries', order = this.sortDesc ? -1 : 1;
    const name = code => String((countries ? rows[code].name : store.getItemMeta(code).name) || code);
    const value = code => countries && this.sortField === 'wage_tax_hr' ? this.getCountryWageTaxHr(rows[code]) : Number(rows[code][this.sortField]) || 0;
    return Object.keys(rows)
      .filter(code => !countries || this.fits(code))
      .sort((a, b) => order * ((this.sortField === 'name' ? 0 : value(a) - value(b)) || name(a).localeCompare(name(b))));
  }

  visibleCodes() {
    const codes = super.visibleCodes();
    this.hiddenRows = 0;
    if (this.subtab === 'items' || this.allCountries || this.countrySearchQuery.trim()) return codes;
    this.hiddenRows = Math.max(0, codes.length - COUNTRY_LIMIT);
    return codes.slice(0, COUNTRY_LIMIT);
  }

  renderTableRows() {
    super.renderTableRows();
    if (this.subtab === 'countries' && this.hiddenRows) {
      this.mountEl.querySelector('[data-role="table"] tbody').insertAdjacentHTML('beforeend',
        `<tr><td colspan="4" class="more-cell"><button type="button" class="ladder-expand-btn" data-all-countries>Show all ${COUNTRY_LIMIT + this.hiddenRows}</button></td></tr>`);
    }
  }

  emptyText() {
    return this.subtab === 'items' ? 'No items available.' : `No matching countries found.
      ${this.hideEmptyCountries ? '<button type="button" class="action" data-action="toggle-empty-countries">Show empty countries</button>' : ''}`;
  }

  renderShareSubLine(pct, colorVar = 'var(--color-pp)') {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    return `
      <div class="comp-share-sub">
        <div class="comp-share-bar-track">
          <div class="comp-share-bar-fill" style="width:${clamped}%;background:${colorVar}"></div>
        </div>
        <span class="comp-share-pct mono">${formatPct(pct, 1)}</span>
      </div>
    `;
  }

  renderCells(code, row) {
    return this.subtab === 'items' ? this.renderItemCells(code, row) : this.renderCountryCells(code, row);
  }

  renderItemCells(code, it) {
    const traded = Number(it.market_vs_prod_pct) || 0, { barColor, textColor } = getTradedPctColors(traded), known = it.pp_24h > 0;
    return `${this.itemCell(code, `<div class="liquidity-group" title="Traded in 24h: ${formatMetric(it.traded_pp_24h)} of ${formatMetric(it.pp_24h)} PP">
        <div class="liquidity-bar-track output-scale" style="background:rgba(255,255,255,0.08)">
          <div class="liquidity-bar-buy" style="width:${Math.max(0, Math.min(100, traded / 2))}%;background:${barColor}"></div></div>
        <span class="liquidity-pct" style="color:${textColor}">${known ? formatPct(traded, 0) : '—'}</span></div>`)}
      <td class="text-right"><span class="metric-primary">${formatInt(it.companies)}</span>${this.renderShareSubLine(it.companies_share_pct, 'var(--accent-primary)')}</td>
      <td class="text-right"><span class="metric-primary text-pp">${formatMetric(it.pp_hr)}</span>${this.renderShareSubLine(it.pp_share_pct, 'var(--color-pp)')}</td>
      <td class="text-right"><span class="metric-primary text-btc">${formatMetric(it.wages_hr)} ₿</span></td>`;
  }

  flag(code, country, style) {
    return `<img src="${this.getCountryFlagUrl(country, code)}" alt="" class="${style}" loading="lazy" onerror="this.onerror=null;this.src='assets/guide.webp';" />`;
  }

  renderCountryCells(code, c) {
    const income = taxText(c.taxes?.income), manager = taxText(c.taxes?.manager);
    return `<td><div class="product-cell"><span class="expand-caret">▶</span>${this.flag(code, c, 'comp-country-flag')}
        <div class="item-title-group"><div class="item-name-line"><span class="country-full">${escapeHtml(c.name)}</span></div>
          <div class="item-sub-line" title="Tax on employee wages and on manager wages"><span class="desktop-only">Employees ${income} · Managers ${manager}</span>
            <span class="mobile-only nowrap">${income} / ${manager}</span></div></div></div></td>
      <td class="text-right"><span class="metric-primary">${formatInt(c.companies)}</span>${this.renderShareSubLine(c.companies_share_pct, 'var(--accent-primary)')}</td>
      <td class="text-right"><span class="metric-primary text-btc">${formatMetric(c.wages_hr)} ₿</span></td>
      <td class="text-right"><span class="metric-primary text-buy">+${formatMetric(this.getCountryWageTaxHr(c))} ₿</span></td>`;
  }

  // ---- Details ---------------------------------------------------------------------------------

  links(code) { return this.subtab === 'items' ? this.itemLinks(code, ['profit', 'book', 'trades', 'signal']) : ''; }

  sideTitle(code, row) {
    return this.subtab === 'items' ? super.sideTitle(code) : `${this.flag(code, row, '')}<b>${escapeHtml(row.name)}</b>`;
  }

  renderDrawer(code, row) { return this.subtab === 'items' ? super.renderDrawer(code, row) : this.renderDetails(code, row); }

  renderDetails(code, row) {
    const change = value => value == null ? '—' : `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value)}`;
    const days = `<p class="fact-note">Last 3 days: output ${change(row.delta_pp_72h_pct)}${row.delta_pp_72h_pct == null ? '' : '%'} · companies ${change(row.delta_companies_72h)}</p>`;
    return this.subtab === 'items' ? this.renderItemDetails(row, days) : this.renderCountryDetails(code, row, days);
  }

  renderItemDetails(it, days) {
    const traded = Number(it.market_vs_prod_pct) || 0;
    const line = (label, hour, day, tone = '') => `<tr class="${tone ? 'total' : ''}"><td>${label}</td><td class="${tone}">${hour}</td><td class="${tone}">${day}</td></tr>`;
    const wages = (label, hour, day, tone) => line(label, formatMetric(hour), formatMetric(day), tone);
    return `<div><table class="fact-table"><thead><tr><th></th><th>per hour</th><th>24h</th></tr></thead><tbody>
        ${line('Output, PP', formatMetric(it.pp_hr), formatMetric(it.pp_24h))}
        ${line('Traded, PP', '', `${formatMetric(it.traded_pp_24h)}${it.pp_24h > 0 ? ` · ${formatPct(traded, 0)}` : ''}`)}
        ${wages('Wages, employees ₿', it.emp_wages_hr, (it.emp_wages_hr || 0) * 24)}
        ${wages('Wages, managers ₿', it.mgr_wages_hr, (it.mgr_wages_hr || 0) * 24)}
        ${wages('Wages, total ₿', it.wages_hr, it.wages_24h, 'text-btc')}</tbody></table>
      ${days}${traded > 100 ? '<p class="fact-note">Above 100% stock from earlier days was sold too.</p>' : ''}</div>`;
  }

  renderCountryDetails(code, c, days) {
    const mobile = this.mobile.matches, income = (Number(c.taxes?.income) || 0) / 100, manager = (Number(c.taxes?.manager) || 0) / 100;
    const employees = (Number(c.emp_wages_hr) || 0) * income, managers = (Number(c.mgr_wages_hr) || 0) * manager;
    const line = (label, wages, tax, total = false) => `<tr class="${total ? 'total' : ''}"><td>${label}</td><td class="${total ? 'text-btc' : ''}">${formatMetric(wages)}</td>
      <td class="${total ? 'text-buy' : ''}">${formatMetric(tax)}</td><td class="${total ? 'text-buy' : ''}">${formatMetric(tax * 24)}</td></tr>`;
    const regions = [...(c.regions || [])].sort((a, b) => (Number(b.wages_hr) || 0) - (Number(a.wages_hr) || 0));
    const full = this.expandedRegionCountries.has(code);
    return `<div><table class="fact-table"><thead><tr><th></th><th>Wages ${PER_HOUR}</th><th>Tax ${PER_HOUR}</th><th>Tax 24h</th></tr></thead><tbody>
        ${line(`Employees, ${taxText(c.taxes?.income)}`, c.emp_wages_hr, employees)}
        ${line(`Managers, ${taxText(c.taxes?.manager)}`, c.mgr_wages_hr, managers)}
        ${line('Total', c.wages_hr, employees + managers, true)}</tbody></table>${days}</div>
      <div><div class="caption"><span>Regions · ${regions.length}</span>${mobile ? '<small>₿/hr</small>' : ''}</div>
      ${regions.length ? `<table class="fact-table regions"><thead><tr><th>Region</th><th>Companies</th>${mobile ? '<th>Wages</th><th>Tax</th>' : `<th>Employee wages</th><th>Manager wages</th><th>Total ${PER_HOUR}</th><th>Tax ${PER_HOUR}</th>`}</tr></thead><tbody>
        ${(full ? regions : regions.slice(0, REGION_LIMIT)).map(r => `<tr><td>${escapeHtml(r.name)}</td><td>${formatInt(r.companies)}</td>
          ${mobile ? '' : `<td>${formatMetric(r.emp_wages_hr)}</td><td>${formatMetric(r.mgr_wages_hr)}</td>`}<td class="text-btc">${formatMetric(r.wages_hr)}</td>
          <td class="text-buy">+${formatMetric((Number(r.emp_wages_hr) || 0) * income + (Number(r.mgr_wages_hr) || 0) * manager)}</td></tr>`).join('')}</tbody></table>` :
        '<p class="fact-note">This country controls no regions.</p>'}
      ${regions.length > REGION_LIMIT ? `<button type="button" class="ladder-expand-btn" data-toggle-regions="${escapeHtml(code)}" aria-expanded="${full}">${
        full ? `▲ Show the top ${REGION_LIMIT}` : `▼ Show all ${regions.length} regions`}</button>` : ''}</div>`;
  }

  // ---- Events and chart ------------------------------------------------------------------------

  onClick(target) {
    if (super.onClick(target)) return true;
    const tab = target.closest('[data-comp-subtab]'), regions = target.closest('[data-toggle-regions]');
    if (tab) location.hash = `#companies/${tab.dataset.compSubtab}`;
    else if (regions) {
      const code = regions.dataset.toggleRegions;
      if (!this.expandedRegionCountries.delete(code)) this.expandedRegionCountries.add(code);
      renderKeepingFocus(this.mountEl, regions, () => this.renderTableRows());
    } else if (target.closest('[data-all-countries]')) {
      this.allCountries = true;
      const next = this.visibleCodes()[COUNTRY_LIMIT];
      this.renderTableRows();
      this.row(next)?.focus({ preventScroll: true });
    } else if (target.closest('[data-action="clear-country-search"]')) {
      const input = this.mountEl.querySelector('[data-role="comp-country-search"]');
      input.value = '';
      input.focus();
      this.search('');
    } else if (target.closest('[data-action="toggle-empty-countries"]')) {
      this.hideEmptyCountries = !this.hideEmptyCountries;
      const pill = this.mountEl.querySelector('.countries-toolbar [data-action="toggle-empty-countries"]');
      pill?.classList.toggle('active', this.hideEmptyCountries);
      pill?.setAttribute('aria-pressed', String(this.hideEmptyCountries));
      this.renderTableRows();
    } else return false;
    return true;
  }

  ownChart() {
    if (this.subtab !== 'items') return null;
    return { title: 'Output PP/hr, last 7 days', span: 7 * 86400, lines: [{ key: 'pp_hr', tone: 'text-pp' }], format: formatMetric,
      tick: (v, digits) => v >= 10000 ? `${Number((v / 1000).toFixed(2))}K` : v.toLocaleString('en-US', { maximumFractionDigits: digits }) };
  }

  chartOptions() {
    if (this.subtab !== 'items') return null;
    return {
      title: 'Companies History — By Items',
      metrics: [
        { key: 'traded_pct', label: 'Traded (%)', yFormatter: v => `${Math.round(Number(v))}%`, itemFormatter: v => `${Number(v).toFixed(v >= 99.95 ? 0 : 1)}%` },
        { key: 'pp_hr', label: 'Output (PP/hr)', log: true, yFormatter: v => `${formatBtcShort(v)} PP`, itemFormatter: v => formatBtcShort(v) },
        { key: 'companies', label: 'Companies', log: true, yFormatter: v => formatCompact(v), itemFormatter: v => (Number(v) >= 10000 ? formatCompact(v) : formatInt(v)) },
        { key: 'wages_hr', label: 'Wages (₿/hr)', log: true, yFormatter: v => `${formatBtcShort(v)} ₿`, itemFormatter: v => formatBtcShort(v) },
      ],
      defaultMetric: 'traded_pct',
    };
  }
}
