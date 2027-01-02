/**
 * Signals without the DOM: the signal now, navigation, chart range and what came of a signal.
 * A signal is { start, lit, end, side, level, best, … }. It is on from start to lit with pauses, then quiet,
 * and closed at end: when the score passes to the other side or after a day without the arrow.
 */
import { fixed } from './format.js';
import { arrowText, linePath, shortAge, strengthText, tone } from './series.js';

const dt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const stamp = t => t ? dt.format(t * 1000) : '—';

/** Under a chart that is older than its screen: its file did not come. */
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
export const lateText = t => `Not updated since ${Date.now() / 1000 - t < 86400 ? clock.format(t * 1000) : stamp(t)}`;

export const PERIODS = [
  { key: '24h', label: '24H', hours: 24 },
  { key: '3d', label: '3D', hours: 72 },
  { key: '7d', label: '7D', hours: 168 },
  { key: '30d', label: '30D', hours: 720 },
  { key: 'all', label: 'All', hours: 0 },
];

const UPDATE = 600; // Seconds between two readings
const WAIT = 12 * 3600; // Time for the first real move

/** Arrows with their age. A quiet signal is pale and says since when, unless there is little space. This is HTML. */
export function signalCell(s, now, short = false) {
  if (!s) return '<span class="text-muted">—</span>';
  if (!s.side) return '<span class="text-muted" title="No signal">–</span>';
  const level = s.side * (s.level || s.best), arrows = `<b class="${tone(s.side)}">${arrowText(level)}</b>`;
  if (!s.level) return `<span class="signal-cell pale" title="${strengthText(level)}, quiet now">${arrows} quiet${short ? '' : ` ${shortAge(now - s.lit)}`}</span>`;
  return `<span class="signal-cell" title="${strengthText(level)}">${arrows} ${now - s.started < UPDATE ? 'new' : shortAge(now - s.started)}</span>`;
}

/** The signal now in words. */
export function nowText(s, now) {
  if (!s) return 'Signals appear after the next update';
  if (s.level) return `${strengthText(s.side * s.level)} · ${now - s.started < UPDATE ? 'new' : `on for ${shortAge(now - s.started)}`}`;
  // A trade that begins now rarely pays, one that began with the arrow still gains while the signal is open
  if (s.side) return `Quiet for ${shortAge(now - s.lit)}. Too late to ${s.side > 0 ? 'buy now, hold if you did' : 'sell now, wait if you did'}`;
  const [side, best, end] = s.ended || [];
  return 'No signal' + (side ? `. The last one, ${arrowText(side * best)}, closed ${shortAge(now - end)} ago` : '');
}

/** Stretches of one level as [from, until, arrows]. A level holds until the next sample. */
export function zonesOf(times, levels, reach = () => 1800, gaps = null) {
  const out = [];
  let last = null;
  times.forEach((t, i) => {
    const next = times[i + 1], until = next - t <= reach(i + 1) && !gaps?.has(i + 1) ? next : t + UPDATE;
    if (last?.[1] === t && last[2] === levels[i]) last[1] = until;
    else if (levels[i]) out.push(last = [t, until, levels[i]]);
    else last = null;
  });
  return out;
}

/** When the arrow of a signal was on, as [from, until]. It was on at its start and at `lit` even when old samples between them are thinned. */
export const litOf = (s, zones, end) => [[s.start, s.start], [s.lit, s.lit],
  ...zones.filter(([from, until, level]) => level * s.side > 0 && until > s.start && from < (s.end ?? end))
    .map(([from, until]) => [Math.max(from, s.start), Math.min(until, s.end ?? end)])];

const median = a => a.sort((x, y) => x - y)[a.length >> 1];
const average = a => a.reduce((x, y) => x + y, 0) / a.length;

/**
 * Bid and Ask around the price, calm enough to read: the median of two hours, then the average of one.
 * The window is in time, so sparse old samples stay as they are.
 */
export function spreadBand(times, mids, ticks) {
  const around = (values, reach, pick) => {
    let a = 0, b = 0;
    return values.map((v, i) => {
      while (times[a] < times[i] - reach) a++;
      while (b < times.length && times[b] <= times[i] + reach) b++;
      return v === null ? null : pick(values.slice(a, b).filter(Number.isFinite));
    });
  };
  const side = sign => {
    const raw = mids.map((m, i) => Number.isFinite(m) && Number.isFinite(ticks[i]) ? m + sign * ticks[i] / 2000 : null);
    return around(around(raw, 3600, median), 1800, average);
  };
  return { bid: side(-1), ask: side(1) };
}

/** The spread of one sample in percent of its Bid, the same as next to Bid and Ask everywhere else. This is HTML. */
export function spreadText(mid, ticks) {
  const bid = mid - ticks / 2000;
  if (!Number.isFinite(mid) || !Number.isFinite(ticks) || bid <= 0) return '';
  const pct = ticks / 10 / bid;
  if (pct > 0 && pct < 0.005) return '&lt;0.01%';
  return (pct > 0 && pct < 0.095 ? pct.toFixed(2) : pct.toFixed(1)) + '%';
}

const HILLS = { 2: '#34d399', 1: '#1f7f63', '-1': '#9b4152', '-2': '#fb7185' };
let hillCount = 0;

/**
 * SVG of the score as hills up and down from `middle`. Grey without a signal, dim for a regular one, bright for
 * a strong one. The score is relative: a signal begins at 1, `line` draws this level.
 */
export function signalHills(times, scores, zones, { x, middle, half, reach, gaps, line = false }) {
  const top = Math.max(1.5, ...scores.filter(Number.isFinite).map(Math.abs));
  const { segments } = linePath(times, scores, x, () => 0, reach, gaps);
  const at = (i, sign) => `${x(times[i]).toFixed(1)} ${(middle - half * Math.max(0, scores[i] * sign) * sign / top).toFixed(1)}`;
  const area = sign => segments.filter(s => s.length > 1).map(s =>
    `M${x(times[s[0]]).toFixed(1)} ${middle}L${s.map(i => at(i, sign)).join('L')}L${x(times[s.at(-1)]).toFixed(1)} ${middle}Z`).join('');
  const id = `signal-hills-${++hillCount}`, first = times[0], last = times.at(-1);
  const rect = (from, to, color, opacity = 1) => `<rect x="${x(from).toFixed(1)}" width="${Math.max(0.6, x(to) - x(from)).toFixed(1)}" y="${middle - half}" height="${2 * half}" fill="${color}" opacity="${opacity}"/>`;
  return `<clipPath id="${id}"><path d="${area(1)}${area(-1)}"/></clipPath><g clip-path="url(#${id})">${rect(first, last, '#64748b', 0.42)}${
    zones.map(([from, until, level]) => rect(from, Math.min(last, until), HILLS[level])).join('')}</g>${
    line ? `<path d="${[1, -1].map(v => `M${x(first).toFixed(1)} ${(middle - v * half / top).toFixed(1)}H${x(last).toFixed(1)}`).join('')}" stroke="#fff" stroke-dasharray="2 4" opacity=".28"/>` : ''}`;
}

/** The signal of a moment. Links name its start, and a turn closes one signal at the start of the next. */
export const signalAt = (signals, t) => signals.findLast(s => s.start <= t && t <= (s.end ?? Infinity)) || null;

/** Steps by time, so a moment between two signals has neighbours too. */
export const stepSignal = (signals, t, direction) =>
  (direction < 0 ? signals.findLast(s => s.start < t) : signals.find(s => s.start > t)) || null;

export function signalCounter(signals, selected) {
  const n = signals.length, at = selected ? signals.findIndex(s => s.start === selected.start) : -1;
  return at >= 0 ? `Signal ${at + 1} / ${n}` : n ? `${n} signal${n === 1 ? '' : 's'}` : 'No signals';
}

/** Left edge of a chart of the last `hours`, or of the whole history. */
export const rangeStart = (labels, hours) => hours ? Math.max(labels[0], labels.at(-1) - hours * 3600) : labels[0];

/** Current range if the moment is at least an hour from its left edge, else the shortest that fits. */
export function periodFor(ts, end, current) {
  const fits = p => !p.hours || ts >= end - p.hours * 3600 + 3600;
  const now = PERIODS.find(p => p.key === current);
  return now && fits(now) ? now.key : PERIODS.find(fits).key;
}

/** Saved choices survive only when every field is still valid. */
export function readPref(prefs, key, rules) {
  const saved = prefs?.[key], out = {};
  for (const [field, [fallback, allowed]] of Object.entries(rules)) {
    out[field] = allowed.includes(saved?.[field]) ? saved[field] : fallback;
  }
  return out;
}

/** Room to profit: how much the price usually moves against the spread. */
export const ROOMS = ['Low', 'Medium', 'High'];
export const roomIcon = level => `<span class="room" role="img" aria-label="${ROOMS[level]}" title="Room to profit: ${ROOMS[level]}">${[0, 1, 2].map(i => `<i${i <= level ? ' class="on"' : ''}></i>`).join('')}</span>`;

// 0.47% must not read as 0.5%, the level that decides the result
const size = n => { const a = Math.abs(n); return (a && a < 0.095 ? a.toFixed(2) : a >= 0.45 && a < 0.5 ? (Math.floor(a * 100) / 100).toFixed(2) : fixed(a, 1)) + '%'; };
const flat = n => Math.abs(n) < 0.005;
const signed = n => (flat(n) ? '' : n > 0 ? '+' : '−') + size(flat(n) ? 0 : n);
export const spell = s => { const m = Math.round(s / 60); return m < 60 ? m + 'm' : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m`.replace(' 0m', '') : `${Math.floor(m / 1440)}d ${Math.floor(m / 60) % 24}h`.replace(' 0h', ''); };

/** A change of the price that is called "the same". */
export const same = n => Math.abs(n) < 0.05;

/** A change of the price in words with its colour, green when it went with the arrow. A minus would read as a loss. */
export const changeText = (move, side) => same(move) ? ['the same', ''] : [`${move > 0 ? 'up' : 'down'} ${size(move)}`, tone(move * side)];

/** The first move is only one side of the story: later the price can come back or even go as far to the other side. */
function laterOf(s) {
  const side = s.result === 'with' ? 1 : -1, now = s.last * side; // A plus is the side of the first move
  if (!Number.isFinite(s.last) || now > 0 && !same(now)) return '';
  if (now > -0.5) return s.end ? ', but was back by the close' : ', but is back now';
  return `, but ${s.end ? 'ended' : 'is now'} ${side > 0 ? 'against' : 'with'} it`;
}

/** Where the price went first, with its colour. */
export function outcomeOf(s) {
  // The price is between Bid and Ask, so it can show 0.5% when only one of them moved or a jump did not last
  const partly = (s.high >= 0.5 && s.high_at - s.start <= WAIT) || s.low <= -0.5;
  const after = s.moved ? ` after ${spell(s.moved - s.start)}${s.end && s.moved > s.end ? ', when it was already closed' : laterOf(s)}` : '';
  return {
    with: [`Went with the arrow${after}`, 'text-buy'],
    against: [`Went against the arrow${after}`, 'text-sell'],
    still: [partly ? 'Bid and Ask did not both move by 0.5% and hold it in 12 hours' : 'The price did not move by 0.5% in 12 hours', ''],
    open: [partly ? 'Bid and Ask have not both moved by 0.5% and held it yet, there are 12 hours for it' : 'No move by 0.5% yet, it has 12 hours for it', ''],
    lost: ['Price data has a gap here, so this signal is not counted', ''],
  }[s.result] || ['Signal details unavailable', ''];
}

/** The best and the worst price for the arrow while the signal was open, as [label, words]. */
export function extremesOf(s) {
  if (![s.high, s.low].every(Number.isFinite)) return [];
  const way = (n, better) => flat(n) ? `never ${better * s.side > 0 ? 'above' : 'below'} the start` : `${n * s.side > 0 ? 'up' : 'down'} ${size(n)}`;
  return [['Best on the way', way(s.high, 1) + (s.high_at ? ` after ${spell(s.high_at - s.start)}` : '')], ['Worst on the way', way(s.low, -1)]];
}

/** Place of the next update after a moment, the first one a player could use. -1 in a gap and among old thinned samples. */
export function updateAfter(times, t) {
  const i = times.findIndex(x => x > t);
  return i >= 0 && times[i] - t < 1800 ? i : -1;
}

/**
 * The two points a signal is counted between, as [time, price]: the update after its start and the update after its
 * close, or the newest one so far. The price at the start itself is another one, a percent from it would not fit.
 */
export function countedOf(s, times, mids) {
  const a = updateAfter(times, s.start), newest = times.length - 1;
  let z = s.end && s.end < times[newest] ? updateAfter(times, s.end) : newest;
  while (z > a && !Number.isFinite(mids[z])) z--;
  if (!Number.isFinite(s.last) || a < 0 || z <= a || !(mids[a] > 0)) return null;
  // The server cuts a jump that has not lasted for two updates from the result, the line ends on the same price
  let low = mids[a], high = low;
  for (let i = a + 1; i <= z; i++) {
    const pair = [mids[i - 1], mids[i]];
    if (!pair.every(Number.isFinite)) continue;
    high = Math.max(high, Math.min(...pair));
    low = Math.min(low, Math.max(...pair));
  }
  const last = Math.max(low, Math.min(high, mids[z]));
  // Among old thinned samples the prices of the result can be missing, then there is no line
  return Math.abs(100 * s.side * (last / mids[a] - 1) - s.last) < 0.011 ? [[times[a], mids[a]], [times[z], last]] : null;
}

/**
 * The prices of a trade that waited for the close, Ask and Bid of the same two updates. `ticks` is the spread in steps
 * of 0.001. Null when Bid stood above Ask for a moment: the trade counts the worse of them, the chart does not have it.
 */
export function dealOf(s, times, mids, ticks) {
  if (!s.end || !Number.isFinite(s.trip) || !ticks) return null;
  const [a, z] = [[s.start, s.side], [s.end, -s.side]].map(([t, side]) => {
    const i = updateAfter(times, t);
    return Math.round(1000 * mids[i] + side * ticks[i] / 2) / 1000;
  });
  return Math.abs(100 * s.side * (z / a - 1) - s.trip) < 0.011 ? [a, z] : null;
}

/** That trade: [what was done, how it ended, colour]. This is HTML. Null when the signal is not closed. */
export function tradeOf(s, deal = null) {
  if (!Number.isFinite(s.trip)) return null;
  const up = s.side > 0, [a, z] = (deal || []).map(price => `<b class="sig-price">${price.toFixed(3)}</b>`);
  const what = !deal ? `${up ? 'Bought at the start, sold' : 'Sold at the start, bought back'} at the close, after the spread`
    : up ? `Bought at Ask ${a}, sold at Bid ${z}` : `Sold at Bid ${a}, bought back at Ask ${z}`;
  return [what, signed(s.trip), tone(flat(s.trip) ? 0 : s.trip)];
}

/**
 * The same question asked at every moment while the arrow was on: did the price go with it first?
 * `parts` are stretches of the bar in percent. State 1 it did, 0 it did not, 2 is not known, 3 is a pause.
 */
export function momentsOf(s, now) {
  const { runs } = s, length = (s.lit - s.start + UPDATE) / 60; // The last reading holds until the next one
  if (!Array.isArray(runs) || runs.length % 2 || runs.some((n, i) => !Number.isInteger(n) || n < 0 || (i % 2 ? n > 3 : i ? n < runs[i - 2] : n))) return null;
  const at = i => i < runs.length ? Math.min(100, 100 * runs[i] / length) : 100, parts = [], sum = [0, 0, 0, 0];
  for (let i = 0; i < runs.length; i += 2) {
    const part = { state: runs[i + 1], left: at(i), width: at(i + 2) - at(i) };
    parts.push(part);
    sum[part.state] += part.width;
  }
  const known = sum[0] + sum[1];
  return known ? { share: sum[1] / known, open: sum[2] > 0 && now - s.lit < WAIT + 3600, parts } : null;
}
