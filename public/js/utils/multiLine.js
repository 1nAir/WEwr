/**
 * Rules of the charts with many lines. No DOM, so Node tests can import them.
 */
const ok = Number.isFinite;
const DASHES = [null, [7, 3], [2, 3], [10, 3, 2, 3]];

/** Last value that exists. Older files keep numbers as strings in places. */
export function lastOf(values) {
  for (let i = values.length - 1; i >= 0; i--) if (values[i] != null && ok(Number(values[i]))) return Number(values[i]);
  return null;
}

/** Absolute move from the first to the last value of the period. */
export function changeOf(values) {
  const first = values.find(v => v != null && ok(v)), last = lastOf(values);
  return first === undefined || last == null ? null : last - first;
}

/** Five items with the highest rank. Items without a value go last. */
export function defaultCodes(codes, valueOf, rank, count = 5) {
  const ranks = new Map(codes.map(code => { const v = valueOf(code); return [code, v == null ? -Infinity : rank(v)]; }));
  const by = (a, b) => ranks.get(a) === ranks.get(b) ? 0 : ranks.get(b) - ranks.get(a);
  return [...codes].sort(by).slice(0, count);
}

/** Latest value, then the change over the period, then the name. */
export function rankRows(lines) {
  const down = (a, b) => (b ?? -Infinity) === (a ?? -Infinity) ? 0 : (b ?? -Infinity) - (a ?? -Infinity);
  return [...lines].sort((a, b) => down(a.last, b.last) || down(a.change, b.change) || a.meta.name.localeCompare(b.meta.name));
}

/** Items of one production line look alike, so the second and later highlighted ones get a dash. */
export function dashesOf(selected, productionLines) {
  const result = new Map();
  for (const line of productionLines) {
    line.filter(code => selected.has(code)).forEach((code, i) => { if (DASHES[i]) result.set(code, DASHES[i]); });
  }
  return result;
}

/** Moves label centers apart by at least `gap`, inside [top, bottom], keeping their order. */
export function spreadLabels(centers, gap, top, bottom) {
  const out = [];
  centers.forEach((y, i) => out.push(Math.max(y, i ? out[i - 1] + gap : top + gap / 2)));
  for (let i = out.length - 1; i >= 0; i--) out[i] = Math.min(out[i], i === out.length - 1 ? bottom - gap / 2 : out[i + 1] - gap);
  return out;
}

/** Range of a logarithmic axis. The rarest 1% of low values rests on its bottom. Null when a plain axis reads better. */
export function logDomain(values) {
  const known = values.filter(v => ok(v) && v > 0).sort((a, b) => a - b);
  if (!known.length) return null;
  const low = known[Math.floor(known.length * 0.01)], high = known.at(-1);
  return high / low < 5 ? null : [low / 1.15, high * 1.15];
}

/** Round values for a logarithmic axis, about five of them. */
export function logTicks(low, high) {
  const sets = [[1], [1, 3], [1, 2, 5], [1, 1.5, 2, 3, 5, 7]].map(steps => {
    const ticks = [];
    for (let power = Math.floor(Math.log10(low)); 10 ** power <= high; power++) {
      ticks.push(...steps.map(step => Number((step * 10 ** power).toPrecision(2))).filter(v => v >= low && v <= high));
    }
    return ticks;
  });
  const off = ticks => Math.abs(ticks.length - 5);
  return sets.reduce((best, ticks) => off(ticks) < off(best) ? ticks : best);
}

export const fade = (hex, alpha) => hex + Math.round(alpha * 255).toString(16).padStart(2, '0');
