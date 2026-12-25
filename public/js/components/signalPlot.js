import { buildLinearTimeTicks } from '../utils/format.js';
import { lineGap, linePath, niceTicks, priceDomain, tierArrow, tierWord, midText } from '../utils/series.js';
import { phaseAt, phaseOf, phasesOf, signalHills, spreadBand, startAt, stamp, strongStarts, zonesOf } from '../utils/signals.js';
import { spreadRow } from '../contracts.js';

const ok = Number.isFinite;
const hue = sign => sign > 0 ? '#34d399' : '#fb7185';
const px = n => n.toFixed(1);
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const hour = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const LANE = 54, DATES = 18, TOP = 6, SPACE = 8;
const ARROWS = 24; // Room for one pair of arrows, px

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

/**
 * Price on top, signal below, one time axis. The size comes from the element, so the
 * page decides how tall the chart is and full screen simply gives it more room.
 *
 * onCursor gets the sample under the cursor, onSelect gets the start of a tapped phase.
 */
export function signalPlot(root, data, code, horizon, hours, { selected = null, onCursor, onSelect } = {}) {
  const row = data.items[code], all = data.labels, key = horizon.slice(0, -1);
  root._plot?.destroy();
  if (!row || !all.length) { root.textContent = 'No observations'; return null; }
  const end = all.at(-1), from = hours ? Math.max(all[0], end - hours * 3600) : all[0];
  const start = lower(all, from), times = all.slice(start), last = times.length - 1;
  const cut = name => row[name]?.slice(start) || [];
  const mids = cut('mid'), scores = cut('s' + key), tiers = cut('t' + key);
  const gaps = new Set(data.gaps.map(i => i - start));
  const reach = lineGap(times);
  const marks = row['m' + key] || [];
  const zones = row['z' + key] || zonesOf(all, row['t' + key], new Set(data.gaps));
  const phases = phasesOf(zones);
  const ticks = spreadRow(row, all.length)?.slice(start), band = ticks && spreadBand(times, mids, ticks);
  const domain = priceDomain(band ? [...mids, ...band.bid, ...band.ask] : mids);
  let cursor = last, moved = false, size = '', geo = null, svg = null, hidden = false;

  const home = () => {
    if (!selected || selected[0] < from) return last;
    const i = lower(times, selected[0]);
    return Math.min(last, i);
  };

  function draw() {
    const w = Math.max(200, root.clientWidth), height = Math.max(150, root.clientHeight);
    size = w + 'x' + height;
    const narrow = w < 520;
    const { ticks: levels, digits } = domain ? niceTicks(...domain, narrow ? 3 : 4) : { ticks: [], digits: 2 };
    const gutter = Math.max(40, 8 + 6.4 * Math.max(0, ...levels.map(t => t.toFixed(digits).length)));
    const left = 2, right = w - gutter, bottom = height - DATES - LANE - SPACE, middle = height - DATES - LANE / 2;
    const x = t => left + (right - left) * (t - from) / Math.max(1, end - from);
    const y = v => TOP + (bottom - TOP) * (domain[1] - v) / (domain[1] - domain[0]);
    const price = domain ? linePath(times, mids, x, y, reach, gaps) : { d: '', dots: [] };
    const stretch = (a, b) => `x="${px(x(Math.max(from, a)))}" width="${px(Math.max(1, x(Math.max(from, b)) - x(Math.max(from, a))))}"`;
    const dates = buildLinearTimeTicks(from, end, narrow ? 4 : 7).map(t => t.value)
      .filter(t => x(t) > left + 14 && x(t) < right - 8);
    const strong = zones.filter(z => Math.abs(z[2]) === 2 && z[1] >= from);
    // Arrows stand on the price where a strong signal began, the longest ones first when they do not all fit
    const arrows = [];
    for (const s of strongStarts(zones, row['m' + key], phases, from).sort((a, b) => b.length - a.length)) {
      // Old samples are thinned, so the signal keeps its own price
      const mid = ok(s.mid) ? s.mid : mids[lower(times, s.ts)], at = Math.min(right - 10, Math.max(left + 10, x(s.ts)));
      if (!ok(mid) || arrows.some(other => Math.abs(other.at - at) < ARROWS)) continue;
      const level = y(mid), above = level - 10, below = level + 20;
      const under = s.tier > 0 ? below < bottom : above < 12;
      arrows.push({ at, x: x(s.ts), y: level, tier: s.tier, text: under ? below : above });
    }
    const spread = band && domain ? spreadShape(times, band, x, y, reach, gaps) : '';
    const label = end - from <= 26 * 3600 ? hour : day;
    geo = { x, y, left, right, bottom, middle, width: w, height };
    root.innerHTML = `<svg class="signal-plot" viewBox="0 0 ${w} ${height}" width="${w}" height="${height}" role="slider" tabindex="0"
        aria-label="Price and signal over time" aria-valuemin="0" aria-valuemax="${last}">
      ${strong.map(z => `<rect ${stretch(z[0], z[1])} y="0" height="${bottom}" fill="${hue(z[2])}" opacity=".13"/>`).join('')}
      <rect data-hover y="0" height="${height - DATES}" fill="#beb6ff" opacity=".1" width="0"/>
      <rect data-phase y="0" height="${height - DATES}" fill="#beb6ff" opacity=".14" width="0"/>
      ${levels.map(t => `<path d="M${left} ${px(y(t))}H${right}" stroke="#fff" opacity=".07"/><text x="${w}" y="${px(y(t) + 4)}" text-anchor="end">${t.toFixed(digits)}</text>`).join('')}
      <path d="M${left} ${middle}H${right}" stroke="#fff" opacity=".22"/>
      ${signalHills(times, scores, zones, { x, middle, half: LANE / 2 - 1, reach, gaps })}
      <text x="${w}" y="${middle + 4}" text-anchor="end">signal</text>
      ${spread}
      <path d="${price.d}" fill="none" stroke="#e6eefc" stroke-width="1.7" stroke-linejoin="round"/>
      ${price.dots.map(([a, b]) => `<circle cx="${px(a)}" cy="${px(b)}" r="2" fill="#e6eefc"/>`).join('')}
      ${arrows.map(a => `<circle cx="${px(a.x)}" cy="${px(a.y)}" r="3.5" fill="#0d121d" stroke="${hue(a.tier)}" stroke-width="2"/>
        <text class="${a.tier > 0 ? 'up' : 'down'}" x="${px(a.at)}" y="${px(a.text)}" text-anchor="middle">${tierArrow(a.tier)}</text>`).join('')}
      ${domain ? '' : `<text x="${(left + right) / 2}" y="${bottom / 2}" text-anchor="middle">No price data in this range</text>`}
      ${dates.map(t => `<text x="${px(x(t))}" y="${height - 4}" text-anchor="middle">${label.format(t * 1000)}</text>`).join('')}
      <path data-pick stroke="#a5b4fc" stroke-dasharray="4 3" pointer-events="none"/>
      <circle data-pick-dot r="4.5" fill="#0d121d" stroke="#a5b4fc" stroke-width="2" pointer-events="none" visibility="hidden"/>
      <path data-cursor stroke="#d6deef" opacity=".55" pointer-events="none"/>
      <circle data-cursor-dot r="3" fill="#e6eefc" pointer-events="none" visibility="hidden"/></svg>`;
    svg = root.firstElementChild;
    bind();
    mark();
    show(cursor, hidden);
  }

  const paint = (name, phase) => {
    const rect = svg.querySelector(`[data-${name}]`);
    const seen = phase && phase.to >= from;
    rect.setAttribute('x', seen ? px(geo.x(Math.max(from, phase.from))) : 0);
    rect.setAttribute('width', seen ? px(Math.max(2, geo.x(phase.to) - geo.x(Math.max(from, phase.from)))) : 0);
  };

  function mark() {
    const seen = selected && selected[0] >= from;
    paint('phase', seen ? phaseOf(phases, selected) : null);
    svg.querySelector('[data-pick]').setAttribute('d', seen ? `M${px(geo.x(selected[0]))} 0V${geo.height - DATES}` : '');
    const dot = svg.querySelector('[data-pick-dot]'), priced = seen && domain && ok(selected[3]);
    dot.setAttribute('visibility', priced ? 'visible' : 'hidden');
    if (priced) { dot.setAttribute('cx', px(geo.x(selected[0]))); dot.setAttribute('cy', px(geo.y(selected[3]))); }
  }

  /** `quiet` keeps the crosshair off the resting position. */
  function show(i, quiet = false, at = null) {
    cursor = Math.max(0, Math.min(last, i));
    hidden = quiet;
    const ts = at ?? times[cursor], missing = at != null || !ok(mids[cursor]);
    svg.querySelector('[data-cursor]').setAttribute('d', quiet ? '' : `M${px(geo.x(ts))} 0V${geo.height - DATES}`);
    const dot = svg.querySelector('[data-cursor-dot]');
    dot.setAttribute('visibility', quiet || missing || !domain ? 'hidden' : 'visible');
    if (!missing && domain) { dot.setAttribute('cx', px(geo.x(ts))); dot.setAttribute('cy', px(geo.y(mids[cursor]))); }
    const tier = missing ? null : tiers[cursor];
    svg.setAttribute('aria-valuenow', cursor);
    svg.setAttribute('aria-valuetext', stamp(ts) + (missing ? ', no data at this time' : `, price ${midText(mids[cursor])}, ${ok(tier) ? tierWord(tier) : 'no signal data'}`));
    onCursor?.({ ts, missing, mid: missing ? null : mids[cursor], ticks: missing ? null : ticks?.[cursor], tier, index: cursor, live: cursor === last && at == null });
  }

  const rest = () => { const i = home(); show(i, true); };
  const timeAt = e => {
    const box = svg.getBoundingClientRect();
    const share = ((e.clientX - box.left) * geo.width / box.width - geo.left) / (geo.right - geo.left);
    return from + Math.max(0, Math.min(1, share)) * (end - from);
  };
  const startNear = t => {
    const phase = phaseAt(phases, t), found = phase && startAt(marks, t);
    return found && Math.sign(found[2]) === phase.sign ? found : null;
  };

  function bind() {
    let downX = 0;
    const track = e => {
      const t = timeAt(e);
      let i = Math.min(last, lower(times, t));
      if (i && t - times[i - 1] < times[i] - t) i--;
      // Between two samples that no line joins there is nothing to read.
      const far = Math.abs(t - times[i]) > 900 && i + (t > times[i]) <= last &&
        times[i + (t > times[i])] - times[i + (t > times[i]) - 1] > reach(i + (t > times[i]));
      show(i, false, far ? t : null);
      const phase = onSelect && e.pointerType === 'mouse' && startNear(t) ? phaseAt(phases, t) : null;
      svg.style.cursor = phase ? 'pointer' : '';
      paint('hover', phase);
    };
    svg.onpointerdown = e => { downX = e.clientX; moved = false; track(e); };
    svg.onpointermove = e => { if (Math.abs(e.clientX - downX) > 8) moved = e.buttons > 0 || moved; track(e); };
    svg.onpointerleave = e => { if (e.pointerType === 'mouse') { paint('hover', null); rest(); } };
    svg.onclick = e => {
      if (!onSelect || moved) return;
      const pick = startNear(timeAt(e));
      if (pick) onSelect(pick);
    };
    svg.ondblclick = rest;
    svg.onkeydown = e => {
      const i = { ArrowLeft: cursor - 1, ArrowRight: cursor + 1, Home: 0, End: last }[e.key];
      if (i !== undefined) { e.preventDefault(); show(i); }
      else if (e.key === 'Escape' && !hidden) { e.preventDefault(); e.stopPropagation(); rest(); }
      else if (e.key === 'Enter' && onSelect) {
        const pick = startNear(times[cursor]);
        if (pick) onSelect(pick);
      }
    };
  }

  cursor = home();
  hidden = true;
  draw();
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    if (!root.isConnected) return;
    if (root.clientWidth && size !== Math.max(200, root.clientWidth) + 'x' + Math.max(150, root.clientHeight)) draw();
  }) : null;
  observer?.observe(root);
  return root._plot = {
    marks, phases, from, end,
    cursorTime: () => hidden && !selected ? Infinity : times[cursor],
    select(next) { selected = next; mark(); rest(); },
    goTo(ts) { const i = Math.min(last, lower(times, ts)); show(i, false, times[i] === ts ? null : ts); },
    focus() { svg.focus({ preventScroll: true }); },
    destroy() { observer?.disconnect(); root._plot = null; },
  };
}
