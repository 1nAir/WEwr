import { buildLinearTimeTicks } from '../utils/format.js';
import { lineGap, linePath, niceTicks, priceDomain } from '../utils/series.js';

const DAY = 86400, W = 1000, H = 100; // The drawing stretches to its box, the texts are outside of it
const FRAME = 68, LOW = 96, HIGH = 190; // Everything around the plot, and the limits of its height, px
const EDGE = 20, SIDES = 70; // Half of a time label, and the padding with the column of prices, px
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const moment = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Points of one item for the last `span` seconds. A zero is a missing value here. Null when there is nothing to draw. */
export function ownPoints(history, code, keys, span = DAY) {
  const labels = history?.labels || [], item = history?.items?.[code];
  const start = labels.findIndex(t => t >= labels.at(-1) - span);
  if (!item || start < 0) return null;
  const times = labels.slice(start), rows = keys.map(key => times.map((_, i) => item[key]?.[start + i] || null));
  return times.length > 1 && rows.some(row => row.filter(Number.isFinite).length > 1) ? { times, rows } : null;
}

/**
 * Height of the plot on a wide screen: what the details leave free in the window.
 * With long details it is the lowest one and the card scrolls. Null while the card is not on screen.
 */
export function ownHeight(box) {
  const side = box.closest('.side');
  if (!side.getClientRects().length) return null;
  box.hidden = true;
  const top = side.parentElement.getBoundingClientRect().top + window.scrollY;
  const used = side.scrollHeight + side.offsetHeight - side.clientHeight;
  const room = Math.floor(window.innerHeight - 10 - top - used - 12 - FRAME); // 12 is the gap above the box
  box.hidden = false;
  return Math.max(LOW, Math.min(HIGH, room));
}

/**
 * The recent history of one item, above its details. All items are on the big chart.
 * `lines` are { key, tone, label }, one or two of them. `format` writes a value, `tick(value, digits)` an axis label.
 */
export function ownHistory(box, history, code, { title, lines, span = DAY, format, tick = (v, digits) => v.toFixed(Math.max(3, digits)) }) {
  const points = ownPoints(history, code, lines.map(l => l.key), span);
  box.hidden = !points;
  if (!points) return;
  const { times, rows } = points, [from, to] = [times[0], times.at(-1)], long = span > DAY;
  const [lo, hi] = priceDomain(rows.flat()), pad = (hi - lo) * 0.06, low = lo - pad, high = hi + pad;
  const x = t => (t - from) / (to - from) * W, y = v => (high - v) / (high - low) * H;
  const { ticks, digits } = niceTicks(lo, hi, 4);
  const edge = EDGE / Math.max(1, box.clientWidth - SIDES) * W;
  const marks = buildLinearTimeTicks(from, to, box.clientWidth < 340 ? 4 : 6).filter(t => x(t.value) > edge && x(t.value) < W - edge);
  box.innerHTML = `<div class="own-head"><b>${title}</b><span class="own-values"></span>
      <button type="button" class="quiet" data-own-all>All items →</button></div>
    <div class="own-plot" role="img" aria-label="${title}"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      <path class="grid" d="${ticks.map(v => `M0 ${y(v).toFixed(1)}H${W}`).join('')}"/>${
      rows.map((row, i) => `<path class="${lines[i].tone}" d="${linePath(times, row, x, y, lineGap(times)).d}"/>`).reverse().join('')}</svg><i hidden></i>
      ${ticks.map(v => `<small style="top:${y(v).toFixed(1)}%">${tick(v, digits)}</small>`).join('')}</div>
    <div class="own-axis">${marks.map(t => `<small style="left:${(x(t.value) / W * 100).toFixed(1)}%">${(long ? date : clock).format(t.value * 1000)}</small>`).join('')}</div>`;
  const plot = box.querySelector('.own-plot'), svg = plot.querySelector('svg'), line = plot.querySelector('i'), values = box.querySelector('.own-values');
  const show = i => {
    line.hidden = i == null;
    box.classList.toggle('is-moment', i != null);
    if (i != null) line.style.left = `${x(times[i]) / W * svg.clientWidth}px`;
    const texts = lines.map((l, n) => {
      const value = i == null ? '' : Number.isFinite(rows[n][i]) ? format(rows[n][i]) : '—';
      return `<span class="${l.tone}">${[l.label, value].filter(Boolean).join(' ')}</span>`;
    });
    values.innerHTML = (i == null ? '' : `<time>${(long ? moment : clock).format(times[i] * 1000)}</time> `) + texts.join(lines.length > 1 ? ' · ' : '');
  };
  const track = e => {
    const at = from + (e.clientX - svg.getBoundingClientRect().left) / svg.clientWidth * (to - from);
    show(times.reduce((best, t, i) => Math.abs(t - at) < Math.abs(times[best] - at) ? i : best, 0));
  };
  // After a touch the value stays until the next one somewhere else
  const clear = e => {
    if (plot.contains(e.target)) return;
    document.removeEventListener('pointerdown', clear);
    show(null);
  };
  plot.onpointermove = track;
  plot.onpointerdown = e => {
    track(e);
    if (e.pointerType !== 'mouse') document.addEventListener('pointerdown', clear);
  };
  plot.onpointerleave = e => { if (e.pointerType === 'mouse') show(null); };
  show(null);
}
