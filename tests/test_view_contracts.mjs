import assert from 'node:assert/strict';
import {validSlice} from '../public/js/contracts.js';
import {aggregate, InsightsView} from '../public/js/views/insightsView.js';
import {store} from '../public/js/store.js';
import {formatSpreadPct} from '../public/js/utils/format.js';

for (const file of ['meta','summary','watchlist_history','analytics_results','analytics_history','signal_performance','trades','leaderboards']) {
  assert.equal(validSlice(file+'.json',{}), false);
}
assert.equal(validSlice('analytics_results.json',{events:[]}),true);
assert.equal(validSlice('analytics_history.json',{schema_version:999,labels:[],items:{}}),false);
const stamp=1700000000;
const codes=Array.from({length:23},(_,i)=>'item'+i);
const groups={raw:codes.slice(0,7),craft:codes.slice(7,20),cases:codes.slice(20)};
const twelve=row=>Array.from({length:12},()=>row);
const makeCell=n=>n?{c:[n,2,1],t:twelve([1,0,0]),v:{c:[n,2,1],t:twelve([1,0,0]),u:twelve([0.5,0.1,0.2])}}:{c:[0,1,0],v:{c:[0,1,0]}};
const makeSide=n=>({regular:makeCell(n),strong:makeCell(0)});
const makeHorizon=n=>({bull:makeSide(n),bear:makeSide(0)});
const items=Object.fromEntries(codes.map((c,i)=>[c,{'6h':makeHorizon(i+1),'24h':makeHorizon(1)}]));
const block={coverage_start_ts:stamp-3600,coverage_end_ts:stamp,items};
const data={...block,schema_version:1,snapshot_ts:stamp,model_version:String(stamp-3600),
  groups,thresholds:[1,2,3,4,5,6,7,8,10,12,15,20],periods:{'7d':block,'30d':block,all:block}};
assert.ok(validSlice('analytics_which_way.json',data));
const state={horizon:'6h',side:'both',threshold:4,item:'all_items',period:'30d',strength:'regular'};
assert.deepEqual(aggregate(data,state,'regular'),{n:276,pending:69,missing:23,worked:23,right:0,against:0,flat:253});
for(const n of [0,1,29,30]) {
  items.item0['6h'].bull.regular=makeCell(n);
  const html=InsightsView.prototype.results.call({data,state:{...state,item:'item0'}});
  assert.equal(html.includes('Small sample'),n>0 && n<30);
  assert.equal(html.includes('No completed signals'),!n);
  assert.doesNotMatch(html,/NaN|0\/0/);
}
items.item0['6h'].bull.regular.t[0][2]=2;
assert.equal(validSlice('analytics_which_way.json',data),false);

const good={events:[]};
const original=globalThis.fetch;
try {
  for (const invalid of ['{}','<html>','{"events":{}}']) {
    store.clearCache();
    const attempts=[];
    globalThis.fetch=async url=>{
      attempts.push(url);
      return new Response(attempts.length===1?invalid:JSON.stringify(good));
    };
    assert.deepEqual(await store.fetchSlice('analytics_results.json'),good);
    assert.equal(attempts.length,2);
    assert.deepEqual(await store.fetchSlice('analytics_results.json'),good);
    assert.equal(attempts.length,2);
  }
  store.clearCache();
  globalThis.fetch=async()=>new Response('{}');
  await assert.rejects(store.fetchSlice('analytics_results.json'));
  assert.equal(store.cache.size,0);
  globalThis.fetch=async()=>new Response(JSON.stringify(good));
  assert.deepEqual(await store.fetchSlice('analytics_results.json'),good);

  // A bid above the ask is a skew between two requests, not a negative spread
  {
    const { formatSpreadPct } = await import('../public/js/utils/format.js');
    assert.equal(formatSpreadPct(1.01, 1, -0.99), '0.00%');
    assert.equal(formatSpreadPct(1, 1.01), '1.00%');
    assert.equal(formatSpreadPct(null, 1, null), '—');
  }
  // Revision-pinned contract validation & unified spread rounding
  const makePerf=ts=>({schema_version:1,snapshot_ts:ts,model_version:'v1',coverage_start_ts:ts-3600,coverage_end_ts:ts,threshold_tenths:5,items:{steel:{'6h':[],'24h':[]}}});
  const perfDoc=makePerf(1700000000);
  assert.equal(validSlice('rev/signal_performance_1700000000.json',perfDoc),true);
  assert.equal(validSlice('rev/signal_performance_1700000000.json',{}),false);
  assert.equal(formatSpreadPct(1.993,1.994,0.05),'0.05%');
  assert.equal(formatSpreadPct(1.992,1.995,0.15),'0.15%');
  assert.equal(formatSpreadPct(0.206,0.207,0.485),'0.49%');
  assert.equal(formatSpreadPct(0.099,0.1,1.01),'1.01%');
  assert.equal(formatSpreadPct(null,null,0.485),'0.48%');
  assert.equal(formatSpreadPct(0,0,null),'—');

  // store.paired() pinned revision recovery
  store.clearCache();
  const baseDoc=makePerf(10000);
  const mismatched=makePerf(20000);
  const pinned=makePerf(10000);
  globalThis.fetch=async url=>{
    if(url.includes('/rev/signal_performance_10000.json')) return new Response(JSON.stringify(pinned));
    if(url.includes('signal_performance.json')) return new Response(JSON.stringify(mismatched));
    return new Response(JSON.stringify(baseDoc));
  };
  const [rb1,re1]=await store.paired('analytics_history.json','signal_performance.json',baseDoc,{retryDelays:[]});
  assert.equal(rb1.snapshot_ts,10000);
  assert.equal(re1.snapshot_ts,10000);

  // store.paired() retry recovery when rev file is absent
  const makeHist=ts=>({schema_version:2,snapshot_ts:ts,model_version:'v1',coverage_start_ts:ts-3600,coverage_end_ts:ts,labels:[ts],gaps:[],items:{steel:{mid:[1],s6:[0],s24:[0],t6:[0],t24:[0],mg:[],m6:[],m24:[],z6:[],z24:[]}}});
  store.clearCache();
  let retries=0, extraCalls=0;
  globalThis.fetch=async url=>{
    if(url.includes('/rev/')) return new Response('',{status:404});
    if(url.includes('signal_performance.json')) {
      extraCalls++;
      return new Response(JSON.stringify(makePerf(extraCalls>=2?20000:30000)));
    }
    return new Response(JSON.stringify(makeHist(20000)));
  };
  const [rb2,re2]=await store.paired('analytics_history.json','signal_performance.json',baseDoc,{retryDelays:[0,1],onRetry:()=>{retries++;}});
  assert.equal(rb2.snapshot_ts,20000);
  assert.equal(re2.snapshot_ts,20000);
  assert.equal(retries,0);

  // store.paired() SNAPSHOT_CHANGED error after bounded retries
  store.clearCache();
  let retryNotifications=0;
  globalThis.fetch=async url=>{
    if(url.includes('/rev/')) return new Response('',{status:404});
    if(url.includes('signal_performance.json')) return new Response(JSON.stringify(makePerf(30000)));
    return new Response(JSON.stringify(makeHist(20000)));
  };
  await assert.rejects(
    ()=>store.paired('analytics_history.json','signal_performance.json',baseDoc,{retryDelays:[0,1],onRetry:()=>{retryNotifications++;}}),
    err=>err.code==='SNAPSHOT_CHANGED'
  );
  assert.equal(retryNotifications,1);
} finally {globalThis.fetch=original;}
console.log('Contracts, fallback and Results checks passed');
