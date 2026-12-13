import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ingestHistory, parseEvent } from '../src/history.js';
import { Store } from '../src/store.js';
import { csvCell } from '../src/http.js';

const now = Date.parse('2026-01-04T01:00:00Z');
const hour = 3600_000;
const limits = { retentionDays: 2, maxEvents: 1000, maxDatabaseMiB: 64 };
const log = (message, offset = 0) => new Date(now - offset).toISOString() + ' example dhcpd[123]: ' + message + '\n';
const unit = 'isc-dhcp-server.service';
const journal = (message, cursor, timestamp = now, unitName = unit) => JSON.stringify({
  _SYSTEMD_UNIT: unitName, __REALTIME_TIMESTAMP: String(timestamp * 1000), __CURSOR: cursor,
  _HOSTNAME: 'fixture-server', _CMDLINE: 'synthetic-private-marker', MESSAGE: message,
}) + '\n';

function fixture(t, format = 'syslog') {
  const directory = mkdtempSync(join(tmpdir(), 'dhcp-monitor-history-'));
  const store = new Store(':memory:', limits);
  const path = join(directory, 'log');
  const source = { id: 'one', history: { path, rotatedPath: path + '.1', initialMiB: 1, format }, ...(format === 'journal-json' ? { unit } : {}) };
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { path, source, store };
}

test('parses protocol messages, exhaustion, conflicts, failover and uncertain timestamps', () => {
  for (const type of ['DISCOVER', 'OFFER', 'REQUEST', 'ACK', 'NAK', 'RELEASE', 'DECLINE', 'INFORM']) {
    const message = 'DHCP' + type + ' on 192.0.2.21 to 02:00:00:00:00:01 (<b>literal</b>) via eth0';
    const event = parseEvent(log(message).trim(), { format: 'syslog', now });
    assert.deepEqual([event.kind, event.ip, event.mac, event.hostname, event.via, event.server, event.time, event.confidence],
      [type, '192.0.2.21', '02:00:00:00:00:01', '<b>literal</b>', 'eth0', 'example', now, 'parsed']);
  }
  for (const [message, kind] of [['no free leases', 'EXHAUSTION'], ['Abandoning IP address', 'CONFLICT'], ['failover peer p: normal', 'FAILOVER'], ['Unrecognized event', 'OTHER']]) {
    assert.equal(parseEvent(log(message).trim(), { format: 'syslog', now }).kind, kind);
  }
  const old = parseEvent('Dec 31 23:00:00 example dhcpd[1]: DHCPREQUEST for 192.0.2.3', { format: 'syslog', now, utcOffsetMinutes: 60 });
  assert.equal(new Date(old.time).toISOString(), '2025-12-31T22:00:00.000Z');
  assert.equal(old.confidence, 'inferred');
  assert.equal(parseEvent('bad time for a log line', { format: 'syslog', now }).confidence, 'low');
});

test('file cursor handles incomplete lines, rename rotation, truncation and stable re-reads', t => {
  const { path, source, store } = fixture(t);
  writeFileSync(path, log('DHCPACK to 02:00:00:00:00:01') + log('DHCPNAK for 192.0.2.21').trimEnd());
  assert.equal(ingestHistory(store, source, now).status, 'ready');
  assert.equal(store.history(source.id, {}).total, 1);
  appendFileSync(path, '\n');
  ingestHistory(store, source, now + 1);
  assert.equal(store.history(source.id, {}).total, 2);
  appendFileSync(path, log('DHCPDECLINE for 192.0.2.99'));
  renameSync(path, source.history.rotatedPath);
  writeFileSync(path, log('DHCPREQUEST for 192.0.2.21'));
  ingestHistory(store, source, now + 2);
  assert.equal(store.history(source.id, {}).total, 4);
  ingestHistory(store, source, now + 3);
  assert.equal(store.history(source.id, {}).total, 4);
  writeFileSync(path, log('DHCPACK for 192.0.2.3'));
  assert.equal(ingestHistory(store, source, now + 4).gap, true);
  assert.equal(store.history(source.id, {}).total, 5);
  assert.equal(ingestHistory(store, { ...source, history: { ...source.history, path: path + '-absent' } }, now).status, 'historyUnavailable');
});

test('journal snapshots deduplicate by cursor, suppress unrelated records and retain bounded time', t => {
  const { path, source, store } = fixture(t, 'journal-json');
  const first = journal('DHCPACK on 192.0.2.21 to 02:00:00:00:00:01', 'journal-a');
  writeFileSync(path, first + journal('DHCPNAK on 192.0.2.24', 'journal-b', now - hour) +
    journal('DHCPACK on 192.0.2.25', 'noise', now, 'other.service') + journal('DHCPACK on 192.0.2.27', 'expired', now - 60 * hour));
  ingestHistory(store, source, now);
  renameSync(path, source.history.rotatedPath);
  writeFileSync(path, first + journal('DHCPACK on 198.51.100.1', 'journal-c', now - hour / 2));
  ingestHistory(store, source, now + 1);
  const result = store.history(source.id, { from: now - 2 * hour, until: now + hour, low: 3_221_225_984, high: 3_221_226_239 }, { stats: true, raw: true });
  assert.equal(store.history(source.id, {}).total, 3);
  assert.equal(result.buckets.reduce((sum, bucket) => sum + bucket.count, 0), 2);
  assert.ok(result.buckets.every(bucket => bucket.time % hour === 0));
  assert.deepEqual(result.rows.map(row => row.kind), ['ACK', 'NAK']);
  assert.ok(!JSON.stringify(result).includes('synthetic-private-marker'));
  assert.equal(store.profile(source.id, '02:00:00:00:00:01').observed.count, 1);
});

test('event cap retains newest records and CSV cells neutralize spreadsheet formulas', t => {
  const { path, source, store } = fixture(t);
  writeFileSync(path, Array.from({ length: 1100 }, (_, index) => log('DHCPACK on 192.0.2.21', index)).join(''));
  ingestHistory(store, source, now);
  const result = store.history(source.id, {}, { limit: 1 });
  assert.equal(result.total, 1000);
  assert.equal(result.rows[0].time, now);
  assert.equal(csvCell(' =1+1'), '"\' =1+1"');
  assert.equal(csvCell('@value'), '"\'@value"');
  assert.equal(csvCell('plain "text"'), '"plain ""text"""');
});

test('maintenance applies event retention even when there are no new input batches', t => {
  const { path, source, store } = fixture(t);
  writeFileSync(path, log('DHCPACK on 192.0.2.21'));
  ingestHistory(store, source, now);
  assert.equal(store.history(source.id, {}).total, 1);
  store.prune(now + 49 * hour);
  assert.equal(store.history(source.id, {}).total, 0);
  assert.ok(store.getCursor(source.id));
});
