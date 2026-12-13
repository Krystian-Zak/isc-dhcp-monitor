import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { passwordDigest } from '../src/auth.js';
import { demoConfig } from '../src/demo.js';
import { normalizeConfig } from '../src/config.js';
import { Store, inspectState, stateFile } from '../src/store.js';
import { createApplication } from '../src/http.js';

const password = randomBytes(24).toString('hex');
const username = 'fixture-admin';
const limits = demoConfig(3005).collection;
const initialDigest = await passwordDigest(password);

function firstCookie(result) { return result.headers['set-cookie'][0].split(';')[0]; }

async function fixture(t, { demo = false, initialized = false, proxy = false, config = demoConfig(3005), store = new Store(':memory:', limits),
  statePath, now = Date.now } = {}) {
  if (initialized) store.setAccount(username, initialDigest);
  if (proxy) config.listen = { ...config.listen, transport: 'proxy', trustedProxies: ['127.0.0.1'], allowedHosts: ['monitor.example'] };
  const { server, stop } = createApplication(config, store, { demo, now, statePath });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  const secure = config.listen.transport === 'proxy';
  const host = secure ? config.listen.allowedHosts[0] : '127.0.0.1:' + port;
  if (!secure) config.listen.allowedHosts = [host];
  const origin = (secure ? 'https://' : 'http://') + host;
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await stop();
    store.close();
  });
  function get(path, { headers = {}, body, forwarded = proxy, method = body === undefined ? 'GET' : 'POST' } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const call = request({ host: '127.0.0.1', port, path, method, headers: {
        Host: host,
        ...(forwarded ? { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '192.0.2.42' } : {}),
        ...(payload ? { Origin: origin, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers,
      } }, reply => {
        const parts = [];
        reply.on('data', chunk => parts.push(chunk));
        reply.on('end', () => {
          const text = Buffer.concat(parts).toString();
          const json = reply.headers['content-type']?.includes('application/json') ? JSON.parse(text) : null;
          resolve({ status: reply.statusCode, headers: reply.headers, text, json });
        });
      });
      call.on('error', reject);
      call.end(payload);
    });
  }
  async function login(overrides = {}, previous) {
    const challenge = await get('/api/context');
    return get('/api/login', {
      headers: { Cookie: firstCookie(challenge) + (previous ? '; ' + previous : '') },
      body: { username, password, csrf: challenge.json.csrf, ...overrides },
    });
  }
  return { get, login, store };
}

test('uninitialized server opens only the application shell and minimal liveness', async t => {
  const { get } = await fixture(t);
  assert.deepEqual((await get('/api/context')).json, { mode: 'setup' });
  assert.deepEqual((await get('/healthz')).json, { status: 'ok' });
  const page = await get('/?local=1');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(page.headers['cache-control'], 'no-store');
  for (const route of ['/api/overview', '/api/leases?source=demo', '/api/history', '/api/device?mac=02:00:00:00:00:01',
    '/api/history/export?format=csv&confirm=yes', '/api/trend', '/api/diagnostics', '/api/diagnostics/export',
    '/api/event?id=1', '/package.json', '/src/auth.js', '/locales/../config.json']) {
    assert.equal((await get(route)).status, 401, route);
  }
  assert.equal((await get('/api/overview', { headers: { Host: 'unconfigured.example' } })).status, 403);
  assert.equal((await get('/healthz', { headers: { 'X-Forwarded-Proto': 'https' } })).status, 403);
  assert.equal((await get('/api/login', { body: { username: 'admin', password, csrf: 'invalid' } })).status, 403);
});

test('login, CSRF, session rotation, logout and authorized local reset', async t => {
  const { get, login, store } = await fixture(t, { initialized: true });
  const challenge = await get('/api/context');
  assert.match(challenge.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
  const payload = { username, password, csrf: challenge.json.csrf };
  assert.equal((await get('/api/login', { headers: { Origin: 'https://other.example', Cookie: firstCookie(challenge) }, body: payload })).status, 403);
  assert.equal((await get('/api/login', { body: payload })).status, 403);
  assert.equal((await login({ username: 'wrong' })).status, 401);
  const signedIn = await login();
  assert.equal(signedIn.status, 200);
  const cookie = firstCookie(signedIn);
  const request = { headers: { Cookie: cookie } };
  const context = (await get('/api/context', request)).json;
  assert.equal(context.mode, 'signedIn');
  assert.equal((await get('/api/history/export?format=csv', request)).status, 400);
  assert.equal((await get('/api/logout', { ...request, body: { csrf: 'wrong' } })).status, 403);
  const newer = await get('/api/login', { headers: { Cookie: firstCookie(challenge) + '; ' + cookie }, body: payload });
  assert.equal(newer.status, 200);
  assert.notEqual(firstCookie(newer), cookie);
  assert.equal((await get('/api/overview', request)).status, 401);
  const replacement = { headers: { Cookie: firstCookie(newer) } };
  const csrf = (await get('/api/context', replacement)).json.csrf;
  assert.equal((await get('/api/logout', { ...replacement, body: { csrf } })).status, 200);
  assert.equal((await get('/api/overview', replacement)).status, 401);
  const another = await login();
  const next = randomBytes(24).toString('hex');
  store.setAccount(null, await passwordDigest(next), { reset: true });
  assert.equal((await get('/api/overview', { headers: { Cookie: firstCookie(another) } })).status, 401);
  assert.equal((await login()).status, 401);
  assert.equal((await login({ password: next })).status, 200);
});

test('session timeout, login rate limit, and isolated clock', async t => {
  let timestamp = Date.now();
  const { get, login } = await fixture(t, { initialized: true, now: () => timestamp });
  const signedIn = await login();
  timestamp += 8 * 3600_000 + 1;
  assert.equal((await get('/api/overview', { headers: { Cookie: firstCookie(signedIn) } })).status, 401);
  for (let attempt = 0; attempt < 8; attempt++) assert.equal((await login({ password: 'short' })).status, 401);
  const blocked = await login();
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers['retry-after'], '600');
});

test('HTTPS proxy tolerates auxiliary headers and keeps Host, Origin and cookies authoritative', async t => {
  const { get, login } = await fixture(t, { initialized: true, proxy: true });
  assert.equal((await get('/healthz', { headers: { 'X-Forwarded-Proto': 'http' } })).status, 403);
  assert.equal((await get('/healthz', { headers: { 'X-Forwarded-Proto': ['https', 'https'] } })).status, 403);
  assert.equal((await get('/healthz', { headers: { 'X-Forwarded-For': 'unknown, 192.0.2.12' } })).status, 403);
  assert.equal((await get('/healthz', { headers: { 'X-Forwarded-For': '192.0.2.42, 192.0.2.12',
    'X-Forwarded-Host': 'other.example', 'X-Forwarded-Port': '443', 'X-Forwarded-Scheme': 'https', 'X-Real-IP': '192.0.2.17' } })).status, 200);
  assert.equal((await get('/healthz', { headers: { Host: 'unconfigured.example', 'X-Forwarded-Host': 'monitor.example' } })).status, 403);
  const challenge = await get('/api/context');
  assert.equal((await get('/api/login', { headers: { Origin: 'https://other.example', Cookie: firstCookie(challenge),
    'X-Forwarded-Host': 'other.example' }, body: { username, password, csrf: challenge.json.csrf } })).status, 403);
  const result = await login();
  assert.equal(result.status, 200);
  assert.match(result.headers['strict-transport-security'], /max-age=/);
  assert.match(result.headers['set-cookie'][0], /^__Host-dhcp-session=.*; Secure$/);
  assert.equal((await get('/api/overview?unused=yes', { headers: { Cookie: firstCookie(result) } })).status, 200);
});

test('a changing client-supplied prefix does not bypass login throttling', async t => {
  const { get } = await fixture(t, { initialized: true, proxy: true });
  const challenge = await get('/api/context');
  for (let attempt = 1; attempt <= 9; attempt++) {
    const result = await get('/api/login', {
      headers: { Cookie: firstCookie(challenge), 'X-Forwarded-For': '198.51.100.' + attempt + ', 203.0.113.8',
        'X-Real-IP': '192.0.2.' + attempt },
      body: { username, password: 'wrong', csrf: challenge.json.csrf },
    });
    assert.equal(result.status, attempt === 9 ? 429 : 401);
  }
});

test('only an allowed local probe bypasses the remote proxy transport check', async t => {
  const cfg = demoConfig(3005);
  cfg.listen = { ...cfg.listen, transport: 'proxy', allowedHosts: ['monitor.example'], trustedProxies: ['192.0.2.5'] };
  const { get } = await fixture(t, { config: cfg });
  const allowed = { headers: { Host: 'monitor.example' } };
  assert.deepEqual((await get('/healthz/local', allowed)).json, { status: 'ok' });
  for (const route of ['/healthz', '/healthz/local?probe=1', '/api/context', '/api/history', '/']) {
    assert.equal((await get(route, allowed)).status, 403);
  }
  assert.equal((await get('/healthz/local', { headers: { Host: 'wrong.example' } })).status, 403);
  assert.equal((await get('/healthz/local', { headers: { ...allowed.headers, 'X-Forwarded-Proto': 'https' } })).status, 403);
});
test('demo exposes synthetic metrics and export controls only on its isolated listener', async t => {
  const { get } = await fixture(t, { demo: true });
  assert.equal((await get('/api/context')).json.mode, 'demo');
  assert.equal((await get('/api/overview?source=demo')).json.snapshot.capacity, 320);
  const history = (await get('/api/history?kind=ACK&size=2')).json;
  assert.equal(history.rows.length, 2);
  assert.ok(history.rows.every(row => row.kind === 'ACK' && !Object.hasOwn(row, 'raw')));
  const csv = await get('/api/history/export?format=csv&kind=NAK&confirm=yes');
  assert.match(csv.headers['content-disposition'], /dhcp-events.csv/);
  assert.match(csv.text, /"NAK"/);
  assert.doesNotMatch(csv.text, /"ACK"/);
  const diagnostic = (await get('/api/diagnostics/export')).json;
  assert.ok(diagnostic.version);
  assert.ok(!JSON.stringify(diagnostic).includes('192.0.2.'));
});

test('collector keeps the last snapshot on read failure and recognizes replacement leases', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dhcp-monitor-worker-'));
  const path = join(root, 'leases');
  const config = normalizeConfig({ version: 1, stateDir: 'state', collection: { intervalSeconds: 5 }, sources: [
    { id: 'local', leases: 'leases', pools: [{ id: 'pool', subnet: '192.0.2.0/24', ranges: [['192.0.2.6', '192.0.2.8']] }] },
  ] }, root);
  const file = stateFile(config);
  const store = new Store(file, config.collection);
  writeFileSync(path, 'lease 192.0.2.6 { binding state active; ends never; }');
  const { get, login } = await fixture(t, { initialized: true, config, store, statePath: file });
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const signedIn = await login();
  const authenticated = { headers: { Cookie: firstCookie(signedIn) } };
  async function awaitState(when) {
    for (let attempt = 0; attempt < 90; attempt++) {
      const model = (await get('/api/overview', authenticated)).json;
      if (when(model)) return model;
      await delay(110);
    }
    throw new Error('Collector did not reach expected state');
  }
  assert.equal((await awaitState(model => model.status.health === 'ready')).snapshot.counts.active, 1);
  renameSync(path, path + '.old');
  assert.equal((await awaitState(model => model.status.health === 'stale')).snapshot.counts.active, 1);
  writeFileSync(path, 'lease 192.0.2.6 { binding state free; }');
  assert.equal((await awaitState(model => model.status.health === 'ready')).snapshot.counts.free, 1);
  assert.equal(inspectState(config).initialized, true);
});
