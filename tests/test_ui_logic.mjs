import assert from 'node:assert/strict';
import { priceDomain, niceTicks, change, linePath, lineGap, shortAge, tierWord, midText } from '../public/js/utils/series.js';
import { SECTIONS, checkAfter, nextCheck, freshness, sliceTime, mayReplace } from '../public/js/utils/freshness.js';
import { store } from '../public/js/store.js';

// Price scale: a tiny move keeps a 2% window, a real one is not cut
assert.deepEqual(priceDomain([100, 100.1]).map(x => +x.toFixed(2)), [99.05, 101.05]);
assert.deepEqual(priceDomain([1, null, 2, NaN]), [1, 2]);
assert.equal(priceDomain([null, undefined]), null);
assert.deepEqual(priceDomain([5, 5]).map(x => +x.toFixed(2)), [4.95, 5.05]);

// Ticks are round, inside the range and never print the same label twice
for (const [lo, hi, n] of [[1.975, 2.015, 3], [3.27, 3.99, 4], [0.0995, 0.1035, 3], [0, 100, 4], [120, 98000, 4], [0.068, 0.117, 5]]) {
  const { ticks, digits } = niceTicks(lo, hi, n);
  assert.ok(ticks.length >= 2 && ticks.length <= n + 1, `${lo}-${hi}: ${ticks}`);
  assert.ok(ticks.every(t => t >= lo - 1e-9 && t <= hi + 1e-9));
  const labels = ticks.map(t => t.toFixed(digits));
  assert.equal(new Set(labels).size, labels.length);
  assert.ok(labels.every((l, i) => Math.abs(Number(l) - ticks[i]) < 1e-9));
}
assert.equal(niceTicks(0, 1, 4).digits, 2);
assert.deepEqual(niceTicks(0, 1, 4).ticks, [0, 0.25, 0.5, 0.75, 1]);

assert.deepEqual(change([null, 2, 5, 1, 3, null]), { first: 2, last: 3, lo: 1, hi: 5, pct: 50 });
assert.equal(change([2]).pct, null);
assert.equal(change([null]).last, null);

// Lines: one missing sample is bridged, a long silence and a recorded gap are not
const id = v => v;
const t = [0, 600, 1200, 1800, 2400];
assert.deepEqual(linePath(t, [1, null, 1, 1, 1], id, id).segments, [[0, 2, 3, 4]]);
assert.deepEqual(linePath(t, [1, null, null, null, 1], id, id).segments, [[0], [4]]);
assert.deepEqual(linePath(t, [1, null, null, 1, 1], id, id).segments, [[0, 3, 4]]);
assert.deepEqual(linePath(t, [1, 1, 1, 1, 1], id, id, 1800, new Set([2])).segments, [[0, 1], [2, 3, 4]]);
assert.deepEqual(linePath(t, [1, 1, null, 1, 1], id, id, 1800, new Set([2])).segments, [[0, 1], [3, 4]]);
assert.deepEqual(linePath(t, [null, 7, null, null, null], id, id).dots, [[600, 7]]);
assert.equal(linePath(t, [null, null, null, null, null], id, id).d, '');
assert.equal(lineGap(t), 1800);
assert.equal(lineGap([0, 7200, 14400, 21600]), 10800);

assert.deepEqual([0, 59, 3599, 3600, 86399, 86400, 260000].map(s => shortAge(s)), ['0m', '0m', '59m', '1h', '23h', '1d', '3d']);
assert.equal(shortAge(7300, true), '≥2h');
assert.equal(shortAge(null), '—');
assert.deepEqual([2, 1, 0, -1, -2, null].map(tierWord), ['Strong bullish', 'Bullish', 'Neutral', 'Bearish', 'Strong bearish', '—']);
assert.deepEqual([1.9945, 1.885, 8.4, null].map(midText), ['1.9945', '1.885', '8.400', '—']);

// Freshness: thresholds, background schedule and back-off
assert.equal(checkAfter('analytics'), 660);
assert.equal(checkAfter('companies'), 3900);
assert.deepEqual([nextCheck(0, 0), nextCheck(2, 1), nextCheck(3), nextCheck(9)], [135, 165, 300, 300]);
assert.deepEqual([1500, 1501, 3600, 3601].map(age => freshness(1e9, 'analytics', 1e9 + age)), ['fresh', 'late', 'late', 'stale']);
assert.deepEqual([5400, 5401, 10801].map(age => freshness(1e9, 'companies', 1e9 + age)), ['fresh', 'late', 'stale']);
assert.equal(freshness(undefined, 'analytics'), 'unknown');
assert.equal(SECTIONS.favorites.stamp, 'analytics');
assert.deepEqual(Object.keys(SECTIONS).filter(k => SECTIONS[k].manual), ['trades', 'leaderboards']);

// File time: strict for snapshots, only non-decreasing for label-only histories
assert.equal(sliceTime('analytics.json', { timestamp: 5 }), 5);
assert.equal(sliceTime('rev/watchlist_history_9.json', { snapshot_ts: 9, labels: [1] }), 9);
assert.equal(sliceTime('trades_history.json', { labels: [1, 7] }), 7);
assert.equal(mayReplace('analytics.json', { timestamp: 99 }, 100), false);
assert.equal(mayReplace('analytics.json', { timestamp: 100 }, 100), true);
assert.equal(mayReplace('watchlist_history.json', { snapshot_ts: 99, labels: [99] }, 100), false);
assert.equal(mayReplace('analytics_history.json', { snapshot_ts: 101, labels: [101] }, 100), true);
for (const file of ['profitability_history', 'orderbook_history', 'trades_history', 'companies_history']) {
  assert.equal(mayReplace(file + '.json', { labels: [40, 60] }, 100, { labels: [40, 50] }), true);
  assert.equal(mayReplace(file + '.json', { labels: [40, 50] }, 100, { labels: [40, 50] }), true);
  assert.equal(mayReplace(file + '.json', { labels: [40] }, 0, { labels: [40, 50] }), false);
}

globalThis.window ??= new EventTarget();
const realFetch = globalThis.fetch;
try {
  const book = ts => ({ timestamp: ts, items: { steel: {} } });
  store.clearCache();
  store.cache.set('orderbook.json', book(100));
  store.cache.set('rev/signal_performance_100.json', {});
  let body = book(100);
  globalThis.fetch = async () => new Response(JSON.stringify(body));
  assert.equal(await store.replaceSlice('orderbook.json', 200), null, 'an old CDN copy must not replace the screen');
  assert.equal(store.cache.get('orderbook.json').timestamp, 100);
  body = {};
  assert.equal(await store.replaceSlice('orderbook.json', 0), null, 'a broken file must not replace the screen');
  body = book(200);
  assert.equal((await store.replaceSlice('orderbook.json', 200)).timestamp, 200);
  assert.equal(store.cache.get('orderbook.json').timestamp, 200);
  globalThis.fetch = async () => { throw new Error('offline'); };
  assert.equal(await store.replaceSlice('orderbook.json', 300), null);
  assert.equal(store.cache.get('orderbook.json').timestamp, 200);
  // A manual refresh in the middle of the request wins
  globalThis.fetch = async () => { store.clearCache(); return new Response(JSON.stringify(book(400))); };
  assert.equal(await store.replaceSlice('orderbook.json', 300), null);
  assert.equal(store.cache.has('orderbook.json'), false);
  // meta.json from a lagging CDN node is ignored
  const meta = ts => ({ items: { steel: {} }, timestamps: { analytics: ts }, last_event_ts_by_item: {} });
  store.meta = meta(500);
  globalThis.fetch = async () => new Response(JSON.stringify(meta(400)));
  assert.equal((await store.refreshMeta()).timestamps.analytics, 500);
  globalThis.fetch = async () => new Response(JSON.stringify(meta(600)));
  assert.equal((await store.refreshMeta()).timestamps.analytics, 600);
} finally {
  globalThis.fetch = realFetch;
  store.clearCache();
}
console.log('Series, freshness and slice replacement passed');
