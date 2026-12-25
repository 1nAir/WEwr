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
  favorites: 'My Market Guide',
  signals: 'Signals Guide',
  results: 'Results Guide',
  events: 'Events Guide',
  companies: 'Companies Guide',
};

export const GUIDE_CONTENT = {
  profitability: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:max(11px,0.83rem)">
      <div><strong class="text-pp">Min ₿/PP · Right now</strong> — Net profit for 1 PP when you buy raw materials from the 3 best sell orders (Ask) and sell the product to the 3 best buy orders (Bid).</div>
      <div><strong class="text-buy">Max ₿/PP · With own orders</strong> — Net profit for 1 PP when your own orders get filled: raw materials at the Bid, the product at the Ask.</div>
      <div><strong class="text-btc">My PP per day</strong> — Enter the PP you spend on production in a day. The site multiplies it by Min and Max, shows the result in ₿/day and remembers the number on this device. Taxes and wages are not included.</div>
      <div><strong class="text-btc">24h (↑↑ / ↑ / • / ↓ / ↓↓)</strong> — Where the price leans for the day ahead. One arrow is a regular signal, two are strong, a dot is neutral. It looks at buy pressure, order flow, the distance from the 7-day average, production and profit. Open a row for the reasons, or <strong>Analytics → Signals</strong> for the 6h signal, walls and volume.</div>
      <div><strong>🔥</strong> — A volume spike: in the last hour the item traded at least 3× more than in a usual hour, and at least 5,000 ₿.</div>
      <div><strong>History</strong> — The chart is below the table. On a wide screen the History tab next to Details brings it up beside the table. A click on a row highlights the item on the chart. The period is shared by the history charts of all tables. On a wide screen the last 24 hours of the chosen item are also under its details. Esc closes the details.</div>
    </div>
  `,
  orderbook: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:max(11px,0.83rem)">
      <div><strong class="text-buy">Buy Pressure (%)</strong> — Share of bids in the order book near the best price. Above 50% buyers put in more money, below 50% sellers do. An order loses half its weight for each 1% away from the best price.</div>
      <div><strong class="text-buy">Buy orders</strong> — Money in active buy orders. Press a price to see what you get if you sell down to it.</div>
      <div><strong class="text-sell">Sell orders</strong> — Goods in active sell orders. Press a price to see what you pay if you buy up to it.</div>
      <div><strong>Order Book History</strong> — Buy and Sell use a log scale: each step is the same ratio, so small items stay visible next to the large ones.</div>
      <div class="text-muted" style="font-size:max(11px,0.78rem)">Orders far from the market (from 2× the Ask, under half of the Bid) are one line at the bottom.</div>
    </div>
  `,
  trades: `<p>24h rolls with the scan. 7D and 30D use complete UTC days. Changes compare equal windows only when both are available. PP excludes cases. Press <strong>PP ⇄</strong> to count pieces and compare all items.</p>
    <div style="display:flex;flex-direction:column;gap:8px;font-size:max(11px,0.83rem)">
      <div><strong>VWAP (₿)</strong> — Average price weighted by volume (<code>turnover ÷ pieces</code>).</div>
      <div><strong class="text-btc">POC</strong> — The price with the largest traded volume.</div>
      <div><strong>Where it traded</strong> — Share of the volume by price. The amber bar is the busiest range. The rarest 1% on each side is in one line, such as <code>2.00+</code> or <code>under 1.75</code>.</div>
      <div><strong>Trades History</strong> — Turnover, volume, average price and trades over time. Turnover, volume and trades use a log scale: each step is the same ratio, so small items stay visible next to the large ones.</div>
    </div>
  `,
  leaderboards: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:max(11px,0.83rem)">
      <div><strong class="text-pp">Selling now / Buying now</strong> — 25 participants with the largest active orders.</div>
      <div><strong class="text-btc">Top buyers / Top sellers</strong> — 25 participants with the largest completed trades in the chosen period.</div>
      <div>Open a participant to see their items. On a phone the link to the game profile is inside the opened row. Active orders and the last 24 hours show every price, the amber bar is the largest. Longer periods show pieces and the average price by day.</div>
      <div><strong>Find a player</strong> — every top 25 with this name, across all items. Press a place to open that board.</div>
    </div>
  `,
  favorites: `<p>Each card shows the price, its change over the chosen range and how both signals lean. The hills below the price are the 24h signal: grey is no signal, dim colour is regular, bright is strong. The number on the star and in the title of the browser tab counts your items with a new strong signal since you last looked here or at Events. Open a card for the chart with the spread, buy pressure and the time needed to clear the walls. Bid is what buyers offer now, Ask is what sellers want. Your choice of items stays on this device.</p>`,
  signals: `<p>Arrows show where the order book and production lean. One arrow is a regular signal, two are strong. On the chart a circle with arrows marks where a strong signal began, and the hills below the price show its strength: grey is no signal, dim colour is regular, bright is strong. The band around the price is the spread, Ask red and Bid green: a move smaller than the band does not pay for a quick trade. The time next to them is how long that level has held. 6h is for timing an order, 24h for the day ahead. Room shows how much the price usually moves in 24h against the spread: with low room even a right signal rarely pays for a quick trade. Vol 1h compares the last hour with the daily average. Items where 6h and 24h agree and the room is not low come first. Open an item to see why. Press a signal on the chart to see how it ended. The bar there shows when a trade paid while the signal was on: a signal can miss at its first arrow and still pay later.</p>
    <details class="guide-formulas"><summary>Formulas</summary>
      <div><strong>24h signal</strong>: Buy Pressure against its last 72 hours, 24h order flow, distance from the 7-day average, 3-day production change and relative margin.</div>
      <div><strong>6h signal</strong>: Buy Pressure (<code>H = 1%</code>), Depth balance (<code>H = 1%</code> minus <code>H = 5%</code>), Buy Pressure against its last 72 hours and 6h order flow.</div>
      <div><strong>Buy Pressure</strong>: share of bids in the order book. An order loses half its weight for each 1% away from the best price.</div>
      <div><strong>Wall</strong>: orders near the best price, half weight for each 2% (<code>H = 2%</code>). Time to clear divides the wall by the average hourly volume of the last 24 hours.</div>
      <div><strong>Room to profit</strong>: the average price move over 24h or 6h in the last 7 days, divided by the spread of a 1,000 ₿ order. Below 1 is low, from 2 is high. It does not tell the direction.</div>
      <div><strong>Spread band</strong>: Bid and Ask smoothed over about two hours, so a short jump of the price can leave it. The exact spread of each moment is next to the price.</div>
      <div><strong>Hot volume</strong>: the last hour is at least 3× the average and at least 5,000 ₿.</div>
      <div>Each factor is compared with its 30-day group average. Cases and Scraps have no production data, so their 24h signal is less reliable.</div>
    </details>`,
  results: `<p>For every past signal we check whether it gave a chance to profit. A signal is judged from its first arrow until 6 or 24 hours after it faded. The white mark shows how often the same items do this at any time. Green well above the mark means the signal helped.</p>
    <details class="guide-formulas"><summary>Formulas</summary>
      <div><strong>Enough to profit</strong>: a trade at market prices could make the chosen limit or more after the spread, at prices held for two updates in a row. It is the best moment in hindsight, not a promised profit.</div>
      <div><strong>Right direction</strong>: the move was large enough, but the spread left less than the limit. Your own orders could still help.</div>
      <div><strong>Only against</strong>: the price never moved with the signal by the limit, but did move against it.</div>
      <div><strong>Not only at the first arrow</strong>: the same trade started at every update while the signal is on. Each signal counts once.</div>
      <div><strong>Room</strong>: the average price move in the 7 days before the signal, divided by the spread at its start. Below 1 is low, from 2 is high.</div>
      <div><strong>Without guessing</strong>: a trade that starts one update after the signal and ends when it fades.</div>
      <div>Moves are measured from Mid, halfway between Bid and Ask. Strong starts at the first double arrow and is counted separately. Signals with a gap in price data are left out.</div>
      <div><strong>Usually</strong>: the same check started every two hours, with or without a signal, in windows of about the same length.</div>
    </details>`,
  events: `<p>Signal changes over the last 24 hours. Important shows strong signals, their end, reversals, new signals that lasted, and volume spikes. For all items it leaves out items with low room to profit, volume spikes stay. Your items and a chosen item keep them. Every change shows each arrow change.</p>
    <details class="guide-formulas"><summary>Formulas</summary>
      <div>A new regular signal is important when it held for an hour or is still the latest change for that item and model.</div>
      <div>A volume spike means the last hour was at least 3× the 24h hourly average and at least 5,000 ₿.</div>
    </details>`,
  companies: `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:max(11px,0.83rem)">
      <div><strong>Scope</strong> — Includes all active (non-disabled) companies owned by players of <strong>Level 15+</strong>.</div>
      <div><strong class="text-btc">Wages (₿/hr)</strong> — Paid to employees and managers in an hour.</div>
      <div><strong>By Items · Traded %</strong> — Traded in 24h against the output of 24h. Above 100% stock from earlier days was sold too. The mark in the middle of the bar is 100%.</div>
      <div><strong class="text-pp">By Items · Output (PP/hr)</strong> — Production in an hour, by the automated engine and by employees.</div>
      <div><strong class="text-buy">By Countries · Tax (₿/hr)</strong> — Employee wages × income tax + manager wages × manager tax. The percents under a name are these two taxes. Open a country to see the same by region.</div>
      <div><strong>Companies History</strong> — Traded %, output, companies and wages over time. All except Traded % use a log scale: each step is the same ratio, so small items stay visible next to the large ones.</div>
    </div>
  `,
};
