import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demoConfig } from '../src/demo.js';
import { Store } from '../src/store.js';
import { createApplication } from '../src/http.js';

test('direct TLS validates its certificate, emits secure cookies and rejects forwarding headers', async t => {
  const openssl = process.env.DHCP_MONITOR_TEST_OPENSSL ?? 'openssl';
  if (spawnSync(openssl, ['version']).status !== 0) return t.skip('OpenSSL CLI not available for temporary test certificates');
  const directory = mkdtempSync(join(tmpdir(), 'dhcp-monitor-tls-'));
  const cert = join(directory, 'certificate.pem');
  const key = join(directory, 'private.pem');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const result = spawnSync(openssl, ['req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert]);
  assert.equal(result.status, 0, 'Temporary certificate creation failed');
  const config = demoConfig(3005);
  Object.assign(config.listen, { transport: 'tls', cert, key });
  const store = new Store(':memory:', config.collection);
  store.setAccount('fixture-admin', 'fixture-digest');
  const { server } = createApplication(config, store);
  t.after(() => {
    server.close();
    server.closeAllConnections();
    store.close();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  config.listen.allowedHosts = ['localhost:' + port];
  const get = (path, headers = {}, servername = 'localhost') => new Promise((resolve, reject) => {
    const call = request({
      host: '127.0.0.1', port, path, ca: readFileSync(cert), servername, agent: false, headers: { Host: 'localhost:' + port, ...headers },
    }, response => {
      response.resume();
      response.on('end', () => resolve(response));
    });
    call.on('error', reject);
    call.end();
  });
  const context = await get('/api/context');
  assert.equal(context.statusCode, 200);
  assert.match(context.headers['set-cookie'][0], /^__Host-dhcp-login=.*; Secure$/);
  assert.equal((await get('/healthz', { 'X-Forwarded-Proto': 'https' })).statusCode, 403);
  await assert.rejects(() => get('/healthz', {}, 'incorrect.example'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
});
