/**
 * A list of items with their icons. The system list can not show pictures, and on an iPhone it opens again
 * when the screen is rebuilt. A choice arrives as a usual `change` event of a hidden input.
 */
import { store } from '../store.js';
import { escapeHtml } from '../utils/format.js';

export const ALL_ICON = `<svg class="all-icon" viewBox="0 0 22 22" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M4 4h6v6H4zM12 4h6v6h-6zM4 12h6v6H4zM12 12h6v6h-6z"/></svg>`;

const nameOf = code => store.getItemMeta(code).name;
const iconOf = code => store.meta?.items?.[code]
  ? `<img src="assets/${encodeURIComponent(code)}.webp" alt="" width="22" height="22">` : ALL_ICON;

/** groups: [{ title, codes, first: [[value, label]] }]. A value that is not an item gets the common icon. */
export function itemMenu({ name, value, groups, label = 'Item' }) {
  const options = groups.map(({ title = '', codes = [], first = [] }) =>
    ({ title, list: [...first, ...codes.map(code => [code, nameOf(code)])] })).filter(g => g.list.length);
  const text = options.flatMap(g => g.list).find(([key]) => key === value)?.[1] || nameOf(value);
  return `<div class="item-menu" data-menu="${name}"><input type="hidden" name="${name}" value="${escapeHtml(value)}">
    <button type="button" class="item-menu-btn" aria-haspopup="listbox" aria-expanded="false" aria-label="${label}: ${escapeHtml(text)}">${iconOf(value)}<span>${escapeHtml(text)}</span></button>
    <div class="item-menu-list" role="listbox" aria-label="${label}" hidden>${options.map(({ title, list }) =>
      `${title ? `<h4>${title}</h4>` : ''}<div style="--rows:${Math.ceil(list.length / 2)}">${list.map(([key, text]) =>
        `<button type="button" role="option" tabindex="-1" data-pick="${escapeHtml(key)}" aria-selected="${key === value}">${iconOf(key)}<span>${escapeHtml(text)}</span></button>`).join('')}</div>`).join('')}</div></div>`;
}

const openMenu = () => document.querySelector('.item-menu-list:not([hidden])')?.parentElement;

function close(menu, focus = false) {
  if (!menu) return;
  const button = menu.querySelector('.item-menu-btn');
  menu.querySelector('.item-menu-list').hidden = true;
  button.setAttribute('aria-expanded', 'false');
  if (focus) button.focus({ preventScroll: true });
}

let openedAt = 0, openedTop = 0; // Width of the window and place of the button
function open(menu) {
  close(openMenu());
  openedAt = window.innerWidth;
  const list = menu.querySelector('.item-menu-list');
  list.hidden = false;
  list.style.cssText = '';
  menu.querySelector('.item-menu-btn').setAttribute('aria-expanded', 'true');
  // Fixed, because the cards around cut everything outside of them. Inside the window and below its header
  const box = menu.getBoundingClientRect();
  openedTop = box.top;
  const edge = document.documentElement.clientWidth - 12, height = window.innerHeight;
  const header = menu.closest('.chart-expanded') ? 0 : Math.max(0, document.querySelector('.terminal-header')?.getBoundingClientRect().bottom || 0);
  const below = height - box.bottom - 13, above = box.top - header - 13, up = below < 300 && above > below;
  list.style.left = Math.max(12, Math.min(box.left, edge - list.offsetWidth)) + 'px';
  list.style[up ? 'bottom' : 'top'] = (up ? height - box.top : box.bottom) + 5 + 'px';
  list.style.maxHeight = Math.max(160, up ? above : below) + 'px';
  const current = list.querySelector('[aria-selected=true]') || list.querySelector('[data-pick]');
  current.focus({ preventScroll: true });
  list.scrollTop = Math.max(0, current.offsetTop - list.clientHeight / 2);
}

function pick(menu, value) {
  const { menu: name } = menu.dataset, input = menu.querySelector('input'), changed = input.value !== value;
  close(menu, true);
  if (!changed) return;
  input.value = value;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  // The screen was rebuilt together with the button
  if (!menu.isConnected) [...document.querySelectorAll(`[data-menu="${name}"] .item-menu-btn`)].find(b => b.offsetWidth)?.focus({ preventScroll: true });
}

let typed = '', typedAt = 0;
function keydown(e) {
  const menu = openMenu();
  if (!menu) return;
  const all = [...menu.querySelectorAll('[data-pick]')], at = all.indexOf(document.activeElement);
  const column = parseInt(getComputedStyle(all[Math.max(0, at)].parentElement).getPropertyValue('--rows'), 10) || 1;
  const steps = { ArrowDown: at + 1, ArrowUp: at - 1, ArrowRight: at + column, ArrowLeft: at - column, Home: 0, End: all.length - 1 };
  if (e.key === 'Escape') close(menu, true);
  else if (e.key === 'Tab') return close(menu, true);
  else if (e.key in steps) all[steps[e.key]]?.focus();
  else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    typed = (Date.now() - typedAt < 700 ? typed : '') + e.key.toLowerCase();
    typedAt = Date.now();
    all.find(b => b.textContent.trim().toLowerCase().startsWith(typed))?.focus();
  } else return;
  e.preventDefault();
  e.stopPropagation(); // Full screen, side cards and rows have their own keys
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', e => {
    const menu = e.target.closest?.('.item-menu'), option = menu && e.target.closest('[data-pick]'); // My Market has its own data-pick
    if (option) pick(menu, option.dataset.pick);
    else if (e.target.closest?.('.item-menu-btn')) menu === openMenu() ? close(menu) : open(menu);
    else if (!menu) close(openMenu());
  });
  document.addEventListener('keydown', keydown, true);
  // The list does not move with the page. The event of a scroll before the tap can arrive after it, then the button is still in place
  document.addEventListener('scroll', () => {
    const menu = openMenu();
    if (menu && Math.abs(menu.getBoundingClientRect().top - openedTop) > 4) close(menu);
  }, { capture: true, passive: true });
  addEventListener('hashchange', () => close(openMenu()));
  // Only a new width: the keyboard of a phone changes the height when it goes away
  addEventListener('resize', () => { if (window.innerWidth !== openedAt) close(openMenu()); });
}
