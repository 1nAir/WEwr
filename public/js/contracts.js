export const insightFiles = {results:'signal_results', events:'signal_events'};
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const items = v => object(v) && Object.keys(v).length && Object.values(v).every(object);
const integer = v => Number.isSafeInteger(v) && v >= 0;
const versions = {summary:2,watchlist_history:1,signals_history:1,signal_results:1,signal_events:1};
const fields = {
  profitability_history:['min_pp','max_pp','bid','ask'], trades_history:['hourly_units','hourly_money','hourly_pp','hourly_vwap','hourly_tx'],
  companies_history:['companies','pp_hr','wages_hr','traded_pct'], orderbook_history:['buy_money_btc','sell_supply','total_units','total_pp','buy_pressure_pct','spread_pct'],
  signals_history:['mid','s','t'],watchlist_history:['mid','bp'],
};
/** Without these a file has no signals. Any other field may be missing, then only its own part of the screen goes away. */
const NEEDED = {signals_history:['start','lit','end','side','level','result'],signal_results:['start','end','side','level','result']};
const named = (list, key) => Array.isArray(list) && NEEDED[key].every(name=>list.includes(name));
const rows = (list, width) => Array.isArray(list) && list.every(row=>Array.isArray(row) && row.length===width);

const seen = new WeakMap();
/** Signals of one item as objects, the oldest first. The file names its fields itself. */
export function signalsOf(data, code) {
  const names = data?.signal_fields, list = data?.items?.[code]?.signals ?? data?.items?.[code];
  if (!Array.isArray(names) || !Array.isArray(list)) return [];
  if (!seen.has(list)) {
    seen.set(list, list.filter(row => Array.isArray(row) && row.length === names.length)
      .map(row => Object.fromEntries(names.map((name, i) => [name, row[i]])))
      .filter(s => integer(s.start) && Math.abs(s.side) === 1 && [1, 2].includes(s.level)));
  }
  return seen.get(list);
}
/**
 * The signal of one item now: { side, level, started, lit, best, … }. Side 0 is no signal, level 0 with a side is a quiet one.
 * analytics.json and profitability.json have the whole object, summary.json a short list. Null when the file has no signals.
 */
export function signalNow(v) {
  if (v === null) return { side: 0, level: 0 };
  if (Array.isArray(v)) v = { side: v[0], level: v[1], started: v[2], lit: v[3], best: v[4] };
  if (!object(v) || ![-1, 0, 1].includes(v.side) || ![0, 1, 2].includes(v.level)) return null;
  return !v.side || (integer(v.started) && integer(v.lit) && [1, 2].includes(v.best)) ? v : null;
}
/** Room to profit of one item now, from analytics.json. */
export const roomNow = r => object(r) && Number.isFinite(r.spread_pct) && Number.isFinite(r.move_24h) && [0, 1, 2].includes(r.level_24h) ? r : null;
/** Spread of every sample in ticks. Without it the chart has no band. */
export const spreadRow = (row, n) => Array.isArray(row?.w) && row.w.length === n && row.w.every(v => v === null || integer(v)) ? row.w : null;
export const latestMid = (d, code) => {
  const mid = object(d.latest_mid) ? d.latest_mid[code] : null;
  return Number.isFinite(mid) && mid > 0 ? mid : null;
};
export function validSlice(filename,d) {
  if (!object(d)) return false;
  const key=filename.split('/').pop().replace(/_\d+\.json$/,'').replace(/\.json$/,'');
  if (key in versions && (d.schema_version!==versions[key] || !integer(d.snapshot_ts) || !d.model_version || d.coverage_end_ts!==d.snapshot_ts || !integer(d.coverage_start_ts) || d.coverage_start_ts>d.snapshot_ts)) return false;
  if (key in NEEDED && !integer(d.live_from)) return false;
  if (key==='meta') return items(d.items) && object(d.timestamps);
  if (key==='leaderboards') return object(d.by_item) && object(d.periods_info);
  if (key==='leaderboard_days') return Array.isArray(d.days) && object(d.participants);
  if (key==='companies') return object(d.by_items) && object(d.by_countries) && object(d.summary);
  if (key==='signal_events') return Array.isArray(d.events) && d.events.every(e=>
    typeof e.item==='string' && integer(e.ts) && typeof e.kind==='string');
  if (key==='signal_results') return named(d.signal_fields,key) && object(d.groups) &&
    object(d.items) && Object.values(d.items).every(list=>rows(list,d.signal_fields.length));
  if (key in fields) {
    const t=d.labels;
    if (!Array.isArray(t) || !t.every((v,i)=>integer(v) && (!i || t[i-1]<v)) || !object(d.items)) return false;
    if (key in versions && t.length && (d.snapshot_ts!==t.at(-1) || !Array.isArray(d.gaps) ||
      !d.gaps.every(i=>integer(i) && i>0 && i<t.length))) return false;
    if (key==='signals_history' && !named(d.signal_fields,key)) return false;
    return (!t.length || items(d.items)) && Object.values(d.items).every(row=>
      fields[key].every(f=>Array.isArray(row[f]) && row[f].length===t.length && row[f].every(v=>v==null || Number.isFinite(v))) &&
      (key!=='signals_history' || rows(row.signals,d.signal_fields.length)));
  }
  if (key==='trades') return ['24h','7d','30d','all'].every(p=>items(d.periods?.[p]?.items));
  if (!items(d.items)) return false;
  if (key==='summary') return d.snapshot_ts===d.timestamps?.analytics && Object.values(d.items).every(v=>
    object(v.walls) && ['bid','ask'].every(side=>{
      const w=v.walls[side];
      return w===null || (Array.isArray(w) && w.length===2 && Number.isFinite(w[0]) && (w[1]===null || Number.isFinite(w[1])));
    }));
  return integer(d.timestamp);
}
