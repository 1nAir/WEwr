import assert from 'node:assert/strict';
import { AnalyticsView } from '../public/js/views/analyticsView.js';
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
const view = new AnalyticsView(null);
const sample=(prev_tier,tier,tier_age_sec=60,tier_age_lower_bound=false)=>({prev_tier,tier,tier_age_sec,tier_age_lower_bound});
for(let from=-2;from<=2;from++)for(let to=-2;to<=2;to++){
 const item={forecast_6h:sample(from,to,3600)};
 assert.equal(view.changed(item),from!==to);
}
for(const f of [sample(3,0),sample(-2,-3),sample(1,0,3601), sample(1,2,-1),sample(null,2),sample(2,null),sample(1,0,10,true),sample(1,0,null)]){
 assert.equal(view.changed({forecast_24h:f}),false);
}
const a={code:'a',forecast_6h:sample(-2,0,100),forecast_24h:sample(1,2,20)};
const b={code:'b',forecast_6h:sample(-2,2,10)};
view.data={items:{a,b}};
view.filter='changed';
assert.equal(view.getFilterCounts().changed,2);
assert.deepEqual(view.getFilteredSortedItems(),[b,a]);
assert.deepEqual(view.recentChanges(a).map(x=>x.horizon),['24h','6h']);
console.log('Transitions, boundary checks, counts and sorting passed');

assert.ok(view.changed({forecast_6h:sample(1,2,3599)}));
assert.ok(view.changed({forecast_6h:sample(-1,0,0)}));
const fixture=JSON.parse(await (await import('node:fs/promises')).readFile(new URL('changes-1797857595.json',import.meta.url)));
view.data={items:fixture};
assert.equal(view.getFilteredSortedItems().length,9);
assert.deepEqual(view.recentChanges(fixture.concrete).map(x=>x.f.tier),[0,0]);
view.filter='all';
view.data={items:[2.13,2.38,-2.15,-2.5].map(score=>({forecast_24h:{score}}))};
assert.deepEqual(view.getFilteredSortedItems().map(x=>x.forecast_24h.score),[-2.5,2.38,-2.15,2.13]);
// Level first, then score, then name. Missing scores stay last in both directions.
const row=(code,tier,score,vol)=>({code,forecast_24h:{tier,score},vol_spike_x:vol});
view.data={items:[row('e',0,null,1),row('d',1,1.1,2),row('c',-2,-.9,3),row('b',1,.6,0),row('a',-1,-.6,4)]};
const order=()=>view.getFilteredSortedItems().map(x=>x.code).join('');
assert.equal(order(),'cdabe');
view.sortDesc=false;
assert.equal(order(),'abdce');
view.sortField='vol_spike_x';view.sortDesc=true;
assert.equal(order(),'acdeb');
