import { button, chart, h, icon, select } from './ui.js';

export const state = { locale: 'en-US', dictionaries: {}, context: null, route: null, historyMode: 24, status: null, source: '' };
export const preferences = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem('dhcp-monitor.' + key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem('dhcp-monitor.' + key, JSON.stringify(value)); } catch { /* Optional preference storage. */ } },
};

export function t(key, fields = {}) {
  let value = state.dictionaries[state.locale]?.[key] ?? state.dictionaries['en-US']?.[key] ?? key;
  if (typeof value !== 'string') {
    const category = new Intl.PluralRules(state.locale).select(fields.count ?? 0);
    value = value[category] ?? value.other;
  }
  return value.replace(/\{(\w+)\}/g, (original, name) => fields[name] ?? original);
}

export function number(value) {
  return value === null || value === undefined ? '—' : new Intl.NumberFormat(state.locale, { maximumFractionDigits: 1 }).format(value);
}

export function time(value, style = 'full') {
  if (value === 'never') return t('never');
  if (value === null || value === undefined || !Number.isFinite(new Date(value).valueOf())) return '—';
  const options = style === 'hour' ? { hour: '2-digit', minute: '2-digit' } :
    style === 'day' ? { month: 'short', day: 'numeric' } :
      style === 'event' ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : { dateStyle: 'medium', timeStyle: 'short' };
  if (preferences.get('utc', false)) options.timeZone = 'UTC';
  return new Intl.DateTimeFormat(state.locale, options).format(new Date(value));
}

export async function api(path, query = {}, payload) {
  const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value !== null && value !== undefined && value !== ''));
  const response = await fetch('/api/' + path + (params.size ? '?' + params : ''), {
    cache: 'no-store', credentials: 'same-origin',
    ...(payload ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {}),
  });
  const body = await response.json();
  if (!response.ok) {
    const error = new Error(body.error ?? 'unavailable');
    error.status = response.status;
    throw error;
  }
  return body;
}

export function view(name, values = {}, source = state.source) {
  const params = new URLSearchParams(Object.entries({ source, ...values }).filter(([, value]) => value !== null && value !== undefined && value !== ''));
  return '#' + name + (params.size ? '?' + params : '');
}

export function go(name, values = {}, source = state.source) {
  const target = view(name, values, source);
  if (location.hash === target) window.dispatchEvent(new Event('monitor-refresh'));
  else location.hash = target;
}

export function panel(title, subtitle, action, contents, className = '') {
  return h('section', { class: 'panel ' + className },
    h('header', { class: 'panel-heading' }, h('div', {}, h('h2', {}, t(title)), subtitle && h('p', {}, subtitle)), action),
    contents);
}

export const panelBody = (...contents) => h('div', { class: 'panel-content' }, contents);

export function field(label, control, className = '') {
  if (!control.hasAttribute('aria-label')) control.setAttribute('aria-label', t(label));
  return h('label', { class: 'control ' + className }, h('span', {}, t(label)), control);
}

export function fieldSelect(label, choices, current, name) {
  return field(label, select(t(label), choices, current, () => {}, { name }));
}

export function chip(text, tone = '') { return h('span', { class: 'chip ' + tone }, text); }

const kindTones = { ACK: 'good', REQUEST: 'info', OFFER: 'purple', DISCOVER: 'purple', NAK: 'bad', DECLINE: 'warn', EXHAUSTION: 'bad', CONFLICT: 'warn', FAILOVER: 'warn' };
const stateTones = { active: 'good', free: 'info', backup: 'purple', static: 'purple', abandoned: 'bad', expired: 'warn', released: 'warn', reserved: 'info', bootp: 'info' };
export const eventChip = kind => chip(t('event_' + kind), kindTones[kind]);
export const leaseChip = status => chip(t('state_' + status), stateTones[status]);

let toastTimer;
export function toast(message) {
  const node = document.querySelector('#toast');
  clearTimeout(toastTimer);
  node.textContent = message;
  node.hidden = false;
  toastTimer = setTimeout(() => { node.hidden = true; }, 4000);
}

export function signal(text, tone = '') {
  return h('div', { class: 'signal ' + tone }, icon(tone === 'good' ? 'check' : tone ? 'warning' : 'info', 15), h('span', {}, text));
}

export function modal(title, ...children) {
  const modalNode = h('dialog', { class: 'dialog', 'aria-labelledby': 'dialog-heading' },
    h('div', { class: 'dialog-head' }, h('h2', { id: 'dialog-heading' }, title),
      button('', () => modalNode.close(), { class: 'button icon-only', title: t('close'), 'aria-label': t('close') }, 'close')),
    children);
  modalNode.addEventListener('close', () => modalNode.remove(), { once: true });
  document.body.append(modalNode);
  modalNode.showModal();
  return modalNode;
}

export async function copy(value) {
  try {
    if (!navigator.clipboard) throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(value);
    toast(t('copied'));
  } catch {
    const input = h('input', { value, readonly: true, 'aria-label': t('copyValue') });
    const dialog = modal(t('copyValue'), h('p', {}, t('copyManual')), h('div', { class: 'form-grid' }, input));
    input.select();
    dialog.addEventListener('click', event => { if (event.target === dialog) input.select(); });
  }
}

export function copyControl(value) {
  return value ? button('', () => void copy(value), { class: 'copy-button', title: t('copyValue'), 'aria-label': t('copyValue') + ' ' + value }, 'copy') : null;
}

export function definition(values) {
  return h('dl', { class: 'definitions' }, values.map(([label, value]) => [h('dt', {}, t(label)), h('dd', {}, value ?? '—')]));
}

export function pageNav(result, values, name) {
  const current = Number(values.page) || 1;
  const size = Number(values.size) || 25;
  const max = Math.max(1, Math.ceil(result.total / size));
  return h('footer', { class: 'pagination' },
    h('span', {}, t('pageResults', { page: number(current), pages: number(max), total: number(result.total) })),
    h('div', { class: 'horizontal' },
      select(t('rowsPerPage'), [25, 50, 100].map(key => [key, number(key)]), size, value => go(name, { ...values, size: value, page: 1 })),
      button('', () => go(name, { ...values, page: current - 1 }), { class: 'button icon-only', disabled: current <= 1, 'aria-label': t('previous') }, 'back'),
      button('', () => go(name, { ...values, page: current + 1 }), { class: 'button icon-only', disabled: current >= max, 'aria-label': t('next') }, 'chevron')));
}

export function chartPoints(data) {
  let width = 3600_000;
  const points = [];
  if (data.buckets) {
    width = data.bucketSize;
    const buckets = new Map(data.buckets.map(bucket => [bucket.time, bucket.count]));
    const from = Math.floor(data.from / width) * width;
    const until = Math.floor((data.until - 1) / width) * width;
    const since = data.status?.coverageSince;
    const checked = data.status?.updatedAt;
    for (let stamp = from; stamp <= until; stamp += width) {
      const start = Math.max(stamp, data.from, since ?? Infinity);
      const end = Math.min(stamp + width, data.until, checked ?? Infinity);
      const covered = data.status?.status === 'ready' && Number.isFinite(since) && Number.isFinite(checked) &&
        start < end;
      points.push({ time: stamp, value: buckets.get(stamp) ?? (covered ? 0 : null) });
    }
  } else {
    for (const row of data.rows ?? []) {
      const last = points.at(-1);
      if (last && row.time - last.time > 900_000) points.push({ time: last.time + 900_000, value: null });
      points.push({ time: row.time, value: row.active });
    }
  }
  return { points, width };
}

export function lineView(data, label, id) {
  const { points, width } = chartPoints(data);
  const known = points.filter(point => point.value !== null);
  if (!known.length) return h('p', { class: 'loading' }, t('noChart'));
  const style = width > 3600_000 || points.at(-1).time - points[0].time > 36 * 3600_000 ? 'day' : 'hour';
  const peak = Math.max(...known.map(point => point.value));
  return [chart(points, points.map(point => time(point.time, style)), {
    id, label: t(label), number, description: t('chartSummary', { peak: number(peak), count: number(known.length) }),
    detail: point => time(point.time) + ' · ' + (point.value === null ? t('noCollectedData') : number(point.value)),
  }), known.length < points.length && h('p', { class: 'muted small chart-caption' }, t('chartGaps'))];
}
