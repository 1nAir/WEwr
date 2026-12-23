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
