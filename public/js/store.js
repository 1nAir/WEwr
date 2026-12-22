import { validSlice } from './contracts.js';
import { escapeHtml } from './utils/format.js';

const IS_LOCAL =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1');

const REMOTE_DATA_BASE =
  'https://raw.githubusercontent.com/1nAir/WEwr/data/public/data';

/**
 * Centralized Data Loader & Application State Store.
 * - On localhost: reads static JSON slices from local `data/*.json`.
 * - On production (Vercel): reads live JSON slices directly from the GitHub `data` branch
 *   so data updates every 20 minutes without triggering any Vercel redeployments.
 */
class DataStore {
  constructor() {
    this.cache = new Map();
    this.prefs = { favorites: [], chartPrefs: {}, last_seen_events_ts: null };
    try {
      const saved = JSON.parse(localStorage.getItem('wealthrate_prefs_v1'));
      if (Array.isArray(saved?.favorites)) this.prefs.favorites = [...new Set(saved.favorites)];
      if (saved?.chartPrefs && typeof saved.chartPrefs === 'object') this.prefs.chartPrefs = saved.chartPrefs;
      if (Number.isFinite(saved?.last_seen_events_ts)) this.prefs.last_seen_events_ts = saved.last_seen_events_ts;
    } catch { this.sessionOnly=true; }
    this.inflight = new Map();
    this.meta = null;
    this.state = {
      section: 'profitability',
      marketSubtab: 'orderbook',
      companiesSubtab: 'items',
      expandedItem: null,
    };
  }

  /**
   * Clears the in-memory JSON cache so subsequent tab views fetch fresh data slices.
   */
  clearCache() {
    this.cache.clear();
    this.inflight.clear();
    this.meta = null;
  }

  /**
   * Fetches a JSON slice from GitHub `data` branch (or local `data/<filename>` on localhost).
   * @param {string} filename - e.g. 'meta.json', 'profitability.json'
   * @param {boolean} forceRefresh - bypasses memory & browser cache
   */
  async fetchSlice(filename, forceRefresh = false) {
    if (!forceRefresh && this.cache.has(filename)) {
      return this.cache.get(filename);
    }

    if (!forceRefresh && this.inflight.has(filename)) {
      return this.inflight.get(filename);
    }

    const promise = this.load(filename, forceRefresh);
    this.inflight.set(filename, promise);
    try {
      const data = await promise;
      if (this.inflight.get(filename) !== promise) throw new Error('Superseded request');
      this.cache.set(filename, data);
      if (filename === 'meta.json') {
        this.meta = data;
        if (this.prefs.last_seen_events_ts == null) this.markRead(data);
      }
      return data;
    } finally {
      if (this.inflight.get(filename) === promise) this.inflight.delete(filename);
    }
  }

  async load(filename, force) {
    const bases = IS_LOCAL ? ['data', REMOTE_DATA_BASE] : [REMOTE_DATA_BASE, 'data'];
    for (const base of bases) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const version = force ? Date.now() : Math.floor(Date.now() / 60000);
        const response = await fetch(`${base}/${filename}?v=${version}`, {
          cache: force ? 'no-store' : 'default', signal: controller.signal,
        });
        if (!response.ok) continue;
        const data = await response.json();
        if (!validSlice(filename, data)) continue;
        return data;
      } catch { /* Try the other data source, including after timeout. */ }
      finally { clearTimeout(timeout); }
    }
    throw new Error(`Unable to load ${filename}`);
  }

  async paired(primary, secondary, base) {
    let extra = await this.fetchSlice(secondary);
    const matches = () => base.snapshot_ts === extra.snapshot_ts && base.model_version === extra.model_version;
    if (!matches()) {
      [base,extra] = await Promise.all([primary,secondary].map(file=>this.fetchSlice(file,true)));
      if (!matches()) {
        this.cache.delete(secondary);
        throw new Error('Snapshot changed');
      }
    }
    return [base,extra];
  }

  save(patch) {
    Object.assign(this.prefs, patch);
    try { localStorage.setItem('wealthrate_prefs_v1', JSON.stringify(this.prefs)); } catch { this.sessionOnly=true; }
    window.dispatchEvent(new Event('preferences'));
  }

  markRead(source) {
    this.save({last_seen_events_ts: Math.max(this.prefs.last_seen_events_ts || 0,
      ...Object.values(source.last_event_ts_by_item || {}))});
  }

  watchButton(code) {
    const watching = this.prefs.favorites.includes(code);
    return `<button class="drawer-quick-link watch" data-watch="${encodeURIComponent(code)}"
      aria-pressed="${watching}" data-stop-prop="1">${watching ? '★ Watching' : '☆ Watch'} ${escapeHtml(this.getItemMeta(code).name)}</button>`;
  }

  async ensureMeta(forceRefresh = false) {
    if (!forceRefresh && this.meta) return this.meta;
    return this.fetchSlice('meta.json', forceRefresh);
  }

  getItemMeta(code) {
    if (!this.meta || !this.meta.items || !this.meta.items[code]) {
      return {
        code,
        name: code,
        short: code,
        pp: 1,
        color: '#6366f1',
        category: 'manufactured',
        line: 'Other',
        needs: {},
      };
    }
    return this.meta.items[code];
  }
}

export const store = new DataStore();

