import assert from 'node:assert/strict';
import {roomNow, signalNow, signalsOf, validSlice} from '../public/js/contracts.js';
import {InsightsView} from '../public/js/views/insightsView.js';
import {store} from '../public/js/store.js';
import {formatSpreadPct} from '../public/js/utils/format.js';

for (const file of ['meta','summary','watchlist_history','signals_history','signal_results','signal_events','trades','leaderboards']) {
  assert.equal(validSlice(file+'.json',{}), false);
}
const DAY=86400, stamp=1700000000;
const head=(ts,version='v1')=>({snapshot_ts:ts,model_version:version,coverage_start_ts:ts-3600,coverage_end_ts:ts});

// Signals of the chart: the file names its fields, so a new one at the end changes nothing for an old page
const names=['start','lit','end','side','level','best','result'];
const chart=(signals,extra={})=>({schema_version:1,...head(stamp),live_from:stamp,labels:[stamp-600,stamp],gaps:[],signal_fields:names,
  items:{steel:{mid:[1,null],s:[0.5,1],t:[0,1],w:[1,2],mg:[],signals}},...extra});
const one=[stamp-600,stamp,null,1,1,2,'open'];
assert.ok(validSlice('signals_history.json',chart([])));
assert.ok(validSlice('signals_history.json',chart([one])));
assert.ok(validSlice('signals_history.json',chart([[...one,'x']],{signal_fields:[...names,'later']})));
for (const broken of [chart([one.slice(1)]),chart([one],{signal_fields:names.slice(1)}),chart([one],{schema_version:2}),
  chart([one],{labels:[stamp,stamp]}),chart([one],{snapshot_ts:stamp+1}),chart([one],{items:{steel:{mid:[1],s:[1],t:[1],signals:[]}}}),
  chart([one],{items:{steel:{mid:[1,1],s:[1,1],t:[1,1]}}}),chart([one],{live_from:null}),chart([one],{live_from:undefined})]) assert.equal(validSlice('signals_history.json',broken),false);
const parsed=signalsOf(chart([one]),'steel');
assert.deepEqual(parsed,[{start:stamp-600,lit:stamp,end:null,side:1,level:1,best:2,result:'open'}]);
assert.deepEqual(signalsOf(chart([[stamp,stamp,null,0,1,2,'open'],[stamp,stamp,null,1,3,3,'open']]),'steel'),[],'Unknown sides and levels are left out');
for (const nothing of [undefined,{},{items:{}},{items:{steel:{}}},{signal_fields:names,items:{steel:{}}}]) assert.deepEqual(signalsOf(nothing,'steel'),[]);

// The signal now: a whole object, the short list of the summary, no signal and a file without signals
const now={side:-1,level:0,best:2,started:5,lit:9};
assert.equal(signalNow(now),now);
assert.deepEqual(signalNow([-1,0,5,9,2]),now);
assert.deepEqual(signalNow(null),{side:0,level:0});
assert.equal(signalNow(undefined),null);
for (const bad of [{...now,side:2},{...now,level:3},{...now,best:0},{...now,best:3},{...now,started:null},[1,2],'x',7]) assert.equal(signalNow(bad),null);
const room={spread_pct:1,order:1000,move_24h:2,level_24h:2};
assert.equal(roomNow(room),room);
for (const bad of [null,undefined,{...room,move_24h:null},{...room,level_24h:3},{...room,spread_pct:undefined}]) assert.equal(roomNow(bad),null);

// The watchlist: signals are an addition, the page also reads a file without them
const watch=(ts,row={})=>({schema_version:1,...head(ts),labels:[ts],gaps:[],items:{steel:{mid:[1],bp:[50],...row}}});
assert.ok(validSlice('watchlist_history.json',watch(stamp)));
assert.ok(validSlice('watchlist_history.json',watch(stamp,{s:[1],t:[2],w:[3]})));
assert.equal(validSlice('watchlist_history.json',watch(stamp,{bp:[]})),false);

// Results of a selection
const fields=['start','end','side','level','result','moved','own','trip','room','with_moments','known_moments','usual_with','usual_against','usual_own','usual_trip','usual_trip_room'];
const signal=(i,result='with')=>[stamp-DAY-i*600,stamp-DAY/2,1,1+i%2,result,stamp-DAY,0.5,-0.2,i%3,1,2,20,25,40,10,12];
const results=items=>({schema_version:1,...head(stamp),live_from:stamp-DAY/4,signal_fields:fields,groups:{raw:['iron'],craft:['steel'],cases:[]},latest_mid:{iron:0.1},items});
const data=results({iron:[],steel:[signal(0),signal(1,'against'),signal(2,'still'),signal(3,'open'),signal(4,'lost')]});
assert.ok(validSlice('signal_results.json',data));
assert.equal(validSlice('signal_results.json',results({iron:[signal(0).slice(1)]})),false);
assert.equal(validSlice('signal_results.json',{...data,signal_fields:['start']}),false);
assert.equal(validSlice('signal_results.json',{...data,live_from:null}),false,'Its day is on the screen');
const state={item:'all_items',period:'30d',side:'both',strength:'0'};
const draw=(d,patch={})=>InsightsView.prototype.results.call({data:d,state:{...state,...patch}});
let html=draw(data);
assert.match(html,/3 signals <span class="sample">Small sample/);
assert.match(html,/Went with the arrow<\/span><b>33%<\/b>\s*<small>usually 20%/);
assert.match(html,/Did not move in 12 hours<\/span><b>33%<\/b>\s*<small>usually 55%/,'The rest of the usual share');
assert.match(html,/the arrow was right <b>50%<\/b>/);
assert.match(html,/1 too new to judge · 1 without full data/);
assert.match(html,/were counted afterwards/);
assert.doesNotMatch(draw({...data,live_from:0}),/counted afterwards/,'Only live signals are left');
const dates=d=>/<p>(.*?) · /.exec(draw(d))[1];
assert.equal(dates(results({iron:[[stamp-9*DAY,...signal(0,'lost').slice(1)],signal(0)],steel:[]})),dates(results({iron:[signal(0)],steel:[]})),'From the first signal that was counted');
for (const n of [0,1,29,30]) {
  html=draw(results({iron:Array.from({length:n},(_,i)=>signal(i)),steel:[signal(0)]}),{item:'iron'});
  assert.equal(html.includes('Small sample'),n>0 && n<30);
  assert.equal(html.includes('No completed signals'),!n);
  assert.equal(html.includes('One price step'),n>0,'A cheap item');
  assert.doesNotMatch(html,/NaN|undefined|Infinity|0\/0/);
}
html=draw(results({iron:[signal(0,'open')],steel:[]}));
assert.match(html,/No completed signals/);
// Signals that are not closed yet have no trades, and a new item has nothing to compare with
const bare=[stamp-DAY,null,-1,1,'with',stamp-DAY/2,null,null,null,1,1,null,null,null,null,null];
html=draw(results({iron:[bare],steel:[]}));
assert.match(html,/Went with the arrow<\/span><b>100%/);
assert.doesNotMatch(html,/usually \d|Own goods: better|Buy and sell by room|NaN|undefined/);

const original=globalThis.fetch;
const good={schema_version:1,...head(stamp),events:[{item:'steel',ts:stamp,kind:'new',side:1,level:1,from:0}]};
try {
  for (const invalid of ['{}','<html>','{"events":{}}',JSON.stringify({...good,events:[{ts:stamp,kind:'new'}]})]) {
    store.clearCache();
    const attempts=[];
    globalThis.fetch=async url=>{
      attempts.push(url);
      return new Response(attempts.length===1?invalid:JSON.stringify(good));
    };
    assert.deepEqual(await store.fetchSlice('signal_events.json'),good);
    assert.equal(attempts.length,2);
    assert.deepEqual(await store.fetchSlice('signal_events.json'),good);
    assert.equal(attempts.length,2);
  }
  store.clearCache();
  globalThis.fetch=async()=>new Response('{}');
  await assert.rejects(store.fetchSlice('signal_events.json'));
  assert.equal(store.cache.size,0);
  globalThis.fetch=async()=>new Response(JSON.stringify(good));
  assert.deepEqual(await store.fetchSlice('signal_events.json'),good);

  // A bid above the ask is a skew between two requests, not a negative spread
  assert.equal(formatSpreadPct(1.01, 1, -0.99), '0.00%');
  assert.equal(formatSpreadPct(1, 1.01), '1.00%');
  assert.equal(formatSpreadPct(null, 1, null), '—');
  assert.equal(formatSpreadPct(1.993,1.994,0.05),'0.05%');
  assert.equal(formatSpreadPct(1.992,1.995,0.15),'0.15%');
  assert.equal(formatSpreadPct(0.206,0.207,0.485),'0.49%');
  assert.equal(formatSpreadPct(0.099,0.1,1.01),'1.01%');
  assert.equal(formatSpreadPct(null,null,0.485),'0.48%');
  assert.equal(formatSpreadPct(0,0,null),'—');

  // store.paired(): the cards of My Market and their price history must be of one snapshot
  const summary=ts=>({schema_version:2,...head(ts),timestamps:{analytics:ts},items:{steel:{walls:{bid:null,ask:[1,2]}}}});
  assert.ok(validSlice('summary.json',summary(10000)));
  assert.ok(validSlice('rev/watchlist_history_10000.json',watch(10000)));
  assert.equal(validSlice('rev/watchlist_history_10000.json',{}),false);

  // A pinned revision helps while the CDN has different versions
  store.clearCache();
  globalThis.fetch=async url=>{
    if(url.includes('/rev/watchlist_history_10000.json')) return new Response(JSON.stringify(watch(10000)));
    if(url.includes('watchlist_history.json')) return new Response(JSON.stringify(watch(20000)));
    return new Response(JSON.stringify(summary(10000)));
  };
  const pair=(delays,onRetry)=>store.paired('summary.json','watchlist_history.json',summary(10000),{retryDelays:delays,onRetry});
  const [rb1,re1]=await pair([]);
  assert.equal(rb1.snapshot_ts,10000);
  assert.equal(re1.snapshot_ts,10000);

  // Without it both files are asked again
  store.clearCache();
  let retries=0, extraCalls=0;
  globalThis.fetch=async url=>{
    if(url.includes('/rev/')) return new Response('',{status:404});
    if(url.includes('watchlist_history.json')) return new Response(JSON.stringify(watch(++extraCalls>=2?20000:30000)));
    return new Response(JSON.stringify(summary(20000)));
  };
  const [rb2,re2]=await pair([0,1],()=>{retries++;});
  assert.equal(rb2.snapshot_ts,20000);
  assert.equal(re2.snapshot_ts,20000);
  assert.equal(retries,0);

  // Different snapshots after all attempts are an error, not a mixed screen
  store.clearCache();
  let retryNotifications=0;
  globalThis.fetch=async url=>{
    if(url.includes('/rev/')) return new Response('',{status:404});
    if(url.includes('watchlist_history.json')) return new Response(JSON.stringify(watch(30000)));
    return new Response(JSON.stringify(summary(20000)));
  };
  await assert.rejects(()=>pair([0,1],()=>{retryNotifications++;}),err=>err.code==='SNAPSHOT_CHANGED');
  assert.equal(retryNotifications,1);
} finally {globalThis.fetch=original;}
console.log('Contracts, fallback and Results checks passed');
