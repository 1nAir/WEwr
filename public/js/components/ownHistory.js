import { buildLinearTimeTicks, formatPPPrice } from '../utils/format.js';
import { lineGap, linePath, niceTicks, priceDomain } from '../utils/series.js';

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const W = 1000, H = 100; // The drawing stretches to its box, the texts are outside of it

/** Points of one item for the last `span` seconds. Null when there is nothing to draw. */
export function ownPoints(history, code, keys, span = 86400) {
  const labels = history?.labels || [], item = history?.items?.[code];
  const start = labels.findIndex(t => t >= labels.at(-1) - span);
  if (!item || start < 0) return null;
  const times = labels.slice(start), rows = keys.map(key => times.map((_, i) => item[key]?.[start + i] ?? null));
  return times.length > 1 && rows.some(row => row.filter(Number.isFinite).length > 1) ? { times, rows } : null;
}

/** Min and Max of one item for the last day, under its details. All items are on the big chart. */
export function ownHistory(box, history, code) {
  const points = ownPoints(history, code, ['min_pp', 'max_pp']);
  box.hidden = !points;
  if (!points) return;
  const { times, rows: [min, max] } = points, [from, to] = [times[0], times.at(-1)];
  const [lo, hi] = priceDomain([...min, ...max]), pad = (hi - lo) * 0.06, low = lo - pad, high = hi + pad;
  const x = t => (t - from) / (to - from) * W, y = v => (high - v) / (high - low) * H;
  const path = (values, tone) => `<path class="${tone}" d="${linePath(times, values, x, y, lineGap(times)).d}"/>`;
  const { ticks, digits } = niceTicks(lo, hi, 3);
  const hours = buildLinearTimeTicks(from, to, 6).filter(t => x(t.value) > 40 && x(t.value) < W - 40);
  box.innerHTML = `<div class="own-head"><b>Profit per PP, last 24h</b><span class="own-values"></span>
      <button type="button" class="quiet" data-own-all>All items →</button></div>
    <div class="own-plot" role="img" aria-label="Profit per PP of this item in the last 24 hours"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      <path class="grid" d="${ticks.map(v => `M0 ${y(v).toFixed(1)}H${W}`).join('')}"/>${path(max, 'max')}${path(min, 'min')}</svg><i hidden></i>
      ${ticks.map(v => `<small style="top:${y(v).toFixed(1)}%">${v.toFixed(Math.max(3, digits))}</small>`).join('')}</div>
    <div class="own-axis">${hours.map(t => `<small style="left:${(x(t.value) / W * 100).toFixed(1)}%">${clock.format(t.value * 1000)}</small>`).join('')}</div>`;
  const plot = box.querySelector('.own-plot'), svg = plot.querySelector('svg'), line = plot.querySelector('i'), values = box.querySelector('.own-values');
  const text = v => Number.isFinite(v) ? formatPPPrice(v) : '—';
  const show = i => {
    line.hidden = i == null;
    if (i != null) line.style.left = `${x(times[i]) / W * svg.clientWidth}px`;
    values.innerHTML = `${i == null ? '' : `<time>${clock.format(times[i] * 1000)}</time> `}<span class="text-pp">Min${i == null ? '' : ` ${text(min[i])}`}</span> · <span class="text-buy">Max${i == null ? '' : ` ${text(max[i])}`}</span>`;
  };
  const track = e => {
    const at = from + (e.clientX - svg.getBoundingClientRect().left) / svg.clientWidth * (to - from);
    show(times.reduce((best, t, i) => Math.abs(t - at) < Math.abs(times[best] - at) ? i : best, 0));
  };
  plot.onpointermove = plot.onpointerdown = track;
  plot.onpointerleave = () => show(null);
  show(null);
}
