import { GUIDE_CONTENT, GUIDE_TITLES } from './config.js';
import { store } from './store.js';
import { timeAgo } from './utils/format.js';
import { ProfitabilityView } from './views/profitabilityView.js';
import { OrderBookView } from './views/orderbookView.js';
import { TradesView } from './views/tradesView.js';
import { LeaderboardsView } from './views/leaderboardsView.js';
import { AnalyticsView } from './views/analyticsView.js';
import { CompaniesView } from './views/companiesView.js';

/**
 * Main Application Controller & Hash Router for Wealthrate v2.0.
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

    this.loadedViews = new Set();
    this._lastRouteKey = null;
  }

  async start() {
    this.bindGlobalNavigation();
    this.bindUtilityActions();

    await store.ensureMeta();
    this.updateTimestampDisplay();

    window.addEventListener('hashchange', () => this.handleRouteChange());
    await this.handleRouteChange();
  }

  parseHash() {
    const raw = (window.location.hash || '#profitability').slice(1);
    const [pathPart, queryPart] = raw.split('?');
    const segments = pathPart.split('/').filter(Boolean);
    const params = new URLSearchParams(queryPart || '');

    if (segments[0] === 'market') {
      const sub = ['orderbook', 'trades', 'leaderboards', 'analytics'].includes(segments[1])
        ? segments[1]
        : store.state.marketSubtab || 'orderbook';
      return { section: 'market', subtab: sub, params };
    }
    if (segments[0] === 'companies') {
      const sub = ['items', 'countries'].includes(segments[1])
        ? segments[1]
        : store.state.companiesSubtab || 'items';
      return { section: 'companies', subtab: sub, params };
    }
    return { section: 'profitability', subtab: null, params };
  }

  async handleRouteChange(forceRefresh = false) {
    const { section, subtab, params } = this.parseHash();
    store.state.section = section;
    if (section === 'market' && subtab) {
      store.state.marketSubtab = subtab;
    } else if (section === 'companies' && subtab) {
      store.state.companiesSubtab = subtab;
    }

    // Sync top navigation buttons & section visibility
    document.querySelectorAll('.nav-tab[data-section]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.section === section);
    });

    const profSection = document.getElementById('view-profitability');
    const mktSection = document.getElementById('view-market');
    const compSection = document.getElementById('view-companies');
    if (profSection) profSection.hidden = section !== 'profitability';
    if (mktSection) mktSection.hidden = section !== 'market';
    if (compSection) compSection.hidden = section !== 'companies';

    const targetItem = params.get('item');
    const routeKey = `${section}/${subtab || ''}`;
    const routeChanged = this._lastRouteKey !== null && this._lastRouteKey !== routeKey;
    this._lastRouteKey = routeKey;

    if (!forceRefresh && (routeChanged || (section === 'market' && subtab === 'leaderboards'))) {
      if (!targetItem || (section === 'market' && subtab === 'leaderboards')) {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    }

    if (section === 'profitability') {
      if (forceRefresh || !this.loadedViews.has('profitability')) {
        await this.profitabilityView.init(forceRefresh);
        this.loadedViews.add('profitability');
      }
      if (targetItem) {
        this.profitabilityView.focusItem(targetItem);
      }
    } else if (section === 'companies') {
      const activeCompSub = store.state.companiesSubtab || 'items';
      if (forceRefresh || !this.loadedViews.has('companies')) {
        await this.companiesView.init(forceRefresh, activeCompSub);
        this.loadedViews.add('companies');
      } else {
        this.companiesView.setSubtab(activeCompSub);
      }
      if (targetItem && activeCompSub === 'items') {
        this.companiesView.focusItem(targetItem);
      }
    } else if (section === 'market') {
      const activeSub = store.state.marketSubtab || 'orderbook';

      document.querySelectorAll('.subnav-pill[data-subtab]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.subtab === activeSub);
      });

      const subviews = {
        orderbook: document.getElementById('subview-orderbook'),
        trades: document.getElementById('subview-trades'),
        leaderboards: document.getElementById('subview-leaderboards'),
        analytics: document.getElementById('subview-analytics'),
      };
      for (const [k, el] of Object.entries(subviews)) {
        if (el) el.hidden = k !== activeSub;
      }

      if (activeSub === 'orderbook') {
        if (forceRefresh || !this.loadedViews.has('orderbook')) {
          await this.orderbookView.init(forceRefresh);
          this.loadedViews.add('orderbook');
        }
        if (targetItem) this.orderbookView.focusItem(targetItem);
      } else if (activeSub === 'trades') {
        if (forceRefresh || !this.loadedViews.has('trades')) {
          await this.tradesView.init(forceRefresh);
          this.loadedViews.add('trades');
        }
        if (targetItem || params.get('window')) {
          this.tradesView.focusItem(targetItem, params.get('window'));
        }
      } else if (activeSub === 'leaderboards') {
        if (forceRefresh || !this.loadedViews.has('leaderboards')) {
          await this.leaderboardsView.init(forceRefresh);
          this.loadedViews.add('leaderboards');
        }
        if (targetItem || params.get('mode') || params.get('window')) {
          this.leaderboardsView.applyDeepLink({
            item: targetItem,
            mode: params.get('mode'),
            window: params.get('window'),
          });
        }
      } else if (activeSub === 'analytics') {
        if (forceRefresh || !this.loadedViews.has('analytics')) {
          await this.analyticsView.init(forceRefresh);
          this.loadedViews.add('analytics');
        }
        if (targetItem) this.analyticsView.focusItem(targetItem);
      }
    }

    if (!store.meta) {
      await store.ensureMeta(forceRefresh);
    }
    this.updateTimestampDisplay();
  }

  updateTimestampDisplay() {
    const meta = store.meta;
    if (!meta || !meta.timestamps) return;

    const section = store.state.section;
    const sub = store.state.marketSubtab;
    const tsKey =
      section === 'profitability'
        ? 'profitability'
        : section === 'companies'
          ? 'companies'
          : sub || 'orderbook';
    const ts = meta.timestamps[tsKey] || meta.generated_at;

    const headerText = document.getElementById('header-updated-text');
    if (headerText) {
      headerText.textContent = `Updated ${timeAgo(ts)}`;
    }

    const footerSync = document.getElementById('footer-sync-info');
    if (footerSync && ts) {
      const dateStr = new Date(ts * 1000).toLocaleString();
      footerSync.textContent = `Snapshot: ${dateStr}`;
    }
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

    document.querySelectorAll('.subnav-pill[data-subtab]').forEach((btn) => {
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
        const key =
          store.state.section === 'profitability'
            ? 'profitability'
            : store.state.section === 'companies'
              ? 'companies'
              : store.state.marketSubtab || 'orderbook';
        if (modalTitle) {
          modalTitle.textContent = GUIDE_TITLES[key] || 'Guide & Formulas';
        }
        modalBody.innerHTML = GUIDE_CONTENT[key] || GUIDE_CONTENT.profitability;
        modal.hidden = false;
      });
    }

    if (closeGuideBtn && modal) {
      closeGuideBtn.addEventListener('click', () => {
        modal.hidden = true;
      });
    }

    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.hidden = true;
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !modal.hidden) {
          modal.hidden = true;
        }
      });
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const app = new WealthrateApp();
  app.start();
});

