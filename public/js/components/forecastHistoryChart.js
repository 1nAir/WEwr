import {signalPlot, stamp, midText} from './signalPlot.js';
import { duration } from '../views/favoritesView.js';
import { chartActions } from './chartActions.js';
import { store } from '../store.js';
import { escapeHtml, renderItemName } from '../utils/format.js';

const CANONICAL_LINE_ORDER = [
  'fish', 'cookedFish',
  'livestock', 'steak',
  'grain', 'bread',
  'coca', 'cocain',
  'petroleum', 'oil',
  'lead', 'lightAmmo', 'ammo', 'heavyAmmo',
  'iron', 'steel',
  'limestone', 'concrete',
  'wood', 'paper',
  'case1', 'case2', 'scraps',
];

export class ForecastHistoryChart {
  constructor({
    mountEl,
    initialItem = null,
    initialPeriod = '7d',
    initialHorizon = '24h',
    onHistory,
    onStateChange = null,
  }) {
    this.mountEl = mountEl;
    this.selectedItem = initialItem;
    this.activePeriod = initialPeriod;
    this.activeHorizon = initialHorizon; // '24h' | '6h'
    this.onHistory = onHistory;
    this.onStateChange = onStateChange;

    this.periods = [
      { key: '24h', label: '24H', hours: 24 },
      { key: '3d', label: '3D', hours: 72 },
      { key: '7d', label: '7D', hours: 168 },
      { key: '30d', label: '30D', hours: 720 },
      { key: 'all', label: 'All Time', hours: 0 },
    ];

    this.historyData = null;
  }

  destroy() {
    this.cleanActions?.();

    this.token=null;
  }

  emitState() {
    if (typeof this.onStateChange === 'function') {
      this.onStateChange({
        item: this.selectedItem,
        period: this.activePeriod,
        horizon: this.activeHorizon,
      });
    }
  }

  setData(historyData, fallbackItem = null) {

    this.historyData = historyData;

    const codes = this.getAvailableItemCodes();
    if (!this.selectedItem || !codes.includes(this.selectedItem)) {
      this.selectedItem =
        fallbackItem && codes.includes(fallbackItem) ? fallbackItem : codes[0] || null;
    }
    this.renderShell();
    this.updateChart();
  }

  clearUrlTs() {
    if (typeof location === 'undefined' || !location.hash.includes('?')) return;
    const [path, query] = location.hash.split('?');
    const params = new URLSearchParams(query);
    if (!params.has('ts')) return;
    params.delete('ts');
    const rest = params.toString();
    history.replaceState(null, '', rest ? `${path}?${rest}` : path);
  }

  selectItem(code) {
    const codes = this.getAvailableItemCodes();
    if (!code || !codes.includes(code) || code === this.selectedItem) return;


    this.eventTs = null;
    this.clearUrlTs();
    this.selectedItem = code;
    this.emitState();
    this.syncTitleAndChips();
    this.updateChart();
  }

  getAvailableItemCodes() {
    const itemsMap = (this.historyData && this.historyData.items) || {};
    const prodLines = store.meta && store.meta.production_lines;
    const orderedRef = prodLines ? Object.values(prodLines).flat() : CANONICAL_LINE_ORDER;
    const orderIdx = new Map(orderedRef.map((c, idx) => [c, idx]));

    return Object.keys(itemsMap).sort((a, b) => {
      const idxA = orderIdx.has(a) ? orderIdx.get(a) : 999;
      const idxB = orderIdx.has(b) ? orderIdx.get(b) : 999;
      return idxA - idxB;
    });
  }

  formatSigned(val, decimals = 2, suffix = '') {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
    const raw = Number(val);
    const eps = 0.5 * Math.pow(10, -decimals);
    const n = Math.abs(raw) < eps ? 0 : raw;
    return `${n > 0 ? '+' : ''}${n.toFixed(decimals)}${suffix}`;
  }

  formatLogSpan(labels) {
    if (!labels || labels.length < 2) return 'Live Log';
    const hrs = (labels[labels.length - 1] - labels[0]) / 3600;
    if (hrs < 48) return `Live Log • ${hrs.toFixed(1)}h`;
    return `Live Log • ${(hrs / 24).toFixed(1)}d`;
  }

  jump(horizon, ts) {
    this.activeHorizon = horizon;
    this.eventTs = ts;
    if (ts && ts < this.historyData.labels.at(-1) - 86400) this.activePeriod = 'all';
    this.emitState();
    this.setData(this.historyData, this.selectedItem);
    this.mountEl.scrollIntoView({block:'start'});
  }

  getLatestScoreAndTier(code) {
    const it = this.historyData?.items?.[code];
    if (!it) return { score: null, tier: 0 };
    const sArr = this.activeHorizon === '6h' ? it.s6 : it.s24;
    const tArr = this.activeHorizon === '6h' ? it.t6 : it.t24;
    if (!Array.isArray(sArr)) return { score: null, tier: 0 };
    for (let i = sArr.length - 1; i >= 0; i--) {
      if (sArr[i] !== null && sArr[i] !== undefined) {
        return { score: Number(sArr[i]), tier: Number(tArr?.[i] ?? 0) };
      }
    }
    return { score: null, tier: 0 };
  }

  renderShell() {
    this.cleanActions?.();
    if (!this.mountEl) return;

    const labels = this.historyData?.labels || [];
    const codes = this.getAvailableItemCodes();

    if (!this.historyData || !labels.length || !codes.length) {
      this.mountEl.innerHTML = `
        <div class="chart-panel" style="padding:20px;text-align:center">
          <div style="font-size:0.88rem;font-weight:600;color:var(--text-primary);margin-bottom:4px">
            Live Forecast History
          </div>
          <div class="text-muted" style="font-size:0.78rem">
            Live history chart will appear automatically once the next 10-minute data update publishes <code>analytics_history.json</code>.
          </div>
        </div>
      `;
      return;
    }

    const periodBtns = this.periods
      .map(
        (p) => `
        <button type="button" class="filter-pill ${p.key === this.activePeriod ? 'active' : ''}" data-fhc-period="${p.key}">
          ${escapeHtml(p.label)}
        </button>`
      )
      .join('');

    const horizonBtns = [
      { key: '24h', label: '24h Sig' },
      { key: '6h', label: '6h Sig' },
    ]
      .map(
        (h) => `
        <button type="button" class="filter-pill ${h.key === this.activeHorizon ? 'active' : ''}" data-fhc-horizon="${h.key}">
          ${escapeHtml(h.label)}
        </button>`
      )
      .join('');


    const chipsHtml = codes
      .map((code) => {
        const meta = store.getItemMeta(code);
        const isSelected = code === this.selectedItem;
        const { score, tier } = this.getLatestScoreAndTier(code);
        const valCls = tier >= 1 ? 'text-buy' : tier <= -1 ? 'text-sell' : 'text-muted';
        return `
          <button
            type="button"
            class="chart-item-chip ${isSelected ? 'is-selected' : 'is-radio-dim'}"
            data-fhc-item="${escapeHtml(code)}"
            style="--chip-color: ${escapeHtml(meta.color)}"
            title="Inspect live forecast history for ${escapeHtml(meta.name)}"
          >
            <span class="chart-chip-bar" style="background:${escapeHtml(meta.color)}"></span>
            <img src="assets/${escapeHtml(code)}.webp" alt="" class="chart-chip-icon" loading="lazy" />
            <span class="chart-chip-name">${renderItemName(meta)}</span>
            <span class="chart-chip-val mono ${valCls}" data-fhc-chip-val="${escapeHtml(code)}">
              ${score !== null ? this.formatSigned(score, 2) : '—'}
            </span>
          </button>
        `;
      })
      .join('');

    this.mountEl.innerHTML = `
      <div class="chart-panel">
        <div class="chart-header">
          <div class="chart-title-group">
            <div class="chart-title fhc-title" data-role="fhc-title"></div>
            <span class="chart-scrub-badge mono" data-role="scrub-time">${escapeHtml(this.formatLogSpan(labels))}</span>
          </div>
          <div class="chart-controls">
            <div class="filter-pills" data-role="periods">${periodBtns}</div>
            <div class="filter-pills" data-role="horizons">${horizonBtns}</div>

          </div>
        </div>

        <div class="event-pin"></div><div class="history-plot" aria-label="Price &amp; Signals"></div><div class="performance"></div>
        <div class="chart-chips-grid" data-role="chips-grid">
          ${chipsHtml}
        </div>
      </div>
    `;

    this.syncTitleAndChips();
    this.bindEvents();
    chartActions(this);
  }

  syncTitleAndChips() {
    const titleEl = this.mountEl.querySelector('[data-role="fhc-title"]');
    if (titleEl && this.selectedItem) {
      const meta = store.getItemMeta(this.selectedItem);
      titleEl.innerHTML = `
        <img src="assets/${escapeHtml(this.selectedItem)}.webp" alt="" class="fhc-title-icon" />
        <span>Forecast History — ${escapeHtml(meta.name)}</span>
      `;
    }

    this.mountEl.querySelectorAll('[data-fhc-item]').forEach((el) => {
      const code = el.dataset.fhcItem;
      const isSelected = code === this.selectedItem;
      el.classList.toggle('is-selected', isSelected);
      el.classList.toggle('is-radio-dim', !isSelected);

      const valEl = el.querySelector(`[data-fhc-chip-val="${CSS.escape(code)}"]`);
      if (valEl) {
        const { score, tier } = this.getLatestScoreAndTier(code);
        valEl.textContent = score !== null ? this.formatSigned(score, 2) : '—';
        valEl.classList.remove('text-buy', 'text-sell', 'text-muted');
        valEl.classList.add(tier >= 1 ? 'text-buy' : tier <= -1 ? 'text-sell' : 'text-muted');
      }
    });
  }

  bindEvents() {
    this.mountEl.querySelectorAll('[data-fhc-period]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activePeriod = btn.dataset.fhcPeriod;
        this.mountEl
          .querySelectorAll('[data-fhc-period]')
          .forEach((b) => b.classList.toggle('active', b === btn));
        this.emitState();
        this.updateChart();
      });
    });

    this.mountEl.querySelectorAll('[data-fhc-horizon]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.eventTs=null;
        this.clearUrlTs();
        this.activeHorizon = btn.dataset.fhcHorizon;
        this.mountEl
          .querySelectorAll('[data-fhc-horizon]')
          .forEach((b) => b.classList.toggle('active', b === btn));
        this.emitState();
        this.syncTitleAndChips();
        this.updateChart();
      });
    });

    this.mountEl.querySelectorAll('[data-fhc-item]').forEach(btn=>{
      btn.onclick=()=>this.selectItem(btn.dataset.fhcItem);
    });
  }

  updateChart() {
    this.token=Symbol();
    const plot=this.mountEl.querySelector('.history-plot');
    if(!plot)return;
    const h=this.activeHorizon;
    this.mountEl.querySelector('.performance').replaceChildren();
    const event=this.mountEl.querySelector('.event-pin');
    if(this.eventTs) {
      event.innerHTML=`<span>Selected event · ${stamp(this.eventTs)} · ${h}</span><button type="button" class="action pin-close" aria-label="Clear selected event">×</button>`;
      event.querySelector('button').onclick=()=>{
        this.eventTs=null;
        this.clearUrlTs();
        this.updateChart();
      };
    } else {
      event.replaceChildren();
    }
    this.highlight=signalPlot(plot,this.historyData,this.selectedItem,h,
      this.periods.find(p=>p.key===this.activePeriod)?.hours,
      {eventTs:this.eventTs,onMarker:marker=>this.inspect(marker)});
    const widen=plot.querySelector('[data-widen]');
    if(widen)widen.onclick=()=>this.mountEl.querySelector('[data-fhc-period="7d"]').click();
  }

  async inspect(marker) {
    const [time,kind]=marker, code=this.selectedItem,h=this.activeHorizon;
    const token=this.token=Symbol();
    let panel=this.mountEl.querySelector('.performance');
    panel.textContent='Loading signal…';
    let data;
    try {
      const [base,extra]=await store.paired('analytics_history.json','signal_performance.json',this.historyData,{
        onRetry:()=>{
          if(token===this.token) panel.textContent='Snapshot updating, syncing signal details…';
        },
      });
      if(token!==this.token)return;
      if(this.historyData!==base) {
        this.historyData=base;
        this.onHistory?.(base);
        this.updateChart();
        this.token=token;
        panel=this.mountEl.querySelector('.performance');
      }
      data=extra.items[code][h];
    } catch (err) {
      if(token!==this.token)return;
      panel.innerHTML=err?.code==='SNAPSHOT_CHANGED'
        ?'<div class="perf-sub">Market history is updating to a newer snapshot. Please retry in a moment.</div><button type="button" class="action" style="margin-top:6px">Retry signal details</button>'
        :'<button type="button" class="action">Retry signal details</button>';
      panel.querySelector('button').onclick=()=>this.inspect(marker);
      return;
    }
    const rows=data.filter(r=>kind===3?r[4]===time && r[5]==='neutral' && r[1]!=='chg':r[0]===time);
    const pct=n=>Number.isFinite(n)?(n>0?'+':'')+n.toFixed(2)+'%':'—';
    const status={with_only:'With first',with_then_against:'With first → Later against',against_first:'Against first',pending:'Pending',missing:'Missing',no_crossing:'No crossing'};
    const ends={active:'Still active',horizon_cap:'Horizon reached',gap:'Incomplete phase',neutral:'Faded',reversal:'Reversed'};
    const moveLabels={neutral:'At fade',active:'Current move',reversal:'At reversal',horizon_cap:'At horizon'};
    const body=rows.map(r=>{
      const [t,k,v,mid,end,reason,close,move,hi,ht,lo,lt,result,cross,parent]=r;
      const moveCls=Number.isFinite(move)?(move>0?'text-buy':move<0?'text-sell':''):'';
      const outcomeCls=result==='with_only'?'text-buy':result==='against_first'?'text-sell':result==='with_then_against'?'text-btc':'text-secondary';
      const moveLabel=moveLabels[reason]||'At phase end';
      const afterFade=cross && end && cross>end
        ?`<details class="perf-after-fade"><summary>After fade</summary><p>Evaluated over the full ${h} window from ${stamp(t)}. The ±0.5% boundary was crossed at ${stamp(cross)}, after fading at ${stamp(end)}.</p></details>`
        :'';
      return `<article><strong class="perf-entry-title">${['↓↓','↓','•','↑','↑↑'][v+2]} ${k==='reg'?'Regular':k==='str'?'Strong':'Level change only'}</strong>
        <div class="perf-rows">
          <div class="perf-row"><span>Issued</span><span class="mono">${stamp(t)} · Mid ${midText(mid)} ₿</span></div>
          ${parent != null ? `<div class="perf-row"><span>Run started</span><span class="mono">${stamp(parent)}</span></div>` : ''}
          <div class="perf-row"><span>${ends[reason]}</span><span class="mono">${stamp(end)} · ${duration(end - t)}</span></div>
          <div class="perf-row"><span>${moveLabel}</span><b class="mono ${moveCls}">Mid ${midText(close)} ₿ · ${pct(move)}</b></div>
          <div class="perf-row"><span>Best</span><span class="mono text-buy">${pct(hi)} · ${stamp(ht)}</span></div>
          <div class="perf-row"><span>Worst</span><span class="mono text-sell">${pct(lo)} · ${stamp(lt)}</span></div>
        </div>
        ${result?`<div class="perf-outcome ${outcomeCls}">${h} · ±0.5% · ${status[result]} ${cross?'· '+stamp(cross):''}${afterFade}</div>`:''}</article>`;
    }).join('');
    panel.innerHTML=`<div class="perf-head"><div><strong>Signal Performance</strong>
      <div class="perf-sub">${escapeHtml(store.getItemMeta(code).name)} · ${h} ${kind===3?'· Faded '+stamp(time):''}</div></div>
      <button type="button" class="action perf-close" aria-label="Close signal details">×</button></div>
      ${body||'No recorded entry ended here within the horizon.'}
      <small>Signed mid-price moves include the last phase observation. Spread and execution excluded.</small>`;
    if(rows.length)this.highlight?.(rows[0][0],rows[0][4],marker);
    else this.highlight?.(time,time,marker);
    if (panel.getBoundingClientRect().top > innerHeight - 90) panel.scrollIntoView({block:'nearest'});
    panel.querySelector('button').onclick=()=>{
      panel.replaceChildren();
      this.highlight?.(time,time,null);
      const svg=this.mountEl.querySelector('.signal-plot');
      const pick=this.mountEl.querySelector('.history-plot select');
      if(pick) pick.value='';
      svg.focus({preventScroll:true});
      svg.scrollIntoView({block:'nearest'});
    };
  }
}
