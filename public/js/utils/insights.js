/** Counting for Results and Events. No DOM. */
import { fadeCell, momentCell, roomCell, verdictCell } from '../contracts.js';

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

/**
 * What the file knows beyond the verdicts: the share that worked by room to profit, trades made when the signal faded,
 * and trades started at any moment while it was on.
 * Shares are in percent. A part is null when the file does not have it, `usual` when there is too little to compare with.
 */
export function details(data, state, strength) {
  const rooms = [0, 1, 2].map(() => ({ n: 0, worked: 0, usual: 0 })), sum = [0, 0, 0, 0, 0], any = { n: 0, share: 0, usual: 0 };
  let n = 0, room = true, fade = true, moments = true;
  for (const { cell, sides } of cellsOf(data, state)) for (const side of sides) {
    const v = cell[side][strength].v;
    if (!v?.c[0]) continue;
    n += v.c[0];
    const f = fadeCell(v);
    if (f) f.forEach((x, i) => { sum[i] = x === null || sum[i] === null ? null : sum[i] + x; }); else fade = false;
    const a = momentCell(v);
    if (a) {
      any.n += a[0];
      any.share += a[1][state.threshold];
      any.usual = a[2] && any.usual !== null ? any.usual + a[2][state.threshold] : null;
    } else moments = false;
    if (!v.r) continue; // Signals of the first day, their items had no history yet
    const boxes = roomCell(v);
    if (!boxes) { room = false; continue; }
    boxes.forEach((box, i) => {
      if (!box) return;
      const total = rooms[i];
      total.n += box[0];
      total.worked += box[1][state.threshold];
      total.usual = box[2] && total.usual !== null ? total.usual + box[2][state.threshold] : null;
    });
  }
  const share = (x, of) => x === null ? null : 100 * x / of;
  return {
    rooms: room && rooms.some(r => r.n) ? rooms.map(r => r.n ? { n: r.n, worked: share(r.worked, r.n), usual: share(r.usual, r.n) } : null) : null,
    any: moments && any.n ? { n: any.n, share: share(any.share, any.n), usual: share(any.usual, any.n) } : null,
    fade: fade && sum[4] ? { n: sum[4], own: share(sum[0], sum[4]), round: share(sum[1], sum[4]), usualOwn: share(sum[2], sum[4]), usualRound: share(sum[3], sum[4]) } : null,
  };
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
