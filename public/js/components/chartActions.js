import { store } from '../store.js';

/** Turns a button into a full screen switch for widget.mountEl. */
export function bindFullscreen(widget, button) {
  const mount = widget.mountEl;
  const label = open => {
    button.textContent = open ? '×' : '⛶';
    button.title = open ? 'Exit fullscreen' : 'Fullscreen';
    button.setAttribute('aria-label', button.title);
  };
  label(false);
  button.onclick = () => {
    if (widget.closeFull) return widget.closeFull();
    const y = window.scrollY, overflow = document.body.style.overflow;
    const keydown = e => {
      if (e.key === 'Escape') return widget.closeFull();
      if (e.key !== 'Tab') return;
      const tabs = [...mount.querySelectorAll('button,select,a[href],input,[tabindex="0"]')].filter(el => el.offsetWidth && !el.disabled);
      if (document.activeElement === (e.shiftKey ? tabs[0] : tabs.at(-1))) {
        e.preventDefault();
        (e.shiftKey ? tabs.at(-1) : tabs[0]).focus();
      }
    };
    document.body.style.overflow = 'hidden';
    mount.classList.add('chart-expanded');
    mount.setAttribute('role', 'dialog');
    mount.setAttribute('aria-modal', 'true');
    mount.setAttribute('aria-label', widget.title || 'Chart');
    mount.addEventListener('keydown', keydown);
    label(true);
    button.focus({ preventScroll: true });
    widget.closeFull = () => {
      widget.closeFull = null;
      mount.removeEventListener('keydown', keydown);
      mount.classList.remove('chart-expanded');
      ['role', 'aria-modal', 'aria-label'].forEach(name => mount.removeAttribute(name));
      document.body.style.overflow = overflow;
      label(false);
      window.scrollTo({ top: y, behavior: 'instant' });
      button.focus({ preventScroll: true });
      widget.chartInstance?.resize();
    };
    widget.chartInstance?.resize();
  };
}

export function chartActions(widget) {
  const mount = widget.mountEl;
  const tools = document.createElement('div');
  tools.className = 'chart-actions';
  const header = mount.querySelector('.chart-header');
  const titleGroup = header?.querySelector('.chart-title-group');
  if (header && titleGroup) {
    const topRow = document.createElement('div');
    topRow.className = 'chart-top-row';
    header.insertBefore(topRow, titleGroup);
    topRow.append(titleGroup, tools);
  } else {
    mount.querySelector('.chart-panel').prepend(tools);
  }
  function action(label, title, handler) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'action';
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute('aria-label',title);
    btn.onclick = handler;
    tools.append(btn);
    return btn;
  }
  const multi = !!widget.hiddenItems;
  const codes = widget.getAvailableItemCodes();
  if (multi) {
    const solo = action('Solo','Solo',()=>{
      if (widget.restore) {
        widget.hiddenItems = widget.restore;
        widget.restore = null;
        widget.solo = false;
        widget.syncChipClasses();
        widget.updateChart();
        solo.textContent = 'Solo';
      } else {
        widget.solo = !widget.solo;
        solo.textContent = widget.solo ? 'Pick a line' : 'Solo';
      }
      solo.setAttribute('aria-label',solo.textContent);
    });
    const originals = new WeakMap();
    let hovered = null, focused = null;
    function emphasize() {
      const chart = widget.chartInstance;
      if (!chart) return;
      const code = hovered ?? focused;
      const active = code != null && !widget.hiddenItems.has(code);
      for (const ds of chart.data.datasets) {
        const original = originals.get(ds) || {borderWidth:ds.borderWidth, borderColor:ds.borderColor};
        if (!active) {
          Object.assign(ds,original);
          originals.delete(ds);
          continue;
        }
        originals.set(ds,original);
        const selected = ds.itemCode === code;
        ds.borderWidth = selected ? Math.max(3.6,original.borderWidth) : original.borderWidth;
        ds.borderColor = selected ? original.borderColor
          : window.Chart.helpers.color(original.borderColor).clearer(0.75).rgbString();
      }
      chart.update('none');
    }
    mount.querySelectorAll('[data-item-code]').forEach(el=>{
      const code = el.dataset.itemCode;
      el.addEventListener('click',e=>{
        if (!widget.solo) return;
        e.stopImmediatePropagation();
        widget.restore ||= new Set(widget.hiddenItems);
        widget.isolateEntity(code);
        solo.textContent = 'Restore';
        solo.setAttribute('aria-label','Restore');
      },true);
      el.addEventListener('focus',()=>{ focused=code; emphasize(); });
      el.addEventListener('blur',()=>{ focused=null; emphasize(); });
      el.addEventListener('mouseenter',()=>{ hovered=code; emphasize(); });
      el.addEventListener('mouseleave',()=>{ hovered=null; emphasize(); });
    });
    const units = {hourly_pp:'hourly_units',total_pp:'total_units'};
    if (units[widget.activeMetric]) action('Switch to pcs','Switch to pcs',()=>{
      mount.querySelector(`[data-metric="${units[widget.activeMetric]}"]`)?.click();
    });
  }
  let beforeMine;
  const star = action('★ Mine','Show favorites',()=>{
    const picks = codes.filter(code=>store.prefs.favorites.includes(code));
    if (!picks.length) return;
    if (multi) {
      if(beforeMine) {
        widget.hiddenItems=beforeMine;
        beforeMine=null;
      } else {
        beforeMine=new Set(widget.hiddenItems);
        widget.hiddenItems = new Set(codes.filter(c=>!picks.includes(c)));
      }
      star.setAttribute('aria-pressed',String(!!beforeMine));
      widget.syncChipClasses();
      widget.updateChart();
    } else {
      const only = star.getAttribute('aria-pressed')!=='true';
      star.setAttribute('aria-pressed',String(only));
      mount.querySelectorAll('[data-fhc-item]').forEach(el=>el.hidden=only && !picks.includes(el.dataset.fhcItem));
      if (only && !picks.includes(widget.selectedItem)) widget.selectItem(picks[0]);
    }
  });
  mount.querySelector('[data-action="preset-top"]')?.addEventListener('click',()=>{
    beforeMine=null;
    star.setAttribute('aria-pressed','false');
  });
  const updateStar = ()=>{
    const empty=!codes.some(c=>store.prefs.favorites.includes(c));
    if(empty && star.getAttribute('aria-pressed')==='true') {
      if(multi && beforeMine) {
        widget.hiddenItems=beforeMine;
        beforeMine=null;
        widget.syncChipClasses();
        widget.updateChart();
      } else {
        mount.querySelectorAll('[data-fhc-item]').forEach(el=>el.hidden=false);
      }
      star.setAttribute('aria-pressed','false');
    }
    star.disabled=empty;
    star.title=empty?'Choose favorites in My Market':'Show favorites';
  };
  updateStar();
  window.addEventListener('preferences',updateStar);
  bindFullscreen(widget, action('','Fullscreen',()=>{}));
  widget.cleanActions = ()=>{
    widget.closeFull?.();
    window.removeEventListener('preferences',updateStar);
  };
}
