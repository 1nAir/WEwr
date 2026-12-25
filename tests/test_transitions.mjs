import assert from 'node:assert/strict';
import { AnalyticsView } from '../public/js/views/analyticsView.js';
import { store } from '../public/js/store.js';
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

// The table of signals: what is on now comes first, then what fades, whatever the order is
const T = 1_798_000_000, view = new AnalyticsView(null);
const on = (side, level, started, news = []) => ({ side, level, best: level, started, lit: T, news });
const quiet = (side, best, lit) => ({ side, level: 0, best, started: lit - 7200, lit, news: [] });
const none = { side: 0, level: 0, best: 0, started: null, lit: null, news: [] };
const row = (code, signal, level_24h, move_24h, vol_spike_x) => ({ code, signal, vol_spike_x, room: level_24h === null ? null : { spread_pct: 1, move_24h, level_24h } });
const rows = [
  row('a', none, 2, 2.5, 9),
  row('b', on(1, 1, T - 600), 0, 0.5, 1),
  row('c', on(-1, 3, T - 9000), 1, 1.2, 0.5),
  row('d', quiet(1, 3, T - 6000), 2, 4, 5),
  row('e', on(1, 3, T - 1200), 1, 1.9, 2),
  row('f', quiet(-1, 1, T - 600), null, null, null),
  row('g', none, 0, 0.1, null),
  row('h', undefined, 2, 9, 3), // A file of the time before the signals
];
view.data = { timestamp: T, items: Object.fromEntries(rows.map(it => [it.code, it])) };
const order = (field, desc) => {
  Object.assign(view, { sortField: field, sortDesc: desc });
  return view.getFilteredSortedItems().map(it => it.code).join('');
};
assert.equal(order('signal', true), 'ecb' + 'fd' + 'ag' + 'h', 'Strongest, then newest. Quiet ones by the time they went quiet');
assert.equal(order('signal', false), 'bce' + 'df' + 'ag' + 'h');
assert.equal(order('room', true), 'ecb' + 'df' + 'ag' + 'h', 'How many times the move covers the spread, no data goes last');
assert.equal(order('room', false), 'bce' + 'df' + 'ga' + 'h');
assert.equal(order('vol_spike_x', true), 'ebc' + 'df' + 'ag' + 'h');
assert.equal(order('vol_spike_x', false), 'cbe' + 'df' + 'ag' + 'h', 'No data stays last in both directions');

store.prefs.favorites = ['c', 'g', 'zinc'];
rows[4].is_hot_anomaly = true;
assert.deepEqual(view.getFilterCounts(), { all: 8, on: 3, changed: 0, mine: 2, hot: 1 });
view.filter = 'on';
assert.equal(order('signal', true), 'ecb');
view.filter = 'mine';
assert.equal(order('signal', true), 'cg');

// Changes of the last hour: the newest first, a turn is one line although it closes one signal and begins another
const change = (kind, side, from, level, ago, more = {}) => ({ kind, side, from, level, ts: T - ago, start: T - 9000, ...more });
rows[2].signal.news = [change('closed', 1, 2, 0, 600, { turned: true }), change('new', -1, 0, 3, 600, { start: T - 600 }), change('quiet', 1, 2, 0, 1800)];
rows[1].signal.news = [change('new', 1, 0, 1, 300)];
rows[5].signal.news = [change('level', -1, 3, 1, 1200), change('quiet', -1, 1, 0, 600)];
view.filter = 'changed';
assert.equal(view.getFilterCounts().changed, 3);
assert.equal(order('vol_spike_x', true), 'bcf', 'By time only');
assert.deepEqual(view.recentChanges(rows[2]).map(e => [e.kind, e.from, e.to, e.start]), [['turned', 2, -3, T - 600], ['quiet', 2, 0, T - 9000]]);
assert.deepEqual(view.recentChanges(rows[5]).map(e => [e.kind, e.from, e.to]), [['quiet', -1, 0], ['level', -3, -1]]);
assert.deepEqual(view.recentChanges(rows[0]), []);
assert.deepEqual(view.recentChanges(rows[7]), []);
const lines = view.renderChangeRow({ ...rows[5], best_bid: 1, best_ask: 2 }, { name: 'F' }, false);
assert.match(lines, /level--1">↓<\/span> → <span class="level-badge level-0">–<[\s\S]*Quiet[\s\S]*10m[\s\S]*level--3">↓↓↓<[\s\S]*Weaker[\s\S]*20m/);

// Rows of the table
const cells = view.renderRow(rows[4], { name: 'E' }, false);
assert.match(cells, /↑↑↑<\/b> 20m/);
assert.match(view.renderRow(rows[3], { name: 'D' }, false), /signal-cell pale[\s\S]*↑↑↑<\/b> quiet 1h/);
assert.match(view.renderRow(rows[7], { name: 'H' }, false), /—/);
console.log('Order of signals, changes and rows passed');
