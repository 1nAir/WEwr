/**
 * Numeric, Currency, Percentage & Relative Time Formatters.
 */

export function formatPrice(val, decimals = 3) {
  const n = Number(val);
  if (!Number.isFinite(n) || n === 0) return '—';
  return n.toFixed(Math.min(decimals, 3));
}

export function formatPPPrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(3);
}

export function formatInt(val) {
  const n = Math.round(Number(val) || 0);
  return n.toLocaleString('en-US');
}

export function formatMoney(val, decimals = 2) {
  const n = Number(val) || 0;
  // Drop noisy fractional decimals on large ₿ amounts (>= 1,000 ₿)
  const effectiveDecimals = Math.abs(n) >= 1000 ? 0 : decimals;
  return n.toLocaleString('en-US', {
    minimumFractionDigits: effectiveDecimals,
    maximumFractionDigits: effectiveDecimals,
  });
}

export function formatBtcShort(val) {
  const n = Number(val) || 0;
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (abs >= 1e5) return `${Math.round(n / 1e3)}K`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return Math.round(n).toLocaleString('en-US');
}

export function formatCompact(val, decimals = 1) {
  const n = Number(val) || 0;
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(decimals)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(decimals)}M`;
  if (abs >= 1e4) return `${(n / 1e3).toFixed(decimals)}K`;
  if (Number.isInteger(n)) return n.toLocaleString('en-US');
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** On a phone the decimal stays only where it tells something: 5.5M, but 427K and 120M. */
export const formatVolume = (val, narrow) => formatCompact(val, narrow && (val >= 1e8 || (val >= 1e5 && val < 1e6)) ? 0 : 1);

/** An axis label must say its exact value: 1.25M, where the short form would round it to 1.3M. */
export function exactText(text, val) {
  const found = /[\d,.]+/.exec(text), scale = { K: 1e3, M: 1e6, B: 1e9 }[text[found?.index + found?.[0].length]] || 1;
  const exact = Math.abs(val) / scale;
  if (!found || Math.abs(Number(found[0].replaceAll(',', '')) - exact) <= exact * 1e-6) return text;
  return text.replace(found[0], String(Number(exact.toPrecision(6))));
}

export function formatPct(val, decimals = 1) {
  const n = Number(val) || 0;
  return `${n.toFixed(decimals)}%`;
}

export function formatSpreadPct(bid, ask, fallbackPct = null) {
  const b = Number(bid);
  const a = Number(ask);
  let pct = null;
  if (bid !== null && ask !== null && Number.isFinite(b) && Number.isFinite(a) && b > 0 && a > 0) {
    // Bid and Ask are read separately, so Bid can end up above Ask. That is no spread, not a negative one.
    pct = (Math.max(0, a - b) / b) * 100;
  } else if (fallbackPct !== null && fallbackPct !== undefined && Number.isFinite(Number(fallbackPct))) {
    pct = Number(fallbackPct);
  }
  return pct === null ? '—' : `${pct.toFixed(2)}%`;
}

export function timeAgo(unixSeconds) {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return '—';
  const ts = unixSeconds > 1e12 ? Math.floor(unixSeconds / 1000) : unixSeconds;
  const now = Math.floor(Date.now() / 1000);
  // Handle synthetic/future test timestamps gracefully
  const diff = Math.max(0, now - ts);
  if (diff < 60) return 'just now';
  const mins = Math.floor(diff / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m ago` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function formatIsoShort(isoStr) {
  if (!isoStr) return '';
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return '';
  }
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Renders full item name on desktop and short name (from config.py) on mobile (<= 768px).
 */
export function renderItemName(meta) {
  const full = escapeHtml(meta?.name || '');
  const short = escapeHtml(meta?.short || meta?.name || '');
  if (full === short) return `<span>${full}</span>`;
  return `<span class="item-name-full">${full}</span><span class="item-name-short">${short}</span>`;
}

export function formatDateShort(dateStr) {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-');
  if (parts.length < 3) return dateStr;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const m = parseInt(parts[1], 10) - 1;
  const d = parseInt(parts[2], 10);
  return `${d} ${months[m] || parts[1]}`;
}

export function formatDateRange(startStr, endStr) {
  if (!startStr || !endStr) return '';
  if (startStr === endStr) return formatDateShort(startStr);
  const s = formatDateShort(startStr);
  const e = formatDateShort(endStr);
  const [day, month] = s.split(' ');
  return month === e.split(' ')[1] ? `${day}–${e}` : `${s} – ${e}`;
}

/**
 * Generates clean, human-aligned Unix-second ticks for a linear Chart.js X-axis
 * snapped to local clock hours (<1d) or local midnights (>=1d).
 */
export function buildLinearTimeTicks(xMin, xMax, maxTicks = 7) {
  if (!Number.isFinite(xMin) || !Number.isFinite(xMax)) return [];
  if (xMax <= xMin) return [{ value: xMin }];

  const span = xMax - xMin;
  const targetMax = Math.max(2, maxTicks);
  const steps =
    span <= 26 * 3600
      ? [1800, 3600, 2 * 3600, 3 * 3600, 4 * 3600, 6 * 3600, 12 * 3600]
      : [86400, 2 * 86400, 3 * 86400, 5 * 86400, 7 * 86400, 10 * 86400, 14 * 86400, 30 * 86400];
  const step =
    steps.find((s) => span / s <= targetMax) ||
    Math.ceil(span / targetMax / 86400) * 86400;

  const ticks = [];
  if (step < 86400) {
    // Snap to local timezone clock multiples of `step` seconds
    const d0 = new Date(xMin * 1000);
    const localMidnight = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()).getTime() / 1000;
    const offset = xMin - localMidnight;
    let cur = localMidnight + Math.ceil(offset / step) * step;
    while (cur <= xMax + 1) {
      if (cur >= xMin - 1) ticks.push({ value: cur });
      cur += step;
    }
  } else {
    const stepDays = Math.max(1, Math.round(step / 86400));
    const d0 = new Date(xMin * 1000);
    const cur = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate());
    if (cur.getTime() / 1000 < xMin) {
      cur.setDate(cur.getDate() + 1);
    }
    while (cur.getTime() / 1000 <= xMax + 1) {
      ticks.push({ value: Math.floor(cur.getTime() / 1000) });
      cur.setDate(cur.getDate() + stepDays);
    }
  }

  if (ticks.length < 2) {
    return [{ value: xMin }, { value: xMax }];
  }
  return ticks;
}

/** toFixed() makes 0.9 of 0.95, because the computer keeps 0.95 a little smaller. Here it is 1.0 as on paper. */
export const fixed = (n, digits) => (Math.sign(n) * Math.round(Math.abs(n) * 10 ** digits + 1e-9) / 10 ** digits).toFixed(digits);

/** ₿ a day: a small sum keeps one decimal, so it does not read as nothing. */
export const formatDay = n => Math.abs(n) < 100 ? fixed(n, 1) : formatInt(n);

/** "+0.20%", "−5.1%", "0.0%" */
export function delta(n, digits = 2) {
  if (!Number.isFinite(n)) return '—';
  const size = fixed(Math.abs(n), digits);
  return `${!Number(size) ? '' : n > 0 ? '+' : '−'}${size}%`;
}
/**
 * Digits of the whole part of a typed or copied number: "1,250" and "1 250" are "1250", "300,7" is "300".
 * The last point or comma stands for thousands when three digits follow it, and before it are up to three digits or more
 * marks of the same kind. Any other one begins a fraction: "1,000.000" is "1000", "1250.500" is "1250", "0.500" is "0".
 */
export function wholePart(text) {
  const number = text.replace(/[^\d.,]/g, ''), at = Math.max(number.lastIndexOf('.'), number.lastIndexOf(','));
  if (at < 0) return number;
  const before = number.slice(0, at), [mark, other] = number[at] === '.' ? '.,' : ',.';
  const thousands = number.length - at === 4 && !before.includes(other) && (before.length < 4 || before.includes(mark)) && /[1-9]/.test(before);
  return (thousands ? number : before).replace(/\D/g, '');
}
export const pct = n => Number.isFinite(n) ? n + '%' : '—';
