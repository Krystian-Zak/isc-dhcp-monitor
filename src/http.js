import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { accessSync, constants, readFileSync, readdirSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { Auth } from './auth.js';
import { canonicalMac, cidrRange, ipNumber } from './ipv4.js';
import { bindingStates } from './isc.js';
import { eventTypes } from './history.js';
import { leasePage, summarize } from './snapshot.js';
import { seedDemo } from './demo.js';
import { clientAddress, normalizeAddress } from './proxy.js';
import { withResource } from './input.js';

export const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version;
const assetDir = new URL('../public/', import.meta.url);
const localeDir = new URL('locales/', assetDir);
const day = 86_400_000;
const assetTypes = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/ui.js', ['ui.js', 'text/javascript; charset=utf-8']],
  ['/client.js', ['client.js', 'text/javascript; charset=utf-8']],
  ['/views.js', ['views.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);
const localeName = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}\.json$/;

const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'geolocation=(), camera=(), microphone=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; }
}

function response(res, status, value, extra = {}) {
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', ...extra });
  res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
}

function transportContext(request, listen, trusted) {
  const host = request.headers.host?.toLowerCase();
  if (!listen.allowedHosts.includes(host) || (request.headersDistinct.host?.length ?? 0) !== 1) throw new HttpError(403, 'badHost');
  let ip = normalizeAddress(request.socket.remoteAddress);
  const forwarding = Object.keys(request.headers).some(key =>
    ['forwarded', 'x-real-ip', 'x-scheme'].includes(key) || key.startsWith('x-forwarded-'));
  if (listen.transport === 'proxy') {
    if (request.method === 'GET' && request.url === '/healthz/local' && !forwarding &&
        (ip === '127.0.0.1' || ip === '::1')) return { localHealth: true };
    if (!trusted.has(ip) || request.headers['x-forwarded-proto'] !== 'https' ||
        request.headersDistinct['x-forwarded-proto']?.length !== 1) throw new HttpError(403, 'badProxy');
    ip = clientAddress(request.headers['x-forwarded-for'], ip, trusted);
    if (!ip) throw new HttpError(403, 'badProxy');
  } else if (forwarding) throw new HttpError(403, 'badProxy');
  const origin = new URL((listen.transport === 'local' ? 'http://' : 'https://') + host).origin;
  return { ip, origin };
}

async function bodyJson(request) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'badRequest');
  }
  const length = Number(request.headers['content-length']);
  if (!Number.isInteger(length) || length < 2 || length > 8192) {
    throw new HttpError(413, 'badRequest');
  }
  const bytes = [];
  let count = 0;
  const timer = setTimeout(() => request.destroy(), 5000);
  try {
    for await (const chunk of request) {
      count += chunk.length;
      if (count > length) throw new HttpError(413, 'badRequest');
      bytes.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(bytes).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid body');
    return body;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'badRequest');
  } finally { clearTimeout(timer); }
}

function positive(params, key, fallback, max) {
  const value = Number(params.get(key) ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new HttpError(400, 'badFilter');
  return value;
}

function short(params, key, limit) { return (params.get(key) ?? '').trim().slice(0, limit); }

function historyFilters(params, now) {
  const from = positive(params, 'from', now - day, now + 2 * day);
  const until = positive(params, 'until', now + 60_000, now + 2 * day);
  const kind = short(params, 'kind', 20);
  const confidence = short(params, 'confidence', 20);
  const mac = short(params, 'mac', 20);
  const ip = short(params, 'ip', 16);
  const subnet = short(params, 'subnet', 32);
  const range = subnet ? cidrRange(subnet) : null;
  if (from >= until || until - from > 91 * day || (kind && !eventTypes.includes(kind)) ||
      (confidence && !['parsed', 'inferred', 'low'].includes(confidence)) || (mac && !canonicalMac(mac)) ||
      (ip && ipNumber(ip) === null) || (subnet && !range)) throw new HttpError(400, 'badFilter');
  return { from, until, kind, confidence, mac: canonicalMac(mac), search: short(params, 'search', 150).toLowerCase(),
    ip, server: short(params, 'server', 150), low: range?.low, high: range?.high };
}

function leaseFilters(params) {
  const state = short(params, 'state', 20);
  const ip = short(params, 'ip', 15);
  const sorts = ['ip', 'hostname', 'mac', 'state', 'ends', 'vendor'];
  return {
    page: positive(params, 'page', 1, 150_000_000), size: positive(params, 'size', 25, 100),
    sort: sorts.includes(params.get('sort')) ? params.get('sort') : 'ip',
    descending: params.get('direction') === 'desc', search: short(params, 'search', 150).toLowerCase(),
    state: [...bindingStates, 'static', 'unrecorded', 'available'].includes(state) ? state : '',
    pool: short(params, 'pool', 40), subnet: short(params, 'subnet', 32),
    ip: ipNumber(ip) === null ? null : ip, duplicate: params.get('duplicate') === 'yes',
  };
}

export function csvCell(value) {
  let text = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

function historyExport(res, store, source, params, filters) {
  if (params.get('confirm') !== 'yes') throw new HttpError(400, 'exportConfirm');
  const format = params.get('format');
  if (!['csv', 'json'].includes(format)) throw new HttpError(400, 'badFilter');
  const raw = params.get('raw') === 'yes';
  const result = store.history(source.id, filters, { limit: 5000, raw, asc: params.get('direction') === 'asc' });
  const extra = {
    'Content-Disposition': 'attachment; filename="dhcp-events.' + format + '"',
    'X-Export-Truncated': String(result.total > result.rows.length),
  };
  if (format === 'json') return response(res, 200, { ...result, truncated: result.total > result.rows.length }, extra);
  const keys = ['time', 'kind', 'ip', 'mac', 'hostname', 'via', 'server', 'confidence', 'message', ...(raw ? ['raw'] : [])];
  const lines = [keys.join(',')];
  for (const row of result.rows) lines.push(keys.map(key => csvCell(key === 'time' ? new Date(row.time).toISOString() : row[key])).join(','));
  return response(res, 200, Buffer.from(lines.join('\r\n') + '\r\n'), { ...extra, 'Content-Type': 'text/csv; charset=utf-8' });
}

export function loadAssets() {
  const assets = new Map();
  for (const [route, [file, type]] of assetTypes) {
    const bytes = withResource('web asset public/' + file, () => readFileSync(new URL(file, assetDir)));
    assets.set(route, { bytes, type });
  }
  const locales = [];
  const files = withResource('locale directory public/locales', () => readdirSync(localeDir));
  if (!files.includes('en-US.json')) throw new Error('Required locale public/locales/en-US.json is missing.');
  for (const file of files.filter(file => localeName.test(file)).sort()) {
    const bytes = withResource('locale public/locales/' + file, () => readFileSync(new URL(file, localeDir)));
    const { languageName } = JSON.parse(bytes);
    locales.push({ code: file.slice(0, -5), name: languageName });
    assets.set('/locales/' + file, { bytes, type: 'application/json; charset=utf-8' });
  }
  return { assets, locales };
}

export function checkCollectorFile() {
  withResource('collector module src/collector.js', () => accessSync(new URL('./collector.js', import.meta.url), constants.R_OK));
}

export function readTlsFiles(listen) {
  return {
    cert: withResource('TLS certificate', () => readFileSync(listen.cert)),
    key: withResource('TLS private key', () => readFileSync(listen.key)),
  };
}

function startCollector(config, statePath, records) {
  let worker;
  let finished = false;
  let timer;
  let deadline;
  let received;
  function run() {
    if (finished) return;
    received = new Set();
    deadline = setTimeout(() => void worker.terminate(), 45_000);
    worker.postMessage('collect');
  }
  function schedule(next) {
    clearTimeout(deadline);
    if (!finished) timer = setTimeout(next, config.collection.intervalSeconds * 1000);
  }
  function start() {
    worker = new Worker(new URL('./collector.js', import.meta.url), {
      workerData: { file: statePath, sources: config.sources, collection: config.collection },
      resourceLimits: { maxOldGenerationSizeMb: 384, maxYoungGenerationSizeMb: 32 },
    });
    worker.on('message', record => {
      if (record.complete) return schedule(run);
      const previous = records.get(record.source);
      const snapshot = record.snapshot ?? previous?.snapshot ?? null;
      if (snapshot && record.readAt) snapshot.readAt = record.readAt;
      records.set(record.source, { ...record, snapshot });
      received.add(record.source);
    });
    worker.on('error', () => { /* Exit records the failure without logging private paths. */ });
    worker.on('exit', () => {
      clearTimeout(timer);
      if (finished) return;
      for (const { id } of config.sources) {
        if (!received.has(id)) records.set(id, { ...records.get(id), error: 'collectorUnavailable', checkedAt: Date.now() });
      }
      schedule(start);
    });
    run();
  }
  start();
  return async () => {
    finished = true;
    clearTimeout(timer);
    clearTimeout(deadline);
    if (worker) await worker.terminate();
  };
}

function sourceSummary(source, record, interval, now, demo) {
  const timedOut = !demo && record?.checkedAt && now - record.checkedAt > (interval * 3 + 50) * 1000;
  const issue = timedOut ? 'collectorUnavailable' : record?.error ?? null;
  return {
    id: source.id, label: source.label, checkedAt: record?.checkedAt ?? null, unit: source.unit ?? null,
    leasePath: source.leases ?? null, configPath: source.config ?? null,
    historyPath: source.history?.path ?? null, logFormat: demo ? 'syslog' : source.history?.format ?? null,
    health: issue ? (record?.snapshot ? 'stale' : 'unavailable') : record?.snapshot ? 'ready' : 'loading',
    issue, history: record?.history ?? { status: source.history ? 'loading' : 'disabled' },
    samplingError: record?.samplingError ?? false, readAt: record?.snapshot?.readAt ?? null, modifiedAt: record?.snapshot?.modifiedAt ?? null,
  };
}

export function createApplication(config, store, { demo = false, statePath, now = Date.now } = {}) {
  const records = new Map();
  if (demo) records.set(config.sources[0].id, seedDemo(config, store, now()));
  const auth = new Auth(store, config.listen.transport !== 'local', now);
  const trusted = new Set(config.listen.trustedProxies.map(normalizeAddress).filter(Boolean));
  const { assets, locales } = loadAssets();
  if (!demo) checkCollectorFile();
  const transportHeaders = auth.secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {};

  async function handle(request, res) {
    const context = transportContext(request, config.listen, trusted);
    if (context.localHealth) return response(res, 200, { status: 'ok' });
    for (const [key, value] of Object.entries(transportHeaders)) res.setHeader(key, value);
    if (!request.url?.startsWith('/') || request.url.startsWith('//') || request.url.length > 3000) throw new HttpError(400, 'badRequest');
    const url = new URL(request.url, context.origin);
    if (url.origin !== context.origin) throw new HttpError(400, 'badRequest');
    const route = url.pathname;
    const params = url.searchParams;
    const method = request.method;
    if (!['GET', 'POST'].includes(method)) throw new HttpError(405, 'badRequest');
    if (method === 'POST' && request.headers.origin !== context.origin) throw new HttpError(403, 'badOrigin');
    if (method === 'GET') {
      if (route === '/healthz') return response(res, 200, { status: 'ok' });
      if (route === '/api/locales') return response(res, 200, { locales });
      const asset = assets.get(route);
      if (asset) return response(res, 200, asset.bytes, { 'Content-Type': asset.type });
    }
    let session = demo ? { csrf: 'demo' } : auth.session(request);
    if (route === '/api/context' && method === 'GET') {
      if (session) return response(res, 200, { mode: demo ? 'demo' : 'signedIn', csrf: session.csrf, version,
        sources: config.sources.map(({ id, label }) => ({ id, label })), retentionDays: config.collection.retentionDays });
      if (!store.account()) return response(res, 200, { mode: 'setup' });
      const challenge = auth.challenge();
      return response(res, 200, { mode: 'login', csrf: challenge.value }, { 'Set-Cookie': challenge.cookie });
    }
    if (route === '/api/login' && method === 'POST' && !demo) {
      const body = await bodyJson(request);
      if (!auth.validChallenge(request, body.csrf)) throw new HttpError(403, 'badCsrf');
      const result = await auth.login(context.ip, body.username, body.password, session);
      if (result.code) {
        if (result.code === 'rateLimited') res.setHeader('Retry-After', '600');
        throw new HttpError(result.code === 'rateLimited' ? 429 : result.code === 'setupRequired' ? 423 : 401, result.code);
      }
      return response(res, 200, { ok: true }, { 'Set-Cookie': result.cookies });
    }
    if (!session) throw new HttpError(401, 'unauthorized');
    const body = method === 'POST' ? await bodyJson(request) : null;
    if (body && !demo) session = auth.session(request);
    if (!session) throw new HttpError(401, 'unauthorized');
    if (body && (demo ? body.csrf !== 'demo' : !auth.validCsrf(session, body.csrf))) throw new HttpError(403, 'badCsrf');
    if (route === '/api/logout' && method === 'POST' && !demo) {
      return response(res, 200, { ok: true }, { 'Set-Cookie': auth.logout(session) });
    }
    if (route === '/api/password' && method === 'POST' && !demo) {
      const issue = await auth.change(context.ip, body.oldPassword, body.newPassword);
      if (issue) throw new HttpError(issue === 'rateLimited' ? 429 : 400, issue);
      return response(res, 200, { ok: true }, { 'Set-Cookie': auth.logout(session) });
    }
    const source = params.has('source') ? config.sources.find(item => item.id === params.get('source')) : config.sources[0];
    if (!source) throw new HttpError(404, 'notFound');
    const current = records.get(source.id);
    const snapshot = current?.snapshot;
    const currentTime = now();
    const status = sourceSummary(source, current, config.collection.intervalSeconds, currentTime, demo);
    if (route === '/api/overview' && method === 'GET') return response(res, 200, { status, snapshot: snapshot ? summarize(snapshot) : null });
    if (route === '/api/leases' && method === 'GET') {
      if (!snapshot) throw new HttpError(503, 'unavailable');
      return response(res, 200, leasePage(snapshot, leaseFilters(params)));
    }
    if (route === '/api/trend' && method === 'GET') {
      return response(res, 200, { rows: store.trend(source.id, short(params, 'pool', 40), currentTime) });
    }
    if (route === '/api/history' && method === 'GET') {
      const filters = historyFilters(params, currentTime);
      return response(res, 200, { status: status.history, ...store.history(source.id, filters, {
        page: positive(params, 'page', 1, 10000), limit: positive(params, 'size', 25, 100),
        asc: params.get('direction') === 'asc', stats: true,
      }), from: filters.from, until: filters.until });
    }
    if (route === '/api/history/export' && method === 'GET') return historyExport(res, store, source, params, historyFilters(params, currentTime));
    if (route === '/api/event' && method === 'GET') {
      const event = store.event(source.id, positive(params, 'id', 0, Number.MAX_SAFE_INTEGER));
      if (!event) throw new HttpError(404, 'notFound');
      return response(res, 200, event);
    }
    if (route === '/api/device') {
      const mac = canonicalMac(params.get('mac'));
      if (!mac) throw new HttpError(400, 'badFilter');
      if (method === 'GET') return response(res, 200, {
        mac, localMac: Boolean(parseInt(mac.slice(0, 2), 16) & 2),
        leases: snapshot?.rows.filter(row => row.mac === mac).slice(0, 100) ?? [], ...store.profile(source.id, mac),
      });
      const fields = [['alias', 100], ['tag', 50], ['note', 1000]];
      if (fields.some(([key, max]) => typeof body[key] !== 'string' || body[key].length > max)) throw new HttpError(400, 'badRequest');
      store.saveNote(source.id, mac, Object.fromEntries(fields.map(([key]) => [key, body[key].trim()])), currentTime);
      return response(res, 200, { ok: true });
    }
    if (route === '/api/diagnostics' && method === 'GET') {
      return response(res, 200, { version, status, retentionDays: config.collection.retentionDays,
        warnings: snapshot?.warnings ?? [], duplicateReservations: snapshot?.duplicateReservations ?? [],
        stats: store.get('PRAGMA page_count'), pageSize: store.get('PRAGMA page_size').page_size });
    }
    if (route === '/api/diagnostics/export' && method === 'GET') {
      return response(res, 200, { version, transport: config.listen.transport, retentionDays: config.collection.retentionDays,
        health: status.health, history: status.history.status, warnings: snapshot?.warnings ?? [] },
      { 'Content-Disposition': 'attachment; filename="dhcp-diagnostics.json"' });
    }
    throw new HttpError(404, 'notFound');
  }

  const callback = (request, res) => {
    void handle(request, res).catch(error => {
      if (res.destroyed || res.headersSent) return;
      if (request.method === 'POST' && error instanceof HttpError) res.setHeader('Connection', 'close');
      const code = error instanceof HttpError ? error.message : 'unavailable';
      if (!(error instanceof HttpError)) console.error('Request failed (' + (error.code ?? 'internal') + ')');
      response(res, error instanceof HttpError ? error.status : 503, { error: code });
    });
  };
  const options = { requestTimeout: 8000, headersTimeout: 5000, keepAliveTimeout: 4000, connectionsCheckingInterval: 1000, maxHeaderSize: 8192 };
  const server = config.listen.transport === 'tls' ?
    createTlsServer({ ...options, minVersion: 'TLSv1.2', ...readTlsFiles(config.listen), handshakeTimeout: 5000 }, callback) :
    createServer(options, callback);
  server.maxConnections = 128;
  server.maxRequestsPerSocket = 100;
  if (config.listen.transport === 'tls') server.on('secureConnection', socket => socket.disableRenegotiation());
  server.setTimeout(12_000, socket => socket.destroy());
  const stop = !demo && statePath ? startCollector(config, statePath, records) : async () => {};
  return { server, records, stop };
}
