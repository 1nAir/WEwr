// Run from the project root with playwright-core and Chrome. Only serve local QA fixtures.
const {chromium} = require('playwright-core');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const base = path.resolve(process.env.QA_DIR || '.venv/release');
const fixtures=path.resolve(process.env.QA_DATA || 'public/data');
const dir = path.join(base,'screens');
fs.mkdirSync(dir,{recursive:true});
async function review(browser,width,height) {
  const page = await browser.newPage({viewport:{width,height},hasTouch:width<600,isMobile:width<600});
  page.setDefaultTimeout(5500);
  let offline=false;
  const requests=[],errors=[];
  page.on('pageerror',e=>errors.push(e.stack));
  page.on('console',msg=>{ if(msg.type()==='error' && !offline) errors.push(msg.text()); });
  await page.route('**/*', route=>{
    const url=new URL(route.request().url());
    const name=decodeURIComponent(url.pathname).split('/').pop();
    if (name.endsWith('.json')) {
      requests.push(name);
      if (offline && name==='meta.json') return route.abort();
      const file=path.join(fixtures,path.basename(name));
      return route.fulfill({path:file});
    }
    if (name==='chart.umd.min.js') return route.fulfill({path:path.join(base,'chart.js')});
    if (url.hostname==='localhost') {
      const root=path.resolve('public');
      const file=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
      if (file.startsWith(root+path.sep) && fs.existsSync(file)) return route.fulfill({path:file});
    }
    return route.fulfill({status:200,contentType:'text/plain',body:''});
  });
  const wait = ms=>page.waitForTimeout(ms);
  const go = async hash=>{
    await page.evaluate(hash=>location.hash=hash,hash);
    await wait(240);
    await page.locator('#route-status').waitFor({state:'hidden'});
  };
  const click = s=>page.locator(s+':visible').first().click();
  const shot = async name=>{
    if(['full','jump','compare'].includes(name)) await wait(1100);
    const metrics=await page.evaluate(()=>[document.documentElement.scrollWidth,document.querySelectorAll('.item-row').length,
      Object.values(window.Chart?.instances||{}).filter(i=>!i.canvas?.isConnected).length]);
    console.log(width,name,...metrics);
    await page.screenshot({path:path.join(dir,width+'-'+name+'.png')});
    assert.equal(metrics[0],width);
    assert.equal(metrics[2],0);
  };
  try {
    await page.goto('http://localhost/#favorites');
    await page.waitForSelector('[data-pick]');
    for(const code of ['steel','lead','wood','limestone']) await click('[data-pick="'+code+'"]');
    await click('[data-edit]');
    await page.waitForSelector('[data-item=steel] svg');
    await click('[data-show=steel]');
    const spreads = await page.locator('.market-head > span:last-child').allTextContents();
    assert.equal(spreads.length,4);
    assert(spreads.every(s=>/^Spread (?:-?\d+\.\d{2}%|—)/.test(s)));
    const header = await page.locator('.watchlist .tool-row').first().evaluate(el=>
      [...el.children].map(c=>c.offsetTop+c.offsetHeight/2));
    assert(Math.max(...header)-Math.min(...header)<6);
    await shot('favorites');
    assert.deepEqual(requests,['meta.json','summary.json','watchlist_history.json']);
    await click('.watch-events');
    await page.waitForURL('**/#analytics/events');
    await page.waitForSelector('.event-row');
    for (const section of ['analytics/results','analytics/events','analytics/signals','profitability','market/orderbook','market/trades','market/leaderboards','companies/items','companies/countries']) {
      await go(section);
      await shot(section.split('/').pop());
    }
    const visible = sel=>page.locator(sel+':visible').first();
    const charts = ()=>page.evaluate(()=>Object.values(Chart.instances).filter(c=>!c.canvas?.isConnected).length);
    const keys = await page.evaluate(async()=>Object.keys((await import('/js/store.js')).store.meta.items));
    assert.equal(keys.length,23);
    assert(fs.statSync(path.join(fixtures,'summary.json')).size <= 20000);
    const sorted = await page.evaluate(async()=>{
      const {AnalyticsView}=await import('/js/views/analyticsView.js');
      const view=new AnalyticsView(null);
      view.getAllItemsList=()=>[2.13,-2.15,2.38,null,-2.50].map(score=>({forecast_24h:{score}}));
      return view.getFilteredSortedItems().map(x=>x.forecast_24h.score);
    });
    assert.deepEqual(sorted,[-2.50,2.38,-2.15,2.13,null]);
    const changes = await page.evaluate(async()=>{
      const {AnalyticsView}=await import('/js/views/analyticsView.js');
      const view=new AnalyticsView(null);
      const faded = {tier:0, prev_tier:1, tier_age_sec:600};
      return [0,1,-1,null].map(tier=>view.changed({forecast_24h:{...faded,tier}}));
    });
    assert.deepEqual(changes,[true,false,true,false]);
    const presets = await page.evaluate(async()=>{
      const {HistoryChartWidget}=await import('/js/components/historyChart.js');
      return ['top','extreme50'].map(presetSort=>{
        const values = {missing:null,nan:NaN,zero:0,high:95,mid:50};
        const hiddenItems = new Set();
        HistoryChartWidget.prototype.applyDefaultVisiblePreset.call({
          defaultVisibleCount:3, getAvailableItemCodes:()=>Object.keys(values),
          getActiveMetricDef:()=>({presetSort}), getLatestValueForCode:c=>values[c], hiddenItems
        });
        return [...hiddenItems].sort();
      });
    });
    assert.deepEqual(presets,[['missing','nan'],['missing','nan']]);
    assert.equal((await page.locator('.nav-tab').evaluateAll(ns=>new Set(ns.map(n=>n.offsetTop)).size)),1);
    for(const n of [0,1,23]) {
      await page.evaluate(({keys,n})=>localStorage.setItem('wealthrate_prefs_v1',JSON.stringify({favorites:keys.slice(0,n)})),{keys,n});
      requests.length = 0;
      await page.goto('http://localhost/?n='+n+'#favorites');
      await page.waitForSelector('.watchlist');
      if(n) await visible('.market-card .signal-plot').waitFor();
      assert.deepEqual(requests,['meta.json','summary.json',...(n?['watchlist_history.json']:[])]);
      assert.equal(await page.locator('.market-card').count(),n);
      if(n===1) {
        await click('.market-head');
        const slider=visible('.price-view [role=slider]');
        await slider.press('ArrowLeft');
        assert.equal(Number(await slider.getAttribute('aria-valuenow')),Number(await slider.getAttribute('aria-valuemax'))-1);
        await click('.market-head');
        assert.equal(await page.locator('#view-favorites canvas').count(),0);
      }
    }
    await page.evaluate(()=>localStorage.setItem('wealthrate_prefs_v1',JSON.stringify({favorites:['lead']})));
    await page.goto('http://localhost/?events#analytics/events');
    await visible('.event-row').waitFor();
    const events=JSON.parse(fs.readFileSync(path.join(fixtures,'analytics_results.json'))).events;
    if(events.length>150) {
      await click('[data-more]');
      assert.equal(await page.locator('.event-row').count(),Math.min(300,events.length));
    }
    await page.selectOption('[name=scope]','favorites');
    assert.equal(await page.locator('.event-row').count(),Math.min(150,events.filter(e=>e.item==='lead').length));
    const previous = JSON.parse(await page.evaluate(()=>localStorage.getItem('wealthrate_prefs_v1'))).last_seen_events_ts;
    await page.selectOption('#subview-events [name=horizon]','6h');
    assert.equal(JSON.parse(await page.evaluate(()=>localStorage.getItem('wealthrate_prefs_v1'))).last_seen_events_ts,previous);
    await page.selectOption('#subview-events [name=horizon]','all');
    const link=await visible('.event-row').getAttribute('href');
    await click('.event-row');
    await visible('#analytics-history-chart-mount .signal-plot').waitFor();
    await wait(300);
    assert.equal(await visible('[data-fhc-horizon].active').getAttribute('data-fhc-horizon'),new URLSearchParams(link.split('?')[1]).get('horizon'));
    await shot('jump');
    assert.equal(await page.locator('[data-fhc-mode]').count(),0);
    assert(await visible('.event-pin').innerText());
    await page.selectOption('.history-plot select',{index:1});
    await visible('.performance article').waitFor();
    await shot('performance');
    await click('[aria-label="Close signal details"]');
    await go('market/analytics?item=steel');
    assert(page.url().endsWith('#analytics/signals?item=steel'));
    for(const route of ['profitability','market/orderbook','market/trades','market/leaderboards','companies/items']) {
      await go(route);
      await click('tr.item-row');
      await wait(120);
      await shot(route.split('/').at(-1)+'-open');
      if(route==='profitability') {
        await click('[data-watch]');
        assert.equal(await visible('[data-watch]').getAttribute('aria-pressed'),'true');
        await page.setViewportSize({width:width<768?1440:360,height});
        await wait(180);
        assert.equal(await visible('.drawer-row td').getAttribute('colspan'),width<768?'5':'4');
        await page.setViewportSize({width,height});
      }
    }
    await go('market/orderbook');
    await page.locator('#orderbook-history-mount').scrollIntoViewIfNeeded();
    await visible('#orderbook-history-mount canvas').waitFor();
    await click('[data-metric=total_pp]');
    assert.equal(await page.locator('#orderbook-history-mount [data-item-code]').count(),20);
    await click('[data-metric=total_units]');
    assert.equal(await page.locator('#orderbook-history-mount [data-item-code]').count(),23);
    await click('[data-metric=spread_pct]');
    await click('[data-metric=buy_pressure_pct]');
    await click('[data-period=all]');
    await visible('#orderbook-history-mount .chart-actions small').waitFor();
    await go('market/trades');
    await click('[data-window="7d"]');
    const period = JSON.parse(fs.readFileSync(path.join(fixtures,'trades.json'))).periods['7d'];
    if(period.comparison?.is_complete) {
      assert((await visible('.trades-kpi-ribbon').innerText()).includes('vs prev 7d'));
      await shot('trades-7d');
    }
    for(let i=0;i<10;i++) {
      await click('[data-window="'+['24h','7d','30d','all'][i%4]+'"]');
      await click('[data-action=jump-history]');
      await visible('#trades-history-mount canvas').waitFor();
      assert.equal(await charts(),0);
    }
    await click('[data-metric=hourly_pp]');
    assert.equal(await page.locator('#trades-history-mount [data-item-code]').count(),20);
    await click('[aria-label="Switch to pcs"]');
    assert.equal(await page.locator('#trades-history-mount [data-item-code]').count(),23);
    const chip = visible('#trades-history-mount [data-item-code]:not(.is-hidden)');
    await chip.scrollIntoViewIfNeeded();
    await page.mouse.move(1,1);
    const styles = init=>page.evaluate(init=>{
      const ds = Chart.getChart(document.querySelector('#trades-history-mount canvas')).data.datasets;
      if (init) ds.forEach(d=>d.borderWidth=2.25);
      return ds.map(d=>[d.borderWidth,d.borderColor,Chart.helpers.color(d.borderColor).rgb.a]);
    },init);
    const original = await styles(true);
    for (const mode of ['hover','focus']) {
      await chip[mode]();
      const highlighted = await styles();
      assert.equal(highlighted.filter(([width])=>width>3).length,1);
      assert(highlighted.some((line,i)=>line[2]<original[i][2]));
      if (mode==='hover') await page.mouse.move(1,1);
      else await chip.blur();
      assert.deepEqual(await styles(),original);
    }
    await click('[aria-label="Solo"]');
    await click('[data-item-code]');
    await click('[aria-label="Restore"]');
    await click('[aria-label="Fullscreen"]');
    await page.keyboard.press('Shift+Tab');
    assert(await page.evaluate(()=>!!document.activeElement.closest('.chart-expanded')));
    await shot('full');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.chart-expanded').count(),0);
    await click('#btn-open-guide');
    await page.keyboard.press('Tab');
    assert(await page.evaluate(()=>!!document.activeElement.closest('#modal-guide')));
    await page.keyboard.press('Escape');
    assert(await page.evaluate(()=>document.activeElement.id==='btn-open-guide'));
    await click('#btn-open-guide');
    for (const key of ['Tab','Shift+Tab']) {
      await page.locator('#btn-live-refresh').focus();
      await page.keyboard.press(key);
      assert(await page.evaluate(()=>!!document.activeElement.closest('#modal-guide')));
    }
    await page.locator('#modal-guide').click({position:{x:2,y:2}});
    assert(await page.evaluate(()=>document.activeElement.id==='btn-open-guide'));
    offline=true;
    await page.goto('http://localhost/?failure#market/trades');
    await visible('#route-status button').waitFor();
    offline=false;
    await click('#route-status button');
    await visible('[data-trade-row]').waitFor();
    await click('[data-section=companies]');
    await visible('[data-comp-item-row]').waitFor();
    await page.goBack();
    await visible('[data-trade-row]').waitFor();
    const ts=await page.evaluate(async()=>(await import('/js/store.js')).store.meta.timestamps.trades);
    await page.clock.install({time:new Date(ts*1000)});
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    assert((await page.innerText('#header-updated-text')).includes('just now'));
    await page.clock.fastForward(61000);
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    assert((await page.innerText('#header-updated-text')).includes('1m ago'));
    assert.deepEqual(errors,[]);
  } catch(e) {console.log(errors,await page.locator('#route-status').innerText({timeout:800}).catch(()=>''));throw e;}
  finally {await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {for (const size of [[320,680],[360,780],[390,844],[768,1024],[1440,900],[780,360]]) {
    if(!process.env.QA_WIDTH || +process.env.QA_WIDTH===size[0]) await review(browser,...size);
  }} finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
