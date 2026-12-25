/** Counting for Results and Events. No DOM. */
import { signalsOf } from '../contracts.js';

const DAY = 86400;
export const DAYS = { '7d': 7, '30d': 30 };

/** Signals of a selection, all of them together. `strength` is the level at the start, 0 for any. */
export function choose(data, { item, period, side, strength }) {
  const codes = item === 'all_items' ? Object.keys(data.items) : data.groups[item] || [item];
  const from = period === 'new' ? data.live_from : DAYS[period] ? data.snapshot_ts - DAYS[period] * DAY : 0;
  return codes.flatMap(code => signalsOf(data, code))
    .filter(s => s.start >= from && (side === 'both' || s.side === (side === 'up' ? 1 : -1)) && (!Number(strength) || s.level === Number(strength)));
}

const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
/** What the same items do at any time. Null when half of the signals or more have too little to compare with. */
function usual(list, name) {
  const known = list.map(s => s[name]).filter(Number.isFinite);
  return known.length * 2 > list.length ? mean(known) : null;
}
const part = (list, right, name) => list.length ? { n: list.length, share: 100 * list.filter(right).length / list.length, usual: usual(list, name) } : null;

/** How the signals of a list ended. Shares are in percent, one signal counts once. */
export function totals(list) {
  const done = list.filter(s => ['with', 'against', 'still'].includes(s.result));
  const how = (result, name) => part(done, s => s.result === result, name);
  const right = how('with', 'usual_with'), wrong = how('against', 'usual_against'), still = how('still');
  if (still && right.usual !== null && wrong.usual !== null) still.usual = Math.max(0, 100 - right.usual - wrong.usual);
  const closed = done.filter(s => Number.isFinite(s.own) && Number.isFinite(s.trip));
  const any = done.filter(s => s.known_moments > 0);
  return {
    n: done.length,
    open: list.filter(s => s.result === 'open').length,
    lost: list.filter(s => s.result === 'lost').length,
    with: right, against: wrong, still,
    right: right && right.share + wrong.share > 0 ? 100 * right.share / (right.share + wrong.share) : null,
    own: part(closed, s => s.own > 0, 'usual_own'),
    trip: part(closed, s => s.trip > 0, 'usual_trip'),
    average: closed.length ? [mean(closed.map(s => s.own)), mean(closed.map(s => s.trip))] : null,
    any: any.length ? { n: any.length, share: 100 * mean(any.map(s => s.with_moments / s.known_moments)), usual: usual(any, 'usual_with') } : null,
    levels: [3, 2, 1].map(level => ({ level, ...part(done.filter(s => s.level === level), s => s.result === 'with', 'usual_with') })).filter(x => x.n),
    rooms: [2, 1, 0].map(room => ({ room, ...part(closed.filter(s => s.room === room), s => s.trip > 0, 'usual_trip_room') })).filter(x => x.n),
  };
}

/** One tick of a cheap item can be the whole move. */
export const singleStep = mid => mid > 0 && 0.001 / mid >= 0.005;

/**
 * Changes of signals as { item, ts, start, kind, from, to }, arrows are from -3 to 3.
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

const strong = n => Math.abs(n) >= 2;
/** Signals of medium and high strength when they begin, grow or end, and volume spikes. */
export const important = e => e.kind === 'volume' || (['new', 'stronger', 'turned'].includes(e.kind) && strong(e.to)) ||
  (['closed', 'turned'].includes(e.kind) && strong(e.from));
