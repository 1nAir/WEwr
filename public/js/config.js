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
  analytics: 'Analytics & Forecast Guide',
  companies: 'Companies Guide',
};

export const GUIDE_CONTENT = {
  profitability: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:0.83rem">
      <div><strong class="text-pp">Min ₿/PP (Fast Trade)</strong> — Net profit per 1 PP when buying raw materials from Top-3 Sell orders (Ask) and selling product into Top-3 Buy orders (Bid).</div>
      <div><strong class="text-buy">Max ₿/PP (Own Orders)</strong> — Net profit per 1 PP when buying raw materials via Top-3 Buy orders (Bid) and selling product via Top-3 Sell orders (Ask).</div>
      <div><strong class="text-btc">24h Price Forecast (↑↑ / ↑ / • / ↓ / ↓↓)</strong> — Directional price pressure forecast combining 72h Buy Pressure Z-Score, 24h Order Flow Imbalance, 7-day mean reversion, 3-day company production change (ΔPP/hr), and relative margin. Select any row to inspect the factor breakdown, or open <strong>Analytics → Signals</strong> for 6h timing, wall sizes, and volume anomalies.</div>
    </div>
  `,
  orderbook: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:0.83rem">
      <div><strong class="text-buy">⚖️ Buy Pressure (%)</strong> — Distance-weighted Order Book Imbalance (<code>H = 1%</code> half-life from Best Bid / Best Ask). Orders near the spread carry the highest weight (<code>0% → 100%</code>, <code>1% → 50%</code>, <code>2% → 25%</code>), measuring near-term buying vs selling pressure.</div>
      <div><strong class="text-buy">🟢 Buy Depth (Bids)</strong> — Active buy orders sorted by total ₿ locked on the market. Select any price row to simulate selling into buy orders down to that price.</div>
      <div><strong class="text-sell">🔴 Sell Depth (Asks)</strong> — Active sell orders sorted by total PP listed on the market. Select any price row to simulate buying out the market up to that price.</div>
      <div class="text-muted" style="font-size:0.78rem">Extreme orders (≥2x Ask or &lt;0.5x Bid) are grouped at the bottom of the ladder.</div>
    </div>
  `,
  trades: `<p>24h rolls with the scan. 7D and 30D use complete UTC days. Changes compare equal windows only when both are available. PP excludes cases. Switch to pcs to compare all items.</p>
    <div style="display:flex;flex-direction:column;gap:8px;font-size:0.83rem">
      <div><strong>VWAP (₿)</strong> — Volume-Weighted Average Price (<code>Total ₿ Turnover ÷ Total Units</code>).</div>
      <div><strong class="text-btc">★ POC</strong> — Point of Control: the price tier with the largest traded volume.</div>
    </div>
  `,
  leaderboards: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:0.83rem">
      <div><strong class="text-pp">Live Sell / Live Buy</strong> — Top-25 holders of active market orders right now.</div>
      <div><strong class="text-btc">Top Buyers / Top Sellers (₿)</strong> — Top-25 traders by completed trade volume (₿) for the selected time window.</div>
    </div>
  `,
  favorites: `<p>Watch items from a drawer or Edit favorites. Your choices stay on this device. Bid is the price offered to buy from you, Ask the price to buy now. Differences from VWAP compare quotes to trades.</p>`,
  analytics: `<p>Signals sort by absolute score. Results count the first signal after Neutral or a reversal. Match follows the signal, Flat stays within ±0.001%. The first valid quote from the target through 20 minutes later determines the outcome. Events cover the latest 24 hours.</p>
    <div style="display:flex;flex-direction:column;gap:8px;font-size:0.83rem">
      <div><strong class="text-buy">24h Forecast (Primary Directional Signal)</strong> — Combines near-book structure (<code>72h Buy Pressure Z</code>, <code>24h OFI</code>) with production fundamentals (<code>7d Mean Reversion</code>, <code>3d ΔPP/hr</code>, <code>Relative Margin</code>).</div>
      <div><strong class="text-pp">6h Timing (Tactical Filter)</strong> — Short-term order-book pressure (<code>Buy Pressure H=1%</code>, <code>H1–H5 Slope</code>, <code>72h Z-Score</code>, <code>6h OFI</code>). Best used for limit-order placement and avoiding entries against near-term flow.</div>
      <div><strong class="text-btc">🔥 Hot Vol &amp; Taker 1h%</strong> — Flags abnormal volume surges (<code>Vol 1h ≥ 3.0×</code> normal hourly rate and <code>≥ 5,000 ₿</code>) alongside aggressive buyer share to catch news/patch moves early.</div>
      <div><strong>Wall Depth (₿) &amp; Clear Time</strong> — Distance-weighted near-book wall size (<code>H=2%</code>, in ₿) and estimated hours for normal 24h hourly volume to absorb it. Check wall depth before sizing large orders on thin markets.</div>
      <div><strong>3d Supply (ΔPP/hr)</strong> — 72-hour change in active global company production. Falling production tightens supply (bullish); rising production adds future sell pressure (bearish).</div>
      <div><strong>Live Forecast History</strong> — Plots recorded live forecasts from the audit log (no retroactive recalculation): switch between <code>Price &amp; Signals</code> (Mid Price + shaded Strong zones + forward outcome check) and <code>Forecast vs Actual %</code> (shifted past forecast vs realized % move).</div>
      <div class="text-muted" style="font-size:0.78rem">Note: <strong>Cases &amp; Scraps</strong> have no company production, so their 24h forecast relies solely on order-book pressure and 7d price reversion — treat their 24h signals as lower-confidence than manufactured items.</div>
    </div>
  `,
  companies: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:0.83rem">
      <div><strong>Scope</strong> — Includes all active (non-disabled) companies owned by players of <strong>Level 15+</strong>.</div>
      <div><strong class="text-pp">Output (PP/hr)</strong> — Hourly production in Production Points (<code>Automated Engine + Employees</code>).</div>
      <div><strong class="text-btc">Wages (₿/hr)</strong> — Hourly payroll paid to Employees and Managers.</div>
      <div><strong class="text-buy">Tax (₿/hr)</strong> — Hourly tax collected from payrolls (<code>Emp Wages × Inc Tax % + Mgr Wages × Mgr Tax %</code>).</div>
    </div>
  `,
};
