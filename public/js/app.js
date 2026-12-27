import { GUIDE_CONTENT, GUIDE_TITLES } from './config.js';
import { FavoritesView } from './views/favoritesView.js';
import { InsightsView } from './views/insightsView.js';
import { PREFS, store } from './store.js';
import { timeAgo } from './utils/format.js';
import { SECTIONS, checkAfter, freshness, nextCheck, sliceTime } from './utils/freshness.js';
import { stamp as momentText } from './utils/signals.js';
import { hasParams, setAddress, userIsBusy } from './utils/dom.js';
import { ProfitabilityView } from './views/profitabilityView.js';
import { OrderBookView } from './views/orderbookView.js';
import { TradesView } from './views/tradesView.js';
import { LeaderboardsView } from './views/leaderboardsView.js';
import { AnalyticsView } from './views/analyticsView.js';
import { CompaniesView } from './views/companiesView.js';

const TITLES = {
  profitability: 'Profitability', orderbook: 'Order Book', trades: 'Trades', leaderboards: 'Leaderboards', companies: 'Companies',
  signals: 'Signals', results: 'Signal Results', events: 'Events', favorites: 'My Market',
};

const HIDDEN_CHECK = 600000; // New data comes every 10 minutes

/**
 * Main Application Controller & Hash Router.
 */
export class WealthrateApp {
  constructor() {
    this.profitabilityView = new ProfitabilityView(
      document.getElementById('profitability-mount')
    );
    this.orderbookView = new OrderBookView(
      document.getElementById('subview-orderbook')
    );
    this.tradesView = new TradesView(
      document.getElementById('subview-trades')
    );
    this.leaderboardsView = new LeaderboardsView(
      document.getElementById('subview-leaderboards')
    );
    this.analyticsView = new AnalyticsView(
      document.getElementById('subview-analytics')
    );
    this.companiesView = new CompaniesView(
      document.getElementById('companies-mount')
    );

    this.views = {
      profitability: this.profitabilityView, orderbook: this.orderbookView,
      trades: this.tradesView, leaderboards: this.leaderboardsView, companies: this.companiesView,
      signals: this.analyticsView,
      results: new InsightsView('results'), events: new InsightsView('events'),
      favorites: new FavoritesView(),
    };
    this._routeSeq = 0;
    this.loadedViews = new Set();
    this._lastRouteKey = null;
    this._followed = false; // The screen has opened what its address names
    this._quiet = 0; // Answers in a row without a newer snapshot
  }

  async start() {
    document.addEventListener('keydown', e => {
      if (['Enter',' '].includes(e.key) && e.target.matches('th[tabindex],tr.item-row[tabindex],tr.ladder-row[tabindex],tr[data-lb-item]')) {
        e.preventDefault();
        e.target.click();
      }
    });
    this.bindGlobalNavigation();
    this.bindUtilityActions();
    // Table headers stick right under the page header, whatever its height.
    const header = document.querySelector('.terminal-header');
    new ResizeObserver(() => document.documentElement.style.setProperty('--header-bottom', header.offsetHeight + 'px')).observe(header);

    window.addEventListener('hashchange', () => this.handleRouteChange());
    window.addEventListener('address', () => this.updateTitle());
    // A chart that loaded later can be newer than its table.
    window.addEventListener('newer-data', () => {
      clearTimeout(this._freshTimer);
      this.checkFresh();
    });
    window.addEventListener('preferences', () => this.updateTimestampDisplay());
    // Another tab of the browser saved a choice
    window.addEventListener('storage', e => {
      if (e.key !== PREFS || !e.newValue) return;
      store.pull();
      window.dispatchEvent(new Event('preferences'));
      if (this.loadedViews.has(this.routeKey)) this.views[this.routeKey].resume?.();
    });
    setInterval(() => this.updateTimestampDisplay(), 60000);
    const wake = () => {
      this.updateTimestampDisplay();
      this.watchHidden();
      if (document.hidden) return clearTimeout(this._freshTimer);
      this._quiet = 0;
      this.watchFreshness(true);
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('online', wake);
    document.getElementById('new-data').onclick = () => this.applyManualUpdate();
    document.addEventListener('click', e => {
      const button = e.target.closest('[data-watch]');
      if (!button) return;
      const code = decodeURIComponent(button.dataset.watch);
      const items = new Set(store.prefs.favorites);
      if (items.has(code)) items.delete(code);
      else items.add(code);
      store.save({favorites: [...items]});
      this.views[this.routeKey].onPreferences?.();
    }, true);
    // Links to an item copied from v2.2 have it before the hash.
    if (!location.hash && new URLSearchParams(location.search).has('item')) {
      history.replaceState(null, '', location.pathname + '#profitability' + location.search);
    }
    await this.handleRouteChange();
    // Opened in a tab that nobody looks at yet
    this.watchHidden();
  }

  /** Bookmarks and the browser history tell the screens and items apart. */
  updateTitle() {
    const code = this.parseHash().params.get('item'), items = store.meta?.items || {};
    const item = Object.hasOwn(items, code || '') ? `${items[code].name} · ` : '';
    const fresh = this.newSignals();
    document.title = `${fresh ? `(${fresh}) ` : ''}${item}${TITLES[this.routeKey]} | Wealthrate`;
  }

  /** Watched items with a signal that came after the last look at My Market or Events. */
  newSignals() {
    const { favorites, last_seen_events_ts: seen } = store.prefs, newest = store.meta?.last_signal_ts_by_item;
    return favorites.filter(code => newest?.[code] > seen).length;
  }

  /** A tab in the background only asks for the small meta.json, so its title can tell about new signals. */
  watchHidden() {
    clearTimeout(this._hiddenTimer);
    if (!document.hidden) return;
    this._hiddenTimer = setTimeout(async () => {
      if (store.prefs.favorites.length) await store.refreshMeta().catch(() => null);
      this.updateTimestampDisplay();
      this.watchHidden();
    }, HIDDEN_CHECK);
  }

  /** An old or a mistyped address opens the nearest screen and is replaced with the address of that screen. */
  parseHash() {
    const [path, query] = location.hash.slice(1).replace(/^market\/analytics(?=\?|$)/, 'analytics/signals').split('?');
    const [area, tab] = path.split('/');
    const routes = {
      profitability: [], market: ['orderbook','trades','leaderboards'],
      analytics: ['signals','results','events'], companies: ['items','countries'], favorites: [],
    };
    const section = Object.hasOwn(routes, area) ? area : 'profitability', options = routes[section];
    const subtab = options.includes(tab) ? tab : options[0];
    const address = '#' + section + (subtab ? '/' + subtab : '') + (query ? '?' + query : '');
    if (path && path !== section && address !== location.hash) setAddress(address);
    return {section, subtab, params: new URLSearchParams(query)};
  }

  couldNotUpdate() {
    document.getElementById('header-updated-text').textContent = 'Could not update';
    setTimeout(() => this.updateTimestampDisplay(), 4000);
  }

  /** `before` is what the refresh button has just thrown away, to put it back when the new files do not come. */
  async handleRouteChange(force = false, before = null) {
    document.querySelector('.chart-expanded [aria-label="Exit fullscreen"]')?.click();
    document.querySelector('#modal-guide:not([hidden]) #btn-close-guide')?.click(); // It is about the screen that was open
    if (!force) this.releasePage?.();
    const kept = force && this._followed; // The refresh button brings new data, everything that was chosen stays
    this._followed = kept;
    const seq = ++this._routeSeq;
    const {section, subtab, params} = this.parseHash();
    const key = ['analytics','market'].includes(section) ? subtab : section;
    const {file} = SECTIONS[key];
    this.routeKey = key;
    document.getElementById('new-data').hidden = true;
    const target = params.get('item');
    store.state.section = section;
    if (subtab) store.state[section + 'Subtab'] = subtab;
    const status = document.getElementById('route-status');
    const root = document.getElementById('view-' + section);
    document.querySelectorAll('.view-section, .market-subview').forEach(el => {
      el.hidden = true;
      el.classList.remove('active');
    });
    document.querySelectorAll('.nav-tab, .subnav-pill[data-subtab]').forEach(el => {
      const active = el.dataset.section ? el.dataset.section === section : el.dataset.subtab === subtab;
      el.classList.toggle('active', active);
      if (active) el.setAttribute('aria-current','page');
      else el.removeAttribute('aria-current');
    });
    status.hidden = false;
    status.textContent = 'Loading…';
    this.updateTimestampDisplay();
    const again = key === this._lastRouteKey; // The refresh button, or another item on the same screen
    if (!again) window.scrollTo(0,0);
    this._lastRouteKey = key;
    const view = this.views[key];
    const show = () => {
      status.hidden = true;
      root.hidden = false;
      root.classList.add('active');
      if (key === section) return;
      const panel = document.getElementById('subview-' + (key === 'signals' ? 'analytics' : key));
      panel.hidden = false;
      panel.classList.add('active');
    };
    let drawing = false;
    try {
      await store.ensureMeta(force);
      if (seq !== this._routeSeq) return;
      const refresh = force || !this.loadedViews.has(key) || ['favorites','results','events'].includes(key);
      if (refresh) {
        await store.fetchSlice(file, force);
        if (seq !== this._routeSeq) return;
      }
      show();
      drawing = true;
      if (refresh) {
        await view.init(false, subtab, kept);
        if (seq !== this._routeSeq) return;
        this.loadedViews.add(key);
      } else {
        if (section === 'companies' && view.subtab !== subtab) view.setSubtab(subtab);
        // The file may have been replaced while another screen was open.
        const latest = store.cache.get(file);
        if (latest && view.data !== latest) await view.refresh(latest);
        view.resume?.(params);
        if (seq !== this._routeSeq) return;
      }
      if (key === 'leaderboards') {
        if (hasParams(params)) view.applyDeepLink({item:target,mode:params.get('mode'),window:params.get('window'),player:params.get('player')});
      } else if (key === 'trades' && hasParams(params)) view.focusItem(target,params.get('window'));
      else if (target && !kept && Object.hasOwn(store.meta.items,target) && subtab !== 'countries') {
        view.focusItem?.(target, params);
      }
      this._followed = true;
      if (!hasParams(params)) view.syncUrl?.();
      if (key === 'events' && view.returnTo) {
        const {y, event} = view.returnTo;
        view.returnTo = null;
        [...root.querySelectorAll('.event-row')].find(link=>link.dataset.event===event)?.focus({preventScroll:true});
        window.scrollTo({top:y, behavior:'instant'});
      }
      this.updateTimestampDisplay();
      this.updateTitle();
      document.querySelector('.terminal-footer').hidden = false;
      this.watchFreshness(true);
    } catch (error) {
      if (seq !== this._routeSeq) return;
      if (kept && before && !drawing) { // The refresh button did not get the file: what was on screen stays
        Object.assign(store, before.store);
        this.loadedViews = before.views;
        show();
        this.couldNotUpdate();
        return this.watchFreshness();
      }
      this.releasePage?.(); // The message is at the top
      document.querySelector('.terminal-footer').hidden = false;
      clearTimeout(this._freshTimer);
      root.hidden = true;
      status.hidden = false;
      status.innerHTML = '<h2>Market data unavailable</h2><p>Check your connection and try again.</p><button class="action">Retry</button>';
      status.querySelector('button').onclick = () => this.handleRouteChange(true);
    }
  }

  /** Time of the data on screen, not of the newest snapshot meta.json knows about. */
  shownTime() {
    const {file, stamp} = SECTIONS[this.routeKey] || {};
    // The cache can be ahead of the screen while a screen waits for its second file.
    const time = data => sliceTime(file || '', data);
    return time(this.views[this.routeKey]?.data) ?? time(store.cache.get(file)) ?? store.meta?.timestamps?.[stamp];
  }

  /** Plans the next check. `now` runs it at once when the screen is already old. */
  watchFreshness(now = false) {
    clearTimeout(this._freshTimer);
    const section = SECTIONS[this.routeKey], shown = this.shownTime();
    if (document.hidden || !section || !shown || this._checking) return;
    const wait = checkAfter(section.stamp) - (Date.now() / 1000 - shown);
    if (wait > 0) {
      this._freshTimer = setTimeout(() => this.checkFresh(), wait * 1000);
      return;
    }
    // A check on another screen may have already told us about this one.
    const known = store.meta?.timestamps?.[section.stamp] > shown;
    if (now && (known || Date.now() - (this._checkedAt || 0) > 60000)) this.checkFresh();
    else this._freshTimer = setTimeout(() => this.checkFresh(), nextCheck(this._quiet) * 1000);
  }

  async checkFresh() {
    if (this._checking || document.hidden) return;
    this._checking = true;
    const seq = this._routeSeq, key = this.routeKey;
    const {file, stamp, manual} = SECTIONS[key];
    const shown = this.shownTime();
    const current = () => seq === this._routeSeq;
    try {
      if (!(store.meta?.timestamps?.[stamp] > shown)) {
        this._checkedAt = Date.now();
        await store.refreshMeta();
      }
      const target = store.meta?.timestamps?.[stamp];
      if (!(target > shown)) { this._quiet++; return; }
      if (!current()) return;
      if (manual) {
        this._quiet = 0;
        document.getElementById('new-data').hidden = false;
        return;
      }
      if (!await userIsBusy.settled(current)) return;
      if (await this.swapSlice(key, file, target, current)) this._quiet = 0;
      else if (current()) this._quiet++;
    } catch {
      this._quiet++;
    } finally {
      this._checking = false;
      if (current()) this.updateTimestampDisplay();
      this.watchFreshness(!current());
    }
  }

  /** False leaves the old data on screen and in the cache. */
  async swapSlice(key, file, target, current) {
    const old = store.cache.get(file);
    const data = await store.replaceSlice(file, target);
    if (!data || !current() || !await userIsBusy.settled(current)) return false;
    if (await this.views[key].refresh(data) !== false) return true;
    // On another screen, or on this one opened again, the newer file is already in use.
    if (old && current()) store.cache.set(file, old);
    return false;
  }

  async applyManualUpdate() {
    const button = document.getElementById('new-data'), key = this.routeKey, seq = this._routeSeq;
    const {file, stamp} = SECTIONS[key];
    button.disabled = true;
    button.textContent = 'Updating…';
    try {
      if (await this.swapSlice(key, file, store.meta?.timestamps?.[stamp], () => seq === this._routeSeq)) {
        button.hidden = true;
        this.updateTimestampDisplay();
      }
    } finally {
      button.disabled = false;
      button.textContent = 'New data · Update';
      this.watchFreshness();
    }
  }

  updateTimestampDisplay() {
    const meta = store.meta;
    const {section} = store.state;
    const {stamp} = SECTIONS[this.routeKey] || {};
    const ts = this.shownTime();
    document.getElementById('header-updated-text').textContent = `Updated ${timeAgo(ts)}`;
    const state = freshness(ts, stamp);
    const pill = document.getElementById('header-updated-pill');
    pill.querySelector('.status-dot').dataset.state = state;
    pill.title = {fresh:'Data is fresh', late:'Data is late', stale:'Data is stale'}[state] || '';
    document.getElementById('footer-sync-info').textContent = ts ? 'Snapshot · ' + momentText(ts) : '—';
    const fav = document.getElementById('my-market');
    fav.classList.toggle('active', section === 'favorites');
    const fresh = this.newSignals();
    fav.classList.toggle('unread', fresh > 0);
    fav.dataset.fresh = fresh || '';
    fav.title = fresh ? `My Market · new signals: ${fresh}` : 'My Market';
    fav.setAttribute('aria-label', fav.title);
    if (this.routeKey) this.updateTitle();
    document.querySelectorAll('[data-watch]').forEach(el => {
      const on = store.prefs.favorites.includes(decodeURIComponent(el.dataset.watch));
      el.setAttribute('aria-pressed', String(on));
      el.textContent = `${on ? '★' : '☆'} Watch`;
    });
    if (section === 'favorites') this.views.favorites.updateFreshness();
  }

  bindGlobalNavigation() {
    document.querySelectorAll('.nav-tab[data-section]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sec = btn.dataset.section;
        if (sec === 'market') {
          window.location.hash = `#market/${store.state.marketSubtab || 'orderbook'}`;
        } else if (sec === 'companies') {
          window.location.hash = `#companies/${store.state.companiesSubtab || 'items'}`;
        } else if (sec === 'analytics') {
          window.location.hash = `#analytics/${store.state.analyticsSubtab || 'signals'}`;
        } else {
          window.location.hash = `#${sec}`;
        }
      });
    });

    document.querySelectorAll('#view-market .subnav-pill[data-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sub = btn.dataset.subtab;
        window.location.hash = `#market/${sub}`;
      });
    });
  }

  /** A screen that is built again is short until its charts come back. The page keeps its height, so the place is not lost. */
  holdPage() {
    const main = document.getElementById('app-root'), section = main.querySelector('.view-section.active');
    if (!section || this.releasePage) return;
    const height = section.offsetHeight, sizes = new ResizeObserver(() => { if (section.offsetHeight >= height) this.releasePage?.(); });
    const timer = setTimeout(() => this.releasePage?.(), 10000);
    this.releasePage = () => {
      this.releasePage = null;
      sizes.disconnect();
      clearTimeout(timer);
      main.style.minHeight = '';
    };
    main.style.minHeight = `${main.offsetHeight}px`;
    sizes.observe(section);
  }

  bindUtilityActions() {
    const refreshBtn = document.getElementById('btn-live-refresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', async () => {
        if (refreshBtn.classList.contains('spinning')) return;
        refreshBtn.classList.add('spinning');
        try {
          // Without a connection the data on screen stays
          if (this.loadedViews.size && !await store.reachable()) {
            this.couldNotUpdate();
            return;
          }
          const before = { store: { cache: new Map(store.cache), meta: store.meta }, views: new Set(this.loadedViews) };
          store.clearCache();
          this._quiet = 0;
          this._checkedAt = Date.now();
          this.loadedViews.clear();
          // The right column of a wide screen and the row of filters on a phone scroll by themselves
          const boxes = () => [...document.querySelectorAll('.view-section.active :is(.side,.signals-side,.signal-filters)')].filter(el => el.getClientRects().length);
          const y = window.scrollY, places = boxes().map(el => [el.scrollLeft, el.scrollTop]), seq = this._routeSeq + 1;
          this.holdPage();
          await this.handleRouteChange(true, before);
          if (seq === this._routeSeq) { // No other screen was opened meanwhile
            window.scrollTo({top:y, behavior:'instant'});
            boxes().forEach((el, i) => el.scrollTo(...places[i] || [0, 0]));
          }
        } finally {
          setTimeout(() => refreshBtn.classList.remove('spinning'), 350);
        }
      });
    }

    const guideBtn = document.getElementById('btn-open-guide');
    const closeGuideBtn = document.getElementById('btn-close-guide');
    const modal = document.getElementById('modal-guide');
    const modalTitle = document.getElementById('modal-guide-title');
    const modalBody = document.getElementById('modal-guide-content');

    if (guideBtn && modal && modalBody) {
      guideBtn.addEventListener('click', () => {
        const key = this.routeKey;
        if (modalTitle) {
          modalTitle.textContent = GUIDE_TITLES[key] || 'Guide & Formulas';
        }
        modalBody.innerHTML = GUIDE_CONTENT[key] || GUIDE_CONTENT.profitability;
        modal.hidden = false;
        closeGuideBtn.focus();
      });
    }

    if (modal && closeGuideBtn && guideBtn) {
      const closeGuide = () => {
        modal.hidden = true;
        guideBtn.focus({preventScroll:true});
      };
      closeGuideBtn.addEventListener('click', closeGuide);
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeGuide();
      });
      document.addEventListener('keydown', (e) => {
        if (modal.hidden) return;
        if (e.key === 'Tab') {
          const nodes = [...modal.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')]
            .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
          const edge = e.shiftKey ? nodes[0] : nodes.at(-1);
          if (!nodes.includes(document.activeElement) || document.activeElement === edge) {
            e.preventDefault();
            (e.shiftKey ? nodes.at(-1) : nodes[0])?.focus();
          }
        }
        if (e.key === 'Escape') closeGuide();
      });
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const app = new WealthrateApp();
  app.start();
});

