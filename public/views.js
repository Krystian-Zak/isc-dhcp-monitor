import { button, h, icon, select, table } from './ui.js';
import { api, chartPoints, chip, copy, copyControl, definition, eventChip, field, fieldSelect, go, leaseChip, lineView, modal, number,
  pageNav, panel, panelBody, preferences, signal, state, t, time, toast, view } from './client.js';

const hour = 3600_000;
const states = ['active', 'free', 'backup', 'static', 'unrecorded', 'abandoned', 'expired', 'released', 'reset', 'reserved', 'bootp', 'unknown'];
const eventKinds = ['DISCOVER', 'OFFER', 'REQUEST', 'ACK', 'NAK', 'RELEASE', 'DECLINE', 'INFORM', 'EXHAUSTION', 'CONFLICT',
  'FAILOVER', 'PEER_STATE', 'POOL_BALANCE', 'SERVICE', 'OTHER'];
const hostFields = ['hostname', 'mac', 'ends', 'vendor'];
const options = (first, values, prefix = '') => [['', t(first)], ...values.map(value => [value, t(prefix + value)])];
const query = values => ({ ...values, source: state.source });
const get = (path, values = {}) => api(path, query(values));
const text = (value, className = '') => h('span', { class: className }, value ?? '—');
const notReady = status => !['ready', 'catchingUp'].includes(status?.status);
const formatPool = pool => pool.label ?? t('numberedPool', { count: number(pool.ordinal ?? 1) });
const bySubnet = snapshot => (snapshot?.subnets ?? []).map(item => [item.cidr, item.cidr]);
const rangeFrom = hours => Date.now() - hours * hour;

function summaryCard(label, value, note, symbol, tone = '') {
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, label, h('span', { class: 'cap-icon ' + tone }, icon(symbol, 16))),
    h('div', { class: 'card-value' }, number(value)), h('div', { class: 'card-note' }, note));
}

function link(textContent, name, values, className = 'row-link') {
  return h('a', { class: className, href: view(name, values) }, textContent);
}

function actionLink(label, name, values) {
  return h('a', { class: 'button quiet compact', href: view(name, values) }, t(label), icon('arrow', 15));
}

function statusNote(status) {
  if (!status || status.health === 'loading') return signal(t('collecting'));
  if (status.health === 'ready') return null;
  return signal(t(status.health) + ' · ' + t(status.issue ?? 'unavailable'), status.health === 'stale' ? 'warn' : 'bad');
}

function logsNote(status) {
  if (status?.status === 'ready') return null;
  return signal(t(status?.status ?? 'loading'), notReady(status) ? 'warn' : '');
}

function percent(value) {
  return new Intl.NumberFormat(state.locale, { style: 'percent' }).format(value / 100);
}

function peerRows(peers) {
  if (!peers.length) return h('p', { class: 'small muted' }, t('noPeers'));
  return h('div', { class: 'peer-list' }, peers.map(peer => h('div', { class: 'peer' },
    h('div', { class: 'pool-row-title' }, h('strong', {}, peer.name), peer.role && chip(t(peer.role), 'info')),
    (peer.address || peer.partnerAddress) && h('div', { class: 'small muted mono wrap' }, [peer.address, peer.partnerAddress].filter(Boolean).join(' ↔ ')),
    h('div', { class: 'peer-states' }, [['local', peer.local], ['partner', peer.partner]].map(([key, value]) => h('div', { class: 'peer-state' },
      text(t(key)), h('div', { class: 'horizontal' },
        chip(peerLabel(value?.state), !value?.state ? '' : value.state === 'normal' ? 'good' : 'warn'),
        value?.at && text(time(value.at)))))))));
}

function peerLabel(raw) {
  return raw ? t('peer_' + raw) === 'peer_' + raw ? raw : t('peer_' + raw) : t('noState');
}

function poolRows(snapshot) {
  if (!snapshot.pools.length) return h('p', { class: 'small muted' }, t('noPools'));
  return h('div', { class: 'pool-list' }, snapshot.pools.slice(0, 5).map(pool => {
    const warning = snapshot.alerts.some(alert => alert.pool === pool.id);
    return h('div', { class: 'pool-row' },
      h('div', { class: 'pool-row-title' }, link(formatPool(pool), 'networks', { pool: pool.id }),
        h('strong', { class: warning ? 'warn' : '' }, percent(pool.percent))),
      h('div', { class: 'pool-subtitle' }, pool.subnet + ' · ' + number(pool.counts.active) + ' / ' + number(pool.capacity)),
      h('progress', { max: 100, value: pool.percent, class: warning ? 'warn' : '', 'aria-label': formatPool(pool) + ' · ' + t('utilization') }));
  }));
}

function alertRows(snapshot) {
  if (!snapshot.alerts.length && !snapshot.warnings.length) return signal(t('noSignals'), 'good');
  return h('div', {}, snapshot.alerts.slice(0, 6).map(alert => {
    const message = alert.key === 'capacityAlert' ? t(alert.key, { name: formatPool(snapshot.pools.find(pool => pool.id === alert.pool)), value: percent(alert.percent) }) :
      t(alert.key, { name: alert.name });
    return signal(message, alert.level === 'critical' ? 'bad' : 'warn');
  }), snapshot.warnings.slice(0, 3).map(warning => warningRow(warning, snapshot.duplicateReservations, 3)));
}

function warningRow(warning, duplicates = [], limit = 12) {
  if (warning !== 'duplicateReservationIp') return signal(t(warning), 'warn');
  return signal(h('div', {}, h('div', {}, t(warning)), h('div', { class: 'state-grid' },
    duplicates.slice(0, limit).map(({ ip, count }) => link(chip(ip + ' · ' + number(count)), 'leases', { state: 'static', ip })),
    link(t('viewDuplicateReservations'), 'leases', { state: 'static', duplicate: 'yes' }))), 'warn');
}

function eventCount(result) {
  return result.total || chartPoints(result).points.some(point => point.value === 0) ? number(result.total) : '—';
}

function eventDate(row) {
  return h('time', { datetime: new Date(row.time).toISOString(), title: time(row.time), class: 'mono nowrap' }, time(row.time, 'event'));
}

function deviceLink(mac, name) {
  return mac ? link(name || mac, 'device', { mac }) : text(name || '—');
}

async function openEvent(id, source) {
  try {
    const row = await api('event', { source, id });
    const details = modal(t('eventDetail'),
      definition([['eventType', eventChip(row.kind)], ['dateTime', time(row.time)], ['ipAddress', text(row.ip, 'mono')],
        ['client', deviceLink(row.mac, row.hostname)], ['macAddress', text(row.mac, 'mono')],
        ['host', row.server], ['via', row.via], ['confidence', t(row.confidence)]]),
      h('pre', { class: 'text-block', tabindex: '0' }, row.raw),
      h('div', { class: 'dialog-actions horizontal' }, button(t('copyRaw'), () => void copy(row.raw), {}, 'copy')));
    details.querySelector('a')?.addEventListener('click', () => details.close(), { once: true });
  } catch (error) { toast(t(error.message)); }
}

function eventTable(rows, compact = false) {
  const source = state.source;
  const columns = compact ? ['time', 'eventType', 'client', 'ipAddress', 'details'] : ['dateTime', 'eventType', 'client', 'ipAddress', 'message', 'details'];
  return table(columns.map(t), rows.map(row => h('tr', {},
    h('td', {}, compact ? eventDate(row) : text(time(row.time), 'nowrap')),
    h('td', {}, eventChip(row.kind)),
    h('td', { class: 'name-cell' }, deviceLink(row.mac, row.hostname)),
    h('td', { class: 'mono nowrap' }, row.ip ?? '—'),
    !compact && h('td', { class: 'message-cell' }, row.message),
    h('td', {}, button(t('open'), () => void openEvent(row.id, source), { class: 'button quiet compact' }, 'chevron')))), t('noEvents'));
}

export async function overview() {
  const from = rangeFrom(state.historyMode);
  const [data, history] = await Promise.all([get('overview'), get('history', { from, size: 5 })]);
  const { status, snapshot } = data;
  const cards = snapshot && h('div', { class: 'cards' },
    summaryCard(t('dynamicCapacity'), snapshot.capacity, t('poolCount', { count: snapshot.pools.length, value: number(snapshot.pools.length) }), 'layers'),
    summaryCard(t('recordedActive'), snapshot.counts.active, t('activeShare', { value: percent(snapshot.capacity ? Math.round(snapshot.counts.active / snapshot.capacity * 100) : 0) }), 'pulse', 'accent'),
    summaryCard(t('poolFree'), snapshot.counts.free + snapshot.counts.backup, t('freeSplit', { free: number(snapshot.counts.free), backup: number(snapshot.counts.backup) }), 'check', 'purple'),
    summaryCard(t('reservations'), snapshot.reservations.entries, t('uniqueAddresses', { count: snapshot.reservations.unique, value: number(snapshot.reservations.unique) }), 'server', 'warning'));
  const range = h('div', { class: 'segmented', role: 'group', 'aria-label': t('dateRange') }, [[24, 'last24Short'], [168, 'last7Short']].map(([value, key]) =>
    button(t(key), () => { state.historyMode = value; window.dispatchEvent(new Event('monitor-refresh')); }, { 'aria-pressed': value === state.historyMode ? 'true' : 'false' })));
  return { status, readAt: snapshot?.readAt, content: [statusNote(status), cards,
    h('div', { class: 'dashboard-grid' },
      panel('leaseActivity', t('activityExplanation'), range, panelBody(
        logsNote(history.status),
        h('div', { class: 'chart-summary' }, h('strong', {}, eventCount(history)), text(t('eventsRecorded'))),
        lineView(history, 'leaseActivity', 'overview-chart'))),
      snapshot && panel('poolUtilization', t('poolExplanation'), actionLink('viewPools', 'networks'), panelBody(poolRows(snapshot)), 'overview-pools')),
    h('div', { class: 'dashboard-grid' },
      panel('recentEvents', t('recentExplanation'), actionLink('viewHistory', 'history'), h('div', { class: 'event-table' }, eventTable(history.rows, true))),
      snapshot && h('div', { class: 'stack' },
        panel('failover', t('peerExplanation'), null, panelBody(peerRows(snapshot.peers))),
        panel('signals', t('signalsExplanation'), null, panelBody(alertRows(snapshot)))))] };
}

function stateMap(pool) {
  const keys = ['active', 'free', 'backup', 'abandoned', 'expired', 'released', 'reset', 'reserved', 'bootp', 'unknown', 'unrecorded'];
  const colors = { active: '--accent', free: '--blue', backup: '--purple', abandoned: '--danger', expired: '--warning', unrecorded: '--line' };
  const canvas = h('canvas', { width: '840', height: '16', 'aria-hidden': 'true' });
  requestAnimationFrame(() => {
    if (!canvas.isConnected) return;
    const ctx = canvas.getContext('2d');
    let start = 0;
    const theme = getComputedStyle(canvas);
    for (const key of keys) {
      const width = (pool.counts[key] ?? 0) / pool.capacity * canvas.width;
      ctx.fillStyle = theme.getPropertyValue(colors[key] ?? '--faint');
      ctx.fillRect(start, 0, width, canvas.height);
      start += width;
    }
  });
  return [h('div', { class: 'pool-map' }, canvas), h('div', { class: 'state-grid' },
    keys.filter(key => pool.counts[key]).map(key => link(chip(t('state_' + key) + ' · ' + number(pool.counts[key]), key === 'active' ? 'good' : ''), 'leases', { pool: pool.id, state: key })))];
}

export async function networks(values) {
  const [data, trend] = await Promise.all([get('overview'), get('trend', { pool: values.pool })]);
  const { status, snapshot } = data;
  if (!snapshot) return { status, content: statusNote(status) };
  const pools = values.pool ? snapshot.pools.filter(pool => pool.id === values.pool) : snapshot.pools;
  const chosen = pools.length === 1 && values.pool ? pools[0] : null;
  return {
    status, content: [statusNote(status),
      h('div', { class: 'dashboard-grid' },
        panel('capacityTrend', t('trendExplanation'), chosen && actionLink('allPools', 'networks'), panelBody(
          chosen && h('p', { class: 'muted small' }, formatPool(chosen)), lineView(trend, 'capacityTrend', 'capacity-chart'))),
        panel('failover', t('peerExplanation'), null, panelBody(peerRows(snapshot.peers)))),
      !pools.length && signal(t('noPools'), 'warn'),
      h('div', { class: 'pool-details' }, pools.map(pool => {
        const subtitle = [pool.network, pool.subnet, pool.peer].filter(Boolean).join(' · ');
        return h('section', { class: 'panel pool-detail' },
          h('header', { class: 'panel-heading' }, h('div', {}, h('h2', {}, formatPool(pool)), h('p', {}, subtitle)),
            actionLink('viewLeases', 'leases', { pool: pool.id })),
          panelBody(h('p', { class: 'description mono small muted wrap' }, pool.ranges.map(([a, b]) => a === b ? a : a + ' – ' + b).join(', ')),
            h('div', { class: 'inline-stats muted small' }, h('strong', {}, percent(pool.percent)), t('poolUsed', { active: number(pool.counts.active), capacity: number(pool.capacity) }),
              link(t('poolTrend'), 'networks', { pool: pool.id })),
            stateMap(pool)));
      }))],
  };
}

function searchField(value, label) {
  return field('search', h('input', { type: 'search', name: 'search', 'data-search': true, value: value ?? '', placeholder: t(label), maxlength: 150 }), 'search');
}

function filtersForm(name, values, children, transform = input => input) {
  return h('form', { class: 'filters', onsubmit: event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try { go(name, transform({ ...values, ...data, page: null })); }
    catch { toast(t('badFilter')); }
  } }, children, h('button', { type: 'submit', class: 'button primary' }, icon('search', 15), t('apply')),
  button(t('clear'), () => go(name, {}), { class: 'button compact' }));
}

function columnsControl() {
  return button(t('columns'), () => {
    const current = new Set(preferences.get('columns', hostFields));
    const dialog = modal(t('columns'), h('div', { class: 'form-grid' }, hostFields.map(key =>
      h('label', { class: 'control check' }, h('input', { type: 'checkbox', checked: current.has(key), onchange: event => {
        if (event.target.checked) current.add(key);
        else current.delete(key);
        preferences.set('columns', [...current]);
        window.dispatchEvent(new Event('monitor-refresh'));
      } }), t('column_' + key)))));
    dialog.querySelector('input')?.focus();
  }, { class: 'button compact' }, 'settings');
}

export async function leases(values) {
  const overviewData = await get('overview');
  const { status, snapshot } = overviewData;
  if (!snapshot) return { status, content: statusNote(status) };
  const result = await get('leases', values);
  const enabled = preferences.get('columns', hostFields);
  const keys = ['ip', ...hostFields.filter(key => enabled.includes(key)), 'state'];
  const header = keys.map(key => {
    const isSort = key === (values.sort ?? 'ip');
    const direction = isSort && values.direction !== 'desc' ? 'desc' : 'asc';
    const suffix = isSort ? (direction === 'desc' ? ' ↑' : ' ↓') : '';
    return { attrs: { 'aria-sort': isSort ? (direction === 'desc' ? 'ascending' : 'descending') : 'none' },
      node: button(t('column_' + key) + suffix, () => go('leases', { ...values, sort: key, direction, page: null }), { class: 'sort' }) };
  });
  const body = result.rows.map(row => h('tr', {}, keys.map(key => {
    let value;
    switch (key) {
      case 'ip': value = [text(row.ip, 'mono'), copyControl(row.ip)]; break;
      case 'hostname': value = [deviceLink(row.mac, row.hostname), row.previous && h('div', { class: 'muted small' }, t('previousClient'))]; break;
      case 'mac': value = [row.mac ? link(row.mac, 'device', { mac: row.mac }, 'mono row-link') : text('—'), copyControl(row.mac)]; break;
      case 'state': value = [leaseChip(row.state), row.state === 'active' && row.ends && row.ends !== 'never' &&
        Date.parse(row.ends) <= Date.now() && text(t('elapsed'), 'muted small')]; break;
      case 'ends': value = time(row.ends); break;
      default: value = row.localMac ? t('localMacShort') : row.vendor ?? '—';
    }
    const hint = row.duplicateIp ? link(chip(t('duplicateIp'), 'warn'), 'leases', { state: 'static', ip: row.ip }) :
      row.duplicateMac && chip(t('duplicateMac'), 'warn');
    return h('td', { class: key === 'hostname' ? 'name-cell' : key === 'vendor' ? 'wrap' : 'nowrap' },
      key === 'state' ? h('div', { class: 'horizontal' }, value, hint,
        row.inPool === false && chip(t('outsidePool'))) : value);
  })));
  const controls = filtersForm('leases', values, [
    searchField(values.ip ?? values.search, 'leaseSearch'),
    fieldSelect('state', [['', t('allRecorded')], ['available', t('poolFree')], ...states.map(key => [key, t('state_' + key)])], values.state, 'state'),
    fieldSelect('pool', [['', t('allPools')], ...snapshot.pools.map(pool => [pool.id, formatPool(pool)])], values.pool, 'pool'),
    fieldSelect('subnet', [['', t('allSubnets')], ...bySubnet(snapshot)], values.subnet, 'subnet'),
  ], filters => values.ip && filters.search === values.ip ? { ...filters, search: null } : { ...filters, ip: null });
  const restriction = values.ip ? chip(t('exactReservationFilter', { ip: values.ip }), 'warn') :
    values.duplicate === 'yes' ? chip(t('viewDuplicateReservations'), 'warn') : null;
  return { status, actions: columnsControl(), content: [statusNote(status),
    h('section', { class: 'panel' }, controls, restriction && h('div', { class: 'lease-restriction horizontal' },
      restriction, link(t('clear'), 'leases')), table(header, body, t('noLeases')), pageNav(result, values, 'leases')),
    h('p', { class: 'muted small' }, t(values.state === 'unrecorded' ? 'unrecordedExplanation' : 'leaseExplanation'))] };
}

function dateInput(value) {
  if (!value) return '';
  const date = new Date(Number(value));
  if (!Number.isFinite(date.valueOf())) return '';
  if (!preferences.get('utc', false)) date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function dateValue(value) {
  if (!value) return null;
  const date = Date.parse(value + (preferences.get('utc', false) ? 'Z' : ''));
  if (!Number.isFinite(date)) throw new Error('badFilter');
  return date;
}

function eventExport(values) {
  return button(t('export'), () => {
    const raw = h('input', { type: 'checkbox' });
    const dialog = modal(t('exportEvents'), h('p', { class: 'muted' }, t('exportExplanation')),
      h('label', { class: 'control check' }, raw, t('includeRaw')),
      h('div', { class: 'dialog-actions horizontal' }, ['csv', 'json'].map(format => button(format.toUpperCase(), async () => {
        const params = new URLSearchParams(Object.entries(query({ ...values, format, confirm: 'yes', raw: raw.checked ? 'yes' : null }))
          .filter(([, value]) => value !== null && value !== undefined && value !== ''));
        try {
          const response = await fetch('/api/history/export?' + params);
          if (!response.ok) throw new Error('exportFailed');
          const blob = URL.createObjectURL(await response.blob());
          const anchor = h('a', { href: blob, download: 'dhcp-events.' + format });
          document.body.append(anchor);
          anchor.click();
          anchor.remove();
          setTimeout(() => URL.revokeObjectURL(blob), 1500);
          const truncated = response.headers.get('X-Export-Truncated') === 'true';
          toast(t(truncated ? 'exportTruncated' : 'exportReady'));
          dialog.close();
        } catch { toast(t('exportFailed')); }
      }, { class: 'button compact' }, 'download'))));
  }, { class: 'button compact' }, 'download');
}

export async function history(values) {
  const useHours = Number(values.hours) || 24;
  const active = { ...values, from: values.from || rangeFrom(useHours), until: values.until };
  const [result, summary] = await Promise.all([get('history', active), get('overview')]);
  const status = summary.status;
  const controls = filtersForm('history', values, [
    searchField(values.search, 'eventSearch'),
    fieldSelect('eventType', options('allEvents', eventKinds, 'event_'), values.kind, 'kind'),
    fieldSelect('subnet', [['', t('allSubnets')], ...bySubnet(summary.snapshot)], values.subnet, 'subnet'),
    fieldSelect('dateRange', [[24, t('last24')], [168, t('last7')], [336, t('last14')]], useHours, 'hours'),
    field('from', h('input', { type: 'datetime-local', name: 'dateFrom', value: dateInput(values.from) })),
    field('to', h('input', { type: 'datetime-local', name: 'dateUntil', value: dateInput(values.until) })),
    fieldSelect('confidence', options('allConfidence', ['parsed', 'inferred', 'low']), values.confidence, 'confidence'),
    fieldSelect('sort', [['desc', t('newest')], ['asc', t('oldest')]], values.direction, 'direction'),
    field('ipAddress', h('input', { name: 'ip', value: values.ip ?? '', maxlength: 15 })),
    field('host', h('input', { name: 'server', value: values.server ?? '', maxlength: 150 })),
  ], input => {
    const { dateFrom, dateUntil, ...filters } = input;
    return { ...filters, from: dateValue(dateFrom), until: dateValue(dateUntil) };
  });
  return {
    status, actions: eventExport(active), content: [logsNote(result.status),
      result.status.gap && signal(t('historyGap'), 'warn'),
      result.status.malformed > 0 && signal(t('historySkipped', { count: number(result.status.malformed) }), 'warn'),
      h('div', { class: 'dashboard-grid' },
        panel('eventTimeline', t('activityExplanation'), null, panelBody(
          h('div', { class: 'chart-summary' }, h('strong', {}, eventCount(result)), t('eventsRecorded')),
          lineView(result, 'eventTimeline', 'history-chart'))),
        panel('eventBreakdown', t('eventTypeExplanation'), null, panelBody(result.types.length ?
          h('div', { class: 'state-grid' }, result.types.map(row => link(chip(t('event_' + row.kind) + ' · ' + number(row.count)), 'history', { ...values, kind: row.kind, page: null }))) : h('p', { class: 'muted small' }, t('noEvents')),
        h('h3', { class: 'small' }, t('topClients')), h('ul', { class: 'top-list' }, result.top.map(row => h('li', {}, deviceLink(row.mac), number(row.count))))))),
      h('section', { class: 'panel' }, controls,
        values.mac && panelBody(chip(t('clientFilter', { mac: values.mac }), 'info')),
        eventTable(result.rows), pageNav(result, active, 'history')),
      h('div', { class: 'history-coverage muted small' },
        h('p', {}, result.oldest === null ? t('noRetainedHistory') : t('capturedHistory', { oldest: time(result.oldest), newest: time(result.newest) })),
        h('p', {}, t('historyRetention', { days: number(state.context.retentionDays) })))],
  };
}

export async function device(values) {
  const model = await get('device', { mac: values.mac });
  const reservation = model.leases.find(row => row.state === 'static');
  const current = model.leases.find(row => row.state === 'active' && (!row.ends || row.ends === 'never' || Date.parse(row.ends) > Date.now()));
  const last = model.events.find(row => row.ip || row.hostname);
  const hostname = current?.hostname || reservation?.hostname || last?.hostname || model.leases.find(row => row.hostname)?.hostname;
  const vendor = model.leases.find(row => row.vendor)?.vendor || model.vendor;
  const ip = current?.ip || reservation?.ip || last?.ip || model.leases[0]?.ip;
  const onlyReserved = Boolean(reservation && !model.observed.count);
  const noteStatus = h('p', { class: 'form-error', role: 'status' });
  const note = h('form', { class: 'form-grid', onsubmit: async event => {
    event.preventDefault();
    const payload = Object.fromEntries(new FormData(event.currentTarget));
    try {
      await api('device', query({ mac: model.mac }), { ...payload, csrf: state.context.csrf });
      toast(t('noteSaved'));
    } catch (error) { noteStatus.textContent = t(error.message); }
  } },
  field('alias', h('input', { name: 'alias', value: model.note.alias ?? '', maxlength: 100 })),
  field('tag', h('input', { name: 'tag', value: model.note.tag ?? '', maxlength: 50 })),
  field('note', h('textarea', { name: 'note', maxlength: 1000, rows: 4 }, model.note.note ?? '')), noteStatus,
  h('button', { type: 'submit', class: 'button primary' }, t('saveNote')));
  const used = model.leases.map(row => h('tr', {}, h('td', { class: 'mono nowrap' }, link(row.ip, 'leases', { search: row.ip }), copyControl(row.ip)),
    h('td', { class: 'name-cell' }, row.hostname || '—'), h('td', {}, leaseChip(row.state)), h('td', { class: 'nowrap' }, time(row.ends))));
  return {
    title: model.note.alias || hostname || ip || model.mac, content: [
      onlyReserved && signal(t('reservationWithoutHistory')),
      h('div', { class: 'dashboard-grid' },
        panel('identity', model.localMac ? t('localMacExplanation') : t('observationExplanation'), null, panelBody(
          definition([['hostname', hostname], ['alias', model.note.alias], ['vendorLabel', vendor || (model.localMac ? t('localMacShort') : null)],
            ['ipAddress', ip && h('span', { class: 'mono' }, link(ip, 'leases', { ip }), copyControl(ip))],
            ['macAddress', h('span', { class: 'mono' }, model.mac, copyControl(model.mac))], ['firstSeen', time(model.observed.first)],
            ['lastSeen', time(model.observed.last)], ['eventsRecorded', number(model.observed.count)], ['tag', model.note.tag || '—']]))),
        panel('deviceNotes', t('notesExplanation'), null, panelBody(note))),
      panel('associatedLeases', t('leaseExplanation'), null, table(['ipAddress', 'hostname', 'state', 'expires'].map(t), used, t('noLeases'))),
      h('div', { class: 'profile-events' }, panel('deviceTimeline', t('observationExplanation'),
        actionLink('viewHistory', 'history', { mac: model.mac, hours: 336 }), eventTable(model.events)))],
  };
}

export async function diagnostics() {
  const result = await get('diagnostics');
  const { status } = result;
  const exported = h('a', { class: 'button compact', href: '/api/diagnostics/export?' + new URLSearchParams(query({})), download: 'dhcp-diagnostics.json' },
    icon('download', 16), t('safeExport'));
  return { status, actions: exported, content: [
    h('div', { class: 'dashboard-grid' },
      panel('sourceHealth', t('sourceHealthExplanation'), null, panelBody(statusNote(status),
        definition([['status', chip(t(status.health), status.health === 'ready' ? 'good' : 'warn')], ['lastCheck', time(status.checkedAt)],
          ['lastRead', time(status.readAt)], ['lastModified', time(status.modifiedAt)],
          ['leaseFile', text(status.leasePath, 'mono')], ['configFile', text(status.configPath, 'mono')], ['serviceUnit', status.unit],
          ['historyInput', text(status.historyPath, 'mono')], ['historyFormat', status.logFormat],
          ['historyStatus', t(status.history.status)], ['historyUpdated', time(status.history.updatedAt)],
          ['settingsVersion', result.version], ['retention', t('retentionDays', { value: number(result.retentionDays) })],
          ['stateSize', number(result.stats.page_count * result.pageSize / 1024 ** 2) + ' MiB']]))),
      panel('parseDiagnostics', t('diagnosticsExplanation'), null, panelBody(
        logsNote(status.history), status.samplingError && signal(t('samplingError'), 'warn'),
        result.warnings.length ? result.warnings.map(key => warningRow(key, result.duplicateReservations)) : signal(t('noDiagnostics'), 'good'))))] };
}

export function settings() {
  const refresh = preferences.get('refresh', 15);
  const utc = preferences.get('utc', false);
  const theme = preferences.get('theme', 'dark');
  const apply = (key, value) => {
    preferences.set(key, value);
    window.dispatchEvent(new Event('monitor-preferences'));
  };
  const errorNode = h('p', { class: 'form-error', role: 'status' });
  const changePassword = h('form', { class: 'form-grid', onsubmit: async event => {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget));
    if (form.newPassword !== form.confirm) return void (errorNode.textContent = t('passwordMismatch'));
    try {
      await api('password', {}, { oldPassword: form.oldPassword, newPassword: form.newPassword, csrf: state.context.csrf });
      toast(t('passwordChanged'));
      window.dispatchEvent(new Event('monitor-session'));
    } catch (error) { errorNode.textContent = t(error.message); }
  } },
  field('oldPassword', h('input', { name: 'oldPassword', type: 'password', autocomplete: 'current-password', required: true, maxlength: 512 })),
  field('newPassword', h('input', { name: 'newPassword', type: 'password', autocomplete: 'new-password', required: true, minlength: 14, maxlength: 512 })),
  field('confirmPassword', h('input', { name: 'confirm', type: 'password', autocomplete: 'new-password', required: true, minlength: 14, maxlength: 512 })),
  errorNode, h('button', { type: 'submit', class: 'button primary' }, t('changePassword')));
  return { content: h('div', { class: 'dashboard-grid' },
    panel('display', t('displayExplanation'), null, panelBody(h('div', { class: 'form-grid' },
      field('theme', select(t('theme'), [['dark', t('dark')], ['light', t('light')]], theme, value => apply('theme', value))),
      field('refreshInterval', select(t('refreshInterval'), [[0, t('paused')], ...[15, 30, 60].map(value =>
        [value, t('seconds', { value: number(value) })])], refresh, value => apply('refresh', Number(value)))),
      h('label', { class: 'control check' }, h('input', { type: 'checkbox', checked: utc, onchange: event => apply('utc', event.target.checked) }), t('useUtc'))))),
    state.context.mode !== 'demo' && panel('changePassword', t('passwordPolicy'), null, panelBody(changePassword))) };
}
