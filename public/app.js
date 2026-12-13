import { button, h, icon, select } from './ui.js';
import { api, field, go, preferences, signal, state, t, time, toast, view } from './client.js';
import { device, diagnostics, history, leases, networks, overview, settings } from './views.js';

const app = document.querySelector('#app');
const pages = { overview, networks, leases, history, device, diagnostics, settings };
const screen = {
  overview: ['overviewTitle', 'overviewSubtitle', 'grid'],
  networks: ['networksTitle', 'networksSubtitle', 'network'],
  leases: ['leasesTitle', 'leasesSubtitle', 'list'],
  history: ['historyTitle', 'historySubtitle', 'clock'],
  device: ['deviceTitle', 'deviceSubtitle', 'server'],
  diagnostics: ['diagnosticsTitle', 'diagnosticsSubtitle', 'health'],
  settings: ['settingsTitle', 'settingsSubtitle', 'settings'],
};
const navigation = [['overview', 'networks', 'leases', 'history'], ['diagnostics', 'settings']];
let locales = [];
let timer;
let refreshId = 0;
let checkId = 0;
let main;
let title;
let subtitle;
let actions;
let body;
let crumb;
let sourceName;
let sourceDetail;
let sourceSelect;
let localeSelect;
let activeView;
let lastRoute = '';
let lastRead = null;
let shellMode;

function theme() {
  return preferences.get('theme', 'dark') === 'light' ? 'light' : 'dark';
}

async function loadLocale(code) {
  if (!state.dictionaries[code]) {
    const response = await fetch('/locales/' + encodeURIComponent(code) + '.json', { credentials: 'same-origin' });
    if (!response.ok) throw new Error('unavailable');
    state.dictionaries[code] = await response.json();
  }
}

async function setLocale(code) {
  try { await loadLocale(code); } catch { code = 'en-US'; }
  state.locale = code;
  document.documentElement.lang = state.locale;
  document.querySelector('#skip').textContent = t('skip');
  document.documentElement.dataset.theme = theme();
  preferences.set('locale', code);
}

function languageChoice() {
  return select(t('language'), locales.map(({ code, name }) => [code, name]), state.locale, async value => {
    await setLocale(value);
    redraw();
  }, { class: 'language-select' });
}

function themeChoice() {
  return button('', () => {
    preferences.set('theme', theme() === 'dark' ? 'light' : 'dark');
    redraw();
  }, { class: 'button icon-only', title: t('theme'), 'aria-label': t('toggleTheme') }, theme() === 'dark' ? 'sun' : 'moon');
}

function brand() {
  return h('a', { class: 'brand', href: view('overview'), 'aria-label': 'DHCP Monitor' },
    h('span', { class: 'brand-icon' }, icon('pulse', 24)),
    h('span', { class: 'brand-wordmark' }, h('span', { class: 'brand-title' }, 'DHCP Monitor'),
      h('span', { class: 'brand-tag' }, 'ISC DHCPv4')));
}

function clearCharts(root = app) {
  for (const chart of root.querySelectorAll('.chart-frame')) chart.cleanup?.();
}

function statusDot(key) {
  return h('span', { class: 'dot ' + (key === 'ready' ? 'good' : key === 'unavailable' ? 'bad' : key === 'stale' ? 'warn' : ''), 'aria-hidden': 'true' });
}

function statusUpdate(status) {
  const label = state.context.sources.find(source => source.id === state.source)?.label ?? '—';
  sourceName.textContent = label;
  sourceDetail.replaceChildren(statusDot(status?.health), document.createTextNode(t(status?.health ?? 'loading')));
}

function sourceChoice() {
  return select(t('source'), state.context.sources.map(source => [source.id, source.label]), state.source, value => {
    state.source = value;
    state.status = null;
    lastRead = null;
    preferences.set('source', value);
    go(activeView === 'device' ? 'overview' : activeView, {}, value);
  }, { class: 'source-select', title: t('source') });
}

function navItem(page) {
  return h('a', { class: 'nav-item', href: view(page), 'data-page': page, 'aria-label': t('nav_' + page), title: t('nav_' + page) },
    icon(screen[page][2]), h('span', {}, t('nav_' + page)));
}

function refreshButton() {
  return button('', () => void render(true), { class: 'button icon-only top-refresh', title: t('refreshNow'), 'aria-label': t('refreshNow') }, 'refresh');
}

async function logout() {
  try {
    await api('logout', {}, { csrf: state.context.csrf });
    await resetSession();
  } catch (error) {
    if (error.status === 401) await resetSession();
    else toast(t(error.message));
  }
}

function renderShell() {
  shellMode = 'monitor';
  sourceName = h('div', { class: 'source-name' });
  sourceDetail = h('div', { class: 'source-detail' });
  sourceSelect = sourceChoice();
  localeSelect = languageChoice();
  crumb = h('strong', {});
  title = h('h1', {});
  subtitle = h('p', {});
  actions = h('div', { class: 'hero-actions' });
  body = h('div', { id: 'page-content' });
  const banner = state.context.mode === 'demo' && h('div', { class: 'demo-banner' }, icon('info', 16),
    h('strong', {}, t('demoMode')), h('span', {}, t('demoExplanation')));
  main = h('main', { class: 'main', id: 'main', tabindex: '-1' }, banner,
    h('header', { class: 'hero' }, h('div', {}, title, subtitle), actions), body);
  clearCharts();
  app.replaceChildren(h('div', { class: 'shell' },
    h('aside', { class: 'sidebar' }, brand(),
      h('nav', { 'aria-label': t('navigation') },
        h('div', { class: 'nav-caption' }, t('monitoring')), navigation[0].map(navItem),
        h('div', { class: 'nav-caption secondary' }, t('system')), navigation[1].map(navItem)),
      h('div', { class: 'sidebar-bottom' }, h('div', { class: 'source-box' },
        h('span', { class: 'source-icon' }, icon('server', 18)), h('div', { class: 'source-meta' }, sourceName, sourceDetail)),
        h('p', { class: 'version-label' }, 'DHCP Monitor ' + state.context.version))),
    h('div', { class: 'workspace' },
      h('header', { class: 'toolbar' }, h('div', { class: 'breadcrumb' }, h('span', { class: 'crumb-section' }, t('monitoring')), icon('chevron', 12), crumb),
        h('div', { class: 'toolbar-actions' }, sourceSelect, localeSelect, refreshButton(), themeChoice(),
          state.context.mode !== 'demo' && button('', () => void logout(), { class: 'button icon-only', 'aria-label': t('signOut'), title: t('signOut') }, 'logout'))),
      main)));
  statusUpdate(state.status);
}

function renderAuth() {
  shellMode = 'auth';
  const mode = state.context?.mode;
  const error = h('p', { class: 'form-error', role: 'status' });
  const login = mode === 'login' && h('form', { class: 'form-grid', onsubmit: async event => {
    event.preventDefault();
    const submit = event.currentTarget.querySelector('button[type="submit"]');
    const data = Object.fromEntries(new FormData(event.currentTarget));
    submit.disabled = true;
    error.textContent = '';
    try {
      await api('login', {}, { ...data, csrf: state.context.csrf });
      await resetSession();
    } catch (failure) {
      error.textContent = t(failure.message);
      if (failure.message === 'badCsrf') {
        try { state.context = await api('context'); } catch { /* The same form can be submitted after reconnecting. */ }
      }
    } finally { submit.disabled = false; }
  } },
  field('username', h('input', { name: 'username', type: 'text', autocomplete: 'username', required: true, maxlength: 64 })),
  field('password', h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true, maxlength: 512 })),
  error, h('button', { type: 'submit', class: 'button primary' }, t('signIn'), icon('arrow', 15)));
  clearCharts();
  app.replaceChildren(h('main', { class: 'login-shell', id: 'main', tabindex: '-1' },
    h('section', { class: 'panel login-panel' },
      h('div', { class: 'horizontal login-options' }, brand(), h('div', { class: 'horizontal' }, languageChoice(), themeChoice())),
      h('h1', {}, t(mode === 'login' ? 'signIn' : mode === 'setup' ? 'setupRequired' : 'unavailable')),
      h('p', {}, t(mode === 'login' ? 'loginExplanation' : mode === 'setup' ? 'setupExplanation' : 'offlineExplanation')),
      mode === 'setup' && h('pre', { class: 'text-block' }, 'node src/cli.js init-admin --config config.json'),
      login || h('div', { class: 'horizontal dialog-actions' }, button(t('tryAgain'), () => void resetSession(), {}, 'refresh')))));
}

function replaceBody(...nodes) {
  clearCharts(body);
  body.replaceChildren(...nodes.flat().filter(Boolean));
}

function updateHeader(page, model) {
  const [titleKey, subtitleKey] = screen[page];
  title.textContent = model?.title ?? t(titleKey);
  subtitle.textContent = t(subtitleKey);
  crumb.textContent = t('nav_' + page);
  for (const item of app.querySelectorAll('[data-page]')) {
    const target = item.dataset.page;
    item.href = view(target);
    if (target === page) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  const status = state.status;
  const value = model?.readAt ?? lastRead;
  const timestamp = page === 'overview' && value && h('span', { class: 'timestamp' }, statusDot(status?.health),
    t('lastUpdated', { value: time(value) }));
  actions.replaceChildren(...[timestamp, model?.actions].filter(Boolean));
  document.title = t(titleKey) + ' · DHCP Monitor';
}

function parseRoute() {
  const [name, params] = location.hash.slice(1).split('?', 2);
  const values = Object.fromEntries(new URLSearchParams(params));
  const source = state.context.sources.find(item => item.id === values.source)?.id ??
    state.context.sources.find(item => item.id === preferences.get('source', ''))?.id ?? state.context.sources[0].id;
  delete values.source;
  return { page: Object.hasOwn(pages, name) ? name : 'overview', values, source };
}

async function render(manual = false) {
  if (!state.context?.sources?.length) return;
  if (shellMode !== 'monitor') renderShell();
  const id = ++refreshId;
  const previous = activeView;
  const route = parseRoute();
  const routeChanged = lastRoute !== location.hash || !previous;
  lastRoute = location.hash;
  activeView = route.page;
  if (state.source !== route.source) {
    state.source = route.source;
    state.status = null;
    lastRead = null;
    preferences.set('source', route.source);
  }
  state.route = route;
  sourceSelect.value = route.source;
  if (routeChanged) {
    statusUpdate(state.status);
    updateHeader(route.page);
    replaceBody(h('p', { class: 'loading', role: 'status' }, t('loading')));
  }
  try {
    const model = await pages[route.page](route.values);
    if (id !== refreshId) return;
    if (model.status) {
      state.status = model.status;
      if (model.readAt) lastRead = model.readAt;
    }
    statusUpdate(state.status);
    updateHeader(route.page, model);
    replaceBody(model.content);
    if (routeChanged && previous) main.focus({ preventScroll: true });
    if (manual) toast(t('refreshed'));
  } catch (error) {
    if (id !== refreshId) return;
    if (error.status === 401) return resetSession();
    replaceBody(signal(t(error.status ? error.message : 'unavailable'), 'bad'));
  }
}

function schedule() {
  clearInterval(timer);
  const interval = preferences.get('refresh', 15);
  if (!interval || !state.context?.sources?.length) return;
  timer = setInterval(() => {
    if (document.hidden || document.querySelector('dialog[open]') ||
      document.activeElement?.closest('#page-content') || !['overview', 'networks', 'leases', 'history', 'diagnostics'].includes(activeView)) return;
    void render();
  }, interval * 1000);
}

function redraw() {
  document.documentElement.dataset.theme = theme();
  if (state.context?.sources?.length) {
    renderShell();
    lastRoute = '';
    void render();
    schedule();
  } else renderAuth();
}

async function resetSession() {
  const id = ++checkId;
  refreshId++;
  try {
    const context = await api('context');
    if (id !== checkId) return;
    state.context = context;
  } catch {
    if (id !== checkId) return;
    state.context = null;
  }
  state.status = null;
  lastRead = null;
  redraw();
  schedule();
}

window.addEventListener('hashchange', () => void render());
window.addEventListener('monitor-refresh', () => void render());
window.addEventListener('monitor-preferences', redraw);
window.addEventListener('monitor-session', () => void resetSession());
document.querySelector('#skip').addEventListener('click', event => {
  event.preventDefault();
  document.querySelector('#main')?.focus();
});
document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.ctrlKey || event.metaKey ||
      event.target.closest('input, textarea, select, dialog, [contenteditable]')) return;
  const search = document.querySelector('[data-search]');
  if (!search) return;
  event.preventDefault();
  search.focus();
});

try {
  const [catalog] = await Promise.all([api('locales'), loadLocale('en-US')]);
  locales = catalog.locales;
  const selected = preferences.get('locale', 'en-US');
  await setLocale(locales.some(locale => locale.code === selected) ? selected : 'en-US');
} catch {
  locales = [{ code: 'en-US', name: 'English' }];
}
await resetSession();
