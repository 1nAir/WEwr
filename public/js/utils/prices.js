/**
 * Where the trades happened. Up to 12 prices stay as they are. A longer list becomes about 10 round ranges
 * over the middle 98% of the volume, the rest goes to `below` and `above`, so one odd trade cannot flatten the picture.
 * Rows go from the highest price to the lowest: { from, to, step, share } in percent, `from === to` for a single price.
 */
export function priceBins(profile) {
  const rows = (profile || []).filter(r => r.units > 0).sort((a, b) => a.price - b.price);
  const total = rows.reduce((sum, r) => sum + r.units, 0);
  if (!total) return [];
  if (rows.length <= 12) return rows.map(r => ({ from: r.price, to: r.price, step: 0, share: (r.units / total) * 100 })).reverse();
  const at = part => {
    let sum = 0;
    return rows.find(r => (sum += r.units) >= total * part - 1e-9).price;
  };
  const low = at(0.01), high = at(0.99), raw = Math.max(0.001, (high - low) / 10);
  const power = 10 ** Math.floor(Math.log10(raw) + 1e-9);
  const step = [1, 2, 5, 10].map(n => n * power).find(n => n >= raw - 1e-9);
  // Whole numbers of steps: sums of 0.001 would drift away from the real prices.
  const index = price => Math.floor(price / step + 1e-6), first = index(low), last = index(high);
  const single = step < 0.00101;
  const bins = Array.from({ length: last - first + 1 }, (_, i) => ({ from: (first + i) * step, to: (first + i + (single ? 0 : 1)) * step, step, share: 0 }));
  const below = { to: first * step, step, share: 0 }, above = { from: (last + (single ? 0 : 1)) * step, step, share: 0 };
  for (const r of rows) {
    const i = index(r.price) - first;
    (i < 0 ? below : bins[i] || above).share += (r.units / total) * 100;
  }
  return [above, ...bins.reverse(), below].filter(b => b.share > 0 || (b.from != null && b.to != null));
}

/**
 * "8.38–8.39": as many digits as the step needs, up to the last price inside, so neighbours never share a price.
 * A single price keeps all three digits.
 */
export function binLabel({ from, to, step }) {
  let digits = !step ? 3 : Math.min(3, Math.max(step >= 1 ? 0 : 2, -Math.floor(Math.log10(step) + 1e-6)));
  // A step of one last digit would leave "8.38–8.38"
  if (from !== to && digits < 3 && step < 1.5 * 10 ** -digits) digits++;
  const text = n => n.toFixed(digits);
  if (from == null) return `under ${text(to)}`;
  if (to == null) return `${text(from)}+`;
  return from === to ? text(from) : `${text(from)}–${text(to - 10 ** -digits)}`;
}
