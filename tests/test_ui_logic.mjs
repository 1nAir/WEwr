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
assert.equal(lineGap(t)(2), 1800);
assert.equal(lineGap([0, 7200, 14400, 21600])(1), 10800);
// Archived samples, then live ones, then a real silence: only the last one cuts the line
const mixed = [...Array.from({ length: 8 }, (_, i) => i * 7200), ...Array.from({ length: 12 }, (_, i) => 57000 + i * 600), 80000, 80600, 81200, 81800, 82400];
assert.deepEqual(linePath(mixed, mixed.map(() => 1), id, id, lineGap(mixed)).segments.map(s => s.length), [20, 5]);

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
// Signal phases, navigation and result texts
{
  const { levelText, describeSignal, findMark, periodFor, phaseOf, phasesOf, readPref, rowsFor, signalCounter, signalList, startAt, stepSignal, zonesOf } =
    await import('../public/js/utils/signals.js');
  const T = 1_790_000_000, h = n => T + n * 3600;
  const zones = [[h(1), h(2), 1], [h(2) + 600, h(4), 2], [h(6), h(7), -1]];
  const phases = phasesOf(zones);
  assert.deepEqual(phases.map(p => [p.from, p.to, p.sign]), [[h(1), h(4), 1], [h(6), h(7), -1]]);
  assert.deepEqual(zonesOf([0, 600, 1200, 1800, 9000], [1, 1, 0, 2, 2]), [[0, 600, 1], [1800, 1800, 2], [9000, 9000, 2]]);
  const marks = [[h(1), 0, 1, 10], [h(2) + 600, 1, 2, 10], [h(3), 2, 1, 10], [h(4) + 600, 3, 0, 11], [h(6), 0, -1, 11], [h(7) + 600, 3, 0, 11]];
  assert.equal(phaseOf(phases, marks[3]), phases[0]);
  assert.equal(startAt(marks, h(4))[1], 1, 'Strong start wins');
  assert.equal(startAt(marks, h(1) + 60)[1], 0, 'Only starts before the pointer');
  assert.equal(startAt(marks, h(5)), null, 'Nothing is open after a fade');
  assert.equal(startAt([[1, 1, 2, 1], [5, 0, -1, 1]], 6)[2], -1, 'A reversal closes the opposite signal');
  const strong = signalList(marks, 0), all = signalList(marks, 0, true), regular = signalList(marks, h(5));
  assert.deepEqual([strong.name, strong.list.length, all.list.length, regular.name, regular.list.length], ['Strong', 1, 5, 'Regular', 1]);
  assert.equal(signalCounter(strong, marks[1]), 'Strong · 1 / 1');
  assert.equal(signalCounter(strong, marks[3]), 'Strong · – / 1');
  assert.equal(signalCounter({ name: 'Regular', list: [] }, null), 'No signals');
  assert.equal(stepSignal(strong.list, marks[3][0], -1), marks[1], 'From a fade back to the strong signal before it');
  assert.equal(stepSignal(strong.list, marks[3][0], 1), null);
  assert.equal(stepSignal(strong.list, Infinity, -1), marks[1]);
  assert.equal(findMark([[5, 2, 1, 1], [5, 3, 0, 1], [5, 0, 1, 1]], 5)[1], 0);
  assert.equal(findMark(marks, 1), null);
  const end = h(1000);
  assert.equal(periodFor(end - 23.5 * 3600, end, '24h'), '3d', 'An hour of room at the left edge');
  assert.equal(periodFor(end - 22 * 3600, end, '24h'), '24h');
  assert.equal(periodFor(end - 22 * 3600, end, '30d'), '30d', 'A period that fits is kept');
  assert.equal(periodFor(end - 900 * 3600, end, '7d'), 'all');
  const rules = { period: ['7d', ['24h', '7d']], horizon: ['24h', ['6h', '24h']] };
  assert.deepEqual(readPref({ signals: { period: '24h', horizon: 'x' } }, 'signals', rules), { period: '24h', horizon: '24h' });
  assert.deepEqual(readPref({ signals: 5 }, 'signals', rules), { period: '7d', horizon: '24h' });
  assert.deepEqual(readPref(undefined, 'signals', rules), { period: '7d', horizon: '24h' });

  assert.equal(levelText({ tier: -2, tier_age_sec: 25235, dir_age_sec: 32413, prev_tier: -1 }), 'Bearish for 9h, strong for 7h');
  assert.equal(levelText({ tier: 2, tier_age_sec: 600, dir_age_sec: 600, prev_tier: 0 }), 'Strong bullish for 10m');
  assert.equal(levelText({ tier: 1, tier_age_sec: 600, dir_age_sec: 7200, prev_tier: 2 }), 'Bullish for 2h, no longer strong');
  assert.equal(levelText({ tier: 0, tier_age_sec: 3700, dir_age_sec: null, prev_tier: -1, tier_age_lower_bound: true }), 'Neutral for ≥1h, was bearish');
  assert.equal(levelText(null), 'No data');

  const row = (patch = {}) => Object.values({ t: h(1), k: 'str', v: -2, mid: 10, end: h(24), reason: 'neutral', close: 10, move: -1.9, hi: 0.3, ht: h(2), lo: -2.8, lt: h(9), result: 'against_first', cross: h(3), parent: null, ...patch });
  const judged = (patch, tier = -2, now = Infinity, kind = 'str') => describeSignal([...row({ v: tier, k: kind }), patch && Object.values({
    result: 'worked', best: 3.1, bestAt: h(23), before: -2.4, net: 1.2, worst: -2.4, last: 2.9, faded: h(17), until: h(41), ...patch })], '24h', now);
  let d = judged({});
  assert.deepEqual([d.outcome, d.tone], ['Worked: price fell 3.1%, 1.2% after the spread', 'text-buy']);
  assert.equal(d.path, 'Lowest after 22h. Before that it rose 2.4%. 24h after the signal faded: 2.9% below the start.');
  d = judged({ before: -0.2, last: -1.6 }, 2);
  assert.equal(d.outcome, 'Worked: price rose 3.1%, 1.2% after the spread');
  assert.equal(d.path, 'Highest after 22h. 24h after the signal faded: 1.6% below the start.', 'A turn later does not change the result');
  assert.equal(judged({ result: 'right', net: -0.3 }).outcome, 'Right direction, but less than the spread: price fell 3.1%');
  assert.equal(judged({ result: 'right', net: 0.31 }).outcome, 'Right direction, but only 0.3% after the spread: price fell 3.1%');
  d = judged({ result: 'against', best: 0.2, worst: -6.75, last: -2.4 });
  assert.deepEqual([d.outcome, d.tone], ['Did not work: price rose 6.8%', 'text-sell']);
  assert.equal(d.path, 'At best it fell 0.2%. 24h after the signal faded: 2.4% above the start.');
  assert.match(judged({ result: 'worked', bestAt: h(1) + 5 * 3600 + 50 * 60 }).path, /after 5h 50m\./, 'Minutes are not cut off');
  assert.equal(judged({ result: 'flat', best: 0, last: 0 }, 1).path, 'It never went up. 24h after the signal faded: at the starting price.');
  assert.equal(judged({ result: 'flat', best: 0.496 }).path.slice(0, 21), 'At best it fell 0.49%', 'Below 0.5% never reads as 0.5%');
  d = judged({ result: 'open', best: 0.1, faded: null, until: null, last: -1 });
  assert.equal(d.outcome, 'Still on, too early to judge');
  assert.equal(d.path, 'At best it fell 0.1%. At worst it rose 2.4%. Now 1.0% above the start.');
  assert.match(judged({ result: 'open' }, -2, h(20)).outcome, /^Faded, judged until /);
  assert.match(judged({ faded: null, until: null }).path, /Now 2\.9% below the start, the signal is still on\.$/);
  assert.match(judged({}, -2, h(20)).path, /Now 2\.9% below the start\.$/);
  assert.match(judged({ result: 'missing', best: null }).outcome, /gap/);
  assert.match(judged(null).outcome, /next update/, 'A file without verdicts');
  assert.match(judged(null, 1, 0, 'chg').outcome, /^Signal strength changed/);
  const rows = [row({ t: h(1), k: 'reg', end: h(4) + 600 }), row({ t: h(2) + 600, end: h(4) + 600 }), row({ t: h(3), k: 'chg', end: h(4) + 600 })];
  assert.equal(rowsFor(rows, marks[3], marks).length, 2, 'A fade closes both runs');
  assert.equal(rowsFor([row({ t: h(6), k: 'reg', end: h(6) + 60, reason: 'horizon_cap' })], marks[5], marks).length, 1, 'Window ended before the fade');
}

// Results against the usual level, important events, the dot on the star
{
  const { importantEvents, singleStep, usually } = await import('../public/js/utils/insights.js');
  const { latestMid, roomNow } = await import('../public/js/contracts.js');
  const { aggregate, details } = await import('../public/js/utils/insights.js');
  const lines = row => Array.from({ length: 12 }, () => row);
  const cell = (n, t, u) => n ? { c: [n, 0, 0], v: { c: [n, 1, 2], t: lines(t), u: u && lines(u) } } : { c: [0, 0, 0] };
  const item = (bull, bear = cell(0)) => ({ '6h': { bull: { regular: bull }, bear: { regular: bear } } });
  const data = items => ({ groups: { raw: ['a'] }, periods: { all: { items } } });
  const state = { item: 'all_items', period: 'all', horizon: '6h', side: 'both', threshold: 4 };
  const a = item(cell(3, [2, 0, 1], [1.5, 0.3, 0.6])), b = item(cell(0), cell(1, [0, 1, 0], [0.1, 0.1, 0.4]));
  assert.deepEqual(aggregate(data({ a, b }), state, 'regular'), { n: 4, pending: 2, missing: 4, worked: 2, right: 1, against: 1, flat: 0 });
  const all = usually(data({ a, b }), state, 'regular');
  assert.deepEqual(Object.values(all).map(x => Math.round(x * 100) / 100), [40, 10, 25, 25]);
  assert.equal(usually(data({ a, b: item(cell(1, [1, 0, 0], null)) }), state, 'regular'), null, 'One item without a usual level');
  assert.equal(aggregate(data({ a: item({ c: [2, 0, 0] }) }), state, 'regular'), null, 'A file without verdicts');
  assert.equal(aggregate(data({ a: item(cell(2, [2, 1, 0])) }), state, 'regular'), null, 'More results than signals');
  assert.equal(aggregate(data({ a: item(cell(0)) }), state, 'regular').n, 0);
  // By room and at the fade
  const rich = (n, r, f) => { const x = cell(n, [n, 0, 0], [0, 0, 0]); Object.assign(x.v, { r, f }); return x; };
  const box = (n, worked, usual) => [n, Array(12).fill(worked), usual === null ? null : Array(12).fill(usual)];
  const both = data({ a: item(rich(4, [box(3, 1, 0.6), null, box(1, 1, 0.5)], [2, 1, 1.2, 0.4, 3])), b: item(cell(0), rich(1, [box(1, 1, 0.2), null, null], [1, 0, 0.3, 0.1, 1])) });
  let extra = details(both, state, 'regular');
  assert.deepEqual(extra.rooms.map(r => r && [r.n, r.worked, Math.round(r.usual)]), [[4, 50, 20], null, [1, 100, 50]]);
  assert.deepEqual(Object.values(extra.fade).map(Math.round), [4, 75, 25, 38, 13], 'One of five signals faded too early to trade');
  extra = details(data({ a: item(rich(2, [null, null, null], [0, 0, 0, 0, 0]), rich(1, null, [1, 0, 0.5, 0.2, 1])) }), state, 'regular');
  assert.deepEqual([extra.fade.n, extra.fade.own], [1, 100], 'An item without such trades does not hide the others');
  extra = details(data({ a: item(rich(2, [box(2, 1, null), null, null], [1, 1, null, null, 2])) }), state, 'regular');
  assert.deepEqual([extra.rooms[0].usual, extra.fade.usualOwn], [null, null], 'Too little to compare with');
  assert.deepEqual(details(data({ a }), state, 'regular'), { rooms: null, any: null, fade: null }, 'A file without these fields');
  assert.equal(details(data({ a: item(rich(2, [box(2, 3, 1), null, null], [1, 1, 1, 1, 2])) }), state, 'regular').rooms, null, 'More worked than signals');
  // Trades at any moment while the signals were on
  const { momentsOf } = await import('../public/js/utils/signals.js');
  const often = (n, a) => { const x = cell(n, [n, 0, 0], [0, 0, 0]); x.v.a = a; return x; };
  const twelve = x => Array(12).fill(x);
  extra = details(data({ a: item(often(4, [3, twelve(1.5), twelve(0.6)])), b: item(cell(0), often(1, [1, twelve(0.5), twelve(0.2)])) }), state, 'regular');
  assert.deepEqual([extra.any.n, extra.any.share, Math.round(extra.any.usual)], [4, 50, 20]);
  assert.equal(details(data({ a: item(often(4, [3, twelve(1.5), null])) }), state, 'regular').any.usual, null, 'Too little to compare with');
  assert.equal(details(data({ a: item(often(2, [3, twelve(1), null])) }), state, 'regular').any, null, 'More than the signals');
  assert.equal(details(data({ a: item(often(4, [3, twelve(1), null]), cell(1, [1, 0, 0])) }), state, 'regular').any, null, 'Only a part of the signals has it');
  const signal = (m, faded, until) => [1000, 'str', -2, ...Array(12).fill(null), ['against', 0, null, 0, 0, -1, 0, faded, until], m];
  let bar = momentsOf(signal([6, 8, [0, 0, 20, 1, 80, 2]], 7000, 20000), 10000);
  assert.deepEqual([bar.share, bar.on, bar.open, bar.to], [0.75, false, true, 7000]);
  assert.deepEqual(bar.parts, [{ state: 0, left: 0, width: 20 }, { state: 1, left: 20, width: 60 }, { state: 2, left: 80, width: 20 }]);
  bar = momentsOf(signal([0, 6, [0, 0]], null, null), 7000);
  assert.deepEqual([bar.share, bar.on, bar.open, bar.to, bar.parts[0].width], [0, true, true, 7000, 100]);
  assert.equal(momentsOf(signal([0, 6, [0, 0]], 7000, 9000), 10000).open, false);
  for (const broken of [undefined, null, [1, 0, [0, 1]], [3, 2, [0, 1]], [1, 2, [0]], [1, 2, [0, 5]], [1, 2, [5, 1, 0, 0]]])
    assert.equal(momentsOf(signal(broken, 7000, 9000), 10000), null);

  const room = { spread_pct: 1, order: 1000, move_24h: 2, move_6h: 0.4, level_24h: 2, level_6h: 0 };
  assert.equal(roomNow(room), room);
  for (const bad of [null, undefined, { ...room, move_6h: null }, { ...room, level_24h: 3 }]) assert.equal(roomNow(bad), null);
  assert.equal(singleStep(0.1, 0.005), true);
  assert.equal(singleStep(0.1045, 0.005), false);
  assert.equal(singleStep(0.104, 0.005), true);
  assert.equal(singleStep(null, 0.005), false);
  assert.equal(latestMid({ latest_mid: { a: 1.5, b: '2', c: -1 } }, 'a'), 1.5);
  for (const [d, code] of [[{}, 'a'], [{ latest_mid: [] }, 'a'], [{ latest_mid: { b: '2' } }, 'b'], [{ latest_mid: { c: -1 } }, 'c']]) assert.equal(latestMid(d, code), null);

  const ev = (ts, from_tier, to_tier, horizon = '6h', code = 'x') => ({ item: code, ts, changes: [{ horizon, from_tier, to_tier }] });
  const kept = events => importantEvents(events).map(e => e.ts);
  assert.deepEqual(kept([ev(9000, 1, 2), ev(8000, 2, 1)]), [9000], 'A weaker signal is not news');
  assert.deepEqual(kept([ev(9000, 1, -1)]), [9000]);
  assert.deepEqual(kept([ev(9000, 2, 0), ev(8000, 1, 0)]), [9000]);
  assert.deepEqual(kept([ev(9000, 0, 1)]), [9000], 'The latest change stays');
  assert.deepEqual(kept([ev(9000, 1, 0), ev(5401, 0, 1)]), []);
  assert.deepEqual(kept([ev(9000, 1, 0), ev(5400, 0, 1)]), [5400], 'Held exactly an hour');
  assert.deepEqual(kept([ev(9000, 1, 0, '24h'), ev(8900, 0, 1, '6h'), ev(8800, 1, 0, '6h', 'y')]), [8900], 'Models and items are separate');
  assert.deepEqual(importantEvents([{ ...ev(9000, 1, 0), hot_vol: { vol_spike_x: 3 } }]), [{ item: 'x', ts: 9000, changes: [], hot_vol: { vol_spike_x: 3 } }]);
  assert.deepEqual(importantEvents([{ item: 'x', ts: 1, changes: [], hot_vol: {} }]).length, 1);

  const { store } = await import('../public/js/store.js');
  let saves = 0;
  const save = store.save;
  store.save = patch => { saves++; Object.assign(store.prefs, patch); };
  store.prefs.last_seen_events_ts = null;
  store.markRead({});
  assert.deepEqual([saves, store.prefs.last_seen_events_ts], [1, 0], 'A first visit without events is remembered');
  store.markRead({ last_event_ts_by_item: { a: 50 }, last_strong_ts_by_item: { a: 40, b: 60 } });
  assert.deepEqual([saves, store.prefs.last_seen_events_ts], [2, 60]);
  store.markRead({ last_event_ts_by_item: { a: 60 } });
  store.markRead(null);
  assert.equal(saves, 2, 'Nothing newer, nothing saved');
  store.save = save;
}

// Charts with many lines
{
  const { lastOf, changeOf, defaultCodes, rankRows, dashesOf, spreadLabels, fade } = await import('../public/js/utils/multiLine.js');
  assert.equal(lastOf([1, 2, null]), 2);
  assert.equal(lastOf([null]), null);
  assert.equal(changeOf([null, 2, 5, null]), 3);
  assert.equal(changeOf([null]), null);

  const row = (code, last, change) => ({ code, last, change, meta: { name: code } });
  assert.deepEqual(rankRows([row('d', null, null), row('c', 1, 0), row('b', 1, 0), row('a', 1, 2), row('e', 3, -1)]).map(r => r.code),
    ['e', 'a', 'b', 'c', 'd'], 'Value, then change, then name, empty rows last');

  const values = { a: 48, b: 90, c: null, d: 5 };
  assert.deepEqual(defaultCodes(['a', 'b', 'c', 'd'], c => values[c], v => Math.abs(v - 50), 2), ['d', 'b']);
  assert.deepEqual(defaultCodes(['c', 'a', 'b'], c => values[c], v => v), ['b', 'a', 'c']);

  const lines = [['lead', 'lightAmmo', 'ammo', 'heavyAmmo'], ['iron', 'steel']];
  assert.deepEqual([...dashesOf(new Set(['steel', 'heavyAmmo', 'ammo', 'lead']), lines)], [['ammo', [7, 3]], ['heavyAmmo', [2, 3]]],
    'The dash follows the production line, not the order of clicks');

  for (const centers of [[10, 11, 12], [195, 196, 200], [0, 100, 200], [100, 100, 100, 100, 100, 100, 100, 100]]) {
    const out = spreadLabels(centers, 22, 0, 200);
    assert.ok(out.every((y, i) => y >= 11 - 1e-9 && y <= 189 && (!i || y - out[i - 1] >= 22 - 1e-9)), String(out));
  }
  assert.equal(fade('#ff0000', 0.2), '#ff000033');
}

// My Market keeps its old cards, header time and cache while the price history is behind
{
  globalThis.document = { addEventListener() {}, hidden: false };
  globalThis.window = globalThis; globalThis.addEventListener ||= () => {}; globalThis.dispatchEvent ||= () => true;
  globalThis.location = { hash: '#favorites' };
  const { WealthrateApp } = await import('../public/js/app.js');
  const { FavoritesView } = await import('../public/js/views/favoritesView.js');
  const { AnalyticsView } = await import('../public/js/views/analyticsView.js');
  const keep = { replaceSlice: store.replaceSlice, paired: store.paired, refreshMeta: store.refreshMeta, meta: store.meta };
  const file = 'summary.json', T1 = { snapshot_ts: 100 }, T2 = { snapshot_ts: 200 };
  store.meta = { timestamps: { analytics: 200 } };
  store.replaceSlice = async () => { store.cache.set(file, T2); return T2; };
  store.paired = async () => { store.cache.set(file, T2); throw Object.assign(new Error(), { code: 'SNAPSHOT_CHANGED' }); };

  const view = Object.assign(Object.create(FavoritesView.prototype), { data: T1, selected: new Set(['iron']), editing: false });
  const app = Object.assign(Object.create(WealthrateApp.prototype), {
    views: { favorites: view }, routeKey: 'favorites', _routeSeq: 1, _quiet: 0, updateTimestampDisplay() {}, watchFreshness() { this.planned = true; },
  });
  globalThis.document.querySelector = () => null;
  store.cache.set(file, T1);
  assert.equal(await app.swapSlice('favorites', file, 200, () => true), false);
  assert.deepEqual([view.data, store.cache.get(file), app.shownTime()], [T1, T1, 100]);
  for (const quiet of [1, 2, 3]) {
    await app.checkFresh();
    assert.deepEqual([app._quiet, app.planned, app.shownTime()], [quiet, true, 100], 'Retries slow down');
  }
  // The screen was closed and opened again while the first attempt was still waiting
  let open = true;
  store.paired = async () => { open = false; throw new Error(); };
  assert.equal(await app.swapSlice('favorites', file, 200, () => open), false);
  assert.equal(store.cache.get(file), T2, 'The reopened screen already uses the newer file');
  // The cache alone never moves the time in the header
  assert.equal(app.shownTime(), 100);

  // The second file arrives
  Object.assign(view, { render() {}, seen() {}, root: { contains: () => false } });
  globalThis.scrollY = 0;
  store.cache.set(file, T1);
  store.paired = async (a, b, data) => [data, {}];
  await app.checkFresh();
  assert.deepEqual([app._quiet, app.shownTime(), store.cache.get(file)], [0, 200, T2]);
  Object.assign(store, keep);
  store.clearCache();

  // A link to a signal reaches the chart whole, now or after the history loads
  const jumps = [], chart = { period: '7d', jump: link => jumps.push(link), selectItem: () => assert.fail('This would rewrite the address') };
  const signals = Object.assign(Object.create(AnalyticsView.prototype), {
    data: { items: { iron: {} } }, chartState: { item: 'wood', period: '7d', horizon: '24h' }, showSelected() {}, historyChart: chart, historyData: {},
  });
  const link = { item: 'iron', horizon: '6h', ts: 123, period: '7d' }, params = new URLSearchParams('item=iron&horizon=6h&ts=123');
  signals.focusItem('iron', params);
  assert.deepEqual(jumps, [link]);
  signals.historyData = null;
  signals.focusItem('iron', params);
  assert.equal(jumps.length, 1, 'Waits for the history');
  signals.historyData = {};
  signals.jump();
  assert.deepEqual(jumps, [link, link]);
}

// Events: Mine, All items and one chosen item replace each other
{
  const { InsightsView } = await import('../public/js/views/insightsView.js');
  const root = { addEventListener() {} }, favorites = store.prefs.favorites;
  globalThis.document.getElementById = () => root;
  store.prefs.favorites = ['steel'];
  const view = new InsightsView('events');
  Object.assign(view, {
    set(patch) { Object.assign(this.state, patch); },
    data: { events: ['iron', 'steel'].map(item => ({ item, ts: 1, changes: [{ horizon: '6h', from_tier: 0, to_tier: 2 }] })) },
  });
  Object.assign(view.state, { scope: 'favorites', kind: 'every' });
  const shown = () => view.selection().map(e => e.item).join();
  const pick = value => root.onchange({ target: { name: 'item', value } });
  const press = value => {
    const button = { dataset: { set: 'scope', value } };
    root.onclick({ target: { closest: s => s === 'button' ? button : null } });
  };
  assert.equal(shown(), 'steel');
  pick('iron');
  assert.equal(shown(), 'iron', 'A chosen item is shown whether or not it is a favorite');
  press('favorites');
  assert.equal(shown(), 'steel');
  pick('iron');
  press('all');
  assert.equal(shown(), 'iron,steel');
  press('favorites');
  pick('iron');
  pick('all_items');
  assert.equal(shown(), 'iron,steel');
  store.prefs.favorites = favorites;
}

// Leaderboards keep the board in the address, a link to the same board keeps open rows
{
  const { LeaderboardsView } = await import('../public/js/views/leaderboardsView.js');
  const { OrderBookView } = await import('../public/js/views/orderbookView.js');
  const meta = store.meta, keepHistory = globalThis.history;
  globalThis.location = { hash: '#market/leaderboards' };
  globalThis.history = { replaceState: (a, b, hash) => { location.hash = hash; } };
  store.meta = { items: { iron: { pp: 1 }, steel: { pp: 10 }, case: { pp: 0 } } };
  const view = Object.assign(Object.create(LeaderboardsView.prototype),
    { metric: 'live_sell', scope: 'all', selectedItem: 'steel', window: '24h', query: '', expandedRows: new Set(['row']) });
  view.syncUrl();
  assert.equal(location.hash, '#market/leaderboards', 'The default board needs no parameters');
  Object.assign(view, { metric: 'trade_buyers', scope: 'item', selectedItem: 'iron', window: '7d' });
  view.syncUrl();
  assert.equal(location.hash, '#market/leaderboards?mode=trade_buyers&item=iron&window=7d');
  view.applyDeepLink({ mode: 'trade_buyers', item: 'iron', window: '7d' });
  assert.equal(view.expandedRows.size, 1);
  view.applyDeepLink({ mode: 'live_sell', item: 'all' });
  assert.deepEqual([view.metric, view.scope, view.expandedRows.size], ['live_sell', 'all', 0]);
  view.syncUrl();
  assert.equal(location.hash, '#market/leaderboards');

  // A player is found on every board, an exact name goes first
  const seller = (id, name, value) => ({ id, name, value });
  view.data = {
    global_pp: { live_depth: { top_sellers_pp: [seller('2', 'Ann Lee', 9), seller('1', 'Ann', 5)] } },
    by_item: { iron: { live_depth: { top_sellers: [seller('1', 'Ann', 5)] }, trades: { '24h': { top_buyers: [seller('3', 'Joann', 2)] } } } },
  };
  const found = query => Object.assign(view, { query, window: '24h' }).findPlayers().map(p => [p.entry.name, p.places.map(x => `${x.item} ${x.metric} ${x.place}`).join()]);
  assert.deepEqual(found(' ann '), [['Ann', 'null live_sell 2,iron live_sell 1'], ['Ann Lee', 'null live_sell 1'], ['Joann', 'iron trade_buyers 1']]);
  assert.deepEqual(found('an').map(p => p[0]), ['Ann', 'Ann Lee', 'Joann']);
  assert.deepEqual(found('zed'), []);
  view.query = 'Ann';
  view.syncUrl();
  assert.equal(location.hash, '#market/leaderboards?player=Ann');
  view.query = '';

  // The site opens without a hash: the item still goes after it
  const { syncParams } = await import('../public/js/utils/dom.js');
  location.hash = '';
  syncParams({ item: null });
  assert.equal(location.hash, '');
  syncParams({ item: 'iron' });
  assert.equal(location.hash, '#profitability?item=iron');

  const sell = (total_pp, total_units) => ({ sell: { total_pp, total_units } });
  const book = Object.assign(Object.create(OrderBookView.prototype),
    { data: { items: { case: sell(0, 9), iron: sell(5, 5), steel: sell(20, 2) } }, sortField: 'sell_pp' });
  for (const [sortDesc, codes] of [[true, 'steel,iron,case'], [false, 'iron,steel,case']]) {
    assert.equal(Object.assign(book, { sortDesc }).getSortedCodes().join(), codes, 'Items without PP stay last');
  }
  store.meta = meta;
  globalThis.history = keepHistory;
}

// Prices of the trades become round ranges, a short list stays as it is
{
  const { priceBins, binLabel } = await import('../public/js/utils/prices.js');
  const profile = (from, step, units) => units.map((n, i) => ({ price: Number((from + i * step).toFixed(3)), units: n }));
  const total = bins => Math.round(bins.reduce((sum, b) => sum + b.share, 0) * 1e6) / 1e6;
  assert.deepEqual(priceBins(profile(0.1, 0.001, [1, 0, 3])).map(b => [binLabel(b), b.share]), [['0.102', 75], ['0.100', 25]]);
  assert.deepEqual(priceBins([]), []);
  const wide = priceBins([{ price: 1, units: 1 }, ...profile(8.3, 0.01, Array(20).fill(100)), { price: 99, units: 1 }]);
  assert.equal(total(wide), 100, 'No trade is lost');
  assert(wide.length <= 13, 'About ten ranges');
  assert.deepEqual([binLabel(wide[0]), binLabel(wide.at(-1))], ['8.50+', 'under 8.30'], 'Odd trades do not stretch the picture');
  assert.equal(binLabel(wide[1]), '8.48–8.49', 'Neighbours do not share a price');
  assert(wide.slice(1, -1).every(b => Math.abs(b.share - wide[1].share) < 1e-9), 'Equal ranges hold equal volume');
  assert.deepEqual([[8.38, 8.39, 0.01], [1.996, 1.998, 0.002], [33, 34, 1], [30, 40, 10], [8.3, 8.4, 0.1]].map(([from, to, step]) => binLabel({ from, to, step })),
    ['8.380–8.389', '1.996–1.997', '33.0–33.9', '30–39', '8.30–8.39']);
  const tail = priceBins([...profile(1.981, 0.001, Array(10).fill(1000)), ...profile(1.991, 0.001, Array(4).fill(1))]);
  assert.deepEqual(tail.slice(0, 2).map(binLabel), ['1.991+', '1.990'], 'The rest above starts after the last price');
  const { formatDateRange } = await import('../public/js/utils/format.js');
  assert.deepEqual([formatDateRange('2026-11-24', '2026-12-23'), formatDateRange('2026-12-17', '2026-12-23')], ['24 Nov – 23 Dec', '17–23 Dec']);
  const cents = priceBins(profile(1.981, 0.001, Array(14).fill(10)));
  assert.equal(total(cents), 100);
}

// Tables share the item and the My Market filter, each one keeps its own order
{
  const { TradesView } = await import('../public/js/views/tradesView.js');
  const { ProfitabilityView } = await import('../public/js/views/profitabilityView.js');
  const { LeaderboardsView } = await import('../public/js/views/leaderboardsView.js');
  const { validSlice } = await import('../public/js/contracts.js');
  const meta = store.meta, prefs = store.prefs, state = { ...store.state };
  store.meta = { items: { iron: { pp: 1 }, steel: { pp: 10 }, case: { pp: 0 } } };
  store.prefs = { favorites: ['case', 'steel'], mineOnly: true, pp: 2400, sort: { trades: ['vwap', false], profitability: ['gone', false] } };
  const row = (total_money, vwap) => ({ total_money, vwap });
  const trades = Object.assign(Object.create(TradesView.prototype), {
    activeWindow: '24h', volumeUnit: 'PP', wide: { matches: false }, sortKey: 'trades', sortFields: ['total_pp', 'total_money', 'vwap'],
    data: { periods: { '24h': { items: { iron: row(3, 1), steel: row(2, 2), case: row(1, 3) } } } },
  });
  trades.restoreSort('total_money');
  assert.deepEqual([trades.sortField, trades.sortDesc], ['vwap', false], 'The order of the last visit');
  assert.deepEqual(trades.visibleCodes(), ['steel', 'case'], 'Only favorites');
  store.prefs.favorites = ['bread'];
  assert.equal(trades.visibleCodes().length, 3, 'Favorites without this table must not empty it');
  const profit = Object.assign(Object.create(ProfitabilityView.prototype), {
    sortKey: 'profitability', sortFields: ['min_pp'], data: { items: { steel: { min_net_profit: 0.955, pp: 10 } } },
  });
  profit.restoreSort('min_pp');
  assert.deepEqual([profit.sortField, profit.sortDesc], ['min_pp', true], 'An unknown column falls back');
  assert.equal(profit.perDay(profit.data.items.steel, 'min'), '229');
  store.prefs.pp = null;
  assert.equal(profit.perDay(profit.data.items.steel, 'min'), '');
  store.state.item = 'case';
  assert.deepEqual([trades.selected, profit.selected], ['case', null], 'A case has no profit, the choice itself stays');
  store.prefs.favorites = ['steel'];
  assert.deepEqual([trades.selected, trades.current], ['case', null], 'Mine hides the chosen item, other screens keep it');
  trades.unwatched = 'case';
  assert.equal(trades.current, 'case', 'Just removed from My Market: still open for a second thought');

  // A wide screen opens the first row by itself, without making it a choice
  Object.assign(store.prefs, { mineOnly: false, detailsClosed: false });
  store.state.item = null;
  Object.assign(trades, { unwatched: null, sortField: 'total_money', sortDesc: true });
  trades.pickFirst();
  assert.equal(trades.current, null, 'A phone opens nothing by itself');
  trades.wide = { matches: true };
  assert.deepEqual([trades.current, trades.selected], ['iron', null]);
  trades.data.periods['24h'].items.iron.total_money = 0;
  trades.pickFirst();
  assert.equal(trades.current, 'iron', 'New data keeps the open details');
  store.prefs.mineOnly = true;
  trades.pickFirst();
  assert.equal(trades.current, 'steel', 'The first row of Mine');
  store.prefs.favorites = ['case'];
  trades.unwatched = 'steel';
  trades.pickFirst();
  assert.equal(trades.current, 'steel', 'The star on it can be pressed again');
  trades.unwatched = null;
  trades.pickFirst();
  assert.equal(trades.current, 'case', 'The next visit starts from the list');
  store.state.item = 'case';
  Object.assign(store.prefs, { mineOnly: false, detailsClosed: true });
  assert.equal(trades.current, 'case', 'A picked item opens anyway');
  store.state.item = null;
  assert.equal(trades.current, null, 'Closed details stay closed');

  const { CompaniesView } = await import('../public/js/views/companiesView.js');
  const countries = Object.assign(Object.create(CompaniesView.prototype), { subtab: 'countries', country: 'ua', data: { by_countries: { ua: {} } } });
  assert.equal(countries.selected, 'ua');
  countries.data = { by_countries: {} };
  assert.equal(countries.selected, null, 'The chosen country can leave the data');

  // Days of a longer period add up to the total, the part before the file is one line
  const board = Object.assign(Object.create(LeaderboardsView.prototype), {
    metric: 'trade_buyers', window: '7d', mobile: {},
    data: { periods_info: { '7d': { start_date: '2026-12-16', end_date: '2026-12-17' }, all: { start_date: '2026-10-28', end_date: '2026-12-18' } } },
    days: { days: ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'], participants: { me: { buy: { iron: [[0, 1, 1], [1, 2, 3], [2, 4, 8], [3, 5, 9]] } } } },
  });
  const item = { code: 'iron', units: 20, money: 31 };
  const lines = () => board.daysOf('me', item).map(d => [d.label, d.units, d.money]);
  assert.deepEqual(lines(), [['17 Dec', 4, 8], ['16 Dec', 2, 3]]);
  board.window = 'all';
  assert.deepEqual(lines(), [['18 Dec', 5, 9], ['17 Dec', 4, 8], ['16 Dec', 2, 3], ['15 Dec', 1, 1], ['Earlier', 8, 10]]);
  const old = board.daysOf('nobody', item);
  assert.deepEqual(old, [{ label: 'Earlier', units: 20, money: 31 }], 'Nothing in the last days: all of it is older');
  assert.match(board.renderMore('0', { id: 'nobody' }, { ...item, meta: { name: 'Iron' } }), /Earlier/);
  assert.deepEqual(board.daysOf('me', { code: 'iron', units: 12, money: 21 }).map(d => d.label), ['18 Dec', '17 Dec', '16 Dec', '15 Dec'], 'Nothing is older');
  board.window = '7d';
  assert.deepEqual(board.daysOf('nobody', item), []);
  assert.deepEqual(board.breakdown({ by_item: [{ item: 'iron', units: 5, money: 5, avg_price: 1, orders: [{ price: 1, quantity: 5 }] }] })[0].orders, [],
    'Longer periods never show prices, also from a file of the old version');
  assert(validSlice('leaderboard_days.json', board.days));
  assert(!validSlice('leaderboard_days.json', { days: {}, participants: {} }));
  Object.assign(store, { meta, prefs, state });
}

{
  const { exactText, formatBtcShort, formatCompact } = await import('../public/js/utils/format.js');
  const axis = v => exactText(`${formatBtcShort(v)} ₿`, v);
  assert.deepEqual([1750000, 1500000, 1250000, 1000000, 750000, 112500, 2250, 0, -1250000].map(axis),
    ['1.75M ₿', '1.5M ₿', '1.25M ₿', '1.0M ₿', '750K ₿', '112.5K ₿', '2.25K ₿', '0 ₿', '-1.25M ₿']);
  assert.equal(exactText(formatCompact(1250), 1250), '1,250');
  assert.equal(exactText('103%', 102.5), '102.5%');
  assert.equal(exactText('0.103 ₿', 0.1025), '0.1025 ₿');
  assert.equal(exactText('2.000 ₿', 2), '2.000 ₿');
}

{
  // Hills: grey everywhere, dim for a regular signal, bright for a strong one, and no hole between two levels
  const { signalHills, zonesOf } = await import('../public/js/utils/signals.js');
  const times = [0, 600, 1200, 1800, 2400, 3000], tiers = [0, 1, 2, 2, 0, -1];
  const draw = (scores, levels) => signalHills(times, scores, zonesOf(times, levels), { x: t => t / 10, middle: 10, half: 10, reach: 1800 });
  const svg = draw([0.1, 0.8, 1.5, 3, 0.2, -1], tiers);
  const rects = [...svg.matchAll(/<rect x="([\d.]+)" width="([\d.]+)" .*?fill="(.*?)"/g)].map(m => [Number(m[1]), Number(m[2]), m[3]]);
  assert.deepEqual(rects, [[0, 300, '#64748b'], [60, 60, '#1f7f63'], [120, 120, '#34d399'], [300, 0.6, '#9b4152']]);
  assert.match(svg, /180\.0 0\.0/, 'The highest score reaches the top');
  assert.doesNotMatch(svg, /NaN/);
  assert.doesNotMatch(draw([null, 0.8, null, null, null, null], [null, 1, null, null, null, null]), /NaN/);
  const id = s => /clipPath id="(.*?)"/.exec(s)[1];
  assert.notEqual(id(svg), id(draw([1, 1, 1, 1, 1, 1], tiers)), 'Charts on one page must not share a clip');
}

{
  // Arrows stand where a strong signal began, once for each signal although its level blinks
  const { strongStarts, phasesOf } = await import('../public/js/utils/signals.js');
  const zones = [[0, 600, -1], [1200, 1800, -2], [2400, 2400, -1], [3000, 6000, -2], [6600, 6600, -1], [7200, 7800, -2], [90000, 90600, 2]];
  const marks = [[0, 0, -1, 1], [1200, 1, -2, 1], [8400, 3, 0, 1], [90000, 0, 2, 1], [90000, 1, 2, 1]];
  const strong = (list, from = 0) => strongStarts(zones, list, phasesOf(zones), from).map(s => [s.ts, s.tier, s.length]);
  assert.deepEqual(strong(marks), [[1200, -2, 3000], [90000, 2, 600]]);
  assert.deepEqual(strong(null), [[1200, -2, 3000], [90000, 2, 600]], 'The watchlist has no marks');
  assert.deepEqual(strongStarts(zones, [[1200, 1, -2, 1.5]], phasesOf(zones), 0)[0].mid, 1.5, 'Thinned samples do not move the start');
  assert.deepEqual(strong(marks, 1201), [[90000, 2, 600]], 'It began before the left edge');
  assert.deepEqual(strong([marks[0], marks[2]]), [], 'The beginning is unknown');
  assert.deepEqual(strong(marks.slice(0, 3)), [[1200, -2, 3000]], 'An earlier signal does not lend its start');
}

{
  // Spread band: calm edges, sparse samples untouched, holes stay holes
  const { spreadBand, spreadText } = await import('../public/js/utils/signals.js');
  const times = Array.from({ length: 30 }, (_, i) => i * 600), mids = times.map(() => 1);
  const flat = spreadBand(times, mids, times.map((_, i) => i === 15 ? 400 : 20));
  assert(flat.ask.every(v => Math.abs(v - 1.01) < 1e-9) && flat.bid.every(v => Math.abs(v - 0.99) < 1e-9), 'One odd snapshot does not move it');
  const old = spreadBand([0, 10800, 21600], [1, 2, 3], [10, 20, 40]);
  assert.deepEqual(old, { bid: [0.995, 1.99, 2.98], ask: [1.005, 2.01, 3.02] });
  const hole = spreadBand([0, 600, 1200], [1, null, 1], [10, null, 10]);
  assert.deepEqual(hole.ask, [1.005, null, 1.005]);
  assert.equal(spreadText(0.1025, 1), ' · spread 1.0%');
  assert.equal(spreadText(1.5875, 1), ' · spread 0.06%');
  assert.equal(spreadText(2, 0), ' · spread 0.0%');
  assert.equal(spreadText(34.15, 1), ' · spread &lt;0.01%', 'One tick is not zero');
  assert.equal(spreadText(20, 1), ' · spread 0.01%');
  assert.equal(spreadText(2, null) + spreadText(2, undefined) + spreadText(null, 3), '');
  const { spreadRow } = await import('../public/js/contracts.js');
  assert.deepEqual(spreadRow({ w: [1, null, 0] }, 3), [1, null, 0]);
  for (const w of [undefined, [1], [1, -1, 0], [1, 'x', 0]]) assert.equal(spreadRow({ w }, 3), null, 'A broken field only hides the band');
}

{
  // A logarithmic axis for items that differ a thousand times
  const { logDomain, logTicks } = await import('../public/js/utils/multiLine.js');
  assert.equal(logDomain([null, 0, 5, 9]), null, 'Close values read better on a plain axis');
  assert.equal(logDomain([0, null]), null);
  const wide = logDomain([0, ...Array(200).fill(1000), 1, 3e6]);
  assert(wide[0] > 500 && wide[0] < 1000, 'One odd low hour does not stretch the axis');
  assert(wide[1] > 3e6);
  assert.deepEqual(logTicks(900, 3.5e6), [1000, 10000, 100000, 1000000]);
  assert.deepEqual(logTicks(30000, 1e6), [50000, 100000, 200000, 500000, 1000000]);
  for (const [low, high] of [[0.02, 0.3], [40, 260], [5000, 34000], [1, 1e9]]) {
    const ticks = logTicks(low, high);
    assert(ticks.length >= 2 && ticks.length <= 10 && ticks.every((t, i) => t >= low && t <= high && (!i || t > ticks[i - 1])), `${low}-${high}: ${ticks}`);
  }
}

console.log('Series, freshness and slice replacement passed');

// The chart of one item: the last day only, nothing without two points
{
  const { ownPoints } = await import('../public/js/components/ownHistory.js');
  const labels = [0, 3600, 90000, 93600], history = { labels, items: { iron: { min_pp: [1, 2, null, 4], max_pp: [2, 3, 4, 5] }, wood: { min_pp: [1, null, null, 2], max_pp: [] } } };
  assert.deepEqual(ownPoints(history, 'iron', ['min_pp', 'max_pp']), { times: [90000, 93600], rows: [[null, 4], [4, 5]] });
  assert.deepEqual(ownPoints({ labels: [0, 600, 1200], items: { iron: { min_pp: [1, 0, 3] } } }, 'iron', ['min_pp']).rows, [[1, null, 3]], 'A zero is a gap');
  assert.equal(ownPoints(history, 'wood', ['min_pp', 'max_pp']), null, 'One point is not a line');
  assert.equal(ownPoints(history, 'steel', ['min_pp']), null);
  assert.equal(ownPoints({ labels: [], items: {} }, 'iron', ['min_pp']), null);
  assert.equal(ownPoints(null, 'iron', ['min_pp']), null);
}
