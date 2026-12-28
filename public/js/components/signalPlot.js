import { buildLinearTimeTicks, escapeHtml } from '../utils/format.js';
import { arrowText, lineGap, linePath, midText, niceTicks, priceDomain, strengthText } from '../utils/series.js';
import { countedOf, litOf, rangeStart, same, signalAt, signalHills, spreadBand, stamp, updateAfter, zonesOf } from '../utils/signals.js';
import { signalsOf, spreadRow } from '../contracts.js';

const ok = Number.isFinite;
const hue = side => side > 0 ? '#34d399' : '#fb7185';
const px = n => n.toFixed(1);
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const hour = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const LANE = 54, DATES = 18, TOP = 6, SPACE = 8;
const ARROW = 8, ARROW_SPACE = 8; // Width of one arrow and the space around a group of them, px

function lower(a, t) {
  let l = 0, r = a.length;
  while (l < r) { const m = (l + r) >> 1; if (a[m] < t) l = m + 1; else r = m; }
  return l;
}

/** Between Bid and Ask: a faint fill, Ask red and Bid green like everywhere else. */
function spreadShape(times, { bid, ask }, x, y, reach, gaps) {
  const top = linePath(times, ask, x, y, reach, gaps), bottom = linePath(times, bid, x, y, reach, gaps);
  const at = (values, i) => `${px(x(times[i]))} ${px(y(values[i]))}`;
  const area = top.segments.filter(s => s.length > 1).map(s =>
    `M${s.map(i => at(ask, i)).join('L')}L${[...s].reverse().map(i => at(bid, i)).join('L')}Z`).join('');
  const edge = (d, color) => `<path d="${d}" fill="none" stroke="${color}" stroke-linejoin="round" opacity=".65"/>`;
  return `<g data-spread><path d="${area}" fill="#cbd5e1" opacity=".07"/>${edge(top.d, '#fb7185')}${edge(bottom.d, '#34d399')}</g>`;
}

/** Where the price came to while the signal was open: green with the arrow, red against it, grey when it is the same. */
function lineShape(points, last, x, y) {
  const [a, b] = points.map(([t, v]) => [px(x(t)), px(y(v))]), d = `M${a}L${b}`, color = same(last) ? '#9fb0cc' : hue(last);
  return `<path d="${d}" stroke="#0d121d" stroke-width="5" opacity=".7"/><path d="${d}" stroke="${color}" stroke-width="2.4" stroke-dasharray="7 4"/>
    <circle cx="${b[0]}" cy="${b[1]}" r="4.5" fill="#0d121d" stroke="${color}" stroke-width="2"/>`;
}

/**
 * Price on top, the score of the signal below, one time axis. The size comes from the element, so the
 * page decides how tall the chart is and full screen simply gives it more room.
 *
 * onCursor gets the sample under the cursor, onSelect gets a tapped signal. `rest` is true while nobody
 * points at the chart, then onCursor gets the selected signal and its line: the two points its percent is counted between.
 * Fresh data in the same place keep the focus and the cursor at its time, or at the left edge when that time is not on the chart any more.
 */
export function signalPlot(root, data, code, hours, { selected = null, onCursor, onSelect } = {}) {
  const row = data.items[code], all = data.labels, old = root._plot;
  const held = old?.code === code && old.hours === hours ? old.held() : null;
  old?.destroy();
  if (!row || !all.length) { root.textContent = 'No observations'; return null; }
  const end = all.at(-1), from = rangeStart(all, hours);
  const start = lower(all, from), times = all.slice(start), last = times.length - 1;
  const cut = name => row[name]?.slice(start) || [];
  const mids = cut('mid'), scores = cut('s'), levels = cut('t');
  const gaps = new Set(data.gaps.map(i => i - start)), reach = lineGap(times);
  const signals = signalsOf(data, code).filter(s => (s.end ?? end) >= from);
  const zones = zonesOf(times, levels, reach, gaps);
  const ticks = spreadRow(row, all.length)?.slice(start), band = ticks && spreadBand(times, mids, ticks);
  const domain = priceDomain(band ? [...mids, ...band.bid, ...band.ask] : mids);
  let cursor = last, moved = false, size = '', geo = null, svg = null, hidden = false, moment = null, line = null;

  // Everything about a signal is counted from the update after its start, so its circle stands there
  const begin = s => {
    const i = updateAfter(times, s.start);
    // Without that update the signal keeps its own price: old samples are thinned
    return i >= 0 && ok(mids[i]) ? [times[i], mids[i]] : [s.start, ok(s.price) ? s.price : mids[lower(times, s.start)]];
  };
  const home = () => selected ? Math.min(last, lower(times, selected.start)) : last;
  const nearest = t => {
    const i = Math.min(last, lower(times, t));
    return i && t - times[i - 1] < times[i] - t ? i - 1 : i;
  };

  function draw() {
    const w = Math.max(200, root.clientWidth), height = Math.max(150, root.clientHeight);
    size = w + 'x' + height;
    const narrow = w < 520;
    const { ticks: steps, digits } = domain ? niceTicks(...domain, narrow ? 3 : 4) : { ticks: [], digits: 2 };
    const gutter = Math.max(40, 8 + 6.4 * Math.max(0, ...steps.map(t => t.toFixed(digits).length)));
    const left = 2, right = w - gutter, bottom = height - DATES - LANE - SPACE, middle = height - DATES - LANE / 2;
    const x = t => left + (right - left) * (t - from) / Math.max(1, end - from);
    const y = v => TOP + (bottom - TOP) * (domain[1] - v) / (domain[1] - domain[0]);
    const price = domain ? linePath(times, mids, x, y, reach, gaps) : { d: '', dots: [] };
    const dates = buildLinearTimeTicks(from, end, narrow ? 4 : 7).map(t => t.value)
      .filter(t => x(t) > left + 14 && x(t) < right - 8);
    // The whole signal is faint, and on top of that bright while its arrow was on: a pause stays faint
    const cover = (spans, side, opacity) => `<path d="${spans.filter(([, b]) => b >= from).map(([a, b]) => {
      const l = x(Math.max(from, a));
      return `M${px(l)} 0H${px(Math.max(l + 1, x(b)))}V${bottom}H${px(l)}Z`;
    }).join('')}" fill="${hue(side)}" opacity="${opacity}"/>`;
    const behind = signals.map(s => cover([[s.start, s.end ?? end]], s.side, 0.05) + cover(litOf(s, zones, end), s.side, 0.09)).join('');
    // Arrows stand on the price a signal is counted from, the strongest and then the longest first when they do not all fit
    const arrows = [];
    for (const s of signals.filter(s => s.start >= from).sort((a, b) => b.level - a.level || b.lit - b.start - a.lit + a.start)) {
      const [when, mid] = begin(s), wide = ARROW * s.level + ARROW_SPACE;
      const at = Math.min(right - wide / 2, Math.max(left + wide / 2, x(when)));
      if (!ok(mid) || !domain || arrows.some(other => Math.abs(other.at - at) < (other.wide + wide) / 2)) continue;
      const level = y(mid), above = level - 10, below = level + 20;
      const under = s.side > 0 ? below < bottom : above < 12;
      arrows.push({ at, wide, x: x(when), y: level, side: s.side, text: under ? below : above, label: arrowText(s.side * s.level) });
    }
    const spread = band && domain ? spreadShape(times, band, x, y, reach, gaps) : '';
    const label = end - from <= 26 * 3600 ? hour : day;
    geo = { x, y, left, right, bottom, middle, width: w, height };
    const focused = root.contains(document.activeElement);
    root.innerHTML = `<svg class="signal-plot" data-plot="${escapeHtml(code)}" viewBox="0 0 ${w} ${height}" width="${w}" height="${height}" role="slider" tabindex="0"
        aria-label="Price and signal over time" aria-valuemin="0" aria-valuemax="${last}">
      ${behind}
      <rect data-hover y="0" height="${height - DATES}" fill="#beb6ff" opacity=".1" width="0"/>
      <rect data-chosen y="0" height="${height - DATES}" fill="#beb6ff" opacity=".14" width="0"/>
      ${steps.map(t => `<path d="M${left} ${px(y(t))}H${right}" stroke="#fff" opacity=".07"/><text x="${w}" y="${px(y(t) + 4)}" text-anchor="end">${t.toFixed(digits)}</text>`).join('')}
      <path d="M${left} ${middle}H${right}" stroke="#fff" opacity=".22"/>
      ${scores.length ? signalHills(times, scores, zones, { x, middle, half: LANE / 2 - 1, reach, gaps, line: true }) : ''}
      <text x="${w}" y="${middle + 4}" text-anchor="end">signal</text>
      ${spread}
      <path d="${price.d}" fill="none" stroke="#e6eefc" stroke-width="1.7" stroke-linejoin="round"/>
      ${price.dots.map(([a, b]) => `<circle cx="${px(a)}" cy="${px(b)}" r="2" fill="#e6eefc"/>`).join('')}
      ${arrows.map(a => `<circle cx="${px(a.x)}" cy="${px(a.y)}" r="3.5" fill="#0d121d" stroke="${hue(a.side)}" stroke-width="2"/>
        <text class="${a.side > 0 ? 'up' : 'down'}" x="${px(a.at)}" y="${px(a.text)}" text-anchor="middle">${a.label}</text>`).join('')}
      ${domain ? '' : `<text x="${(left + right) / 2}" y="${bottom / 2}" text-anchor="middle">No price data in this range</text>`}
      ${dates.map(t => `<text x="${px(x(t))}" y="${height - 4}" text-anchor="middle">${label.format(t * 1000)}</text>`).join('')}
      <path data-pick stroke="#a5b4fc" stroke-dasharray="4 3" pointer-events="none"/>
      <svg data-line width="${w}" height="${bottom + SPACE}" pointer-events="none"></svg>
      <circle data-pick-dot r="4.5" fill="#0d121d" stroke="#a5b4fc" stroke-width="2" pointer-events="none" visibility="hidden"/>
      <path data-cursor stroke="#d6deef" opacity=".55" pointer-events="none"/>
      <circle data-cursor-dot r="3" fill="#e6eefc" pointer-events="none" visibility="hidden"/></svg>`;
    svg = root.firstElementChild;
    if (focused) svg.focus({ preventScroll: true });
    bind();
    mark();
    show(cursor, hidden, moment); // Another size of the window does not move it
  }

  const paint = (name, s) => {
    const rect = svg.querySelector(`[data-${name}]`), until = s ? s.end ?? end : 0, seen = until >= from;
    rect.setAttribute('x', seen ? px(geo.x(Math.max(from, s.start))) : 0);
    rect.setAttribute('width', seen ? px(Math.max(2, geo.x(until) - geo.x(Math.max(from, s.start)))) : 0);
  };

  function mark() {
    const seen = selected && selected.start >= from, [when, mid] = seen ? begin(selected) : [];
    paint('chosen', selected);
    svg.querySelector('[data-pick]').setAttribute('d', seen ? `M${px(geo.x(when))} 0V${geo.height - DATES}` : '');
    const dot = svg.querySelector('[data-pick-dot]'), priced = seen && domain && ok(mid);
    dot.setAttribute('visibility', priced ? 'visible' : 'hidden');
    if (priced) { dot.setAttribute('cx', px(geo.x(when))); dot.setAttribute('cy', px(geo.y(mid))); }
    line = selected && countedOf(selected, all, row.mid || []);
    svg.querySelector('[data-line]').innerHTML = line && domain ? lineShape(line, selected.last, geo.x, geo.y) : '';
  }

  /** `quiet` keeps the crosshair off the resting position. */
  function show(i, quiet = false, at = null) {
    cursor = Math.max(0, Math.min(last, i));
    hidden = quiet;
    moment = at;
    // At rest it is the selected signal. Its start can be missing here: the range begins later or old samples are thinned
    const own = quiet && selected && selected.start !== times[cursor] ? selected : null;
    const ts = own?.start ?? at ?? times[cursor], mid = own ? own.price : at == null ? mids[cursor] : null, missing = !ok(mid);
    svg.querySelector('[data-cursor]').setAttribute('d', quiet ? '' : `M${px(geo.x(ts))} 0V${geo.height - DATES}`);
    const dot = svg.querySelector('[data-cursor-dot]');
    dot.setAttribute('visibility', quiet || missing || !domain ? 'hidden' : 'visible');
    if (!missing && domain) { dot.setAttribute('cx', px(geo.x(ts))); dot.setAttribute('cy', px(geo.y(mid))); }
    const level = own ? own.side * own.level : missing ? null : levels[cursor] ?? null;
    // Quiet, but not closed: the signal still waits for its arrow
    const waits = level === 0 ? signalAt(signals.filter(s => ts < (s.end ?? Infinity)), ts) : null;
    svg.setAttribute('aria-valuenow', cursor);
    svg.setAttribute('aria-valuetext', stamp(ts) + (missing ? ', no data at this time' : `, price ${midText(mid)}, ${waits ? 'quiet signal' : strengthText(level)}`));
    onCursor?.({ ts, missing, mid: missing ? null : mid, ticks: missing || own ? null : ticks?.[cursor], level, waits, index: cursor, live: cursor === last && at == null, rest: quiet, line });
  }

  const rest = () => { const i = home(); show(i, true); };
  const timeAt = e => {
    const box = svg.getBoundingClientRect();
    const share = ((e.clientX - box.left) * geo.width / box.width - geo.left) / (geo.right - geo.left);
    return from + Math.max(0, Math.min(1, share)) * (end - from);
  };

  function bind() {
    let downX = 0;
    const track = e => {
      const t = timeAt(e), i = nearest(t);
      // Between two samples that no line joins there is nothing to read.
      const far = Math.abs(t - times[i]) > 900 && i + (t > times[i]) <= last &&
        times[i + (t > times[i])] - times[i + (t > times[i]) - 1] > reach(i + (t > times[i]));
      show(i, false, far ? t : null);
      const over = onSelect && e.pointerType === 'mouse' ? signalAt(signals, t) : null;
      svg.style.cursor = over ? 'pointer' : '';
      paint('hover', over);
    };
    svg.onpointerdown = e => { downX = e.clientX; moved = false; track(e); };
    svg.onpointermove = e => { if (Math.abs(e.clientX - downX) > 8) moved = e.buttons > 0 || moved; track(e); };
    svg.onpointerleave = e => { if (e.pointerType === 'mouse') { paint('hover', null); rest(); } };
    svg.onclick = e => {
      if (!onSelect || moved) return;
      const pick = signalAt(signals, timeAt(e));
      if (pick) onSelect(pick);
    };
    svg.ondblclick = rest;
    svg.onkeydown = e => {
      const i = { ArrowLeft: cursor - 1, ArrowRight: cursor + 1, Home: 0, End: last }[e.key];
      if (i !== undefined) { e.preventDefault(); show(i); }
      else if (e.key === 'Escape' && !hidden) { e.preventDefault(); e.stopPropagation(); rest(); }
      else if (e.key === 'Enter' && onSelect && !(hidden && selected)) { // At rest it is the selected signal already
        const pick = signalAt(signals, times[cursor]);
        if (pick) onSelect(pick);
      }
    };
  }

  cursor = held ? nearest(held.ts) : home();
  hidden = !held;
  if (held?.moment >= from) moment = held.moment;
  draw();
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    if (!root.isConnected) return;
    if (root.clientWidth && size !== Math.max(200, root.clientWidth) + 'x' + Math.max(150, root.clientHeight)) draw();
  }) : null;
  observer?.observe(root);
  return root._plot = {
    signals, from, end, code, hours, resumed: !!held,
    held: () => hidden ? null : { ts: moment ?? times[cursor], moment },
    cursorTime: () => hidden && !selected ? Infinity : times[cursor],
    select(next) { selected = next; mark(); rest(); },
    goTo(ts) { const i = Math.min(last, lower(times, ts)); show(i, false, times[i] === ts ? null : ts); },
    focus() { svg.focus({ preventScroll: true }); },
    destroy() { observer?.disconnect(); root._plot = null; },
  };
}
