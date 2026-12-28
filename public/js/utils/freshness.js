/**
 * When to ask for a newer snapshot and how old the current one looks.
 * Snapshots come every 10 minutes, company data every hour. GitHub's CDN keeps
 * each file for 5 minutes, so asking more often than this returns the same bytes.
 */
export const SECTIONS = {
  profitability: { file: 'profitability.json', stamp: 'profitability' },
  orderbook: { file: 'orderbook.json', stamp: 'orderbook' },
  trades: { file: 'trades.json', stamp: 'trades', manual: true },
  leaderboards: { file: 'leaderboards.json', stamp: 'leaderboards', manual: true },
  companies: { file: 'companies.json', stamp: 'companies' },
  signals: { file: 'analytics.json', stamp: 'analytics' },
  results: { file: 'signal_results.json', stamp: 'analytics' },
  events: { file: 'signal_events.json', stamp: 'analytics' },
  favorites: { file: 'summary.json', stamp: 'analytics' },
};

const hourly = stamp => stamp === 'companies';

/** Age in seconds after which a newer snapshot should already exist. */
export const checkAfter = stamp => (hourly(stamp) ? 65 : 11) * 60;

/** Seconds until the next background check. Backs off after three quiet answers. */
export const nextCheck = (quiet, random = Math.random()) => quiet >= 3 ? 300 : 135 + 30 * random;

export function freshness(ts, stamp, now = Date.now() / 1000) {
  if (!Number.isFinite(ts) || ts <= 0) return 'unknown';
  const [late, stale] = hourly(stamp) ? [5400, 10800] : [1500, 3600];
  const age = now - ts;
  return age <= late ? 'fresh' : age <= stale ? 'late' : 'stale';
}

const LABELS_ONLY = ['profitability_history', 'orderbook_history', 'trades_history', 'companies_history'];
const baseName = filename => filename.split('/').pop().replace(/(_\d+)?\.json$/, '');

/** Snapshot time of a file. Four histories only have the time of their last label. */
export function sliceTime(filename, data) {
  return LABELS_ONLY.includes(baseName(filename))
    ? data?.labels?.at(-1) ?? null
    : data?.snapshot_ts ?? data?.timestamp ?? null;
}

/** Is the file, or no file at all, from before `ts`, the time of its screen? The files of one snapshot are written within half a minute. */
export const isOlder = (filename, data, ts) => sliceTime(filename, data) < ts - 120;

/**
 * May `next` replace `current`? Label-only histories are never compared with meta:
 * the last trades label is the start of the hour, and an outlier may be cut from companies.
 */
export function mayReplace(filename, next, minTs, current) {
  const time = sliceTime(filename, next);
  if (LABELS_ONLY.includes(baseName(filename))) {
    const old = sliceTime(filename, current);
    return time != null && (old == null || time >= old);
  }
  return time != null && time >= (minTs || 0);
}
