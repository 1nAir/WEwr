/**
 * Series helpers shared by every chart. No DOM, so Node tests can import them.
 */
const ok = Number.isFinite;

/** Lowest and highest value, widened so that a flat price does not look volatile. */
export function priceDomain(values, minPct = 0.02) {
  const nums = values.filter(ok);
  if (!nums.length) return null;
  let lo = Math.min(...nums), hi = Math.max(...nums);
  const mid = (lo + hi) / 2, span = Math.abs(mid) * minPct || 1;
  if (hi - lo < span) { lo = mid - span / 2; hi = mid + span / 2; }
  return [lo, hi];
}

/** Round ticks inside [lo, hi]. The digits come from the step, so labels never repeat. */
export function niceTicks(lo, hi, count = 4) {
  if (!ok(lo) || !ok(hi) || hi <= lo) return { ticks: ok(lo) ? [lo] : [], digits: 2 };
  const raw = (hi - lo) / Math.max(1, count), power = Math.floor(Math.log10(raw));
  const base = 10 ** power;
  const factor = [1, 2, 2.5, 5, 10].find(f => f * base >= raw * (1 - 1e-9));
  const step = factor * base;
  const digits = Math.max(0, factor === 2.5 ? 1 - power : factor === 10 ? -power - 1 : -power);
  const ticks = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-9; k++) ticks.push(Number((k * step).toFixed(digits)));
  return { ticks, digits };
}

export function change(values) {
  const nums = values.filter(ok);
  if (!nums.length) return { first: null, last: null, pct: null, lo: null, hi: null };
  const first = nums[0], last = nums.at(-1);
  return {
    first, last, lo: Math.min(...nums), hi: Math.max(...nums),
    pct: nums.length > 1 && first ? 100 * (last - first) / first : null,
  };
}

/**
 * Longest silence that still counts as one line, for the step that ends at index i.
 * Live samples are 10 minutes apart, archived ones 2 to 6 hours, and one chart can show both.
 */
export function lineGap(times) {
  return i => {
    const steps = [];
    for (let k = Math.max(1, i - 4); k <= Math.min(times.length - 1, i + 4); k++) steps.push(times[k] - times[k - 1]);
    steps.sort((a, b) => a - b);
    return Math.max(1800, 1.5 * (steps[steps.length >> 1] || 0));
  };
}

/**
 * Joins neighbouring valid points. `maxGap` is a number of seconds or a function of the
 * right-hand index. Indexes in `gaps` always start a new segment.
 */
export function linePath(times, values, x, y, maxGap = 1800, gaps = null) {
  const limit = typeof maxGap === 'function' ? maxGap : () => maxGap;
  const segments = [];
  let last = -1, cut = false;
  for (let i = 0; i < times.length; i++) {
    if (gaps?.has(i)) cut = true;
    if (!ok(values[i])) continue;
    if (last < 0 || cut || times[i] - times[last] > limit(i)) segments.push([]);
    segments.at(-1).push(i);
    last = i;
    cut = false;
  }
  const at = i => `${x(times[i]).toFixed(1)} ${y(values[i]).toFixed(1)}`;
  return {
    segments,
    d: segments.filter(s => s.length > 1).map(s => 'M' + s.map(at).join('L')).join(''),
    dots: segments.filter(s => s.length === 1).map(([i]) => [x(times[i]), y(values[i])]),
  };
}

/** 12m, 2h, 3d. Always rounds down. */
export function shortAge(sec, lowerBound = false) {
  if (!ok(sec) || sec < 0) return '—';
  const m = Math.floor(sec / 60);
  return (lowerBound ? '≥' : '') + (m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h' : Math.floor(m / 1440) + 'd');
}

/** Colour of a number: green above zero, red below. */
export const tone = n => n > 0 ? 'text-buy' : n < 0 ? 'text-sell' : 'text-muted';

const STRENGTH = ['', 'low', 'medium', 'high'];

/** A signal is a number from -3 to 3: ↑ low, ↑↑ medium and ↑↑↑ high strength, the same down. */
export const arrowText = n => n ? (n > 0 ? '↑' : '↓').repeat(Math.abs(n)) : '–';

export const strengthText = n => !ok(n) ? '—' : n ? `${n > 0 ? 'Up' : 'Down'}, ${STRENGTH[Math.abs(n)]} strength` : 'No signal';

/** Mid can sit between two ticks, so it needs four digits. Bid and Ask keep three. */
export const midText = m => ok(m) ? m.toFixed(4).replace(/0$/, '') : '—';
