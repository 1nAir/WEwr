/**
 * DOM Utilities & Lazy IntersectionObserver Wrapper.
 */
import { isOlder, sliceTime } from './freshness.js';

export function observeOnce(element, callback, rootMargin = '220px') {
  if (!element) return;
  if (!('IntersectionObserver' in window)) {
    callback();
    return;
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          observer.disconnect();
          callback();
          break;
        }
      }
    },
    { rootMargin }
  );

  observer.observe(element);
  return () => observer.disconnect();
}

/** Two columns on the Signals screen. The same width is in release.css. */
export const WIDE = '(min-width: 1200px)';

/** Returns the focus to a control that was built again. On a phone or a tablet not to a list: iOS opens it on focus. */
export function refocus(control) {
  if (control?.matches('select') && matchMedia('(pointer: coarse)').matches) return;
  control?.focus({ preventScroll: true });
}

// Match the same control after a synchronous table rebuild, including side or mode.
export function renderKeepingFocus(root, control, render) {
  const focused = document.activeElement === control;
  render();
  if (!focused || control.isConnected) return;
  const selector = control.getAttributeNames()
    .filter(name => name.startsWith('data-'))
    .map(name => `[${name}="${CSS.escape(control.getAttribute(name))}"]`)
    .join('');
  if (selector) refocus(root.querySelector(selector));
}

let library = null;
/** Chart.js comes with the first chart. Resolves when it is there, or when it will not come: then the chart says so itself. */
export const chartLibrary = () => library ||= new Promise(done => {
  const script = Object.assign(document.createElement('script'), { src: 'js/vendor/chart-4.4.3.umd.js', onload: done });
  script.onerror = () => { library = null; script.remove(); done(); }; // The next chart asks again
  document.head.append(script);
});

/** Instead of params.size: Safari has it only since version 17, so an iPhone with iOS 16 lost the item from the address. */
export const hasParams = params => Boolean(params && String(params));

/** The page can change its height above a row, the row itself stays where it was. `find` is asked again: the row can be built anew. */
export function holdStill(find, render) {
  const top = find()?.getBoundingClientRect().top;
  render();
  const next = find()?.getBoundingClientRect().top;
  if (top != null && next != null && Math.abs(next - top) > 1) window.scrollBy({ top: next - top, behavior: 'instant' });
}

/** Changes the address without a new history entry. Safari allows it 100 times in 10 seconds and then throws, a held arrow key makes more. */
export function setAddress(hash) {
  try {
    history.replaceState(null, '', hash);
    return true;
  } catch {
    return false; // The next choice gets into the address
  }
}

/** Writes view choices into the address. `null` removes a name. */
export function syncParams(values) {
  const [path, query] = location.hash.split('?'), params = new URLSearchParams(query);
  for (const [name, value] of Object.entries(values)) value == null ? params.delete(name) : params.set(name, value);
  if (!path && !hasParams(params)) return;
  const next = (path || '#profitability') + (hasParams(params) ? '?' + params : ''); // The site opens without a hash
  if (next !== location.hash && setAddress(next)) window.dispatchEvent(new Event('address'));
}

/** Swapping data must not pull a chart, a list or a text field from under the user. */
let touching = false, selectUsed = 0;
if (typeof document !== 'undefined') {
  const charts = '.signal-plot,canvas';
  document.addEventListener('pointerdown', e => { touching = !!e.target.closest?.(charts); }, true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { touching = false; }, true);
  // A closed select keeps the focus, so only a recent touch counts as an open list.
  for (const type of ['focusin', 'pointerdown', 'keydown']) {
    document.addEventListener(type, e => { if (e.target.matches?.('select')) selectUsed = Date.now(); }, true);
  }
  document.addEventListener('change', e => { if (e.target.matches?.('select')) selectUsed = 0; }, true);
}
export function userIsBusy() {
  const active = document.activeElement;
  return touching || !!document.querySelector('.item-menu-list:not([hidden])') || !!active?.matches('input[type=text]') ||
    (!!active?.matches('select') && Date.now() - selectUsed < 60000);
}
/** Waits until the user is free. False when `wanted` stops being true. */
userIsBusy.settled = async wanted => {
  while (wanted() && userIsBusy()) await new Promise(resolve => setTimeout(resolve, 1000));
  return wanted();
};

export function nearViewport(element, margin = 220) {
  if (!element?.isConnected || !element.getClientRects().length) return false;
  const box = element.getBoundingClientRect();
  return box.bottom > -margin && box.top < window.innerHeight + margin;
}

/**
 * Rebuilds part of a screen with fresh data. Scroll position and focus stay where they were.
 * The right column of a wide screen scrolls by itself, with another item it starts from the top.
 */
export function keepPlace(root, render) {
  const active = root.contains(document.activeElement) ? document.activeElement : null;
  const y = window.scrollY, column = () => root.querySelector('.side, .signals-side');
  const side = column(), top = side?.scrollTop, code = side?.dataset.code;
  let selector = '';
  if (active) {
    const names = active.getAttributeNames().filter(n => n === 'id' || n === 'name' || n === 'href' || n.startsWith('data-'));
    selector = names.map(n => `[${n}="${CSS.escape(active.getAttribute(n))}"]`).join('');
  }
  render();
  // A chart that was only moved is the same element, but it has lost the focus too
  if (active?.isConnected) { if (document.activeElement !== active) refocus(active); }
  else if (selector) refocus(root.querySelector(active.tagName + selector));
  if (top && column()?.dataset.code === code) column().scrollTop = top;
  if (window.scrollY !== y) window.scrollTo({ top: y, behavior: 'instant' });
}

/**
 * Keeps a second file, like a history, in step with its screen: at once when the chart is near or `now` is set,
 * otherwise on the way to it. `minTs` is the time of the data on the screen: a file that already has it
 * is not loaded again. GitHub can give the old file for 5 minutes and it looks like any good answer, so only the time
 * inside tells. The first old answer stays quiet, after the second one store.behind() is true.
 * `held` is the file the chart has: while a chart waits, the store is empty, so another screen
 * asks for a new one. `tried` runs after an attempt without the right file. Returns a function that cancels the wait.
 */
export function refreshHistory(store, file, mount, apply, { minTs = 0, now = false, held = null, tried } = {}) {
  let known = store.cache.get(file) || held;
  if (!known || !mount) return () => {};
  if (minTs && !isOlder(file, known, minTs)) {
    store.late.delete(file);
    apply(known);
    return () => {};
  }
  let stopped = false, cancel = () => {}, timer, tries = 0;
  const live = () => !stopped && mount.isConnected;
  const wait = () => {
    if (store.cache.get(file) === known) store.cache.delete(file);
    cancel = observeOnce(mount, load) || cancel;
  };
  const load = async () => {
    if (!live()) return;
    if (!mount.getClientRects().length) return wait(); // Another screen is open
    const newer = data => data && sliceTime(file, data) > sliceTime(file, known), cached = store.cache.get(file);
    const data = newer(cached) ? cached : await store.replaceSlice(file, minTs, known);
    if (!live()) return;
    if (newer(data)) {
      if (!await userIsBusy.settled(live)) return;
      known = data;
      const late = isOlder(file, data, minTs); // Newer, but not yet the one of this screen
      if (!late) store.late.delete(file);
      apply(data);
      if (!late) return;
    }
    if (++tries > 1) store.late.set(file, sliceTime(file, known));
    if (tries < 5) timer = setTimeout(load, tries < 3 ? 150000 : 300000);
    tried?.();
  };
  if (now || nearViewport(mount)) load();
  else wait();
  return () => { stopped = true; clearTimeout(timer); cancel(); };
}
