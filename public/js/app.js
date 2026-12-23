import { GUIDE_CONTENT, GUIDE_TITLES } from './config.js';
import { FavoritesView } from './views/favoritesView.js';
import { insightFiles } from './contracts.js';
import { InsightsView } from './views/insightsView.js';
import { store } from './store.js';
import { timeAgo } from './utils/format.js';
import { ProfitabilityView } from './views/profitabilityView.js';
import { OrderBookView } from './views/orderbookView.js';
import { TradesView } from './views/tradesView.js';
import { LeaderboardsView } from './views/leaderboardsView.js';
import { AnalyticsView } from './views/analyticsView.js';
import { CompaniesView } from './views/companiesView.js';

/**
 * Main Application Controller & Hash Router for Wealthrate v2.1.
 */
class WealthrateApp {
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
  }

  async start() {
    document.addEventListener('keydown', e => {
      if (['Enter',' '].includes(e.key) && e.target.matches('th[tabindex],tr.item-row[tabindex]')) {
        e.preventDefault();
        e.target.click();
      }
    });
    this.bindGlobalNavigation();
    this.bindUtilityActions();

    window.addEventListener('hashchange', () => this.handleRouteChange());
    window.addEventListener('preferences', () => this.updateTimestampDisplay());
    setInterval(() => this.updateTimestampDisplay(), 60000);
    document.addEventListener('visibilitychange', () => this.updateTimestampDisplay());
    document.addEventListener('click', e => {
      const button = e.target.closest('[data-watch]');
      if (!button) return;
      const code = decodeURIComponent(button.dataset.watch);
      const items = new Set(store.prefs.favorites);
      if (items.has(code)) items.delete(code);
      else items.add(code);
      store.save({favorites: [...items]});
    }, true);
    await this.handleRouteChange();
  }

  parseHash() {
    if (location.hash.split('?')[0] === '#market/analytics') {
      history.replaceState(null, '', location.hash.replace('#market/analytics','#analytics/signals'));
    }
    const [path, query] = location.hash.slice(1).split('?');
    const [area, tab] = path.split('/');
    const routes = {
      profitability: [], market: ['orderbook','trades','leaderboards'],
      analytics: ['signals','results','events'], companies: ['items','countries'], favorites: [],
    };
    const section = Object.hasOwn(routes, area) ? area : 'profitability';
    const options = routes[section];
    return {section, subtab: options.includes(tab) ? tab : options[0], params: new URLSearchParams(query)};
  }

  async handleRouteChange(force = false) {
    document.querySelector('.chart-expanded [aria-label="Exit fullscreen"]')?.click();
    const seq = ++this._routeSeq;
    const {section, subtab, params} = this.parseHash();
    const key = ['analytics','market'].includes(section) ? subtab : section;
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
    if (key !== this._lastRouteKey) window.scrollTo(0,0);
    this._lastRouteKey = key;
    const view = this.views[key];
    try {
      await store.ensureMeta(force);
      if (seq !== this._routeSeq) return;
      const refresh = force || !this.loadedViews.has(key) || ['favorites','results','events'].includes(key);
      if (refresh) {
        const slice = ({signals:'analytics',...insightFiles,favorites:'summary'})[key] || key;
        await store.fetchSlice(slice + '.json', force);
        if (seq !== this._routeSeq) return;
      }
      status.hidden = true;
      root.hidden = false;
      root.classList.add('active');
      if (key !== section) {
        const panel = document.getElementById('subview-' + (key === 'signals' ? 'analytics' : key));
        panel.hidden = false;
        panel.classList.add('active');
      }
      if (refresh) {
        await view.init(false, subtab);
        if (seq !== this._routeSeq) return;
        this.loadedViews.add(key);
      } else if (section === 'companies') view.setSubtab(subtab);
      if (key === 'leaderboards') {
        if (params.size) view.applyDeepLink({item:target,mode:params.get('mode'),window:params.get('window')});
      } else if (key === 'trades' && params.size) view.focusItem(target,params.get('window'));
      else if (target && Object.hasOwn(store.meta.items,target) && subtab !== 'countries') {
        view.focusItem?.(target, params);
      }
      if (key === 'events' && view.returnTo) {
        const {y, href} = view.returnTo;
        view.returnTo = null;
        [...root.querySelectorAll('.event-row, .event-row-sub')].find(link=>link.hash===href)?.focus({preventScroll:true});
        window.scrollTo({top:y, behavior:'instant'});
      }
      this.updateTimestampDisplay();
    } catch (error) {
      if (seq !== this._routeSeq) return;
      root.hidden = true;
      status.hidden = false;
      status.innerHTML = '<h2>Market data unavailable</h2><p>Check your connection and try again.</p><button class="action">Retry</button>';
      status.querySelector('button').onclick = () => this.handleRouteChange(true);
    }
  }

  updateTimestampDisplay() {
    const meta = store.meta;
    const {section, marketSubtab} = store.state;
    const key = section === 'market' ? marketSubtab : section === 'favorites' ? 'orderbook' : section;
    const ts = meta?.timestamps?.[key];
    document.getElementById('header-updated-text').textContent = `Updated ${timeAgo(ts)}`;
    document.getElementById('footer-sync-info').textContent = ts ? 'Snapshot · ' + new Date(ts*1000).toLocaleString() : '—';
    const fav = document.getElementById('my-market');
    fav.classList.toggle('active', section === 'favorites');
    fav.classList.toggle('unread', store.prefs.favorites.some(code =>
      meta?.last_event_ts_by_item?.[code] > store.prefs.last_seen_events_ts));
    document.querySelectorAll('[data-watch]').forEach(el => {
      const on = store.prefs.favorites.includes(decodeURIComponent(el.dataset.watch));
      el.setAttribute('aria-pressed', String(on));
      el.textContent = (on ? '★ Watching ' : '☆ Watch ') + store.getItemMeta(decodeURIComponent(el.dataset.watch)).name;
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

  bindUtilityActions() {
    const refreshBtn = document.getElementById('btn-live-refresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', async () => {
        refreshBtn.classList.add('spinning');
        try {
          store.clearCache();
          this.loadedViews.clear();
          await this.handleRouteChange(true);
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
        const key = store.state.section === 'market' ? store.state.marketSubtab : store.state.section;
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

