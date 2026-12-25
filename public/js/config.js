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
      <div><strong class="text-btc">Signal (↑ / ↑↑ / ↑↑↑)</strong> — Where the price is likely to go first. One arrow is low strength, two medium, three high. The time next to them is how long the signal has been on. Pale arrows are quiet: the signal closes after 3 quiet hours. A dash is no signal. Open a row for the reasons, or <strong>Analytics → Signals</strong> for the chart, walls and volume.</div>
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
  favorites: `<p>Each card shows the price, its change over the chosen range and the signal. The hills below the price are the signal over time: grey is no signal, the brighter the colour, the stronger it is. Pale arrows are quiet: the signal closes after 3 quiet hours. The number on the star and in the title of the browser tab counts your items with a new signal of medium or high strength since you last looked here or at Events. Open a card for the chart with the spread, buy pressure and the time needed to clear the walls. Bid is what buyers offer now, Ask is what sellers want. Your choice of items stays on this device.</p>`,
  signals: `<p>An arrow shows where the price is likely to go first, up or down by 0.5% or more. One arrow is low strength, two medium, three high: the stronger the signal, the more often and the sooner the price moved. The time next to the arrows is how long the signal has been on. When its reasons fade the arrows turn pale, the signal is quiet. It closes after 3 quiet hours, or at once when the arrow turns.</p>
    <p>On the chart a circle with arrows marks where a signal began. The background is coloured while it was on and fainter while it was quiet. The hills below the price are the score: an arrow lights up when a hill crosses the dotted line. The band around the price is the spread, Ask red and Bid green: a move smaller than the band does not pay for a quick trade. Press a signal to see how it ended.</p>
    <p>Room shows how much the price usually moves in 24h against the spread: with low room even a right signal rarely pays for a quick trade. Vol 1h compares the last hour with the daily average. Open an item to see what its signal is made of.</p>
    <details class="guide-formulas"><summary>Formulas</summary>
      <div><strong>Score</strong>: the average of several measures over the last hour. Raw materials: buy pressure, the best bid against the best ask, the best orders against their usual size, how long the walls would last against the trades, buy pressure while the price stands. Craft: buy pressure, buy pressure against its usual level, orders near the price against the deep ones, walls against trades, buyers against sellers, distance from the 7-day average price, orders and trades that agree. Cases and Scraps go without the first and the last of these.</div>
      <div><strong>Arrow</strong>: it lights up when the score is among the largest 12% of its group (raw materials, craft or cases) over the last 14 days, and stays on while it is among the largest 25%. On the chart and in the reasons the first border is 1.00.</div>
      <div><strong>Strength</strong>: the chance that the price moves to that side by 0.5% within 6 hours. Below 20% is low, from 20% medium, from 40% high. It counts the score, how often this item moves, the best order in the way and buy pressure.</div>
      <div><strong>Move by 0.5%</strong>: the best Bid and the best Ask both shift to one side and hold it for two updates. One order that jumps ahead does not count.</div>
      <div><strong>Buy Pressure</strong>: share of bids in the order book. An order loses half its weight for each 1% away from the best price.</div>
      <div><strong>Wall</strong>: orders near the best price, half weight for each 2%. Time to clear divides the wall by the average hourly volume of the last 24 hours.</div>
      <div><strong>Room to profit</strong>: the average price move over 24h in the last 7 days, divided by the spread of a 1,000 ₿ order. Below 1 is low, from 2 is high. It does not tell the direction.</div>
      <div><strong>Spread band</strong>: Bid and Ask smoothed over about two hours, so a short jump of the price can leave it. The exact spread of each moment is next to the price.</div>
      <div><strong>Hot volume</strong>: the last hour is at least 3× the average and at least 5,000 ₿.</div>
    </details>`,
  results: `<p>For every signal we check where the price went first: with the arrow, against it, or nowhere in 12 hours. The white mark shows how often the same items do this at any time. Green well above the mark means the signal helps. The second part is what you get if you wait until the signal closes: a better price for your own goods, or a quick trade after the spread.</p>
    <details class="guide-formulas"><summary>Formulas</summary>
      <div><strong>Move</strong>: the best Bid and the best Ask both shift by 0.5% to one side and hold it for two updates. It is counted from the update after the arrow.</div>
      <div><strong>Own goods</strong>: sold at the close of an up signal instead of its start, or bought at the close of a down signal. At market prices.</div>
      <div><strong>Buy and sell</strong>: bought at Ask and sold at Bid, or sold and bought back, from the start to the close.</div>
      <div><strong>Room</strong>: the average price move over 24h in the 7 days before the signal, divided by the spread at its start. Below 1 is low, from 2 is high.</div>
      <div><strong>Not only at the start</strong>: the same question for every update while the arrow was on. Each signal counts once.</div>
      <div><strong>Usually</strong>: the same item in the week before and after the signal, asked every two hours, with a signal or without.</div>
      <div>Signals that are too new to judge or have a gap in price data are left out.</div>
    </details>`,
  events: `<p>Signal changes over the last 24 hours. Important shows signals of medium and high strength when they begin, grow, turn or close, and volume spikes. For all items it leaves out items with low room to profit, volume spikes stay. Your items and a chosen item keep them. Every change also shows low strength and signals that went quiet, came back or got weaker. Press a line to see the signal on the chart.</p>
    <details class="guide-formulas"><summary>Formulas</summary>
      <div><strong>Closed</strong>: three hours without an arrow. The percent next to it is how the price changed from the start of the signal to its close.</div>
      <div><strong>Turned</strong>: the arrow changed its side, so one signal closed and another began.</div>
      <div><strong>Volume</strong>: the last hour was at least 3× the 24h hourly average and at least 5,000 ₿.</div>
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
