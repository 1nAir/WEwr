/**
 * DOM Utilities & Lazy IntersectionObserver Wrapper.
 */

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

export function isMobileViewport() {
  return window.innerWidth <= 768;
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
  if (selector) root.querySelector(selector)?.focus({ preventScroll: true });
}
