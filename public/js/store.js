import { validSlice } from './contracts.js';
import { escapeHtml } from './utils/format.js';
import { mayReplace } from './utils/freshness.js';

const IS_LOCAL =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1');

const REMOTE_DATA_BASE =
  'https://raw.githubusercontent.com/1nAir/WEwr/data/public/data';

export const PREFS = 'wealthrate_prefs_v1';

/** Until when the data come through the site and not straight from GitHub, see load(). */
const DETOUR = 'wealthrate_detour_until', HOUR = 3600000;

/** Saved choices of the user, with a default for everything missing or broken. */
function cleanPrefs(saved) {
  const { favorites, chartPrefs, last_seen_events_ts: seen, sort, mineOnly, detailsClosed, sideTab, historyPeriod, pp } = saved || {};
  return {
    favorites: Array.isArray(favorites) ? [...new Set(favorites)] : [],
    chartPrefs: chartPrefs && typeof chartPrefs === 'object' ? chartPrefs : {},
    last_seen_events_ts: Number.isFinite(seen) ? seen : null,
    sort: sort && typeof sort === 'object' ? Object.fromEntries(Object.entries(sort).filter(([, value]) => Array.isArray(value))) : {},
    mineOnly: mineOnly === true,
    detailsClosed: detailsClosed === true,
    sideTab: sideTab === 'history' ? 'history' : 'details',
    historyPeriod: typeof historyPeriod === 'string' ? historyPeriod : null,
    pp: Number.isSafeInteger(pp) && pp > 0 ? pp : null,
  };
}

/**
 * Centralized Data Loader & Application State Store.
 * - On localhost: reads static JSON slices from local `data/*.json`.
 * - On production (Vercel): reads live JSON slices directly from the GitHub `data` branch
 *   so data updates every 10 minutes without triggering any Vercel redeployments.
 *   Where GitHub is blocked, the same files come through the site: `live/` in vercel.json.
 */
class DataStore {
  constructor() {
    this.cache = new Map();
    this.prefs = cleanPrefs(null);
    try { this.prefs = cleanPrefs(JSON.parse(localStorage.getItem(PREFS))); }
    catch { this.sessionOnly = true; }
    this.inflight = new Map();
    this.meta = null;
    try { this.detourUntil = Number(localStorage.getItem(DETOUR)); }
    catch { this.detourUntil = 0; }
    this.state = {
      section: 'profitability',
      marketSubtab: 'orderbook',
      companiesSubtab: 'items',
      item: null, // The chosen item, the same on every screen with items
    };
  }

  /**
   * Clears the in-memory JSON cache so subsequent tab views fetch fresh data slices.
   */
  clearCache() {
    this.cache.clear();
    this.inflight.clear();
    this.meta = null;
    this.epoch = (this.epoch || 0) + 1;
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

  /** For an hour the site itself brings the files from GitHub. The next visit remembers it. */
  takeDetour(on) {
    this.detourUntil = on ? Date.now() + HOUR : 0;
    try { localStorage.setItem(DETOUR, this.detourUntil); } catch { /* Only for this visit then */ }
  }

  /**
   * GitHub goes first. Some providers block it without an error, so after 3 seconds of silence the site is
   * asked as well: live/ brings the same file from GitHub. The first good answer wins, and when it is the one
   * of the site, the next files start there. data/ is as old as the last deploy, for when both have failed.
   */
  async load(filename, force) {
    const left = this.detourUntil - Date.now(), detour = left > 0 && left <= HOUR;
    const [first, second] = IS_LOCAL ? ['data', REMOTE_DATA_BASE] : detour ? ['live', REMOTE_DATA_BASE] : [REMOTE_DATA_BASE, 'live'];
    const version = force ? Date.now() : Math.floor(Date.now() / 60000), asked = [];
    const ask = async (base, heard) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      asked.push(controller);
      try {
        const response = await fetch(`${base}/${filename}?v=${version}`, {
          cache: force ? 'no-store' : 'default', signal: controller.signal,
        });
        heard?.();
        const data = response.ok ? await response.json() : null;
        if (!data || !validSlice(filename, data)) throw new Error('No data');
        return data;
      } finally { clearTimeout(timeout); }
    };
    try {
      let patience;
      const silence = new Promise(resolve => { patience = setTimeout(resolve, 3000, 'silence'); });
      const answer = ask(first, () => clearTimeout(patience));
      const early = await Promise.race([answer.catch(() => null), silence]);
      clearTimeout(patience);
      if (early && early !== 'silence') return early;
      const other = ask(second).then(data => ({ data, turn: true }));
      const won = await (early ? Promise.any([answer.then(data => ({ data })), other]) : other);
      if (won.turn && !IS_LOCAL && (detour || early)) this.takeDetour(!detour);
      return won.data;
    } catch {
      try { if (!IS_LOCAL) return await ask('data'); } catch { /* Nothing has answered */ }
      throw new Error(`Unable to load ${filename}`);
    } finally { for (const controller of asked) controller.abort(); }
  }

  /**
   * Swaps a cached file for a newer one. Returns null and keeps the old file when the
   * network fails or the CDN still serves an earlier snapshot.
   */
  async replaceSlice(filename, minTs = 0) {
    const epoch = this.epoch;
    let data;
    try { data = await this.load(filename, true); }
    catch { return null; }
    if (epoch !== this.epoch || !mayReplace(filename, data, minTs, this.cache.get(filename))) return null;
    this.cache.set(filename, data);
    // Pinned revisions belong to one snapshot. Drop the others so a long session stays small.
    for (const key of this.cache.keys()) {
      if (key.startsWith('rev/') && !key.endsWith(`_${data.snapshot_ts}.json`) && data.snapshot_ts) this.cache.delete(key);
    }
    return data;
  }

  async reachable() {
    try { return !!await this.load('meta.json', true); }
    catch { return false; }
  }

  /** Reads meta.json past every cache. An older answer from another CDN node is ignored. */
  async refreshMeta() {
    const epoch = this.epoch;
    const data = await this.load('meta.json', true);
    if (epoch !== this.epoch) return null;
    const newest = meta => Math.max(0, ...Object.values(meta?.timestamps || {}).filter(Number.isFinite));
    if (this.meta && newest(data) < newest(this.meta)) return this.meta;
    this.cache.set('meta.json', data);
    this.meta = data;
    if (this.prefs.last_seen_events_ts == null) this.markRead(data);
    return data;
  }

  async paired(primary, secondary, base, { onRetry, retryDelays = [0, 2000] } = {}) {
    const matches = (b, e) =>
      !!b && !!e && b.snapshot_ts === e.snapshot_ts && b.model_version === e.model_version;
    const revPath = (file, ts) => 'rev/' + file.replace(/\.json$/, '') + '_' + ts + '.json';
    const tryPinned = async ts => {
      if (!Number.isSafeInteger(ts) || ts <= 0) return null;
      try { return await this.fetchSlice(revPath(secondary, ts)); }
      catch { return null; }
    };
    let extra = await this.fetchSlice(secondary);
    if (matches(base, extra)) return [base, extra];
    const pinned0 = await tryPinned(base?.snapshot_ts);
    if (matches(base, pinned0)) return [base, pinned0];
    for (let attempt = 0; attempt < retryDelays.length; attempt++) {
      if (retryDelays[attempt] > 0) {
        onRetry?.(attempt);
        await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
      }
      [base, extra] = await Promise.all([
        this.fetchSlice(primary, true),
        this.fetchSlice(secondary, true),
      ]);
      if (matches(base, extra)) return [base, extra];
      const pinned = await tryPinned(base?.snapshot_ts);
      if (matches(base, pinned)) return [base, pinned];
    }
    this.cache.delete(secondary);
    throw Object.assign(new Error('Snapshot changed'), { code: 'SNAPSHOT_CHANGED' });
  }

  /** Takes over what another tab of the browser has saved. Sorting and open tabs stay as they are here. */
  pull() {
    if (this.sessionOnly) return;
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS));
      if (saved) for (const key of ['favorites', 'pp', 'last_seen_events_ts']) this.prefs[key] = cleanPrefs(saved)[key];
    } catch { /* The next save repairs it */ }
  }

  save(patch) {
    this.pull();
    Object.assign(this.prefs, patch);
    try { localStorage.setItem(PREFS, JSON.stringify(this.prefs)); } catch { this.sessionOnly=true; }
    window.dispatchEvent(new Event('preferences'));
  }

  /** Each table opens the way it was sorted last time. */
  saveSort(table, field, desc) {
    this.save({ sort: { ...this.prefs.sort, [table]: [field, desc] } });
  }

  markRead(source) {
    const newest = Math.max(0, ...Object.values(source?.last_signal_ts_by_item || {}));
    const seen = this.prefs.last_seen_events_ts;
    // A first visit without any events must be remembered too.
    if (seen == null || newest > seen) this.save({last_seen_events_ts: newest});
  }

  watchButton(code) {
    const watching = this.prefs.favorites.includes(code);
    return `<button type="button" class="drawer-quick-link watch" data-watch="${encodeURIComponent(code)}" aria-pressed="${watching}"
      aria-label="Watch ${escapeHtml(this.getItemMeta(code).name)}" data-stop-prop="1">${watching ? '★' : '☆'} Watch</button>`;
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

