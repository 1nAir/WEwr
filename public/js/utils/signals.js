/**
 * Signal history without the DOM: phases, navigation, chart range and the text of a result.
 * A mark is [ts, kind, tier, mid]. Kinds: 0 Regular, 1 Strong, 2 level change, 3 faded.
 */
import { linePath, shortAge, tierWord } from './series.js';
import { momentRow } from '../contracts.js';

const dt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const stamp = t => t ? dt.format(t * 1000) : '—';

export const PERIODS = [
  { key: '24h', label: '24H', hours: 24 },
  { key: '3d', label: '3D', hours: 72 },
  { key: '7d', label: '7D', hours: 168 },
  { key: '30d', label: '30D', hours: 720 },
  { key: 'all', label: 'All', hours: 0 },
];

/** Stretches of one direction, joined across regular and strong levels. */
export function phasesOf(zones) {
  const out = [];
  for (const [from, to, tier] of zones) {
    if (!tier) continue;
    const last = out.at(-1), sign = Math.sign(tier);
    if (last && last.sign === sign && from - last.to <= 1800) last.to = to;
    else out.push({ from, to, sign });
  }
  return out;
}

/** The watchlist file has levels only, so its zones are rebuilt from them. */
export function zonesOf(times, tiers, gaps = new Set()) {
  const out = [];
  for (let i = 0; i < times.length; i++) {
    const t = tiers[i];
    if (!t) continue;
    if (i && t === tiers[i - 1] && !gaps.has(i) && times[i] - times[i - 1] <= 1800) out.at(-1)[1] = times[i];
    else out.push([times[i], times[i], t]);
  }
  return out;
}

/**
 * Where each strong signal began, and how long its longest strong stretch was. A level that drops to one arrow
 * and comes back is still the same signal. Without marks (null) the phases tell signals apart, and with marks
 * a stretch that has none is left out: its beginning is not known.
 */
export function strongStarts(zones, marks, phases, from) {
  const starts = marks?.filter(m => m[1] === 1), found = new Map();
  for (const [a, b, tier] of zones) {
    if (Math.abs(tier) !== 2) continue;
    const phase = phases.find(p => a >= p.from && a <= p.to);
    const mark = starts?.findLast(m => m[0] <= a && m[0] >= (phase?.from ?? a)), key = starts ? mark?.[0] : phase?.from;
    if (key == null) continue;
    const known = found.get(key);
    if (known) known.length = Math.max(known.length, b - a);
    else found.set(key, { ts: starts ? key : a, tier, length: b - a, mid: mark?.[3] });
  }
  return [...found.values()].filter(s => s.ts >= from);
}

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

/** The spread of one sample in percent, next to its price. This is HTML. */
export function spreadText(mid, ticks) {
  if (!Number.isFinite(mid) || !Number.isFinite(ticks) || mid <= 0) return '';
  const pct = ticks / 10 / mid;
  if (pct > 0 && pct < 0.005) return ' · spread &lt;0.01%';
  return ` · spread ${pct > 0 && pct < 0.095 ? pct.toFixed(2) : pct.toFixed(1)}%`;
}

const STRENGTH = { 2: '#34d399', 1: '#1f7f63', '-1': '#9b4152', '-2': '#fb7185' };
let hillCount = 0;

/**
 * SVG of the score as hills up and down from `middle`. The colour is the level at that time:
 * grey without a signal, dim for a regular one, bright for a strong one.
 */
export function signalHills(times, scores, zones, { x, middle, half, reach, gaps }) {
  const top = Math.max(1.5, ...scores.filter(Number.isFinite).map(Math.abs));
  const { segments } = linePath(times, scores, x, () => 0, reach, gaps);
  const at = (i, sign) => `${x(times[i]).toFixed(1)} ${(middle - half * Math.max(0, scores[i] * sign) * sign / top).toFixed(1)}`;
  const area = sign => segments.filter(s => s.length > 1).map(s =>
    `M${x(times[s[0]]).toFixed(1)} ${middle}L${s.map(i => at(i, sign)).join('L')}L${x(times[s.at(-1)]).toFixed(1)} ${middle}Z`).join('');
  const id = `signal-hills-${++hillCount}`, first = times[0], last = times.at(-1);
  // A level holds until the next sample, ten minutes later
  const rect = (from, to, color, opacity = 1) => `<rect x="${x(from).toFixed(1)}" width="${Math.max(0.6, x(to) - x(from)).toFixed(1)}" y="${middle - half}" height="${2 * half}" fill="${color}" opacity="${opacity}"/>`;
  return `<clipPath id="${id}"><path d="${area(1)}${area(-1)}"/></clipPath><g clip-path="url(#${id})">${rect(first, last, '#64748b', 0.42)}${
    zones.filter(z => STRENGTH[z[2]] && z[1] >= first).map(z => rect(Math.max(first, z[0]), Math.min(last, z[1] + 600), STRENGTH[z[2]])).join('')}</g>`;
}

export const phaseAt = (phases, t) => phases.find(p => t >= p.from && t <= p.to + 600) || null;

/** The phase a mark belongs to. A fade is recorded one sample after its phase. */
export const phaseOf = (phases, mark) => !mark ? null : mark[1] === 3
  ? phases.findLast(p => p.to < mark[0] && mark[0] - p.to <= 1800) || null
  : phases.find(p => mark[0] >= p.from && mark[0] <= p.to) || null;

/**
 * The signal that is open at this moment, Strong first. It walks back through the marks,
 * because one signal can span a stretch without scores that splits its phase.
 */
export function startAt(marks, t = Infinity) {
  let found = null;
  for (let i = marks.length - 1; i >= 0; i--) {
    const [ts, kind, tier] = marks[i];
    if (ts > t) continue;
    if (kind === 3) break;
    if (kind === 2) continue;
    if (found && Math.sign(found[2]) !== Math.sign(tier)) break;
    if (kind === 1) return marks[i];
    found ||= marks[i];
  }
  return found;
}

/** Marks that the arrows walk through. Without any strong signal they fall back to regular ones. */
export function signalList(marks, from, all = false) {
  const seen = marks.filter(m => m[0] >= from);
  if (all) return { name: 'All', list: seen.filter(m => m[1] !== 2) };
  const strong = seen.filter(m => m[1] === 1);
  return strong.length ? { name: 'Strong', list: strong } : { name: 'Regular', list: seen.filter(m => m[1] === 0) };
}

/** Steps by time, so a mark outside the list still has neighbours in it. */
export const stepSignal = (list, ts, direction) =>
  (direction < 0 ? list.findLast(m => m[0] < ts) : list.find(m => m[0] > ts)) || null;

export function signalCounter({ name, list }, selected) {
  if (!list.length) return 'No signals';
  const at = selected ? list.findIndex(m => m[0] === selected[0] && m[1] === selected[1]) : -1;
  return `${name} · ${at < 0 ? '–' : at + 1} / ${list.length}`;
}

export function findMark(marks, ts) {
  for (const kind of [1, 0, 3, 2]) {
    const mark = marks.find(m => m[0] === ts && m[1] === kind);
    if (mark) return mark;
  }
  return null;
}

/** Current range if the moment is at least an hour from its left edge, else the shortest that fits. */
export function periodFor(ts, end, current) {
  const fits = p => !p.hours || ts >= end - p.hours * 3600 + 3600;
  const now = PERIODS.find(p => p.key === current);
  return now && fits(now) ? now.key : PERIODS.find(fits).key;
}

/** How long the current direction and level have held. */
export function levelText(f) {
  if (!Number.isInteger(f?.tier)) return 'No data';
  const held = shortAge(f.tier_age_sec, f.tier_age_lower_bound);
  if (!f.tier) return `Neutral for ${held}` + (f.prev_tier ? `, was ${tierWord(f.prev_tier).toLowerCase()}` : '');
  const known = Number.isFinite(f.dir_age_sec) && f.dir_age_sec > f.tier_age_sec;
  if (!known) return `${tierWord(f.tier)} for ${held}`;
  return `${f.tier > 0 ? 'Bullish' : 'Bearish'} for ${shortAge(f.dir_age_sec, f.dir_age_lower_bound)}, ` +
    (Math.abs(f.tier) === 2 ? `strong for ${held}` : 'no longer strong');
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
const size = n => { const a = Math.abs(n); return (a && a < 0.095 ? a.toFixed(2) : a >= 0.45 && a < 0.5 ? (Math.floor(a * 100) / 100).toFixed(2) : a.toFixed(1)) + '%'; };
const flat = n => Math.abs(n) < 0.005;
const spell = s => { const m = Math.round(s / 60); return m < 60 ? m + 'm' : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m`.replace(' 0m', '') : `${Math.floor(m / 1440)}d ${Math.floor(m / 60) % 24}h`.replace(' 0h', ''); };

/** Fields of a verdict in signal_performance.json, moves in percent, a plus is with the signal. */
export function verdictOf(row) {
  const v = row[15];
  if (!Array.isArray(v) || v.length !== 9) return null;
  const [result, best, bestAt, before, net, worst, last, faded, until] = v;
  return { result, best, bestAt, before, net, worst, last, faded, until };
}

/**
 * Trades started at any moment while the signal was on. A moment counts once its whole window is over.
 * `parts` are stretches of the bar in percent, state 1 paid, 0 did not, 2 is not known.
 */
export function momentsOf(row, now) {
  const m = momentRow(row[16]), v = verdictOf(row);
  if (!m || !v) return null;
  const [paid, known, runs] = m, from = row[0], to = v.faded ?? now, length = Math.max(1, to - from);
  const at = i => i < runs.length ? Math.min(100, 6000 * runs[i] / length) : 100;
  const parts = [];
  for (let i = 0; i < runs.length; i += 2) parts.push({ state: runs[i + 1], left: at(i), width: at(i + 2) - at(i) });
  return { share: paid / known, paid: paid * 2 >= known, on: v.faded == null, open: !v.until || v.until > now, from, to, parts };
}

/** Two plain sentences and a colour for one row of signal_performance.json with its verdict. */
export function describeSignal(row, horizon, now = Infinity) {
  const [t, kind, tier] = row, title = `${tierWord(tier)} · ${stamp(t)}`;
  const say = (outcome, tone = '', path = '') => ({ title, outcome, tone, path });
  if (kind === 'chg') return say('Signal strength changed. Results are tracked from the first signal');
  const v = verdictOf(row);
  if (!v) return say('The result appears after the next update');
  if (v.result === 'missing') return say('Price data has a gap in this window, so this signal is not counted');
  const up = tier > 0, ahead = up ? 'rose' : 'fell', back = up ? 'fell' : 'rose';
  const [outcome, tone] = {
    worked: [`Worked: price ${ahead} ${size(v.best)}, ${size(v.net ?? 0)} after the spread`, 'text-buy'],
    right: [`Right direction, but ${v.net > 0 ? `only ${size(v.net)} after` : 'less than'} the spread: price ${ahead} ${size(v.best)}`, 'text-soft'],
    against: [`Did not work: price ${back} ${size(v.worst)}`, 'text-sell'],
    flat: ['Price stayed within ±0.5%', ''],
    open: [v.faded ? `Faded, judged until ${stamp(v.until)}` : 'Still on, too early to judge', ''],
  }[v.result] || ['Signal details unavailable', ''];
  const parts = [];
  if (v.result === 'worked' || v.result === 'right') {
    parts.push(`${up ? 'Highest' : 'Lowest'} after ${spell(v.bestAt - t)}.`);
    if (v.before <= -0.5) parts.push(`Before that it ${back} ${size(v.before)}.`);
  } else {
    parts.push(flat(v.best) ? `It never ${up ? 'went up' : 'went down'}.` : `At best it ${ahead} ${size(v.best)}.`);
    if (v.result === 'open' && !flat(v.worst)) parts.push(`At worst it ${back} ${size(v.worst)}.`);
  }
  const place = flat(v.last) ? 'at the starting price' : `${size(v.last)} ${(v.last > 0) === up ? 'above' : 'below'} the start`;
  if (!v.until) parts.push(`Now ${place}${v.result === 'worked' ? ', the signal is still on' : ''}.`);
  else parts.push(v.until > now ? `Now ${place}.` : `${horizon} after the signal faded: ${place}.`);
  return say(outcome, tone, parts.join(' '));
}

/** Rows to show for a mark. A fade can close a regular and a strong signal at once. */
export function rowsFor(rows, mark, marks) {
  const [ts, kind] = mark;
  if (kind !== 3) return rows.filter(r => r[0] === ts);
  const closed = rows.filter(r => r[4] === ts && r[5] === 'neutral' && r[1] !== 'chg');
  if (closed.length) return closed;
  // The window ended before the signal did, so the row stops at the window.
  const start = startAt(marks, ts - 1);
  return start ? rows.filter(r => r[0] === start[0] && r[1] !== 'chg') : [];
}
