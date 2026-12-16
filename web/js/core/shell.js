/** The page frame: theme, sidebar, top bar search, profile menu and footer year. */
import { $, $$, debounce, esc } from './dom.js';
import { iconize, iconSvg } from './icons.js';
import { logout } from './session.js';
import { cssRect, viewportSize } from './ui-scale.js';

const THEME_KEY = 'astral-theme';
const SEARCH_DELAY_MS = 300;
const TITLES = {
  overview: 'Overview',
  mail: 'Mail',
  compose: 'Compose',
  calendar: 'Calendar',
  contacts: 'Contacts',
  settings: 'Settings',
};

let searchHandler = null;
let optionsHandler = null;

function storedTheme() {
  try {
    return window.localStorage.getItem(THEME_KEY) || 'dark';
  } catch {
    return 'dark';
  }
}

/** Applies 'dark', 'light' or 'system' and updates every theme toggle button. */
export function applyTheme(mode = storedTheme()) {
  const resolved = mode === 'system' ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : mode;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themePreference = mode;
  for (const button of $$('[data-theme-toggle]')) {
    const next = resolved === 'dark' ? 'light' : 'dark';
    button.innerHTML = `<span class="icon">${iconSvg(resolved === 'dark' ? 'sun' : 'moon')}</span>`;
    button.title = `Switch to ${next} theme`;
    button.setAttribute('aria-label', button.title);
  }
}

export function setTheme(mode) {
  try {
    window.localStorage.setItem(THEME_KEY, mode);
  } catch {
    // storage unavailable (private mode): the theme still applies for this page view
  }
  applyTheme(mode);
}

export function currentTheme() {
  return storedTheme();
}

/** Sets the breadcrumb and tab title. */
export function setTitle(title) {
  const label = $('#breadcrumbTitle');
  if (label) label.textContent = title;
  document.title = `${title} | Astral Mail`;
}

let lastArea = null;

/** Highlights the sidebar and dock entries for the current area. The title only resets when the area changes. */
export function setActiveNav(area) {
  const key = area === 'compose' ? 'mail' : area;
  for (const link of $$('[data-nav]')) {
    const active = link.dataset.nav === key;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (area !== lastArea) setTitle(TITLES[area] ?? 'Astral Mail');
  lastArea = area;
}

/**
 * Registers a function that receives the search box text (debounced while typing, immediately on Enter).
 * Returns a function that unregisters it; views must call it from their cleanup.
 */
export function onSearch(handler) {
  searchHandler = handler;
  return () => {
    if (searchHandler === handler) searchHandler = null;
  };
}

/**
 * Registers a function that opens a filter menu from the button at the right of the search box, which is only shown
 * while one is registered (the mail list in the Modern). It receives the button to anchor the menu to.
 * Returns a function that unregisters it.
 */
export function onSearchOptions(handler) {
  optionsHandler = handler;
  $('.search-box')?.classList.add('has-options');
  return () => {
    if (optionsHandler !== handler) return;
    optionsHandler = null;
    $('.search-box')?.classList.remove('has-options');
  };
}

export function clearSearch() {
  const input = $('#globalSearch');
  if (input) input.value = '';
}

function initProfile(session) {
  const initials = session.displayName
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0] ?? '')
    .join('')
    .toUpperCase();
  for (const el of $$('[data-user-initials]')) el.textContent = initials || '?';
  for (const el of $$('[data-user-name]')) el.textContent = session.displayName;
  for (const el of $$('[data-user-email]')) el.textContent = session.username;
}

function openProfileMenu(anchor, session) {
  closeProfileMenu();
  const menu = document.createElement('div');
  menu.className = 'menu-popover';
  menu.id = 'profileMenu';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `
    <a role="menuitem" href="#/settings"><span data-icon="settings"></span> Settings</a>
    <a role="menuitem" href="${esc(session.mailcowUiUrl)}" target="_blank" rel="noopener noreferrer"><span data-icon="external-link"></span> Account and security</a>
    <button role="menuitem" type="button" data-sign-out><span data-icon="log-out"></span> Sign out</button>`;
  document.body.appendChild(menu);
  iconize(menu);
  const rect = cssRect(anchor);
  const view = viewportSize();
  menu.style.top = `${Math.min(rect.bottom + 8, view.height - menu.offsetHeight - 8)}px`;
  menu.style.right = `${Math.max(view.width - rect.right, 8)}px`;
  $('[data-sign-out]', menu).addEventListener('click', () => {
    void logout();
  });
  menu.addEventListener('click', closeProfileMenu);
}

function closeProfileMenu() {
  $('#profileMenu')?.remove();
}

const STATUS_INTERVAL_MS = 30_000;
const STATUS_LABELS = { ready: 'Mail server connected', down: 'Mail server unreachable' };

/** Shows whether the webmail backend can reach the mail server, using its readiness endpoint. */
async function watchServerStatus() {
  const box = $('#serverStatus');
  const text = $('#serverStatusText');
  if (!box || !text) return;
  const state = await fetch('/readyz', { credentials: 'same-origin' }).then(
    (response) => (response.ok ? 'ready' : 'down'),
    () => 'down',
  );
  box.dataset.state = state;
  text.textContent = STATUS_LABELS[state];
  window.setTimeout(() => {
    void watchServerStatus();
  }, STATUS_INTERVAL_MS);
}

/** Wires up the static page frame once at startup. */
export function initShell({ session }) {
  applyTheme();
  iconize();
  initProfile(session);
  void watchServerStatus();
  for (const el of $$('[data-footer-year]')) el.textContent = String(new Date().getFullYear());

  for (const button of $$('[data-theme-toggle]')) {
    button.addEventListener('click', () => {
      setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    });
  }
  for (const button of $$('[data-profile-menu]')) {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      if ($('#profileMenu')) closeProfileMenu();
      else openProfileMenu(button, session);
    });
  }
  document.addEventListener('click', closeProfileMenu);

  $('#openSidebar')?.addEventListener('click', () => document.body.classList.add('sidebar-open'));
  $('#sidebarScrim')?.addEventListener('click', () => document.body.classList.remove('sidebar-open'));
  $('#sidebar')?.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('a')) document.body.classList.remove('sidebar-open');
  });

  const input = $('#globalSearch');
  if (input) {
    const live = debounce(() => searchHandler?.(input.value.trim()), SEARCH_DELAY_MS);
    input.addEventListener('input', live);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        live.cancel();
        searchHandler?.(input.value.trim());
      }
    });
    $('#searchOptions')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      optionsHandler?.(event.currentTarget);
    });
    // On narrow screens the box shows only its icon; tapping it opens the field.
    const box = input.closest('.search-box');
    box?.addEventListener('click', () => {
      if (getComputedStyle(input).display === 'none') {
        box.classList.add('search-expanded');
        input.style.display = 'block';
        input.focus();
      }
    });
    input.addEventListener('blur', () => {
      if (!box?.classList.contains('search-expanded') || input.value !== '') return;
      box.classList.remove('search-expanded');
      input.style.display = '';
    });
  }
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      input?.focus();
    } else if (event.key === 'Escape') {
      closeProfileMenu();
      document.body.classList.remove('sidebar-open');
    }
  });
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (currentTheme() === 'system') applyTheme();
  });
}
