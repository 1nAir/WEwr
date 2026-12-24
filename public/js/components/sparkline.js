/**
 * Renders a crisp SVG 7-Day Mini-Sparkline inside expanded item drawers.
 * Supports 1 or 2 series (e.g. Min ₿/PP & Max ₿/PP, or Buy Depth & Sell Depth).
 */
export function renderSparklineSvg({
  labels = [],
  seriesA = [],
  seriesB = null,
  colorA = '#10b981',
  colorB = '#38bdf8',
  width = 160,
  height = 40,
}) {
  const cleanA = (seriesA || []).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);
  const cleanB = (seriesB || []).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);

  const allVals = [...cleanA, ...cleanB];
  if (allVals.length < 2) {
    return `<div class="text-muted mono" style="font-size:max(11px,0.7rem)">Collecting 7d trend...</div>`;
  }

  let minVal = Math.min(...allVals);
  let maxVal = Math.max(...allVals);
  if (minVal === maxVal) {
    minVal *= 0.98;
    maxVal *= 1.02 || 1;
  }
  const range = maxVal - minVal || 1;
  const padY = 4;
  const usableH = height - padY * 2;

  function line(series, color, dashed = false) {
    let path = '', start = true;
    for (const [i,v] of (series || []).entries()) {
      if (!Number.isFinite(v)) {
        start = true;
        continue;
      }
      const ratio = labels.length === series.length && labels.at(-1)>labels[0]
        ? (labels[i]-labels[0])/(labels.at(-1)-labels[0]) : i/Math.max(1,series.length-1);
      const y = padY + usableH - ((v-minVal)/range)*usableH;
      path += `${start?'M':'L'}${(ratio*width).toFixed(2)} ${y.toFixed(2)} `;
      start = false;
    }
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="1.7" stroke-dasharray="${dashed?'3 2':'none'}"/>`;
  }
  return `<svg class="sparkline-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
    ${line(seriesA,colorA)}${line(seriesB,colorB,true)}</svg>`;
}
