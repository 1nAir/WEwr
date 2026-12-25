/** Counting for Results and Events. No DOM. */
import { verdictCell } from '../contracts.js';

function cellsOf(data, { item, period, horizon, side }) {
  const items = data.periods[period].items;
  const codes = item === 'all_items' ? Object.keys(items) : data.groups[item] || [item];
  const sides = side === 'both' ? ['bull', 'bear'] : [side];
  return codes.map(code => ({ cell: items[code][horizon], sides }));
}

const RESULTS = ['worked', 'right', 'against'];

/** How the signals of a selection ended. Null when the file has no verdicts for them yet. */
export function aggregate(data, state, strength) {
  const sum = { n: 0, pending: 0, missing: 0, worked: 0, right: 0, against: 0 };
  for (const { cell, sides } of cellsOf(data, state)) for (const side of sides) {
    const box = cell[side][strength];
    if (!box.c.some(Boolean)) continue; // No signals at all
    if (!verdictCell(box.v)) return null;
    const { c: [count, open, missing], t } = box.v;
    sum.n += count; sum.pending += open; sum.missing += missing;
    if (count) RESULTS.forEach((key, i) => { sum[key] += t[state.threshold][i]; });
  }
  return { ...sum, flat: sum.n - sum.worked - sum.right - sum.against };
}

/**
 * What the same items do at any time in a window of the same length, in percent, one share for each signal.
 * Null when some item has too little history to compare with.
 */
export function usually(data, state, strength) {
  const sum = { worked: 0, right: 0, against: 0 };
  let n = 0;
  for (const { cell, sides } of cellsOf(data, state)) for (const side of sides) {
    const v = cell[side][strength].v;
    if (!v?.c[0]) continue;
    if (!v.u) return null;
    n += v.c[0];
    RESULTS.forEach((key, i) => { sum[key] += v.u[state.threshold][i]; });
  }
  if (!n) return null;
  for (const key of RESULTS) sum[key] *= 100 / n;
  return { ...sum, flat: 100 - sum.worked - sum.right - sum.against };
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
