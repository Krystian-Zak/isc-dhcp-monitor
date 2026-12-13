import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeConfig } from '../src/config.js';
import { iscTime, parseConfiguration, parseLeases } from '../src/isc.js';
import { cidrRange, ipNumber } from '../src/ipv4.js';
import { collectSnapshot, leasePage, safeCollect } from '../src/snapshot.js';

function fixture(t) {
  const path = mkdtempSync(join(tmpdir(), 'dhcp-monitor-parser-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('lease declarations use the latest complete record and preserve recorded binding states', () => {
  const text = [
    'lease 192.0.2.10 { binding state active; ends never; client-hostname "example # preserved"; }',
    'lease 192.0.2.10 { binding state free; ends epoch 0; client-hostname "previous"; hardware ethernet 02:00:00:00:00:01; }',
    'lease 192.0.2.11 { binding state backup; ends 3 2026/01/07 09:00:00; }',
    'lease 192.0.2.12 { binding state invalid; ends 3 2026/02/30 09:00:00; }',
    'failover peer "fixture" state { my state normal at epoch 0; partner state startup at 3 2026/01/07 09:00:00; }',
    'failover peer "fixture" state { my state communications-interrupted at epoch 1; partner state normal at epoch 1; }',
    'ia-na "outside scope" { }',
    'lease 192.0.2.10 { binding state active;',
  ].join('\n');
  const result = parseLeases(text);
  assert.deepEqual(result.leases.map(({ state }) => state), ['free', 'backup', 'unknown']);
  assert.equal(result.leases[0].hostname, 'previous');
  assert.equal(result.leases[0].ends, '1970-01-01T00:00:00.000Z');
  assert.equal(result.leases[1].ends, '2026-01-07T09:00:00.000Z');
  assert.equal(result.leases[2].ends, null);
  assert.equal(result.peers[0].local.state, 'communications-interrupted');
  assert.deepEqual(new Set(result.warnings), new Set(['invalidTimestamp', 'unknownBindingState', 'unsupportedLease', 'incompleteDeclaration']));
});

test('validates time, every supported binding state and numeric IPv4 boundaries', () => {
  const states = ['active', 'free', 'backup', 'abandoned', 'expired', 'released', 'reset', 'reserved', 'bootp'];
  const { leases } = parseLeases(states.map((state, index) => 'lease 192.0.2.' + index + ' { binding state ' + state + '; }').join('\n'));
  assert.deepEqual(leases.map(row => row.state), states);
  for (const invalid of ['192.0.2.010', '192.0.2.256', '::1', '192.0.2']) assert.equal(ipNumber(invalid), null);
  assert.equal(cidrRange('192.0.2.1/24'), null);
  assert.equal(cidrRange('0.0.0.0/0').high, 4_294_967_295);
  assert.equal(iscTime(['never']), 'never');
  assert.equal(iscTime(['6', '2025/02/29', '12:00:00']), null);
  assert.equal(iscTime(['6', '2025/03/01', '24:00:00']), null);
});

test('nested includes retain scope and warn on cycles, escaped roots and unsupported data', t => {
  const root = fixture(t);
  const config = join(root, 'config');
  mkdirSync(config);
  writeFileSync(join(root, 'outside.conf'), 'host outside { fixed-address 192.0.2.99; }');
  const entry = join(config, 'dhcpd.conf');
  writeFileSync(entry, [
    'shared-network "Office # context" {',
    'subnet 192.0.2.0 netmask 255.255.255.0 { include "pool list.conf"; }',
    'subnet 198.51.100.0 netmask 255.255.255.0 { range 198.51.100.20 198.51.100.22; }',
    '} include "../outside.conf";',
    'failover peer "peer # 1" { primary; address 192.0.2.2; peer address 192.0.2.3; }',
    'key "fixture-key" { algorithm hmac-md5; secret "synthetic-omapi-marker"; }',
  ].join('\n'));
  writeFileSync(join(config, 'pool list.conf'), [
    'include "dhcpd.conf";',
    'pool { failover peer "peer # 1"; range 192.0.2.20 192.0.2.40; }',
    'host "quoted \\"client\\" # 1" { fixed-address 192.0.2.20,192.0.2.21,reserved.example; hardware ethernet 02:00:00:00:00:01; }',
    'host extra { fixed-address 192.0.2.20; }',
    'if true { range 192.0.2.50 192.0.2.55; }',
  ].join('\n'));
  const parsed = parseConfiguration([entry]);
  assert.equal(parsed.includeCount, 1);
  assert.deepEqual(parsed.pools.map(pool => pool.subnet), ['192.0.2.0/24', '198.51.100.0/24']);
  assert.equal(parsed.pools[0].network, 'Office # context');
  assert.equal(parsed.pools[0].peer, 'peer # 1');
  assert.equal(parsed.peers[0].role, 'primary');
  assert.equal(parsed.reservations[0].hostname, 'quoted "client" # 1');
  assert.deepEqual(parsed.reservations.map(row => row.ip), ['192.0.2.20', '192.0.2.21', '192.0.2.20']);
  assert.deepEqual(new Set(parsed.warnings), new Set(['outsideInclude', 'includeCycle', 'unsupportedScope', 'unsupportedReservation']));
  assert.ok(!JSON.stringify(parsed).includes('synthetic-omapi-marker'));
});

test('huge overlapping ranges use intervals, with distinct reservation, unrecorded and elapsed counts', t => {
  const directory = fixture(t);
  const config = normalizeConfig({ version: 1, sources: [{
    id: 'one', leases: 'leases', config: 'dhcp.conf', pools: [
      { id: 'large', subnet: '0.0.0.0/0', ranges: [['0.0.0.1', '255.255.255.254']] },
      { id: 'overlapping', subnet: '192.0.2.0/24', ranges: [['192.0.2.10', '192.0.2.12']] },
    ],
  }] }, directory);
  const leasePath = join(directory, 'leases');
  const raw = 'lease 192.0.2.11 { binding state active; ends epoch 1; hardware ethernet 02:00:00:00:00:01; }';
  writeFileSync(leasePath, raw);
  writeFileSync(join(directory, 'dhcp.conf'), [
    'host a { fixed-address 192.0.2.12; hardware ethernet 02:00:00:00:00:01; }',
    'host b { fixed-address 192.0.2.12; hardware ethernet 02:00:00:00:00:01; }',
    'host outside { fixed-address 0.0.0.0; }',
  ].join('\n'));
  const snapshot = collectSnapshot(config.sources[0], config.collection);
  assert.equal(snapshot.capacity, 4_294_967_294);
  assert.equal(snapshot.counts.unrecorded, snapshot.capacity - 1);
  assert.equal(snapshot.counts.active, 1);
  assert.equal(snapshot.counts.elapsed, 1);
  assert.deepEqual(snapshot.reservations, { entries: 3, unique: 2, outside: 1 });
  assert.ok(snapshot.warnings.includes('overlappingPools'));
  assert.ok(snapshot.warnings.includes('duplicateReservationMac'));
  const base = { pool: 'overlapping', page: 1, size: 2, sort: 'ip', descending: false, state: 'unrecorded', search: '' };
  assert.deepEqual(leasePage(snapshot, base).rows.map(row => row.ip), ['192.0.2.10', '192.0.2.12']);
  assert.equal(leasePage(snapshot, { ...base, pool: '', page: 100_000, size: 1, descending: true }).rows.length, 1);
  assert.equal(readFileSync(leasePath, 'utf8'), raw);
  assert.equal(safeCollect({ ...config.sources[0], leases: leasePath + '-missing' }, config.collection).error, 'missingInput');
});

test('config rejects insecure exposure, untrusted proxy settings and invalid ranges', () => {
  const base = { version: 1, sources: [{ id: 'local', leases: 'leases', config: 'dhcp.conf' }] };
  for (const listen of [{ host: '0.0.0.0' }, { trustedProxies: ['127.0.0.1'] },
    { transport: 'proxy', trustedProxies: ['127.0.0.0/24'] }, { allowedHosts: ['site.example/path'] }]) {
    assert.throws(() => normalizeConfig({ ...base, listen }, '.'), /Invalid configuration field/);
  }
  assert.throws(() => normalizeConfig({ ...base, version: 2 }, '.'), /version/);
  assert.throws(() => normalizeConfig({ ...base, sources: [{ ...base.sources[0], pools: [
    { id: 'bad', subnet: '192.0.2.0/24', ranges: [['198.51.100.3', '198.51.100.8']] },
  ] }] }, '.'), /ranges/);
  assert.equal(normalizeConfig(base, '.').listen.host, '127.0.0.1');
});
