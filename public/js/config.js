/**
 * Declarative Configuration & Extensible Section Registry for Wealthrate v2.0.
 * To add a new top-level section in the future (e.g. Companies after game patch),
 * simply register it in NAV_SECTIONS.
 */
export const NAV_SECTIONS = [
  {
    id: 'profitability',
    label: 'Profitability',
    dataSlice: 'profitability.json',
    historySlice: 'profitability_history.json',
  },
  {
    id: 'market',
    label: 'Market',
    subtabs: ['orderbook', 'trades', 'leaderboards'],
  },
  {
    id: 'analytics', label: 'Analytics', subtabs: ['signals','results','events'],
  },
  {
    id: 'companies',
    label: 'Companies',
    subtabs: ['items', 'countries'],
    dataSlice: 'companies.json',
    historySlice: 'companies_history.json',
  },
];

export const GUIDE_TITLES = {
  profitability: 'Profitability Guide',
  orderbook: 'Order Book Guide',
  trades: 'Trades Guide',
  leaderboards: 'Leaderboards Guide',
  favorites: 'My Market',
  signals: 'Signals Guide',
  results: 'Results Guide',
  events: 'Events Guide',
  companies: 'Companies Guide',
};

export const GUIDE_CONTENT = {
  profitability: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:max(11px,0.83rem)">
      <div><strong class="text-pp">Min ₿/PP (Fast Trade)</strong> — Net profit per 1 PP when buying raw materials from Top-3 Sell orders (Ask) and selling product into Top-3 Buy orders (Bid).</div>
      <div><strong class="text-buy">Max ₿/PP (Own Orders)</strong> — Net profit per 1 PP when buying raw materials via Top-3 Buy orders (Bid) and selling product via Top-3 Sell orders (Ask).</div>
      <div><strong class="text-btc">24h Price Forecast (↑↑ / ↑ / • / ↓ / ↓↓)</strong> — Directional price pressure forecast combining Buy Pressure against its last 72 hours, 24h order flow, 7-day mean reversion, 3-day company production change (ΔPP/hr), and relative margin. Open any row for the factors, or <strong>Analytics → Signals</strong> for the 6h signal, walls and volume.</div>
    </div>
  `,
  orderbook: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:max(11px,0.83rem)">
      <div><strong class="text-buy">⚖️ Buy Pressure (%)</strong> — Distance-weighted Order Book Imbalance (<code>H = 1%</code> half-life from Best Bid / Best Ask). Orders near the spread carry the highest weight (<code>0% → 100%</code>, <code>1% → 50%</code>, <code>2% → 25%</code>), measuring near-term buying vs selling pressure.</div>
      <div><strong class="text-buy">🟢 Buy Depth (Bids)</strong> — Active buy orders sorted by total ₿ locked on the market. Select any price row to simulate selling into buy orders down to that price.</div>
      <div><strong class="text-sell">🔴 Sell Depth (Asks)</strong> — Active sell orders sorted by total PP listed on the market. Select any price row to simulate buying out the market up to that price.</div>
      <div class="text-muted" style="font-size:max(11px,0.78rem)">Extreme orders (≥2x Ask or &lt;0.5x Bid) are grouped at the bottom of the ladder.</div>
    </div>
  `,
  trades: `<p>24h rolls with the scan. 7D and 30D use complete UTC days. Changes compare equal windows only when both are available. PP excludes cases. Switch to pcs to compare all items.</p>
    <div style="display:flex;flex-direction:column;gap:8px;font-size:max(11px,0.83rem)">
      <div><strong>VWAP (₿)</strong> — Volume-Weighted Average Price (<code>Total ₿ Turnover ÷ Total Units</code>).</div>
      <div><strong class="text-btc">★ POC</strong> — Point of Control: the price tier with the largest traded volume.</div>
    </div>
  `,
  leaderboards: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:max(11px,0.83rem)">
      <div><strong class="text-pp">Live Sell / Live Buy</strong> — Top-25 holders of active market orders right now.</div>
      <div><strong class="text-btc">Top Buyers / Top Sellers (₿)</strong> — Top-25 traders by completed trade volume (₿) for the selected time window.</div>
    </div>
  `,
  favorites: `<p>Each card shows the price, its change over the chosen range and how both signals lean. Open a card for the chart, buy pressure and the time needed to clear the walls. Bid is what buyers offer now, Ask is what sellers want. Your choice of items stays on this device.</p>`,
  signals: `<p>Arrows show where the order book and production lean. One arrow is a regular signal, two are strong. The time next to them is how long that level has held. 6h is for timing an order, 24h for the day ahead. Vol 1h compares the last hour with the daily average. Open an item to see why.</p>
    <details class="guide-formulas"><summary>Formulas</summary>
      <div><strong>24h signal</strong>: Buy Pressure against its last 72 hours, 24h order flow, distance from the 7-day average, 3-day production change and relative margin.</div>
      <div><strong>6h signal</strong>: Buy Pressure (<code>H = 1%</code>), Depth balance (<code>H = 1%</code> minus <code>H = 5%</code>), Buy Pressure against its last 72 hours and 6h order flow.</div>
      <div><strong>Buy Pressure</strong>: share of bids in the order book. An order loses half its weight for each 1% away from the best price.</div>
      <div><strong>Wall</strong>: orders near the best price, half weight for each 2% (<code>H = 2%</code>). Time to clear divides the wall by the average hourly volume of the last 24 hours.</div>
      <div><strong>Hot volume</strong>: the last hour is at least 3× the average and at least 5,000 ₿.</div>
      <div>Each factor is compared with its 30-day group average. Cases and Scraps have no production data, so their 24h signal is less reliable.</div>
    </details>`,
  results: `<p>For every past signal we check which came first: a move with it or against it. The white mark shows what the same items usually do at any time. Green well above the mark means the signal helped. Spread and execution are not included, so this is not profit.</p>
    <details class="guide-formulas"><summary>Formulas</summary>
      <div>The start is Mid, halfway between Bid and Ask, at the first arrow. Strong starts at the first double arrow and is counted separately, so both windows may overlap.</div>
      <div>The window is 6 or 24 hours. The first recorded price beyond the chosen threshold decides the outcome. Signals with a gap in price data are left out.</div>
      <div><strong>Usually</strong>: the same check started every hour, with or without a signal, weighted by how many signals each item had.</div>
    </details>`,
  events: `<p>Signal changes over the last 24 hours. Important shows strong signals, their end, reversals, new signals that lasted, and volume spikes. Every change shows each arrow change.</p>
    <details class="guide-formulas"><summary>Formulas</summary>
      <div>A new regular signal is important when it held for an hour or is still the latest change for that item and model.</div>
      <div>A volume spike means the last hour was at least 3× the 24h hourly average and at least 5,000 ₿.</div>
    </details>`,
  companies: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:max(11px,0.83rem)">
      <div><strong>Scope</strong> — Includes all active (non-disabled) companies owned by players of <strong>Level 15+</strong>.</div>
      <div><strong class="text-pp">Output (PP/hr)</strong> — Hourly production in Production Points (<code>Automated Engine + Employees</code>).</div>
      <div><strong class="text-btc">Wages (₿/hr)</strong> — Hourly payroll paid to Employees and Managers.</div>
      <div><strong class="text-buy">Tax (₿/hr)</strong> — Hourly tax collected from payrolls (<code>Emp Wages × Inc Tax % + Mgr Wages × Mgr Tax %</code>).</div>
    </div>
  `,
};
