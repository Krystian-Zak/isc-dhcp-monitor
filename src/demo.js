import { cidrRange, ipText } from './ipv4.js';
import { parseEvent } from './history.js';
import { buildSnapshot } from './snapshot.js';

const names = ['workstation-07', 'lab-nas', 'studio-printer', 'guest-laptop', 'workstation-21', 'conference-display',
  'lab-sensor', 'access-point-03', 'media-console', 'build-runner', 'guest-tablet', 'test-router', 'lab-camera', 'workstation-12'];
const localMac = index => '02:00:00:00:00:' + index.toString(16).padStart(2, '0');
const hour = 3600_000;
const pools = [
  { id: 'office', label: 'Office', network: 'Campus', subnet: '192.0.2.0/24', from: 32, to: 191, active: 114, free: 24, backup: 12, peer: 'demo-pair' },
  { id: 'guest', label: 'Guest Wi-Fi', network: 'Campus', subnet: '198.51.100.0/24', from: 32, to: 127, active: 44, free: 36, backup: 9, peer: 'demo-pair' },
  { id: 'lab', label: 'Lab', network: 'Research', subnet: '203.0.113.0/24', from: 32, to: 95, active: 54, free: 5, backup: 2, peer: null },
];

export function demoConfig(port) {
  return {
    listen: { host: '127.0.0.1', port, transport: 'local', trustedProxies: [], allowedHosts: ['127.0.0.1:' + port, 'localhost:' + port] },
    sources: [{ id: 'demo', label: 'Demo DHCP' }],
    collection: { intervalSeconds: 15, retentionDays: 14, maxEvents: 10000, maxDatabaseMiB: 64, warningPercent: 75, criticalPercent: 90 },
  };
}

export function seedDemo(config, store, now) {
  const leases = [];
  const reservations = [];
  const subnets = [];
  const modelPools = [];
  const source = config.sources[0];
  for (const [poolIndex, pool] of pools.entries()) {
    const base = cidrRange(pool.subnet).low;
    subnets.push({ cidr: pool.subnet, network: pool.network });
    modelPools.push({ ...pool, ranges: [[base + pool.from, base + pool.to]] });
    const states = [...Array(pool.active).fill('active'), ...Array(pool.free).fill('free'),
      ...Array(pool.backup).fill('backup'), 'abandoned', 'expired', 'released'];
    for (const [index, state] of states.entries()) {
      const address = base + pool.from + index;
      leases.push({
        address, ip: ipText(address), state, mac: localMac(index % names.length + 1 + poolIndex * 32),
        hostname: names[index % names.length], ends: new Date(now + (index % 23 - 3) * hour / 2).toISOString(),
        starts: new Date(now - (3 + index % 20) * hour).toISOString(),
      });
    }
    for (const [index, hostname] of ['gateway', 'switch', 'archive', 'controller'].entries()) {
      const address = base + index + 10;
      reservations.push({ address, ip: ipText(address), hostname, mac: localMac(15 + index + poolIndex * 32), state: 'static', ends: null });
      if (poolIndex === 0 && index === 0) {
        reservations.push({ address, ip: ipText(address), hostname: 'gateway-spare', mac: localMac(19), state: 'static', ends: null });
      }
    }
  }
  const parsed = {
    pools: modelPools, subnets, reservations, warnings: [], includeCount: 1,
    peers: [{ name: 'demo-pair', role: 'primary', address: '192.0.2.2', partnerAddress: '192.0.2.3' }],
  };
  const at = new Date(now - 3 * hour).toISOString();
  const peer = { name: 'demo-pair', local: { state: 'normal', at }, partner: { state: 'normal', at } };
  const snapshot = buildSnapshot(source, config.collection, parsed, { leases, peers: [peer], warnings: [] }, now - 80_000, now);
  const events = [];
  for (let bucket = 0; bucket < 72; bucket++) {
    const volume = Math.round(8 + 14 * (1 + Math.sin(bucket * 0.25)) + (bucket % 7) * 2);
    for (let index = 0; index < volume; index++) {
      const row = leases[(bucket * 17 + index * 13) % leases.length];
      const type = (index + bucket) % 29 === 0 ? 'NAK' : (index + bucket) % 19 === 0 ? 'DECLINE' :
        ['ACK', 'REQUEST', 'ACK', 'DISCOVER', 'OFFER', 'ACK', 'REQUEST'][index % 7];
      const when = now - bucket * hour - index * 35_000;
      const raw = new Date(when).toISOString() + ' demo-edge dhcpd[412]: DHCP' + type +
        ' on ' + row.ip + ' to ' + row.mac + ' (' + row.hostname + ') via eth0';
      events.push({ ...parseEvent(raw, { format: 'syslog', now }), key: bucket + ':' + index });
    }
  }
  store.recordBatch(source.id, events, null, now);
  for (let quarter = 192; quarter >= 0; quarter--) {
    if (quarter > 64 && quarter < 75) continue;
    const offset = quarter / 4;
    const sample = structuredClone({ ...snapshot, rows: [] });
    for (const [index, pool] of sample.pools.entries()) pool.counts.active -= Math.round(offset / 7 + (1 + Math.sin((offset + index) / 4)) * 4);
    sample.counts.active = sample.pools.reduce((total, pool) => total + pool.counts.active, 0);
    if (offset === 0) store.sample(snapshot, now);
    else store.sample(sample, now - offset * hour);
  }
  store.saveNote(source.id, localMac(1), { alias: 'Studio workstation', tag: 'Managed', note: 'Synthetic example of a local device annotation.' }, now);
  return { snapshot, error: null, checkedAt: now, history: { status: 'ready', coverageSince: now - 72 * hour, updatedAt: now } };
}
