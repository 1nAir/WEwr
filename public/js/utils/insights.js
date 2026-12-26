/** Counting for Results and Events. No DOM. */
import { signalsOf } from '../contracts.js';

const DAY = 86400;
const DAYS = { '7d': 7, '30d': 30 };

/** Signals of a selection, all of them together. */
export function choose(data, { item, period }) {
  const codes = item === 'all_items' ? Object.keys(data.items) : data.groups[item] || [item];
  const from = period === 'new' ? data.live_from : DAYS[period] ? data.snapshot_ts - DAYS[period] * DAY : 0;
  return codes.flatMap(code => signalsOf(data, code)).filter(s => s.start >= from);
}

/** What the same items do at any time. Null when half of the signals or more have too little to compare with. */
function usual(list, name) {
  const known = list.map(s => s[name]).filter(Number.isFinite);
  return known.length * 2 > list.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
}
const share = (list, right) => 100 * list.filter(right).length / list.length;

/** How the signals of a list ended. Shares are in percent, a signal without an answer is not counted. */
export function totals(list) {
  const ended = list.filter(s => ['with', 'against', 'still'].includes(s.result)), n = ended.length;
  if (!n) return { n };
  const closed = ended.filter(s => Number.isFinite(s.trip)), up = usual(ended, 'usual_with'), down = usual(ended, 'usual_against');
  const split = (list, name, values, right) => values.map(value => {
    const part = list.filter(s => s[name] === value);
    return { value, n: part.length, share: share(part, right) };
  }).filter(x => x.n);
  return {
    n,
    from: Math.min(...ended.map(s => s.start)),
    ways: ['with', 'still', 'against'].map(key => ({ key, share: share(ended, s => s.result === key) })),
    usual: up === null || down === null ? null : [up, Math.max(0, 100 - up - down), down],
    levels: split(ended, 'level', [2, 1], s => s.result === 'with'),
    rooms: split(closed, 'room', [2, 1, 0], s => s.trip > 0),
  };
}

/**
 * Changes of signals as { item, ts, start, kind, from, to }, arrows are from -2 to 2.
 * A turn closes one signal and begins another with the same update, so it becomes one line.
 */
export function tidyEvents(events) {
  const begins = new Map(events.filter(e => e.kind === 'new').map(e => [`${e.item} ${e.ts}`, e])), merged = new Set();
  const out = events.map(e => {
    if (e.kind === 'volume') return e;
    const line = { ...e, from: e.side * e.from || 0, to: e.side * e.level || 0 };
    const next = e.kind === 'closed' && e.turned ? begins.get(`${e.item} ${e.ts}`) : null;
    if (!next) return line;
    merged.add(next);
    return { ...line, kind: 'turned', start: next.start, to: next.side * next.level };
  });
  return out.filter((_, i) => !merged.has(events[i]));
}

/** Signals when they begin, become strong or end, and volume spikes. */
export const important = e => ['volume', 'new', 'stronger', 'turned', 'closed'].includes(e.kind);
