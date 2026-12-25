export const insightFiles = {results:'analytics_which_way', events:'analytics_results'};
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const items = v => object(v) && Object.keys(v).length && Object.values(v).every(object);
const integer = v => Number.isSafeInteger(v) && v >= 0;
const versions = {summary:2,analytics_history:2,watchlist_history:1,analytics_which_way:1,signal_performance:1};
const fields = {
  profitability_history:['min_pp','max_pp','bid','ask'], trades_history:['hourly_units','hourly_money','hourly_pp','hourly_vwap','hourly_tx'],
  companies_history:['companies','pp_hr','wages_hr','traded_pct'], orderbook_history:['buy_money_btc','sell_supply','total_units','total_pp','buy_pressure_pct','spread_pct'],
  analytics_history:['mid','s6','s24','t6','t24'],watchlist_history:['mid','s6','s24','t6','t24','bp']
};
function counts(cell) {
  if (!Array.isArray(cell?.c) || cell.c.length!==3 || !cell.c.every(integer)) return false;
  const n=cell.c[0];
  if (!n) return cell.t==null;
  return Array.isArray(cell.t) && cell.t.length===12 && cell.t.every(r=>
    Array.isArray(r) && r.length===3 && r.every(integer) && r[0]+r[1]<=n && r[2]<=r[0]);
}
function results(d) {
  if (!Array.isArray(d.thresholds) || String(d.thresholds)!=='1,2,3,4,5,6,7,8,10,12,15,20') return false;
  const codes=['raw','craft','cases'].flatMap(key=>d.groups[key]);
  return codes.length===23 && new Set(codes).size===23 && ['7d','30d','all'].every(p=>{
    const period=d.periods[p];
    return integer(period.coverage_start_ts) && period.coverage_end_ts===d.snapshot_ts &&
      codes.every(c=>['6h','24h'].every(h=>['bull','bear'].every(s=>{
        const x=period.items[c][h][s];
        return counts(x.regular) && counts(x.strong);
      })));
  });
}
/**
 * Optional fields of analytics_which_way.json. They stay outside validSlice: when they are
 * missing or broken only the part that needs them disappears, not the whole screen.
 */
const shares = (rows, limit, ok) => Array.isArray(rows) && rows.length === 12 && rows.every(r =>
  Array.isArray(r) && r.length === 3 && r.every(ok) && r[0] + r[1] + r[2] <= limit + 0.01);
export const verdictCell = v => object(v) && Array.isArray(v.c) && v.c.length === 3 && v.c.every(integer) &&
  (!v.c[0] || (shares(v.t, v.c[0], integer) && (v.u == null || shares(v.u, v.c[0], n => Number.isFinite(n) && n >= 0))));
const positive = n => Number.isFinite(n) && n >= 0;
/** The signals of a cell by room to profit: low, medium, high. Each is null or [signals, 12 worked, 12 usually]. */
export const roomCell = v => Array.isArray(v?.r) && v.r.length === 3 && v.r.every(b => b === null || (Array.isArray(b) && b.length === 3 &&
  integer(b[0]) && Array.isArray(b[1]) && b[1].length === 12 && b[1].every(n => integer(n) && n <= b[0]) &&
  (b[2] === null || (Array.isArray(b[2]) && b[2].length === 12 && b[2].every(positive))))) ? v.r : null;
/** Trades made when the signals faded: own side better, round trip paid, both usually, and the number of trades. */
export const fadeCell = v => Array.isArray(v?.f) && v.f.length === 5 && v.f.every((n, i) => ((i === 2 || i === 3) && n === null) || positive(n)) &&
  v.f[4] <= v.c[0] && v.f[0] <= v.f[4] && v.f[1] <= v.f[4] ? v.f : null;
/** Trades started at any moment while the signals were on: number of signals, 12 sums of shares, the same usually. */
export const momentCell = v => Array.isArray(v?.a) && v.a.length === 3 && integer(v.a[0]) && v.a[0] <= v.c[0] &&
  Array.isArray(v.a[1]) && v.a[1].length === 12 && v.a[1].every(n => positive(n) && n <= v.a[0] + 0.01) &&
  (v.a[2] === null || (Array.isArray(v.a[2]) && v.a[2].length === 12 && v.a[2].every(positive))) ? v.a : null;
/** The same for one signal, from signal_performance.json: paid and known moments, then pairs of minute and state in one list. */
export const momentRow = m => Array.isArray(m) && m.length === 3 && integer(m[0]) && integer(m[1]) && m[1] > 0 && m[0] <= m[1] &&
  Array.isArray(m[2]) && m[2].length > 1 && m[2].length % 2 === 0 && m[2].every((n, i) => integer(n) && (i % 2 ? n < 3 : !i || n >= m[2][i - 2])) ? m : null;
/** Room to profit of one item now, from analytics.json. */
export const roomNow = r => object(r) && Number.isFinite(r.spread_pct) && ['24h', '6h'].every(h =>
  Number.isFinite(r['move_' + h]) && [0, 1, 2].includes(r['level_' + h])) ? r : null;
/** Spread of every sample in ticks, from analytics_history.json. Without it the chart has no band. */
export const spreadRow = (row, n) => Array.isArray(row?.w) && row.w.length === n && row.w.every(v => v === null || integer(v)) ? row.w : null;
export const latestMid = (d, code) => {
  const mid = object(d.latest_mid) ? d.latest_mid[code] : null;
  return Number.isFinite(mid) && mid > 0 ? mid : null;
};
export function validSlice(filename,d) {
  if (!object(d)) return false;
  const key=filename.split('/').pop().replace(/_\d+\.json$/,'').replace(/\.json$/,'');
  if (key in versions && (d.schema_version!==versions[key] || !integer(d.snapshot_ts) || !d.model_version || d.coverage_end_ts!==d.snapshot_ts || !integer(d.coverage_start_ts) || d.coverage_start_ts>d.snapshot_ts)) return false;
  if (key==='meta') return items(d.items) && object(d.timestamps);
  if (key==='leaderboards') return object(d.by_item) && object(d.periods_info);
  if (key==='leaderboard_days') return Array.isArray(d.days) && object(d.participants);
  if (key==='companies') return object(d.by_items) && object(d.by_countries) && object(d.summary);
  if (key==='analytics_results') return Array.isArray(d.events) && d.events.every(e=>
    typeof e.item==='string' && integer(e.ts) && Array.isArray(e.changes) &&
    e.changes.every(c=>['6h','24h'].includes(c.horizon) && Number.isInteger(c.to_tier)));
  if (key==='analytics_which_way') return results(d);
  if (key in fields) {
    const t=d.labels;
    if (!Array.isArray(t) || !t.every((v,i)=>integer(v) && (!i || t[i-1]<v)) || !object(d.items)) return false;
    if (key in versions && t.length && (d.snapshot_ts!==t.at(-1) || !Array.isArray(d.gaps) ||
      !d.gaps.every(i=>integer(i) && i>0 && i<t.length))) return false;
    return (!t.length || items(d.items)) && Object.values(d.items).every(row=>
      fields[key].every(f=>Array.isArray(row[f]) && row[f].length===t.length && row[f].every(v=>v==null || Number.isFinite(v))) &&
      (key!=='analytics_history' || (Array.isArray(row.mg) && row.mg.every(i=>integer(i) && i>0 && i<t.length) &&
        ['m6','m24','z6','z24'].every(f=>Array.isArray(row[f]) && row[f].every(r=>
          Array.isArray(r) && r.length===(f[0]==='m'?4:3) && r.every(v=>v===null || Number.isFinite(v)))))));
  }
  if (key==='trades') return ['24h','7d','30d','all'].every(p=>items(d.periods?.[p]?.items));
  if (!items(d.items)) return false;
  if (key==='signal_performance') return d.threshold_tenths===5 && Object.values(d.items).every(row=>
    ['6h','24h'].every(h=>Array.isArray(row[h]) && row[h].every(r=>Array.isArray(r) && r.length===15 && integer(r[0]) && ['reg','str','chg'].includes(r[1]))));
  if (key==='summary') return d.snapshot_ts===d.timestamps?.analytics && Object.values(d.items).every(v=>
    object(v.walls) && ['bid','ask'].every(side=>{
      const w=v.walls[side];
      return w===null || (Array.isArray(w) && w.length===2 && Number.isFinite(w[0]) && (w[1]===null || Number.isFinite(w[1])));
    }) && object(v.f6) && object(v.f24));
  return integer(d.timestamp);
}
