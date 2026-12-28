import { escapeHtml } from '../utils/format.js';
import { tone } from '../utils/series.js';

/** What the score is made of. The server sends a share for each of these names, craft and raw items have different ones. */
const FACTORS = {
  level: ['Buy pressure', 'Share of bids near the best price, now and over the last 40 minutes. More bids than similar items usually have lean up.'],
  top: ['Best bid against best ask', 'The money in the best bid against the best ask, over the last 40 minutes. A larger bid leans up.'],
  thin: ['Best orders vs usual', 'The best orders against their usual size. A small best ask is bought out quickly and leans up, a small best bid leans down.'],
  race: ['Walls against trades', 'How long the orders near the price last against the trades of the last 3 and 24 hours. When the asks run out first, it leans up.'],
  quiet: ['Pressure while price stands', 'Buy pressure counts more the longer the price has not moved.'],
  own: ['Pressure vs usual', 'Buy pressure against its own last 3 and 7 days. Above usual leans up.'],
  slope: ['Near vs deep orders', 'Buy pressure near the best price against buy pressure deeper in the book. More demand near the price leans up.'],
  racez: ['Walls against trades', 'How long the orders near the price last against the trades of the last 3 and 24 hours, compared with what is usual for this item. When the asks run out sooner, it leans up.'],
  people: ['Buyers vs sellers', 'How many different players buy and sell, over 6 and 24 hours, against what is usual for this item. More buyers lean up.'],
  back: ['Price vs 7-day average', 'Distance from the 7-day average price. Far above leans down, far below leans up.'],
  pflow: ['Orders and trades agree', 'Counts only when both the orders and the trades of the last 3 hours lean to one side more than usual.'],
};
const FULL = 0.5; // This share fills the whole half of a bar
const signed = n => (n >= 0.005 ? '+' : n <= -0.005 ? '−' : '') + Math.abs(n).toFixed(2);

/** The file has a chance only for a score that is large enough. If there is still no arrow, the chance was too small. */
function rule(s) {
  if (!s.level && Number.isFinite(s.chance)) {
    return `Large enough for an arrow, but the chance of a 0.5% move within 6 hours is only ${s.chance}%. An arrow needs 20%.`;
  }
  if (s.side && !s.level) return 'An arrow lights up again beyond ±1.00, at 0 the signal closes.';
  return `An arrow lights up beyond ±1.00${Number.isFinite(s.stays) ? ` and stays on beyond ±${s.stays.toFixed(2)}` : ''}.`;
}

/** The score of a signal and the bars that add up to it. Empty when the file does not have them. */
export function signalWhy(s) {
  const parts = Object.entries(s?.why || {}).filter(([name, value]) => FACTORS[name] && Number.isFinite(value));
  if (!parts.length || !Number.isFinite(s.score)) return '';
  const bars = parts.map(([name, value]) => {
    const [label, tip] = FACTORS[name], shown = Math.abs(value) < 0.005 ? 0 : value;
    return `<div class="factor-bar-row has-popover" tabindex="0" data-stop-prop="1">
      <div class="factor-bar-label"><span>${label}</span></div>
      <div class="factor-bar-track"><div class="factor-bar-mid"></div>
        <div class="factor-bar-fill ${shown < 0 ? 'neg' : 'pos'}" style="width:${Math.min(50, 50 * Math.abs(shown) / FULL).toFixed(1)}%"></div></div>
      <div class="factor-bar-contrib mono ${tone(shown)}">${signed(shown)}</div>
      <div class="factor-popover" role="tooltip">${escapeHtml(tip)}</div></div>`;
  }).join('');
  return `<p class="why-score">Score <b class="${tone(s.score)}">${signed(s.score)}</b>. ${rule(s)}</p><div class="factor-bars-list">${bars}</div>`;
}
