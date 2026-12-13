import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clientAddress, normalizeAddress } from '../src/proxy.js';
import { exportConfiguration } from '../src/export-config.js';
import { parseConfiguration } from '../src/isc.js';
import { ingestHistory, importJournal, parseEvent } from '../src/history.js';
import { Store } from '../src/store.js';
import { collectSnapshot, leasePage } from '../src/snapshot.js';
import { chartPoints } from '../public/client.js';
import { timeTicks } from '../public/ui.js';

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dhcp-monitor-release-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('forwarding normalizes mapped IPs and ignores all entries beyond the first untrusted peer', () => {
  const trusted = new Set(['192.0.2.17', '2001:db8::1']);
  assert.equal(normalizeAddress('::ffff:c000:211'), '192.0.2.17');
  assert.equal(clientAddress('198.51.100.8, 203.0.113.9, 2001:DB8:0:0::1', '192.0.2.17', trusted), '203.0.113.9');
  assert.equal(clientAddress('192.0.2.17, ::ffff:c000:211', '192.0.2.17', trusted), '192.0.2.17');
  assert.equal(clientAddress('203.0.113.9,', '192.0.2.17', trusted), null);
});

test('unchanged inputs reuse the snapshot, while vendors, includes, expiry and lease replacement invalidate it', t => {
  const root = scratch(t);
  const config = join(root, 'dhcpd.conf');
  const included = join(root, 'pools.conf');
  const leases = join(root, 'leases');
  const vendors = join(root, 'vendor.txt');
  const now = 1_800_000_000_000;
  writeFileSync(config, 'include "pools.conf";');
  writeFileSync(included, 'subnet 192.0.2.0 netmask 255.255.255.0 { range 192.0.2.10 192.0.2.12; }');
  writeFileSync(leases, 'lease 192.0.2.10 { binding state active; hardware ethernet 00:00:5e:00:53:01; ends epoch 1800000001; }');
  writeFileSync(vendors, '00005E Example A\n');
  const source = { id: 'test', config, reservations: [], leases, vendors };
  const limits = { maxLeaseMiB: 16, warningPercent: 75, criticalPercent: 90 };
  const cache = {};
  const first = collectSnapshot(source, limits, now, cache);
  assert.equal(collectSnapshot(source, limits, now + 500, cache), first);
  assert.equal(first.rows[0].vendor, 'Example A');
  const elapsed = collectSnapshot(source, limits, now + 2000, cache);
  assert.equal(elapsed.counts.elapsed, 1);
  writeFileSync(vendors, '00005E Example B\n');
  assert.equal(collectSnapshot(source, limits, now + 3000, cache).rows[0].vendor, 'Example B');
  writeFileSync(included, 'subnet 192.0.2.0 netmask 255.255.255.0 { range 192.0.2.10 192.0.2.16; }');
  writeFileSync(leases + '.new', 'lease 192.0.2.10 { binding state free; }');
  renameSync(leases + '.new', leases);
  const replaced = collectSnapshot(source, limits, now + 4000, cache);
  assert.equal(replaced.capacity, 7);
  assert.equal(replaced.counts.free, 1);
});

test('whitelisted configuration export preserves pool IDs and reservation counts without key material', t => {
  const root = scratch(t);
  const input = join(root, 'isc.conf');
  const output = join(root, 'monitor.conf');
  writeFileSync(input, [
    'key "omapi-fixture" { algorithm hmac-md5; secret "synthetic-secret-marker"; }',
    'shared-network "office" { subnet 192.0.2.0 netmask 255.255.255.0 { range 192.0.2.10 192.0.2.20;',
    'pool { failover peer "west"; range 192.0.2.40 192.0.2.45; } } }',
    'failover peer "west" { primary; address 192.0.2.1; peer address 198.51.100.1; }',
    'host "a \\"quoted\\" node" { hardware ethernet 02:00:00:00:00:01; fixed-address 192.0.2.9; }',
    'host second { fixed-address 192.0.2.9; }',
  ].join('\n'));
  const original = parseConfiguration([input]);
  const { text } = exportConfiguration({ config: input, reservations: [] });
  assert.doesNotMatch(text, /secret|omapi-fixture|algorithm/);
  writeFileSync(output, text);
  const exported = parseConfiguration([output]);
  for (const key of ['pools', 'reservations', 'peers']) assert.deepEqual(exported[key], original[key]);
  const leases = join(root, 'leases');
  writeFileSync(leases, 'lease 192.0.2.90 { binding state free; }');
  const snapshot = collectSnapshot({ id: 'test', config: output, leases, reservations: [] },
    { maxLeaseMiB: 16, warningPercent: 75, criticalPercent: 90 });
  assert.deepEqual(snapshot.duplicateReservations, [{ ip: '192.0.2.9', count: 2 }]);
  const page = leasePage(snapshot, { page: 1, size: 25, ip: '192.0.2.9', state: 'static', sort: 'ip', duplicate: true });
  assert.equal(page.total, 2);
});

test('ISC operational messages classify and a bounded journal backfill deduplicates with live collection', t => {
  const directory = scratch(t);
  const path = join(directory, 'journal.ndjson');
  const now = Date.now();
  const unit = 'isc-dhcp-server.service';
  const messages = ['balancing pool c0ffee 192.0.2.0/24 total 10', 'peer sample: Got POOLREQ, answering negatively!',
    'failover peer sample: peer moves from normal to communications-interrupted', 'failover peer sample: connection interrupted',
    'Wrote 10 leases to leases file.', 'DHCPREQUEST for 192.0.2.12'];
  assert.deepEqual(messages.map(message => parseEvent(message, { format: 'syslog', now }).kind),
    ['POOL_BALANCE', 'POOL_BALANCE', 'PEER_STATE', 'FAILOVER', 'SERVICE', 'REQUEST']);
  const rows = messages.map((message, index) => JSON.stringify({
    MESSAGE: message, _SYSTEMD_UNIT: unit, __CURSOR: 'fixture-' + index, __REALTIME_TIMESTAMP: String((now - 1000) * 1000),
  }));
  writeFileSync(path, rows.join('\n') + '\n');
  const store = new Store(':memory:', { retentionDays: 14, maxEvents: 1000, maxDatabaseMiB: 64 });
  t.after(() => store.close());
  const source = { id: 'test', unit, history: { path, format: 'journal-json', initialMiB: 2 } };
  assert.equal(importJournal(store, source, path, now).inserted, rows.length);
  assert.equal(importJournal(store, source, path, now).inserted, 0);
  assert.equal(store.getCursor(source.id), null);
  ingestHistory(store, source, now);
  const firstCursor = store.get('SELECT updated FROM cursors WHERE source=?', source.id).updated;
  ingestHistory(store, source, now + 5000);
  assert.equal(store.get('SELECT updated FROM cursors WHERE source=?', source.id).updated, firstCursor);
  assert.equal(store.history(source.id, { from: now - 60_000, until: now + 1000 }, { stats: true }).total, rows.length);
});

test('charts separate unobserved, quiet and active periods, without overlapping repeated ticks', () => {
  const hour = 3600_000;
  const data = { from: hour, until: 5 * hour, bucketSize: hour, buckets: [{ time: 3 * hour, count: 4 }],
    status: { status: 'ready', coverageSince: 2 * hour, updatedAt: 4 * hour + 500 } };
  assert.deepEqual(chartPoints(data).points.map(point => point.value), [null, 0, 4, 0]);
  assert.deepEqual(chartPoints({ rows: [{ time: 0, active: 0 }, { time: hour, active: 2 }] }).points.map(point => point.value), [0, null, 2]);
  const layout = timeTicks(['08:00', '08:00', '08:15'], [45, 54, 185], () => 40, 44, 192);
  assert.deepEqual(layout.map(tick => tick.label), ['08:00', '08:15']);
  assert.deepEqual(timeTicks(['08:00'], [95], () => 40, 44, 150), [{ label: '08:00', start: 75 }]);
});
