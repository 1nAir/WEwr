import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { priceDomain, niceTicks, change, linePath, lineGap, shortAge, arrowText, strengthText, tone, midText } from '../public/js/utils/series.js';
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
assert.deepEqual([2, 1, 0, -2, null].map(arrowText), ['↑↑', '↑', '–', '↓↓', '–']);
assert.deepEqual([2, 1, 0, -1, -2, null].map(strengthText), ['Strong up', 'Up', 'No signal', 'Down', 'Strong down', '—']);
assert.deepEqual([2, 0, -0.1, null].map(tone), ['text-buy', 'text-muted', 'text-sell', 'text-muted']);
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
assert.equal(mayReplace('signals_history.json', { snapshot_ts: 101, labels: [101] }, 100), true);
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
  store.cache.set('rev/watchlist_history_100.json', {});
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
  store.spare.clear();
}
// The refresh button: a file that is late, older or broken does not take the numbers away. The first visit has nothing to keep
try {
  const book = ts => ({ timestamp: ts, items: { steel: {} } }), meta = ts => ({ items: { steel: {} }, timestamps: { orderbook: ts } }), rows = (...labels) => ({ labels, items: { steel: Object.fromEntries(['hourly_units', 'hourly_money', 'hourly_pp', 'hourly_vwap', 'hourly_tx'].map(f => [f, labels])) } });
  let answers = {};
  globalThis.fetch = async url => { const body = answers[/([\w/]+\.json)/.exec(url.replace(/^.*?data\//, ''))[1]]; return new Response(JSON.stringify(body || {}), { status: body ? 200 : 503 }); };
  const press = async next => { answers = next; store.clearCache(); const got = []; for (const file of ['meta.json', 'orderbook.json', 'trades_history.json']) got.push(await store.fetchSlice(file, file !== 'trades_history.json').then(d => d.timestamp ?? d.timestamps?.orderbook ?? d.labels.at(-1), () => 'nothing')); return [...got, [...store.missed.keys()].map(f => f.split('.')[0]).join()]; };
  assert.deepEqual(await press({}), ['nothing', 'nothing', 'nothing', ''], 'The first visit without a connection');
  assert.deepEqual(await press({ 'meta.json': meta(500), 'orderbook.json': book(500), 'trades_history.json': rows(100, 400) }), [500, 500, 400, '']);
  assert.deepEqual(await press({ 'meta.json': meta(400), 'orderbook.json': book(400), 'trades_history.json': rows(100, 300) }), [500, 500, 400, 'meta,orderbook,trades_history'], 'Older answers');
  assert.deepEqual(await press({ 'meta.json': meta(600) }), [600, 500, 400, 'orderbook,trades_history'], 'Only one file has come');
  assert.deepEqual(await press({}), [600, 500, 400, 'meta,orderbook,trades_history'], 'And the next time nothing at all');
  assert.deepEqual(await press({ 'meta.json': meta(600), 'orderbook.json': book(500), 'trades_history.json': rows(100, 400) }), [600, 500, 400, ''], 'The same time is a good answer');
  assert.deepEqual(await press({ 'meta.json': meta(700), 'orderbook.json': book(700), 'trades_history.json': rows(100, 700) }), [700, 700, 700, '']);
  // A chart that stayed older than its table says so and asks again. The same snapshot is not older, half a minute between the files neither
  const history = 'trades_history.json', late = ts => store.behind(history, ts);
  assert.equal(late(700), false, 'It has come');
  assert.deepEqual(await press({ 'meta.json': meta(1400), 'orderbook.json': book(1400) }), [1400, 1400, 700, 'trades_history']);
  assert.deepEqual([late(1400), late(730), late(undefined)], [true, false, false]);
  assert.equal(await store.replaceSlice(history, 1400), null);
  assert.equal(late(1400), true, 'Failed again');
  answers = { [history]: rows(100, 700) };
  assert.equal((await store.replaceSlice(history, 1400)).labels.at(-1), 700);
  assert.equal(late(1400), true, 'It works again, but still with the older file');
  answers = { [history]: rows(100, 1390) };
  await store.replaceSlice(history, 1400);
  assert.equal(late(1400), false);
  // The same without the button. A chart that waits out of view has its file, the store does not
  answers = {};
  store.cache.delete(history);
  await store.replaceSlice(history, 2000, rows(100, 1390));
  assert.equal(late(2000), true);
  store.cache.set(history, rows(100, 1390));
  assert.deepEqual(await press({ 'meta.json': meta(700), 'orderbook.json': book(700), [history]: rows(100, 1390) }), [1400, 1400, 1390, 'meta,orderbook'], 'The button starts from the beginning');
  assert.deepEqual([late(1400), late(2000)], [false, true], 'The same old file with a good answer is still old');
  assert.deepEqual(await press({ 'meta.json': meta(1500), 'orderbook.json': book(700), [history]: rows(100, 1500) }), [1500, 1400, 1500, 'orderbook']);
  {
    const { refreshHistory } = await import('../public/js/utils/dom.js'), { mock } = await import('node:test'), log = [];
    const mount = { isConnected: true, getClientRects: () => [1] }, realDocument = globalThis.document;
    globalThis.document = { activeElement: null, querySelector: () => null };
    mock.timers.enable({ apis: ['setTimeout'] });
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
    answers = {};
    const stop = refreshHistory(store, history, mount, data => log.push(data.labels.at(-1)), { minTs: 2100, now: true, tried: () => log.push(late(2100) ? 'late' : 'in time') });
    await settle();
    assert.deepEqual(log, ['late']);
    answers = { [history]: rows(100, 2100) };
    mock.timers.tick(150000);
    await settle();
    assert.deepEqual([log, late(2100), late(9999)], [['late', 2100], false, false], 'It comes by itself');
    stop();
    // GitHub gives the old file with a good answer. The first time stays quiet, then the chart says so until the right file is here
    const next = async ms => { mock.timers.tick(ms); await settle(); return log.splice(0).join(); };
    const again = refreshHistory(store, history, mount, data => log.push(data.labels.at(-1)), { minTs: 3300, now: true, tried: () => log.push(late(3300) ? 'late' : 'quiet') });
    log.length = 0;
    await settle();
    assert.equal(log.splice(0).join(), 'quiet');
    assert.equal(await next(149000), '');
    assert.equal(await next(1000), 'late');
    assert.deepEqual([await press({ 'meta.json': meta(3300), 'orderbook.json': book(3300), [history]: rows(100, 2100) }), late(3300)], [[3300, 3300, 2100, ''], true], 'The refresh button brings the same old file: the note stays');
    answers = { [history]: rows(100, 2700) };
    assert.equal(await next(150000), '2700,late', 'Newer, but still not the one of the table');
    answers = { [history]: rows(100, 3290) };
    assert.equal(await next(300000), '3290');
    assert.deepEqual([late(3300), late(9999), await next(3600000)], [false, false, ''], 'In time, nothing is asked again');
    again();
    answers = {};
    const alone = refreshHistory(store, history, mount, () => log.push('?'), { minTs: 9000, now: true, tried: () => log.push('x') });
    await settle();
    for (let i = 0; i < 12; i++) { mock.timers.tick(300000); await settle(); }
    assert.equal(log.splice(0).join(''), 'xxxxx', 'Not forever');
    alone();
    mock.timers.reset();
    if (realDocument) globalThis.document = realDocument; else delete globalThis.document;
  }
  answers = { 'meta.json': meta(700), 'orderbook.json': book(700), [history]: rows(100, 700) };
  store.clearCache();
  store.spare.clear();
  for (const file of Object.keys(answers)) await store.fetchSlice(file);
  // A file that has come leaves nothing aside, and two screens that wait for one file get the same
  assert.equal(store.spare.size, 0);
  store.clearCache();
  answers = {};
  const both = await Promise.all([store.fetchSlice('orderbook.json'), store.fetchSlice('orderbook.json')]);
  assert.deepEqual(both.map(d => d.timestamp), [700, 700]);
} finally {
  globalThis.fetch = realFetch;
  store.clearCache();
  store.spare.clear();
}
// Two tabs of the browser: a tab writes only its own change
{
  const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), saved = {}, { prefs, sessionOnly } = store;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: key => saved[key] ?? null, setItem: (key, text) => { saved[key] = text; } } });
  try {
    const start = () => ({ favorites: ['iron'], chartPrefs: {}, sort: {}, mineOnly: false, detailsClosed: false, sideTab: 'details', historyPeriod: null, pp: null, last_seen_events_ts: 1 });
    store.sessionOnly = false;
    const tabs = [start(), start()], inTab = (i, act) => { store.prefs = tabs[i]; act(); }, stored = () => JSON.parse(Object.values(saved)[0]);
    inTab(0, () => { store.save({ mineOnly: true }); store.saveSort('trades', 'vwap', false); store.save({ historyPeriod: '7d' }); });
    inTab(1, () => { store.save({ chartPrefs: { myMarket: { hours: 72 } } }); store.saveSort('orderbook', 'spread', true); });
    inTab(0, () => { store.save({ pp: 2400 }); store.save({ chartPrefs: { signals: { period: '7d' } } }); });
    const { mineOnly, sort, historyPeriod, chartPrefs, pp } = stored();
    assert.deepEqual({ mineOnly, sort, historyPeriod, chartPrefs, pp }, { mineOnly: true, sort: { trades: ['vwap', false], orderbook: ['spread', true] }, historyPeriod: '7d', chartPrefs: { myMarket: { hours: 72 }, signals: { period: '7d' } }, pp: 2400 }, 'After F5 both choices are there');
    assert.deepEqual([tabs[1].mineOnly, tabs[1].sort, tabs[0].sort], [false, { orderbook: ['spread', true] }, { trades: ['vwap', false] }], 'Until then each tab stays as it is');
    inTab(1, () => store.save({ favorites: [] }));
    assert.deepEqual([tabs[1].pp, stored().favorites, stored().mineOnly], [2400, [], false], 'My Market and the PP are common, and without the last star there is no Mine');
    inTab(0, () => store.pull());
    inTab(1, () => store.save({ favorites: ['wood'] }));
    inTab(0, () => store.pull());
    assert.deepEqual([tabs[0].mineOnly, tabs[0].favorites, stored().mineOnly], [false, ['wood'], false], 'The next star of any tab does not turn it on');
    inTab(0, () => store.save({ mineOnly: true }));
    for (const text of ['null', '{broken']) { saved[Object.keys(saved)[0]] = text; inTab(0, () => store.save({ pp: 5 })); assert.deepEqual([stored().pp, stored().mineOnly, stored().historyPeriod], [5, true, '7d'], 'A broken text is replaced with all that this tab knows'); }
  } finally {
    if (real) Object.defineProperty(globalThis, 'localStorage', real); else delete globalThis.localStorage;
    Object.assign(store, { prefs, sessionOnly });
  }
}
// GitHub is blocked for a visitor: nothing answers and there is no error. The site brings the same file by itself
{
  const { mock } = await import('node:test');
  const file = { timestamp: 1, items: { steel: {} } }, good = () => new Response(JSON.stringify(file)), broken = () => { throw new Error('refused'); };
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  let answers, asked;
  const set = (github, live, data = broken) => { answers = { github, live, data }; asked = []; };
  const never = (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped'))));
  const load = () => store.load('orderbook.json').then(data => assert.deepEqual(data, file));
  globalThis.fetch = async (url, options) => {
    const from = url.includes('raw.githubusercontent.com/') ? 'github' : url.split('/')[0];
    asked.push(from);
    return answers[from](url, options);
  };
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 });
  try {
    store.takeDetour(false);
    set(good, broken);
    await load();
    assert.deepEqual(asked, ['github'], 'While GitHub answers, the site is not asked at all');

    set(broken, good);
    await load();
    await load();
    assert.deepEqual(asked, ['github', 'live', 'github', 'live'], 'An error takes no time, so GitHub is tried again');

    set(never, good);
    const first = load();
    await settle();
    mock.timers.tick(2999);
    await settle();
    assert.deepEqual(asked, ['github']);
    mock.timers.tick(1);
    await first;
    await load();
    assert.deepEqual(asked, ['github', 'live', 'live'], 'After 3 seconds of silence, and the next file at once');

    mock.timers.tick(3600000);
    set(good, broken);
    await load();
    assert.deepEqual(asked, ['github'], 'An hour later GitHub goes first again');

    store.takeDetour(true);
    set(good, broken);
    await load();
    await load();
    assert.deepEqual(asked, ['live', 'github', 'github'], 'The site does not answer: straight back to GitHub');

    // A slow network: GitHub answers a little later than the site is asked
    let late;
    set(() => new Promise(resolve => { late = () => resolve(good()); }), never);
    const slow = load();
    await settle();
    mock.timers.tick(3000);
    await settle();
    late();
    await slow;
    set(good, broken);
    await load();
    assert.deepEqual(asked, ['github'], 'The first good answer wins, nothing is remembered');

    // Both answers come at the same moment, GitHub is a step ahead
    const held = [], hold = () => new Promise(resolve => { held.push(() => resolve(good())); });
    set(hold, hold);
    const tie = load();
    await settle();
    mock.timers.tick(3000);
    await settle();
    for (const answer of held) answer();
    await tie;
    await settle();
    set(good, broken);
    await load();
    assert.deepEqual(asked, ['github'], 'The answer that came second changes nothing');

    set(broken, broken, good);
    await load();
    assert.deepEqual(asked, ['github', 'live', 'data'], 'The files of the last deploy are old and come last');
    set(broken, broken);
    await assert.rejects(store.load('orderbook.json'), /Unable to load/);
  } finally {
    mock.timers.reset();
    globalThis.fetch = realFetch;
    store.takeDetour(false);
  }

  // Vercel gives a file of the deploy before it looks at the rewrites. data/ is in every deploy, live/ must never be
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.ok(config.rewrites.some(rule => rule.source === '/live/:file*'));
  assert.equal(existsSync(new URL('../public/live', import.meta.url)), false);
  // Only pictures stay in the browser for a week: old and new code must not mix after a deploy. And only those that exist:
  // Vercel sends the same header with a 404, so the picture of a new item would be missing for a week after it was added
  const [icons, tab, ...others] = config.headers.map(rule => rule.source);
  assert.deepEqual([tab, others], ['/favicon.webp', []]);
  const names = /^\/assets\/\(([\w|]+)\)\.webp$/.exec(icons)[1].split('|');
  assert.ok(names.length > 20);
  for (const name of names) assert.ok(existsSync(new URL(`../public/assets/${name}.webp`, import.meta.url)), name);
}
// Signals: the cell of a table, words, navigation and what came of one
{
  const { changeText, countedOf, dealOf, extremesOf, momentsOf, nowText, outcomeOf, periodFor, readPref, signalAt, signalCell, signalCounter, stepSignal,
    tradeOf, zonesOf } = await import('../public/js/utils/signals.js');
  const T = 1_790_000_000, h = n => T + n * 3600, now = h(100);
  const live = (patch = {}) => ({ side: 1, level: 1, best: 2, started: now - 2400, lit: now, ended: null, ...patch });
  const plain = html => html.replace(/<[^>]*>/g, '').trim();
  assert.equal(plain(signalCell(live(), now)), '↑ 40m');
  assert.equal(plain(signalCell(live({ side: -1, level: 2, started: now }), now)), '↓↓ new', 'Not a strange 0m');
  assert.equal(plain(signalCell(live({ started: now - 600 }), now)), '↑ 10m');
  assert.equal(plain(signalCell(live({ level: 0, lit: now - 3600 }), now)), '↑↑ quiet 1h', 'A quiet signal keeps its best strength');
  assert.equal(plain(signalCell(live({ level: 0, lit: now - 3600 }), now, true)), '↑↑ quiet', 'A narrow table has no place for the age');
  assert.match(signalCell(live({ level: 0, lit: now - 3600 }), now), /class="signal-cell pale"/);
  assert.deepEqual([{ side: 0, level: 0 }, null].map(s => plain(signalCell(s, now))), ['–', '—'], 'No signal is not the same as no data');

  assert.equal(nowText(live(), now), 'Up · on for 40m');
  assert.equal(nowText(live({ side: -1, level: 2, started: now }), now), 'Strong down · new');
  assert.equal(nowText(live({ level: 0, lit: now - 5400 }), now), 'Quiet for 1h. Too late to buy now, hold if you did');
  assert.equal(nowText(live({ side: -1, level: 0, lit: now - 9 * 3600 }), now), 'Quiet for 9h. Too late to sell now, wait if you did');
  assert.equal(nowText({ side: 0, level: 0, ended: [-1, 2, now - 7200] }, now), 'No signal. The last one, ↓↓, closed 2h ago');
  assert.equal(nowText({ side: 0, level: 0 }, now), 'No signal');
  assert.match(nowText(null, now), /next update/);

  // A turn closes one signal and begins the next at the same moment
  const list = [{ start: h(1), end: h(4) }, { start: h(4), end: h(9) }, { start: h(20), end: null }];
  assert.deepEqual([h(0), h(1), h(4), h(9), h(10), h(50)].map(at => list.indexOf(signalAt(list, at))), [-1, 0, 1, 1, -1, 2]);
  assert.equal(stepSignal(list, h(12), -1), list[1], 'Between two signals both neighbours are found');
  assert.equal(stepSignal(list, h(12), 1), list[2]);
  assert.equal(stepSignal(list, h(20), 1), null);
  assert.equal(stepSignal(list, Infinity, -1), list[2]);
  assert.equal(signalCounter(list, { start: h(4) }), 'Signal 2 / 3');
  assert.deepEqual([signalCounter(list, null), signalCounter(list.slice(0, 1), null), signalCounter([], null)], ['3 signals', '1 signal', 'No signals']);
  assert.equal(signalCounter(list.slice(1), list[0]), '2 signals', 'The chosen one is outside of the range');
  assert.deepEqual(zonesOf([0, 600, 1200, 1800, 9000], [1, 1, 0, 2, 1]), [[0, 1200, 1], [1800, 2400, 2], [9000, 9600, 1]], 'A level holds until the next sample');

  const end = h(1000);
  assert.equal(periodFor(end - 23.5 * 3600, end, '24h'), '3d', 'An hour of room at the left edge');
  assert.equal(periodFor(end - 22 * 3600, end, '24h'), '24h');
  assert.equal(periodFor(end - 22 * 3600, end, '30d'), '30d', 'A period that fits is kept');
  assert.equal(periodFor(end - 900 * 3600, end, '7d'), 'all');
  const rules = { period: ['7d', ['24h', '7d']], side: ['up', ['up', 'down']] };
  assert.deepEqual(readPref({ signals: { period: '24h', side: 'x', horizon: '6h' } }, 'signals', rules), { period: '24h', side: 'up' });
  assert.deepEqual(readPref({ signals: 5 }, 'signals', rules), { period: '7d', side: 'up' });
  assert.deepEqual(readPref(undefined, 'signals', rules), { period: '7d', side: 'up' });

  // Moves are counted with the arrow, a player reads them as the change of the price
  const past = (patch = {}) => ({ start: h(1), lit: h(5), end: h(8), side: -1, level: 2, best: 2, result: 'with', moved: h(3.5), high: 2.4, high_at: h(6), low: -0.31, last: 1.1, trip: -0.2, runs: [0, 1], ...patch });
  assert.deepEqual(outcomeOf(past()), ['Went with the arrow after 2h 30m', 'text-buy']);
  assert.deepEqual(outcomeOf(past({ result: 'against', side: 1, last: -0.8 })), ['Went against the arrow after 2h 30m', 'text-sell']);
  assert.match(outcomeOf(past({ moved: h(9), last: 0 }))[0], /after 8h, when it was already closed$/);
  assert.doesNotMatch(outcomeOf(past({ moved: h(9), end: null }))[0], /closed/);
  // The line on the chart shows where the price came to, so a green sentence must not argue with a red line
  const later = patch => outcomeOf(past(patch))[0].replace(/^Went (with|against) the arrow after 2h 30m,? ?/, '');
  assert.deepEqual([later({ last: 0.04 }), later({ last: -0.4 }), later({ last: 0.06 })], ['but was back by the close', 'but was back by the close', '']);
  assert.equal(later({ last: -0.6 }), 'but ended against it');
  assert.equal(later({ result: 'against', last: 0.6 }), 'but ended with it');
  assert.equal(later({ result: 'against', last: 0.1, end: null }), 'but is back now');
  assert.equal(later({ last: -0.6, end: null }), 'but is now against it');
  assert.deepEqual([later({ last: null }), later({ result: 'against', last: -0.6 }), later({ end: null })], ['', '', '']);
  const calm = { result: 'still', moved: null, high: 0.3, low: -0.1 }, partly = 'Bid and Ask did not both move by 0.5% and hold it in 12 hours';
  assert.equal(outcomeOf(past(calm))[0], 'The price did not move by 0.5% in 12 hours');
  assert.match(outcomeOf(past({ ...calm, result: 'open' }))[0], /^No move by 0\.5% yet/);
  // Only Bid or only Ask moved: the next sentence shows 0.5% or more, so this one must not deny it
  assert.deepEqual([{ high: 0.5 }, { low: -0.7 }].map(patch => outcomeOf(past({ ...calm, ...patch }))[0]), [partly, partly]);
  assert.match(outcomeOf(past({ ...calm, result: 'open', high: 0.9 }))[0], /^Bid and Ask have not both moved by 0\.5% and held it yet/);
  assert.match(outcomeOf(past({ ...calm, high: 1.1, high_at: h(14) }))[0], /^The price did not move/, 'It moved later than 12 hours');
  assert.match(outcomeOf(past({ ...calm, high: null, low: null }))[0], /^The price did not move/);
  assert.match(outcomeOf(past({ result: 'lost', moved: null }))[0], /gap/);
  assert.equal(outcomeOf(past({ result: 'later' }))[0], 'Signal details unavailable', 'A word that this page does not know');

  // Oil fell from 0.1825 to 0.1820 while the price at the start was 0.1815
  const times = [0, 600, 1200, 1800, 2400], mids = [0.1815, 0.1825, 0.183, 0.182, 0.182], oil = { start: 0, end: 1800, side: -1, last: 0.27 };
  const line = [[600, 0.1825], [2400, 0.182]];
  assert.deepEqual(countedOf(oil, times, mids), line);
  assert.deepEqual(countedOf({ ...oil, end: null }, times, mids), line, 'Not closed: until now');
  assert.deepEqual(countedOf({ ...oil, end: 2400 }, times, mids), line, 'Closed by the newest update');
  assert.deepEqual(countedOf({ ...oil, end: null }, [...times, 3000], [...mids, null]), line, 'The newest price is lost');
  assert.deepEqual(countedOf({ ...oil, last: 0.16 }, times, [0.1815, 0.1825, 0.183, 0.1822, 0.182]), [[600, 0.1825], [2400, 0.1822]], 'A price of one update is not counted yet, the line ends on the one that was held');
  assert.deepEqual(countedOf({ ...oil, last: 0 }, times, [0.1815, 0.1825, null, 0.183, 0.07]), [[600, 0.1825], [2400, 0.1825]], 'A lost price is not a zero');
  assert.deepEqual(countedOf({ ...oil, side: 1, last: 0.55 }, times, [0.18, 0.1825, 0.183, 0.1835, 0.19]), [[600, 0.1825], [2400, 0.1835]]);
  assert.deepEqual(countedOf({ start: 0, end: 1800, side: 1, last: 0.29 }, times, [28, 28.031, 28.07, 28.1135, 29]), [[600, 28.031], [2400, 28.1135]], 'A price that was there: 0.29% of 28 is not exact');
  assert.deepEqual(countedOf({ start: 0, end: null, side: -1, last: 0.12 }, times, [8.2, 8.1455, 8.14, 8.136, 8.135]), [[600, 8.1455], [2400, 8.136]], 'So close that the percent is almost the same');
  assert.equal(countedOf({ ...oil, last: 1.4 }, times, mids), null, 'The prices of the result are not in the file');
  assert.equal(countedOf({ ...oil, start: 2400, end: null, last: null }, times, mids), null);
  assert.equal(countedOf({ ...oil, start: 1800, end: null, last: 0 }, times, mids), null, 'One update is a point, not a line');
  assert.equal(countedOf(oil, [0, 7200, 9000], [1, 2, 3]), null, 'Old samples are thinned');
  assert.equal(countedOf({ ...oil, last: null }, times, [1, 1, 1, 1, 1]), null, 'A gap in the data, nothing was counted');

  // Sold at Bid of the update after the start, bought back at Ask of the update after the close
  const ticks = [1, 1, 2, 2, 2];
  assert.deepEqual(dealOf({ ...oil, trip: -0.55 }, times, mids, ticks), [0.182, 0.183]);
  assert.deepEqual(dealOf({ ...oil, side: 1, trip: -1.09 }, times, mids, ticks), [0.183, 0.181]);
  assert.equal(dealOf({ ...oil, side: 1, trip: 0.3 }, times, mids, ticks), null, 'Prices that do not give this percent are not shown');
  for (const [patch, spread] of [[{ end: null }, ticks], [{ end: 2400 }, ticks], [{ trip: null }, ticks], [{}, null]]) {
    assert.equal(dealOf({ ...oil, trip: -0.55, ...patch }, times, mids, spread), null, JSON.stringify(patch));
  }
  assert.deepEqual(tradeOf(past(), [0.83, 0.824]), ['Sold at Bid <b class="sig-price">0.830</b>, bought back at Ask <b class="sig-price">0.824</b>', '−0.2%', 'text-sell']);
  assert.equal(plain(tradeOf(past({ side: 1 }), [26.996, 26.93])[0]), 'Bought at Ask 26.996, sold at Bid 26.930');
  assert.deepEqual(tradeOf(past()), ['Sold at the start, bought back at the close, after the spread', '−0.2%', 'text-sell']);
  assert.deepEqual(tradeOf(past({ side: 1, trip: 0.03 })), ['Bought at the start, sold at the close, after the spread', '+0.03%', 'text-buy']);
  assert.deepEqual(tradeOf(past({ trip: 0 })).slice(1), ['0.0%', 'text-muted']);
  assert.equal(tradeOf(past({ trip: null }), [1, 2]), null, 'Not closed yet');

  // The price in words: a minus after a down arrow would read as a loss
  assert.deepEqual([changeText(-1.02, -1), changeText(0.4, -1), changeText(0.12, 1), changeText(-0.6, 1), changeText(0.04, 1)],
    [['down 1.0%', 'text-buy'], ['up 0.4%', 'text-sell'], ['up 0.1%', 'text-buy'], ['down 0.6%', 'text-sell'], ['the same', '']]);
  assert.equal(changeText(0.499, 1)[0], 'up 0.49%', 'It must not look like 0.5%, the level that decides the result');
  assert.deepEqual(extremesOf(past()), [['Best on the way', 'down 2.4% after 5h'], ['Worst on the way', 'up 0.3%']]);
  assert.deepEqual(extremesOf(past({ side: 1, high: 0, high_at: null, low: -0.47 })), [['Best on the way', 'never above the start'], ['Worst on the way', 'down 0.47%']]);
  assert.deepEqual(extremesOf(past({ low: 0 }))[1], ['Worst on the way', 'never above the start']);
  assert.deepEqual(extremesOf(past({ high: null })), []);

  // The same question at every moment while the arrow was on
  let bar = momentsOf(past({ lit: h(2.5), runs: [0, 0, 20, 1, 80, 3, 90, 2] }), h(4));
  assert.deepEqual(bar.parts, [{ state: 0, left: 0, width: 20 }, { state: 1, left: 20, width: 60 }, { state: 3, left: 80, width: 10 }, { state: 2, left: 90, width: 10 }]);
  assert.deepEqual([bar.share, bar.open], [0.75, true], 'Pauses and moments that are too fresh do not count');
  bar = momentsOf(past({ lit: h(1), runs: [0, 1] }), h(90));
  assert.deepEqual([bar.share, bar.open, bar.parts], [1, false, [{ state: 1, left: 0, width: 100 }]], 'One reading holds until the next one');
  assert.equal(momentsOf(past({ runs: [0, 2] }), h(3)), null, 'Nothing is known yet');
  for (const runs of [undefined, null, [1, 1], [0], [0, 4], [0, 1, 5, 0, 3, 1], [0, 1, 2.5, 0]]) assert.equal(momentsOf(past({ runs }), h(9)), null);
}

// Results of a selection, important events, the dot on the star
{
  const { choose, closeOf, important, tidyEvents, totals } = await import('../public/js/utils/insights.js');
  const DAY = 86400, now = 100 * DAY;
  const names = ['start', 'side', 'level', 'result', 'trip', 'room'];
  const line = (days, patch = {}) => { const s = { start: now - days * DAY, side: 1, level: 2, result: 'with', trip: 0.5, room: 2, ...patch }; return names.map(name => s[name]); };
  const data = items => ({ snapshot_ts: now, live_from: now - 2 * DAY, signal_fields: names, groups: { raw: ['a'], craft: ['b'] }, items });
  const state = { item: 'all_items', period: 'all' };
  const file = data({
    a: [line(40), line(20, { result: 'against', trip: -2, room: 0, level: 1 }), line(1, { side: -1, level: 1, result: 'still', trip: 0, room: 1 })],
    b: [line(6, { result: 'lost' }), line(1, { result: 'open', trip: null }), line(1, { trip: null })],
  });
  const count = patch => choose(file, { ...state, ...patch }).length;
  assert.deepEqual([count({}), count({ item: 'raw' }), count({ item: 'b' }), count({ item: 'gone' })], [6, 3, 3, 0]);
  assert.deepEqual([count({ period: '30d' }), count({ period: '7d' }), count({ period: 'new' })], [5, 4, 3], 'New: what the site has shown itself');
  const all = totals(choose(file, state)), row = x => [x.value, x.n, x.share];
  assert.equal(all.n, 4, 'Signals without an answer do not count');
  assert.equal(all.from, now - 40 * DAY);
  assert.equal(totals(choose(data({ a: [line(9, { result: 'lost' }), line(3)] }), state)).from, now - 3 * DAY, '... and out of the dates');
  assert.deepEqual(all.ways, [{ key: 'with', share: 50 }, { key: 'still', share: 25 }, { key: 'against', share: 25 }]);
  assert.deepEqual(all.levels.map(row), [[2, 2, 100], [1, 2, 0]], 'With the arrow');
  assert.deepEqual(all.rooms.map(row), [[2, 1, 100], [1, 1, 0], [0, 1, 0]], 'Only closed signals, the same money is not a profit');
  assert.deepEqual(totals(choose(data({ a: [line(3, { room: null }), line(2, { room: 0 })] }), state)).rooms.map(row), [[0, 1, 100]], 'An item without a history has no room');
  assert.deepEqual([totals([]), totals(choose(data({ a: [line(1, { result: 'open' })] }), state))], [{ n: 0 }, { n: 0 }]);

  const ev = (kind, side, from, level, more = {}) => ({ item: 'x', ts: 9000, start: 100, kind, side, from, level, ...more });
  assert.deepEqual(tidyEvents([ev('new', -1, 0, 2)]).map(e => [e.kind, e.from, e.to]), [['new', 0, -2]]);
  assert.deepEqual(tidyEvents([ev('closed', 1, 2, 0, { turned: true, move: -1.2 }), ev('new', -1, 0, 1, { start: 9000 }), ev('new', -1, 0, 1, { item: 'y', start: 9000 })])
    .map(e => [e.item, e.kind, e.from, e.to, e.start]), [['x', 'turned', 2, -1, 9000], ['y', 'new', 0, -1, 9000]], 'A turn of one item does not take the signal of another');
  assert.deepEqual(tidyEvents([ev('new', -1, 0, 1, { start: 9000 }), ev('closed', 1, 2, 0, { turned: true })]).map(e => e.kind), ['turned'], 'Whatever comes first in the file');
  assert.deepEqual(tidyEvents([ev('closed', 1, 2, 0, { turned: true })]).map(e => [e.kind, e.to]), [['closed', 0]], 'The new signal is not in the file');
  const volume = { item: 'x', ts: 5, kind: 'volume', times: 3.4 };
  assert.deepEqual(tidyEvents([volume]), [volume]);
  assert.deepEqual([closeOf({ move: -1.02, from: -2 }), closeOf({ move: null, from: 1 })], [['down 1.0%', 'text-buy'], null]);
  // An arrow that comes back after three hours is news again, a flicker is not
  const H = 3600, returned = (pause, before = []) => tidyEvents([ev('back', 1, 0, 2, { ts: 90000 }), ...before, ...(pause ? [ev('quiet', 1, 2, 0, { ts: 90000 - pause })] : [])])[0];
  assert.deepEqual([3 * H, 3 * H - 1].map(pause => [returned(pause).pause, important(returned(pause))]), [[3 * H, true], [3 * H - 1, false]]);
  assert.equal(returned(9 * H, [ev('quiet', 1, 2, 0, { ts: 90000 - H })]).pause, H, 'The last pause counts, not the first one');
  assert.equal(returned(9 * H, [ev('quiet', 1, 2, 0, { ts: 89000, item: 'y' }), ev('quiet', 1, 2, 0, { ts: 89000, start: 700 }), ev('quiet', 1, 2, 0, { ts: 91000 })]).pause, 9 * H,
    'Of the same signal and before it came back');
  assert.deepEqual([returned(0), returned(0, [ev('quiet', 1, 2, 0, { ts: 91000 })])].map(e => [e.pause, important(e)]), [[Infinity, true], [Infinity, true]],
    'It went out before the list begins, so nobody knows the pause: a line too many is better than a lost one');
  assert.deepEqual(tidyEvents([ev('closed', 1, 2, 0, { turned: false }), ev('new', 1, 0, 1, { start: 9000 })]).map(e => e.kind), ['closed', 'new'], 'It came back after a whole day');
  const kept = (...args) => important(tidyEvents([ev(...args)])[0]);
  assert.deepEqual([kept('new', 1, 0, 1), kept('new', -1, 0, 2), kept('stronger', -1, 1, 2), kept('closed', 1, 1, 0), kept('level', 1, 2, 1), kept('quiet', 1, 2, 0)],
    [true, true, true, true, false, false], 'When a signal begins, first becomes strong or ends');
  assert.ok(important(volume) && important({ kind: 'turned', from: 1, to: -1 }));

  const { store } = await import('../public/js/store.js');
  let saves = 0;
  const save = store.save;
  store.save = patch => { saves++; Object.assign(store.prefs, patch); };
  store.prefs.last_seen_events_ts = null;
  store.markRead({});
  assert.deepEqual([saves, store.prefs.last_seen_events_ts], [1, 0], 'A first visit without events is remembered');
  store.markRead({ last_signal_ts_by_item: { a: 40, b: 60 }, last_event_ts_by_item: { a: 90 } });
  assert.deepEqual([saves, store.prefs.last_seen_events_ts], [2, 60]);
  store.markRead({ last_signal_ts_by_item: { a: 60 } });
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
  Object.assign(view, { render() {}, seen() {}, root: { contains: () => false, querySelector: () => null } });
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
    data: { items: { iron: {} } }, chartState: { item: 'wood', period: '7d' }, showSelected() {}, updateHistory() {}, historyChart: chart, historyData: {},
  });
  const link = { item: 'iron', ts: 123, period: '7d' }, params = new URLSearchParams('item=iron&horizon=6h&ts=123'); // An old link had a model
  signals.focusItem('iron', params);
  assert.deepEqual(jumps, [link]);
  signals.historyData = null;
  signals.focusItem('iron', params);
  assert.equal(jumps.length, 1, 'Waits for the history');
  signals.historyData = {};
  signals.jump();
  assert.deepEqual(jumps, [link, link]);
}

// The chart of signals follows the newest moment the site knows about: from the table, from Events or from a link
{
  const { AnalyticsView } = await import('../public/js/views/analyticsView.js');
  const { replaceSlice, fetchSlice, state } = store, name = 'signals_history.json', events = 'signal_events.json', tick = () => new Promise(resolve => setTimeout(resolve));
  const mount = { isConnected: true, near: true, getClientRects: () => [1], getBoundingClientRect: () => ({ top: mount.near ? 0 : 5000, bottom: mount.near ? 100 : 5100 }) };
  const seen = [], file = time => ({ snapshot_ts: time, labels: [time] }), asked = [];
  let scroll = null;
  globalThis.innerHeight = 800;
  globalThis.IntersectionObserver = class { constructor(found) { this.found = found; } observe() { scroll = () => this.found([{ isIntersecting: true }]); } disconnect() { scroll = null; } };
  globalThis.document.querySelector = () => null;
  store.replaceSlice = async (which, minTs) => { asked.push(minTs); store.cache.set(which, file(minTs)); return store.cache.get(which); };
  const screen = (table, shown) => {
    store.clearCache();
    asked.length = seen.length = 0;
    scroll = null;
    const view = Object.assign(Object.create(AnalyticsView.prototype), {
      data: { timestamp: table, items: { iron: {} } }, chartState: { period: '7d' }, showSelected() {}, refreshTable() {}, mountEl: { contains: () => false, querySelector: q => q[0] === '#' ? mount : null },
      historyChart: { linked: null, jump({ ts }) { this.linked = ts; } }, historyData: shown && file(shown), mountHistoryChart() { seen.push(this.historyData.snapshot_ts); },
    });
    if (shown) store.cache.set(name, view.historyData);
    return view;
  };
  const jumpTo = async (view, ts) => { view.focusItem('iron', new URLSearchParams(`item=iron&ts=${ts}`)); await tick(); return [asked.join(), seen.join()]; };
  assert.deepEqual(await jumpTo(screen(1000, 1000), 50), ['', ''], 'Nothing is newer, the chart is not drawn twice');
  assert.deepEqual(await jumpTo(screen(1600, 1000), 50), ['1600', '1600'], 'The table is newer');
  assert.deepEqual(await jumpTo(screen(1000, 1000), 1600), ['1600', '1600'], 'The link is newer');
  const ahead = screen(1000, 1000);
  store.cache.set(events, { snapshot_ts: 1600 });
  assert.deepEqual(await jumpTo(ahead, 50), ['1600', '1600'], 'Events is newer');
  // New data come again and again while the chart is far below, then a link opens it, or the player scrolls to it
  for (const [link, times] of [[true, 1], [true, 2], [false, 1], [false, 3]]) {
    const view = screen(1000, 1000);
    mount.near = false;
    for (let i = 1; i <= times; i++) view.refresh({ timestamp: 1000 + 600 * i, items: { iron: {} } });
    await tick();
    assert.deepEqual([asked.length, seen.length], [0, 0], 'A chart nobody looks at does not load anything');
    mount.near = true;
    if (link) await jumpTo(view, 50); else { scroll(); await tick(); }
    assert.deepEqual([asked.join(), seen.join()], [`${1000 + 600 * times}`, `${1000 + 600 * times}`], `${link ? 'A link' : 'A scroll'} after ${times}`);
  }
  // The history is still on its way when the table gets newer
  for (const link of [false, true]) {
    const view = screen(1000, null);
    let come;
    store.state = { ...state, section: 'analytics', analyticsSubtab: 'signals' };
    store.fetchSlice = async which => { await new Promise(resolve => { come = resolve; }); store.cache.set(which, file(1000)); return store.cache.get(which); };
    const loaded = view.loadHistory();
    view.refresh({ timestamp: 1600, items: { iron: {} } });
    if (link) view.focusItem('iron', new URLSearchParams('item=iron&ts=50'));
    come();
    await loaded;
    await tick();
    assert.deepEqual([seen, asked, view.historyChart.linked], [[1000, 1600], [1600], link ? 50 : null], 'The old one first, the new one right after it');
  }
  Object.assign(store, { replaceSlice, fetchSlice, state });
  delete globalThis.IntersectionObserver;
  store.clearCache();
}

// Signals: a filter stays while it shows the item of a link, and when the item is on the right already
{
  const { WealthrateApp } = await import('../public/js/app.js');
  const { AnalyticsView } = await import('../public/js/views/analyticsView.js');
  const { keepPlace } = await import('../public/js/utils/dom.js');
  const keepHistory = globalThis.history, chosen = store.state.item;
  globalThis.history = { replaceState: (a, b, hash) => { location.hash = hash; } };
  const on = { side: 1, level: 1, best: 1, started: 1, lit: 1 };
  const screen = (wide, more) => Object.assign(Object.create(AnalyticsView.prototype), {
    data: { items: { iron: { code: 'iron', signal: on }, wood: { code: 'wood', signal: null } } }, filter: 'on', wide: { matches: wide }, sortField: 'signal', sortDesc: true,
    chartState: { item: null, period: '3d' }, expandedItems: new Set(), showSelected() {}, refreshTable() {}, row: () => null, ...more,
  });
  const after = (wide, code, item = null) => { const view = screen(wide, { chartState: { item, period: '3d' } }); view.focusItem(code); return view.filter; };
  assert.deepEqual([after(false, 'iron'), after(false, 'wood'), after(false, 'wood', 'wood')], ['on', 'all', 'all'], 'A narrow screen shows the item in the list');
  assert.deepEqual([after(true, 'iron'), after(true, 'wood'), after(true, 'wood', 'wood')], ['on', 'all', 'on'], 'A wide screen has it on the right');

  // The menu of the chart is a choice, the item that the chart opens by itself is not
  const column = { dataset: {} }, mount = { contains: () => false, querySelector: () => null, set innerHTML(html) { column.scrollTop = globalThis.scrollY = 0; } };
  const root = { contains: () => false, querySelector: q => q[0] === '#' ? mount : root.column, column };
  const phone = () => { const view = screen(false, { filter: 'all', mountEl: root, historyData: { items: {}, labels: [] } }); store.state.item = null; location.hash = '#analytics/signals'; view.mountHistoryChart(); return view; };
  let view1 = phone();
  view1.historyChart.onStateChange({ item: 'iron', period: '7d' });
  assert.deepEqual([location.hash, store.state.item], ['#analytics/signals', null], 'Only the period was changed');
  view1 = phone();
  view1.historyChart.onStateChange({ item: 'wood', period: '3d' });
  assert.deepEqual([location.hash, store.state.item], ['#analytics/signals?item=wood', 'wood'], 'The first choice gets into the address');
  // Another screen and back: the address without an item gets it again
  location.hash = '#analytics/signals';
  view1.syncUrl();
  assert.equal(location.hash, '#analytics/signals?item=wood');
  store.state.item = null; // Closed
  view1.syncUrl();
  assert.equal(location.hash, '#analytics/signals');
  location.hash = '#analytics/signals?item=wood&ts=5';
  view1.syncUrl();
  assert.equal(location.hash, '#analytics/signals?item=wood&ts=5', 'A link to one signal stays whole');
  store.state.item = chosen;
  // A newer history builds the chart again, the page and the column stay where they were
  const { scrollTo: scroll } = globalThis;
  globalThis.scrollTo = ({ top }) => { globalThis.scrollY = top; };
  column.scrollTop = 300;
  globalThis.scrollY = 700;
  view1.mountHistoryChart();
  assert.deepEqual([globalThis.scrollY, column.scrollTop], [700, 300]);
  // The other tables build the column itself again. With another item it starts from the top
  const side = (code, scrollTop) => ({ dataset: { code }, scrollTop }), rebuilt = code => { root.column = side('iron', 300); keepPlace(root, () => { root.column = side(code, 0); }); return root.column.scrollTop; };
  assert.deepEqual([rebuilt('iron'), rebuilt('wood')], [300, 0]);
  Object.assign(globalThis, { scrollTo: scroll, scrollY: 0 });

  // The refresh button brings data and does not follow the address again. A link that did not load is followed by Retry
  const el = () => ({ classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, removeAttribute() {}, querySelector: () => button }), button = {};
  const { getElementById, querySelector, querySelectorAll } = document, { ensureMeta, fetchSlice, meta } = store, { scrollTo } = globalThis;
  Object.assign(document, { getElementById: el, querySelector: s => s === '.terminal-footer' ? el() : null, querySelectorAll: () => [] });
  const calls = [], file = { broken: false };
  Object.assign(store, { ensureMeta: async () => {}, fetchSlice: async () => { if (file.broken) throw new Error('offline'); }, meta: { items: { iron: {} } } });
  globalThis.scrollTo = () => {};
  const router = Object.assign(Object.create(WealthrateApp.prototype), {
    views: { signals: { init: async (force, subtab, kept) => { calls.push(kept ? 'data' : 'open'); }, focusItem: code => { calls.push(code); }, resume() {} } },
    loadedViews: new Set(), _followed: false, _routeSeq: 0, updateTimestampDisplay() {}, updateTitle() {}, watchFreshness() {},
  });
  const step = async force => { calls.length = 0; await router.handleRouteChange(force); return calls.join(); };
  location.hash = '#analytics/signals?item=iron';
  file.broken = true;
  assert.equal(await step(), '');
  file.broken = false;
  assert.equal(await step(true), 'open,iron', 'Retry follows the link');
  assert.equal(await step(true), 'data', 'The button keeps the screen');
  file.broken = true;
  assert.equal(await step(true), '');
  file.broken = false;
  assert.equal(await step(true), 'data', 'Retry after the button keeps it too');
  assert.equal(await step(), 'iron', 'The same link again');
  Object.assign(document, { getElementById, querySelector, querySelectorAll });
  Object.assign(store, { ensureMeta, fetchSlice, meta });
  Object.assign(globalThis, { history: keepHistory, scrollTo });
}

// Events: Mine, All items and one chosen item replace each other
{
  const { InsightsView } = await import('../public/js/views/insightsView.js');
  const root = { addEventListener() {}, contains: () => false, querySelector: () => null }, favorites = store.prefs.favorites;
  globalThis.document.getElementById = () => root;
  store.prefs.favorites = ['steel'];
  const view = new InsightsView('events');
  Object.assign(view, {
    set(patch) { Object.assign(this.state, patch); },
    data: { events: ['iron', 'steel'].map(item => ({ item, ts: 1, start: 1, kind: 'new', side: 1, from: 0, level: 2 })) },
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
  // Important is about the kind of a change only, the same for every item
  view.state.kind = 'important';
  view.data.events.push({ ...view.data.events[0], ts: 0, kind: 'quiet', from: 2, level: 0 }, { item: 'iron', ts: 0, kind: 'volume', times: 4 });
  assert.equal(view.selection().map(e => `${e.item} ${e.kind}`).join(), 'iron new,steel new,iron volume');
  view.state.kind = 'every';
  assert.equal(shown(), 'iron,steel,iron,iron');
  const meta = store.meta, draw = () => {
    store.meta = { items: { iron: { name: 'Iron' }, steel: { name: 'Steel' } } };
    const html = view.events();
    store.meta = meta;
    return html;
  };
  const html = draw();
  assert.match(html, /href="#analytics\/signals\?item=iron&ts=1"/);
  assert.match(html, /<b>New <span class="text-buy">↑↑<\/span><\/b>/);
  // The list has 24 hours. Iron came back 5 hours after it went quiet, steel after 1 hour, and then once more 4 hours after the list begins
  const H = 3600, now = 100 * H, ev = (item, kind, hours, more) => ({ item, ts: now - hours * H, start: 1, kind, side: 1, from: 0, level: 2, ...more });
  view.data = { snapshot_ts: now, events: [ev('iron', 'back', 2), ev('steel', 'back', 3), ev('steel', 'quiet', 4, { from: 2, level: 0 }), ev('iron', 'quiet', 7, { from: 2, level: 0 }), ev('steel', 'back', 20, { start: 0 })] };
  view.state.kind = 'important';
  assert.equal(view.selection().map(e => `${e.item} ${(now - e.ts) / H}`).join(), 'iron 2,steel 20');
  view.state.kind = 'every';
  assert.deepEqual(draw().match(/<strong>\w+<\/strong><span>(<b>)?Back/g).map(row => /<b>/.test(row)), [true, false, true], 'Bold in Important, like the other lines there');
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
  const { hasParams, syncParams } = await import('../public/js/utils/dom.js');
  location.hash = '';
  syncParams({ item: null });
  assert.equal(location.hash, '');
  syncParams({ item: 'iron' });
  assert.equal(location.hash, '#profitability?item=iron');
  // Safari before 17 has no size of URLSearchParams, the item still gets into the address
  const size = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, 'size');
  delete URLSearchParams.prototype.size;
  syncParams({ item: 'steel' });
  assert.equal(location.hash, '#profitability?item=steel');
  assert.deepEqual([undefined, '', 'item=iron'].map(q => hasParams(q === undefined ? q : new URLSearchParams(q))), [false, false, true]);
  syncParams({ item: null });
  assert.equal(location.hash, '#profitability');
  Object.defineProperty(URLSearchParams.prototype, 'size', size);
  // Safari throws after 100 changes in 10 seconds
  const { replaceState } = history;
  history.replaceState = () => { throw new Error('SecurityError'); };
  assert.doesNotThrow(() => syncParams({ item: 'iron' }));
  const { WealthrateApp } = await import('../public/js/app.js'), { parseHash } = WealthrateApp.prototype;
  location.hash = '#nothing';
  assert.equal(parseHash().section, 'profitability');
  history.replaceState = replaceState;

  // An old or a mistyped address is replaced with the address of the screen that opens
  for (const [from, to, screen] of [
    ['', '', 'profitability'], ['#?item=iron', '#?item=iron', 'profitability'], ['#/', '#profitability', 'profitability'], ['#nothing?item=iron', '#profitability?item=iron', 'profitability'],
    ['#__proto__', '#profitability', 'profitability'], ['#profitability/x', '#profitability', 'profitability'], ['#market', '#market', 'orderbook'], ['#market/x?item=iron', '#market/orderbook?item=iron', 'orderbook'],
    ['#market/trades?window=7d', '#market/trades?window=7d', 'trades'], ['#market/analytics?item=iron', '#analytics/signals?item=iron', 'signals'], ['#market/analytics', '#analytics/signals', 'signals'],
    ['#analytics/x', '#analytics/signals', 'signals'], ['#analytics/results/x', '#analytics/results', 'results'], ['#companies/countries', '#companies/countries', 'countries'],
  ]) {
    location.hash = from;
    const { section, subtab } = parseHash();
    assert.deepEqual([location.hash, subtab || section], [to, screen], from);
  }

  const sell = (total_pp, total_units) => ({ sell: { total_pp, total_units } });
  const book = Object.assign(Object.create(OrderBookView.prototype),
    { data: { items: { case: sell(0, 9), iron: sell(5, 5), steel: sell(20, 2) } }, sortField: 'sell_pp' });
  for (const [sortDesc, codes] of [[true, 'steel,iron,case'], [false, 'iron,steel,case']]) {
    assert.equal(Object.assign(book, { sortDesc }).getSortedCodes().join(), codes, 'Items without PP stay last');
  }
  store.meta = meta;
  globalThis.history = keepHistory;
}

// Shares of a participant are of the total in the row, archived items have a line of their own
{
  const { LeaderboardsView } = await import('../public/js/views/leaderboardsView.js');
  const { meta } = store;
  store.meta = { items: { grain: { name: 'Grain', pp: 1 }, livestock: { name: 'Livestock', pp: 20 }, case: { name: 'Case', pp: 0 } } };
  const board = metric => Object.assign(Object.create(LeaderboardsView.prototype), { metric, window: 'all' });
  const shares = (metric, entry) => board(metric).breakdown(entry).map(x => `${x.code} ${x.share}`).join();
  const bought = { value: 1000, by_item: [{ item: 'grain', units: 100, money: 290 }, { item: 'case', units: 10, money: 610 }] };
  assert.equal(shares('trade_buyers', bought), 'case 61%,grain 29%');
  assert.equal(board('trade_buyers').archivedMoney(bought), 100);
  assert.equal(board('trade_buyers').archivedMoney({ ...bought, value: 900.4 }), 0, 'Rounding is not an archived item');
  const selling = { value: 262359, by_item: [{ item: 'grain', units: 262339, pp: 262339, money: 19151 }, { item: 'livestock', units: 1, pp: 20, money: 999999 }] };
  assert.equal(shares('live_sell', selling), 'grain 100%,livestock &lt;1%', 'Sellers now are ranked by PP');
  assert.match(board('live_sell').renderTopItemsPreview(selling), /Grain: 100%/);
  assert.equal(board('live_sell').archivedMoney(selling), 0);
  const cases = { value: 0, by_item: [{ item: 'case', units: 9, pp: 0, money: 500 }] };
  assert.equal(shares('live_sell', cases), 'case 100%', 'A case has no PP, its share is of the money');
  assert.equal(shares('live_sell', { value: 20, by_item: [...cases.by_item, { item: 'grain', units: 20, pp: 20, money: 1 }] }), 'case 0%,grain 100%', 'With PP beside it stays a share of PP');
  store.meta = meta;
}

// Nothing from another site holds the page, and the chart library is the site's own
{
  const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const outside = page.match(/<(?:script|link)\b[^>]*(?:src="https:|href="https:[^"]*"[^>]*rel="stylesheet")[^>]*>/g);
  assert.equal(outside.length, 1);
  assert.match(outside[0], / media="print" onload="this\.media = 'all'"/);

  const { chartLibrary } = await import('../public/js/utils/dom.js');
  const { createElement, head } = document, asked = [];
  let answer = 'onerror';
  Object.assign(document, {
    createElement: () => ({ remove() {} }),
    head: { append(el) { asked.push(el.src); setImmediate(() => el[answer]()); } },
  });
  await chartLibrary();
  await chartLibrary();
  assert.equal(asked.length, 2, 'A library that did not come is asked for again');
  assert(existsSync(new URL('../public/' + asked[0], import.meta.url)));
  answer = 'onload';
  await Promise.all([chartLibrary(), chartLibrary()]);
  await chartLibrary();
  assert.equal(asked.length, 3, 'All charts share one');
  Object.assign(document, { createElement, head });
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
  // The star: the filter goes off with the last one, on a phone all rows come back at once and the next star does not take them away
  {
    const { save } = store, table = Object.assign(Object.create(TradesView.prototype), trades, { mountEl: { querySelector: () => null, querySelectorAll: () => [] }, drawn: null, row: () => null, syncUrl() {}, renderPills() { log.push('pills'); }, redraw() { log.push('rows ' + this.visibleCodes().length); this.drawnMine = this.mineOnly(); } });
    let log = [];
    store.save = patch => Object.assign(store.prefs, patch);
    const star = (...favorites) => { log = []; store.prefs.favorites = favorites; table.onPreferences('case'); return [...log, store.prefs.mineOnly]; };
    for (const matches of [false, true]) {
      table.wide = { matches };
      Object.assign(store.prefs, { mineOnly: true, detailsClosed: true });
      table.drawnMine = true;
      assert.deepEqual([star('steel'), star(), star('iron')], [[matches ? 'rows 1' : 'pills', true], ['rows 3', false], ['pills', false]], matches ? 'A wide screen' : 'A phone');
      // Mine is on, but nothing of My Market is on this screen, so it has all rows. A star here does not take them away
      store.prefs.mineOnly = true;
      table.drawnMine = false;
      assert.deepEqual(star('bread', 'iron'), ['rows 3', false]);
    }
    store.save = save;
    Object.assign(store.prefs, { favorites: ['bread'], mineOnly: true, detailsClosed: false });
  }
  assert.equal(profit.perDay(profit.data.items.steel, 'min'), '229');
  // A small sum is the same on both screens and not a zero
  const { FavoritesView } = await import('../public/js/views/favoritesView.js');
  Object.assign(store.prefs, { pp: 4 });
  const card = Object.assign(Object.create(FavoritesView.prototype), { profit: { steel: { min_net_profit: 0.955, max_net_profit: -0.01, pp: 10 } } });
  assert.equal(profit.perDay(profit.data.items.steel, 'min'), '0.4');
  assert.equal(card.perDay('steel').replace(/<.*?>/g, ''), 'Min 0.4 ₿ · Max 0.0 ₿');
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
  // Days of another snapshot are shown while they add up to the total of this one
  const shown = (total, days, now) => { Object.assign(board.days, { timestamp: days }); board.data.timestamp = now; return !/not available/.test(board.renderMore('0', { id: 'me' }, { ...item, units: total, meta: { name: 'Iron' } })); };
  assert.deepEqual([shown(20, 5, 5), shown(20, 4, 5), shown(20, 6, 5), shown(11, 6, 5)], [true, false, true, false], 'All time: today is not over');
  board.window = '7d';
  assert.deepEqual([shown(6, 5, 5), shown(6, 4, 5), shown(6, 6, 5), shown(7, 4, 5), shown(7, 6, 5)], [true, true, true, false, false], 'Whole days');
  board.window = 'all';
  delete board.days.timestamp;
  delete board.data.timestamp;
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
  const { exactText, formatBtcShort, formatCompact, formatVolume } = await import('../public/js/utils/format.js');
  assert.deepEqual([5_460_666, 427_000, 16_900, 120e6].map(v => formatVolume(v, true)), ['5.5M', '427K', '16.9K', '120M'], 'A phone does not turn 5.5M into 5M');
  assert.deepEqual([5_460_666, 427_000].map(v => formatVolume(v, false)), ['5.5M', '427.0K']);
  const axis = v => exactText(`${formatBtcShort(v)} ₿`, v);
  assert.deepEqual([1750000, 1500000, 1250000, 1000000, 750000, 112500, 2250, 0, -1250000].map(axis),
    ['1.75M ₿', '1.5M ₿', '1.25M ₿', '1.0M ₿', '750K ₿', '112.5K ₿', '2.25K ₿', '0 ₿', '-1.25M ₿']);
  assert.equal(exactText(formatCompact(1250), 1250), '1,250');
  assert.equal(exactText('103%', 102.5), '102.5%');
  assert.equal(exactText('0.103 ₿', 0.1025), '0.1025 ₿');
  assert.equal(exactText('2.000 ₿', 2), '2.000 ₿');
}

{
  // Hills: grey everywhere, brighter for a strong signal, and no hole between two levels
  const { signalHills, zonesOf } = await import('../public/js/utils/signals.js');
  const times = [0, 600, 1200, 1800, 2400, 3000], arrows = [0, 1, 2, 2, 0, -1];
  const draw = (scores, levels, line) => signalHills(times, scores, zonesOf(times, levels), { x: t => t / 10, middle: 10, half: 10, reach: 1800, line });
  const svg = draw([0.1, 0.8, 1.5, 3, 0.2, -1], arrows);
  const rects = [...svg.matchAll(/<rect x="([\d.]+)" width="([\d.]+)" .*?fill="(.*?)"/g)].map(m => [Number(m[1]), Number(m[2]), m[3]]);
  assert.deepEqual(rects, [[0, 300, '#64748b'], [60, 60, '#1f7f63'], [120, 120, '#34d399'], [300, 0.6, '#9b4152']]);
  assert.match(svg, /180\.0 0\.0/, 'The highest score reaches the top');
  assert.doesNotMatch(svg, /NaN|stroke-dasharray/);
  assert.match(draw([0, 1, 2, 1, 0, 0], arrows, true), /M0\.0 5\.0H300\.0M0\.0 15\.0H300\.0/, 'The line where an arrow lights up');
  assert.doesNotMatch(draw([null, 0.8, null, null, null, null], [null, 1, null, null, null, null]), /NaN/);
  const id = s => /clipPath id="(.*?)"/.exec(s)[1];
  assert.notEqual(id(svg), id(draw([1, 1, 1, 1, 1, 1], arrows)), 'Charts on one page must not share a clip');
}

{
  // What the score is made of
  const { signalWhy } = await import('../public/js/components/signalWhy.js');
  const html = signalWhy({ score: -1.2, stays: 0.75, why: { level: -0.4, own: 0.1, thin: -0.9, later: 1, race: null, people: 0.001 } });
  assert.match(html, /Score <b class="text-sell">−1\.20<\/b>[\s\S]*±1\.00[\s\S]*±0\.75/);
  assert.equal(html.match(/factor-bar-row/g).length, 4, 'A name that this page does not know is left out');
  assert.deepEqual([...html.matchAll(/factor-bar-fill (\w+)" style="width:([\d.]+)%/g)].map(m => [m[1], Number(m[2])]), [['neg', 40], ['pos', 10], ['neg', 50], ['pos', 0]], 'The bar never leaves its half');
  assert.equal(signalWhy(null) + signalWhy({ score: 1, why: {} }) + signalWhy({ score: null, why: { level: 1 } }), '');
  const rule = more => /<\/b>\. (.*?)<\/p>/.exec(signalWhy({ side: 0, level: 0, score: 1.3, stays: 0.75, chance: null, why: { level: 1 }, ...more }))[1];
  assert.equal(rule({ side: 1, score: 0.3 }), 'An arrow lights up again beyond ±1.00, at 0 the signal closes.', 'A quiet signal waits for one of the two');
  assert.equal(rule(), 'An arrow lights up beyond ±1.00 and stays on beyond ±0.75.');
  assert.match(rule({ chance: 14 }), /^Large enough for an arrow, but .* only 14%\. An arrow needs 20%\.$/, 'A large score without an arrow is explained');
  assert.match(rule({ side: 1, level: 1, chance: 14 }), /^An arrow lights up/, 'A signal that is on needs no chance to stay');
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
  assert.equal(spreadText(0.1025, 1), '1.0%');
  assert.equal(spreadText(1.5875, 1), '0.06%');
  assert.equal(spreadText(2, 0), '0.0%');
  assert.equal(spreadText(34.15, 1), '&lt;0.01%', 'One tick is not zero');
  assert.equal(spreadText(20, 1), '0.01%');
  assert.equal(spreadText(2, null) + spreadText(2, undefined) + spreadText(null, 3), '');
  // The line above the chart and the row under it are about the same two prices
  const { formatSpreadPct } = await import('../public/js/utils/format.js');
  assert.deepEqual([spreadText(1.6635, 65), formatSpreadPct(1.631, 1.696)], ['4.0%', '3.99%']);
  for (const [bid, ask] of [[0.068, 0.07], [0.1, 0.12], [1.631, 1.696], [34.1, 35.9], [2, 3]]) {
    assert(Math.abs(parseFloat(spreadText((bid + ask) / 2, Math.round((ask - bid) * 1000))) - parseFloat(formatSpreadPct(bid, ask))) <= 0.0501, `${bid} ${ask}`);
  }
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

// The line above the chart is about the signal of the card, also when old samples are thinned and its start is not among them
{
  const { signalPlot } = await import('../public/js/components/signalPlot.js'), { SignalChart } = await import('../public/js/components/signalChart.js'), { stamp } = await import('../public/js/utils/signals.js');
  const HOUR = 3600, T = 1797681600, fields = ['start', 'lit', 'end', 'side', 'level', 'best', 'price', 'result', 'moved', 'high', 'high_at', 'low', 'last', 'room', 'trip', 'track'];
  // An up signal of two hours, a quiet hour, then a down one. Of the first day only every third hour is left
  const labels = [0, 3, 6, 9, 12, 15, 18, 21].map(h => T + h * HOUR).concat(Array.from({ length: 25 }, (_, i) => T + 24 * HOUR + i * 900));
  const up = [T + 4 * HOUR, T + 5 * HOUR, T + 6 * HOUR - 600, 1, 2, 2, 3.41, 'with', T + 4.5 * HOUR, 3.1, T + 5 * HOUR, 0, 2.9, 1, 1.2, null];
  const down = [T + 6 * HOUR, T + 8 * HOUR, T + 9 * HOUR, -1, 2, 2, 3.53, 'against', T + 7 * HOUR, 0, null, -1, -1, 1, -2, null];
  const fresh = [T + 26 * HOUR, T + 27 * HOUR, null, 1, 1, 1, 3.6, 'open', null, 0, null, 0, null, 2, null, null];
  const at = (value, inside) => labels.map(t => inside(t) ? value : 0), levels = at(-2, t => t >= down[0] && t <= down[1]).map((v, i) => labels[i] >= fresh[0] && labels[i] <= fresh[1] ? 1 : v);
  const data = { labels, gaps: [], signal_fields: fields, items: { steak: { mid: labels.map(() => 3.53), w: labels.map(() => 10), s: levels.map(v => v / 2), t: levels, signals: [up, down, fresh] } } };
  const realDocument = globalThis.document;
  globalThis.document = { activeElement: null };
  const element = () => { const parts = {}, attributes = {}; return { contains: el => !!el && el === globalThis.document.activeElement, focus() { globalThis.document.activeElement = this; }, style: {}, children: [{}, {}, {}], attributes, setAttribute(k, v) { attributes[k] = v; }, getAttribute: k => attributes[k], querySelector: q => parts[q] ||= element() }; };
  const rest = (index, hours, points = () => {}) => {
    const root = { ...element(), clientWidth: 600, clientHeight: 300, firstElementChild: element() }, box = element(), signals = data.items.steak.signals.map(r => Object.fromEntries(fields.map((f, i) => [f, r[i]])));
    const chart = Object.assign(Object.create(SignalChart.prototype), { mountEl: { querySelector: () => box }, chosen: signals[index] });
    points(signalPlot(root, data, 'steak', hours, { selected: chart.chosen, onCursor: point => chart.readout(point) }), root.firstElementChild);
    return [box.children[0].textContent, box.children[1].innerHTML.replace(/<.*?>/g, ''), box.children[2].textContent, root.firstElementChild.attributes['aria-valuetext']];
  };
  for (const hours of [null, 24, 6]) assert.deepEqual(rest(0, hours), [stamp(up[0]), 'From 3.410 · up 2.9%', '↑↑', `${stamp(up[0])}, price 3.410, Strong up`], `Its start is not in the file, ${hours}`);
  assert.deepEqual(rest(1, null), [stamp(down[0]), 'From 3.530 · up 1.0%', '↓↓', `${stamp(down[0])}, price 3.530, Strong down`], 'Its start is in the file, the update after it is not');
  assert.deepEqual(rest(2, null).slice(1, 3), ['Price 3.530 · spread 0.3%', '↑'], 'A signal without a result yet: the sample itself');
  // A link to a moment between two samples: the chart is drawn again when its size changes, the moment stays
  {
    const real = globalThis.ResizeObserver, root = { ...element(), isConnected: true, clientWidth: 600, clientHeight: 300, firstElementChild: element() }, seen = [];
    let resized;
    globalThis.ResizeObserver = class { constructor(call) { resized = call; } observe() {} disconnect() {} };
    signalPlot(root, data, 'steak', null, { onCursor: point => seen.push([point.ts, point.missing]) }).goTo(T + 4.5 * HOUR);
    root.clientWidth = 500;
    resized();
    assert.deepEqual(seen.slice(-2), Array(2).fill([T + 4.5 * HOUR, true]));
    globalThis.ResizeObserver = real;
  }
  assert.deepEqual(rest(0, null, plot => plot.goTo(T + 6 * HOUR)).slice(1, 3), ['Price 3.530 · spread 0.3%', '↓↓'], 'Pointed at: the sample under the cursor');
  // Fresh data in the same place: the cursor stays at its time and the chart keeps the focus. Another period or item starts from the end
  {
    const root = { ...element(), clientWidth: 600, clientHeight: 300, firstElementChild: element() }, svg = root.firstElementChild, seen = [];
    const next = { ...data, labels: [...labels.slice(1), labels.at(-1) + 600], items: { steak: { ...data.items.steak, mid: labels.map(() => 3.6) }, iron: data.items.steak } };
    const show = (source, code, hours) => { const plot = signalPlot(root, source, code, hours, { onCursor: point => seen.push([point.ts, point.rest]) }); return [seen.at(-1), plot.resumed, svg.contains(globalThis.document.activeElement)]; };
    const key = name => svg.onkeydown({ key: name, preventDefault() {}, stopPropagation() {} });
    assert.deepEqual(show(data, 'steak', null), [[labels.at(-1), true], false, false]);
    svg.focus();
    key('Home');
    key('ArrowRight');
    assert.deepEqual(show(next, 'steak', null), [[labels[1], false], true, true], 'The same time has another number now');
    assert.deepEqual(show({ ...next, labels: [...labels.slice(2), T + 31 * HOUR, T + 32 * HOUR] }, 'steak', null), [[labels[2], false], true, true], 'That moment is not on the chart any more');
    assert.deepEqual(show(next, 'iron', null).slice(0, 2), [[next.labels.at(-1), true], false]);
    key('ArrowLeft');
    assert.deepEqual(show(next, 'iron', 24).slice(0, 2), [[next.labels.at(-1), true], false]);
    key('End');
    key('Escape');
    assert.deepEqual(show({ ...next, labels: [...next.labels.slice(1), T + 40 * HOUR] }, 'iron', 24).slice(0, 2), [[T + 40 * HOUR, true], false], 'At rest it follows the newest sample');
  }
  if (realDocument) globalThis.document = realDocument; else delete globalThis.document;
}

// The background is bright only while the arrow was on: a pause inside of the signal is as faint as its end
{
  const { signalPlot } = await import('../public/js/components/signalPlot.js'), { litOf } = await import('../public/js/utils/signals.js');
  const T = 1797681600, UP = 600, labels = Array.from({ length: 101 }, (_, i) => T + i * UP), fields = ['start', 'lit', 'end', 'side', 'level', 'best', 'price', 'result', 'last'];
  // On at 10-19 and 40-49, a pause between them, quiet until the turn at 70, and there the other side begins
  const on = i => i >= 10 && i < 20 ? 2 : i >= 40 && i < 50 ? 1 : i >= 70 && i < 80 ? -1 : 0;
  const signals = [[T + 10 * UP, T + 49 * UP, T + 70 * UP, 1, 2, 2, 1, 'with', 1], [T + 70 * UP, T + 79 * UP, null, -1, 1, 1, 1, 'open', null]];
  const spans = hours => {
    const cut = f => labels.map((_, i) => f(i));
    const root = { style: {}, contains: () => false, clientWidth: 600, clientHeight: 300, firstElementChild: { style: {}, setAttribute() {}, querySelector: () => ({ setAttribute() {} }) } };
    signalPlot(root, { labels, gaps: [], signal_fields: fields, items: { iron: { mid: cut(() => 1), s: cut(on), t: cut(on), signals } } }, 'iron', hours);
    const paths = [...root.innerHTML.matchAll(/<path d="([^"]*)" fill="(#\w+)" opacity="(.*?)"/g)].filter(m => ['0.05', '0.09'].includes(m[3])), from = hours ? 100 - hours * 6 : 0;
    // Back from pixels to numbers of the samples. A start and an end narrower than 2 px are only there for old thinned samples
    const right = Number(/M2 [\d.]+H([\d.]+)"/.exec(root.innerHTML)[1]), at = x => Math.round(from + (x - 2) / (right - 2) * (100 - from));
    return paths.map(([, d, color, opacity]) => [color === '#34d399' ? 'up' : 'down', opacity, ...[...d.matchAll(/M([\d.]+) 0H([\d.]+)V/g)].filter(m => m[2] - m[1] > 2).map(m => `${at(m[1])}-${at(m[2])}`)]);
  };
  globalThis.document = { activeElement: null };
  assert.deepEqual(spans(0), [['up', '0.05', '10-70'], ['up', '0.09', '10-20', '40-50'], ['down', '0.05', '70-100'], ['down', '0.09', '70-80']]);
  assert.deepEqual(spans(9), [['up', '0.05', '46-70'], ['up', '0.09', '46-50'], ['down', '0.05', '70-100'], ['down', '0.09', '70-80']], 'A period that begins in the middle of it');
  delete globalThis.document;
  assert.deepEqual(litOf({ start: 10, lit: 40, end: null, side: 1 }, [], 100), [[10, 10], [40, 40]], 'Old samples are thinned: it was on at least at its start and at the last time');
}

// A signal that is not on the chart any more closes together with its card, after another period and after fresh data
{
  const { SignalChart } = await import('../public/js/components/signalChart.js');
  const DAY = 86400, now = 100 * DAY, fields = ['start', 'end', 'side', 'level'], file = (end = now) => ({ labels: [now - 60 * DAY, end], signal_fields: fields, items: { steak: { signals: [[now - 9 * DAY, now - 8 * DAY, 1, 1], [now - 7.5 * DAY, now - 6.9 * DAY, 1, 2], [now - DAY, null, 1, 1]] } } });
  let address = [], visible = true;
  const make = (ago, how = 'chosen') => {
    address = [];
    const chart = Object.assign(Object.create(SignalChart.prototype), { item: 'steak', shell: 'steaksteak', chosen: null, linked: null, historyData: file(), mountEl: { querySelector: () => ({}), getClientRects: () => visible ? [1] : [] }, syncUrl() { address.push('address'); }, updateChart() { this.findChosen(); } });
    return Object.assign(chart, { period: 'all', [how]: how === 'chosen' ? { start: now - ago * DAY } : now - ago * DAY });
  };
  const left = chart => [chart.chosen && (now - chart.chosen.start) / DAY, chart.linked && (now - chart.linked) / DAY, ...address];
  const period = (key, ...args) => { const chart = make(...args); chart.setPeriod(key); return left(chart); };
  assert.deepEqual([period('7d', 9), period('30d', 9), period('7d', 7.5), period('24h', 7.5), period('24h', 1)], [[null, null, 'address'], [9, null], [7.5, null], [null, null, 'address'], [1, null]], 'Seen at least in part, or gone');
  assert.deepEqual([period('24h', 3, 'linked'), period('7d', 3, 'linked'), period('24h', -1, 'linked'), period('24h', 0, 'other')], [[null, null, 'address'], [null, 3], [null, -1], [null, null]], 'A moment of a link without a signal. A newer one than the file waits for it');
  // The period stays, the window moves: 6.9 days ago is out of it after three hours
  const wait = (hours, ...args) => { const chart = make(...args); chart.period = '7d'; chart.setData(file(now + hours * 3600)); return [chart.period, ...left(chart)]; };
  assert.deepEqual([wait(0, 7.5), wait(2, 7.5), wait(3, 7.5), wait(3, 1)], [['7d', 7.5, null], ['7d', 7.5, null], ['7d', null, null, 'address'], ['7d', 1, null]]);
  assert.deepEqual([wait(3, 6.9, 'linked'), wait(3, 6, 'linked'), wait(3, -1, 'linked')], [['7d', null, null, 'address'], ['7d', null, 6], ['7d', null, -1]]);
  visible = false;
  assert.deepEqual(wait(3, 7.5), ['7d', null, null], 'Another screen is open and has its own address');
}

// Signs of a change and a number from a copied text
{
  const { delta, fixed, wholePart } = await import('../public/js/utils/format.js'), { tradeOf } = await import('../public/js/utils/signals.js');
  for (let n = 1; n < 3000; n++) assert.equal(fixed(n / 100, 1), `${Math.floor((n + 5) / 100)}.${Math.floor((n + 5) % 100 / 10)}`, `${n / 100} is rounded as on paper`);
  assert.deepEqual([fixed(-0.95, 1), fixed(-0.04, 1), fixed(0, 1), fixed(1.005, 2)], ['-1.0', '0.0', '0.0', '1.01']);
  assert.deepEqual([0.95, -0.35, 0.47, 0.03].map(trip => tradeOf({ side: 1, trip })[1]), ['+1.0%', '−0.4%', '+0.47%', '+0.03%']);
  assert.deepEqual([delta(0.2), delta(-0.2), delta(-0.004), delta(-5.14, 1), delta(0.04, 1), delta(null)], ['+0.20%', '−0.20%', '0.00%', '−5.1%', '0.0%', '—']);
  const whole = (...texts) => texts.map(wholePart);
  assert.deepEqual(whole('500', '1,250', '1.250', '1 250', '1.250.000', '005'), ['500', '1250', '1250', '1250', '1250000', '005'], 'Thousands');
  assert.deepEqual(whole('300.7', '12,5', '300.', '12,345.6', '300,75 PP', '.5', '1,2500', '33.3333', '1,234.56789'), ['300', '12', '300', '12345', '300', '', '1', '33', '1234'], 'A fraction');
  assert.deepEqual(whole('', '0', 'abc', '.', '.500', '0.500', '0,125'), ['', '0', '', '', '', '0', '0']);
  // Every way to write a number, with any count of digits after the point. Only "1.250" can be read in two ways, and it is 1250
  const styles = { plain: ['', '.'], comma: ['', ','], English: [',', '.'], German: ['.', ','], French: [' ', ','], Ukrainian: ['\u00a0', ','], Swiss: ["'", '.'] };
  for (const [name, [group, point]] of Object.entries(styles)) for (const n of [0, 7, 45, 300, 1000, 1250, 24999, 100000, 1234567]) for (const part of ['', '0', '5', '00', '75', '000', '500', '1234', '00000']) {
    const number = String(n).replace(/\B(?=(\d{3})+$)/g, group), text = number + (part && point + part);
    assert.equal(wholePart(text), part.length === 3 && n && n < 1000 ? n + part : String(n), `${name}: ${text}`);
  }
  assert.deepEqual(whole('1,25,000', '12,34,567'), ['125000', '1234567'], 'Lakhs');
}
// My PP per day: whole numbers only, whatever is typed, copied or corrected
{
  const { ProfitabilityView } = await import('../public/js/views/profitabilityView.js'), { wholePart } = await import('../public/js/utils/format.js');
  const { prefs, save } = store;
  store.save = patch => Object.assign(store.prefs, patch);
  /** A text field as far as the page uses it: keys, a paste with maxlength, a caret and a selection. */
  class Field {
    constructor() { Object.assign(this, { value: '', selectionStart: 0, selectionEnd: 0, on: {} }); }
    addEventListener(type, call) { this.on[type] = call; }
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
    setRangeText(text, a, b) { this.value = this.value.slice(0, a) + text + this.value.slice(b); this.setSelectionRange(a + text.length, a + text.length); }
    send(type, more) { let kept = true; this.on[type]({ cancelable: true, preventDefault() { kept = false; }, ...more }); return kept; }
    insert(text) { this.setRangeText(text.slice(0, 11 - this.value.length + this.selectionEnd - this.selectionStart), this.selectionStart, this.selectionEnd); this.send('input', { cancelable: false, data: text || null }); }
    paste(text) { if (this.send('paste', { clipboardData: { getData: () => text } })) this.insert(text); }
    key(k) {
      if (k === '*') { if (this.selectionStart === this.selectionEnd) this.selectionStart = Math.max(0, this.selectionStart - 1); this.insert(''); }
      else if (k === '<' || k === '>') this.setSelectionRange(...Array(2).fill(Math.min(this.value.length, Math.max(0, this.selectionStart + (k === '<' ? -1 : 1)))));
      else if (k === 'A') this.setSelectionRange(0, this.value.length);
      else if (k === '!') { this.on.blur(); this.setSelectionRange(this.value.length, this.value.length); }
      else if (this.send('beforeinput', { inputType: 'insertText', data: k })) this.insert(k);
    }
  }
  // Keys one after another: * Backspace, < and > arrows, A selects everything, ! leaves the field and comes back. A text in []
  // is pasted, in {} it is put in by a keyboard that does not ask the page first
  const after = script => {
    const field = new Field(), view = Object.assign(Object.create(ProfitabilityView.prototype), { mountEl: { querySelector: () => field }, redraw() {} });
    store.prefs = { ...prefs, pp: null };
    view.bindControls();
    for (const [, pasted, put, key] of script.matchAll(/\[(.*?)\]|\{(.*?)\}|(.)/g)) pasted != null ? field.paste(pasted) : put != null ? field.insert(put) : field.key(key);
    field.key('!');
    return [store.prefs.pp, field.value];
  };
  for (const [script, pp] of Object.entries({
    '300.7': 300, '300,75': 300, '12.': 12, '.5': null, '0.5': null, '1,250': 1250, '1.250': 1250, '1 250': 1250, '1,250.5': 1250, '1x2 3': 123, '123456789012': 123456789,
    '33.3333': 33, '12,3456': 12, '1,234.5678': 1234, '1,234,567': 1234567, '.500': null, '[0.500]': null, '.5000': null, '1000A.5000': null, '1000A33.3333': 33, '1250<<.333': 1233350, '1250<<.3333': 1250, '33.333*': 3333, '33.333>3': 33, '33.333<3': 333333,
    '{300,7}': 300, '{1,250}': 1250, '{33.3333}': 33, '{300}': 300, '300.{75}': 300, '300.{75}0': 300750, '300.{7}5': 300, '300{,}7': 300, '12.<{3}': 132, '1000A{300,7}': 300, '1000A{x}': null, '1250!{0}': 12500, '{12}{.}{2}{5}{0}': 12250,
    '12.5*3': 13, '12.*25': 125, '12.<3': 132, '105<,>7': 1057, '1250!A7': 7, '1250!Ax': 1250, '1250!A.': 1250, '1250!A.5': null, '300.7!5': 3005,
    '[300,7]': 300, '[300.75]': 300, '1000A[300,7]': 300, '1000A[0]': null, '12[005]': 12005, '1000A[abc]': 1000, '1000A[1 250 PP]': 1250, '[33.3333]': 33, '[1,234.5678]': 1234,
    '1,000.000': 1000, '[1,000.000]': 1000, '[20,000.500]': 20000, '1250.500': 1250, '1250.5000': 1250, '[1250.500]': 1250, '1250!.500': 1250, '1250!,500': 1250500, '1250!{.500}': 1250, '1250!<.5': 1250, '12500!<<,3': 12500,
    '[300,75]0': 3000, '[300,7]00': 30000, '1000A[.5]50': 50, '[300,7][5]': 3005, '300.7[5]': 3005, '[My PP: 1,250]': 1250, '[  12,345,678 ]': 12345678, '[300,7].250': 300250,
  })) assert.deepEqual(after(script), [pp, pp ? pp.toLocaleString('en-US') : ''], script);
  // One text is one number, typed or pasted, into an empty field and over an old number
  for (let seed = 1, i = 0; i < 4000; i++) {
    const next = n => (seed = seed * 48271 % 2147483647) % n, text = Array.from({ length: 1 + next(10) }, () => '0123456789.,.,., '[next(17)]).join('');
    const pp = Number(wholePart(text).slice(0, 9)) || null, had = /\d/.test(text) ? pp : 1250;
    assert.deepEqual([text, `[${text}]`].map(way => after(way)[0]), [pp, pp], text);
    assert.deepEqual([text, `[${text}]`].map(way => after('1250!A' + way)[0]), [had, had], `${text} over 1,250`);
  }
  Object.assign(store, { prefs, save });
}
