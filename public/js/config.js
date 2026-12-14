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
    subtabs: ['orderbook', 'trades', 'leaderboards', 'analytics'],
  },
  {
    id: 'companies',
    label: 'Companies',
    subtabs: ['items', 'countries'],
    dataSlice: 'companies.json',
    historySlice: 'companies_history.json',
  },
];

export const GUIDE_CONTENT = {
  profitability: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:0.83rem">
      <div><strong class="text-pp">Min ₿/PP (Fast Trade)</strong> — Net profit per 1 PP when buying raw materials from Top-3 Sell orders (Ask) and selling product into Top-3 Buy orders (Bid).</div>
      <div><strong class="text-buy">Max ₿/PP (Own Orders)</strong> — Net profit per 1 PP when buying raw materials via Top-3 Buy orders (Bid) and selling product via Top-3 Sell orders (Ask).</div>
      <div><strong class="text-buy">24h Price Outlook (↑↑ / ↑ / • / ↓ / ↓↓)</strong> — Directional price pressure forecast combining 72h Buy Pressure Z-Score, 24h Order Flow Imbalance, 7-day mean reversion, 3-day company production change (ΔPP/hr), and relative margin. Calibrated separately for Raw vs Crafted goods over a rolling 30-day window. Click a row to view factor drivers, or open <strong>Market → Analytics</strong> for full diagnostics.</div>
    </div>
  `,
  orderbook: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:0.83rem">
      <div><strong class="text-buy">⚖️ Buy Pressure (%)</strong> — Distance-weighted Order Book Imbalance (<code>H = 1%</code> half-life from Best Bid / Best Ask). Orders near the spread carry the highest weight (<code>0% → 100%</code>, <code>1% → 50%</code>, <code>2% → 25%</code>), measuring near-term buying vs selling pressure.</div>
      <div><strong class="text-buy">🟢 Buy Depth (Bids)</strong> — Active buy orders sorted by total ₿ locked on the market. Click any price row to simulate selling into buy orders down to that price.</div>
      <div><strong class="text-sell">🔴 Sell Depth (Asks)</strong> — Active sell orders sorted by total PP listed on the market. Click any price row to simulate buying out the market up to that price.</div>
      <div class="text-muted" style="font-size:0.78rem">Extreme orders (≥2x Ask or ≤0.5x Bid) are grouped at the bottom of the ladder.</div>
    </div>
  `,
  trades: `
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
  analytics: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:0.83rem">
      <div><strong class="text-buy">24h Outlook (Primary Directional Signal)</strong> — Combines near-book structure (<code>72h Buy Pressure Z</code>, <code>24h OFI</code>) with production fundamentals (<code>7d Mean Reversion</code>, <code>3d ΔPP/hr</code>, <code>Relative Profit</code>). Calibrated separately for Raw vs Crafted markets over a rolling 30-day window. Cases &amp; Scraps use an L2-scaled 3-factor <code>Book+7d</code> model on Crafted thresholds.</div>
      <div><strong class="text-pp">6h Timing (Tactical Filter)</strong> — Short-term order-book pressure (<code>Buy Pressure H=1%</code>, <code>H1–H5 Slope</code>, <code>72h Z-Score</code>, <code>6h OFI</code>). Best used for limit-order timing and avoiding entries against near-term flow; on 1-tick raw materials, strong <code>↑↑</code> often indicates solid bid support at the current tick.</div>
      <div><strong class="text-btc">🔥 Hot Vol &amp; Taker 1h%</strong> — Highlights volume spikes (<code>Vol 1h ≥ 2.5×</code> normal hourly rate and <code>≥ 2,000 ₿</code>) and buyer-initiated volume share to detect news/patch moves early.</div>
      <div><strong>Wall Depth (₿) &amp; Clear Time</strong> — Distance-weighted near-book wall size (<code>H=2%</code>, in ₿) and estimated hours for average 24h hourly volume to clear it. Check wall depth before sizing large orders on thin crafted items.</div>
      <div><strong>3d Supply (ΔPP/hr)</strong> — 72-hour change in active Level 15+ global company production. Rising production adds future sell pressure; falling production tightens supply.</div>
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
