/** Counting for Results and Events. No DOM. */
import { usualCell } from '../contracts.js';

function cellsOf(data, { item, period, horizon, side }) {
  const items = data.periods[period].items;
  const codes = item === 'all_items' ? Object.keys(items) : data.groups[item] || [item];
  const sides = side === 'both' ? ['bull', 'bear'] : [side];
  return codes.map(code => ({ cell: items[code][horizon], sides }));
}

export function aggregate(data, state, strength) {
  let n = 0, pending = 0, missing = 0, w = 0, a = 0, later = 0;
  for (const { cell, sides } of cellsOf(data, state)) for (const side of sides) {
    const { c: [count, p, m], t } = cell[side][strength];
    n += count; pending += p; missing += m;
    if (!count) continue;
    const [first, against, reversed] = t[state.threshold];
    w += first; a += against; later += reversed;
  }
  return { n, pending, missing, w, a, later };
}

/**
 * What the same items do at any hour, in percent. Every item weighs as much as it has
 * signals in the selection. Null when some item has too few hours to compare with.
 */
export function usually(data, state, strength) {
  let n = 0, hours = 0, w = 0, a = 0;
  for (const { cell, sides } of cellsOf(data, state)) {
    const counts = sides.map(side => cell[side][strength].c[0]);
    if (!counts.some(Boolean)) continue;
    if (!usualCell(cell.usual) || cell.usual.n < 20) return null;
    const [up, down] = cell.usual.t[state.threshold];
    hours += cell.usual.n;
    sides.forEach((side, i) => {
      const [ahead, back] = side === 'bull' ? [up, down] : [down, up];
      n += counts[i];
      w += counts[i] * ahead / cell.usual.n;
      a += counts[i] * back / cell.usual.n;
    });
  }
  return n && hours >= 50 ? { w: 100 * w / n, a: 100 * a / n, rest: 100 - 100 * (w + a) / n } : null;
}

/** One tick of Bid or Ask already moves the middle price by almost the whole threshold. */
export const singleStep = (mid, share) => mid > 0 && 0.0005 / mid >= share * 0.96;

const strong = tier => Math.abs(tier) === 2;

/**
 * Leaves the changes worth reading: strong signals, their end, reversals and new signals
 * that lasted an hour or are the latest word of that model. A volume spike always stays.
 * Run it on the whole list, a filtered one would hide the change that ended a signal.
 */
export function importantEvents(events) {
  const next = new Map(); // The change that came after, by item and model
  const keep = new Map();
  for (const e of [...events].sort((a, b) => b.ts - a.ts)) {
    keep.set(e, e.changes.filter(c => {
      const key = e.item + c.horizon, until = next.get(key);
      next.set(key, e.ts);
      const { from_tier: from, to_tier: to } = c;
      if (strong(to) || from * to < 0) return true;
      if (!to) return strong(from);
      return !from && (until === undefined || until - e.ts >= 3600);
    }));
  }
  return events.filter(e => keep.get(e).length || e.hot_vol).map(e => ({ ...e, changes: keep.get(e) }));
}
