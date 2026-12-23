import assert from 'node:assert/strict';
import {validSlice} from '../public/js/contracts.js';
import {aggregate, InsightsView} from '../public/js/views/insightsView.js';
import {store} from '../public/js/store.js';

for (const file of ['meta','summary','watchlist_history','analytics_results','analytics_history','signal_performance','trades','leaderboards']) {
  assert.equal(validSlice(file+'.json',{}), false);
}
assert.equal(validSlice('analytics_results.json',{events:[]}),true);
assert.equal(validSlice('analytics_history.json',{schema_version:999,labels:[],items:{}}),false);
const stamp=1700000000;
const codes=Array.from({length:23},(_,i)=>'item'+i);
const groups={raw:codes.slice(0,7),craft:codes.slice(7,20),cases:codes.slice(20)};
const makeCell=n=>n?{c:[n,2,1],t:Array.from({length:12},()=>[1,0,0])}:{c:[0,1,0]};
const makeSide=n=>({regular:makeCell(n),strong:makeCell(0)});
const makeHorizon=n=>({bull:makeSide(n),bear:makeSide(0)});
const items=Object.fromEntries(codes.map((c,i)=>[c,{'6h':makeHorizon(i+1),'24h':makeHorizon(1)}]));
const block={coverage_start_ts:stamp-3600,coverage_end_ts:stamp,items};
const data={...block,schema_version:1,snapshot_ts:stamp,model_version:String(stamp-3600),
  groups,thresholds:[1,2,3,4,5,6,7,8,10,12,15,20],periods:{'7d':block,'30d':block,all:block}};
assert.ok(validSlice('analytics_which_way.json',data));
const state={horizon:'6h',side:'both',threshold:4,item:'all_items',period:'30d',strength:'regular'};
assert.deepEqual(aggregate(data,state,'regular'),{n:276,pending:69,missing:23,w:23,a:0,later:0});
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
} finally {globalThis.fetch=original;}
console.log('Contracts, fallback and Results checks passed');
