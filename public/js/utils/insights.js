/** Counting for Results and Events. No DOM. */
import { signalsOf } from '../contracts.js';
import { changeText } from './signals.js';

const DAY = 86400;
const LONG_PAUSE = 3 * 3600; // An arrow that was off for so long is news again
const DAYS = { '7d': 7, '30d': 30 };

/** Signals of a selection, all of them together. */
export function choose(data, { item, period }) {
  const codes = item === 'all_items' ? Object.keys(data.items) : data.groups[item] || [item];
  const from = period === 'new' ? data.live_from : DAYS[period] ? data.snapshot_ts - DAYS[period] * DAY : 0;
  return codes.flatMap(code => signalsOf(data, code)).filter(s => s.start >= from);
}

const share = (list, right) => 100 * list.filter(right).length / list.length;

/** How the signals of a list ended. Shares are in percent, a signal without an answer is not counted. */
export function totals(list) {
  const ended = list.filter(s => ['with', 'against', 'still'].includes(s.result)), n = ended.length;
  if (!n) return { n };
  const closed = ended.filter(s => Number.isFinite(s.trip));
  const split = (list, name, values, right) => values.map(value => {
    const part = list.filter(s => s[name] === value);
    return { value, n: part.length, share: share(part, right) };
  }).filter(x => x.n);
  return {
    n,
    from: Math.min(...ended.map(s => s.start)),
    ways: ['with', 'still', 'against'].map(key => ({ key, share: share(ended, s => s.result === key) })),
    levels: split(ended, 'level', [2, 1], s => s.result === 'with'),
    rooms: split(closed, 'room', [2, 1, 0], s => s.trip > 0),
  };
}

/**
 * Changes of signals as { item, ts, start, kind, from, to }, arrows are from -2 to 2.
 * A turn closes one signal and begins another with the same update, so it becomes one line.
 * An arrow that came back knows its pause. When it went out before the list begins, the pause is counted from `since`.
 */
export function tidyEvents(events, since) {
  const begins = new Map(events.filter(e => e.kind === 'new').map(e => [`${e.item} ${e.ts}`, e])), merged = new Set();
  const out = events.map(e => {
    if (e.kind === 'volume') return e;
    const line = { ...e, from: e.side * e.from || 0, to: e.side * e.level || 0 };
    if (e.kind === 'back') {
      const off = Math.max(...events.filter(q => q.kind === 'quiet' && q.item === e.item && q.start === e.start && q.ts < e.ts).map(q => q.ts));
      line.pause = e.ts - (Number.isFinite(off) ? off : since);
    }
    const next = e.kind === 'closed' && e.turned ? begins.get(`${e.item} ${e.ts}`) : null;
    if (!next) return line;
    merged.add(next);
    return { ...line, kind: 'turned', start: next.start, to: next.side * next.level };
  });
  return out.filter((_, i) => !merged.has(events[i]));
}

/** The price from the start of a signal to its close: [words, colour], green when it went with the arrow. */
export const closeOf = ({ move, from }) => Number.isFinite(move) ? changeText(move, from) : null;

/** Signals when they begin, become strong, come back after a long pause or end, and volume spikes. */
export const important = e => ['volume', 'new', 'stronger', 'turned', 'closed'].includes(e.kind) || e.pause >= LONG_PAUSE;
