import { parseConfiguration } from './isc.js';
import { ipText } from './ipv4.js';

const quote = value => '"' + value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/[\\"]/g, '\\$&') + '"';
const endpoint = value => typeof value === 'string' && /^[a-z0-9][a-z0-9.-]{0,253}$/i.test(value);

export function exportConfiguration(source) {
  const paths = [source.config, ...source.reservations].filter(Boolean);
  if (!paths.length) throw new Error('The selected source has no ISC configuration files to export');
  const parsed = parseConfiguration(paths, source.includeRoots);
  if (parsed.warnings.some(warning => ['unreadableInclude', 'outsideInclude', 'includeCycle',
    'incompleteDeclaration', 'malformedDeclaration'].includes(warning))) {
    throw new Error('ISC input is incomplete or unreadable: ' + parsed.warnings.join(', '));
  }
  const sections = ['# DHCP Monitor inventory only. Do not install as an ISC DHCP configuration.'];
  const bySubnet = new Map();
  for (const record of [...parsed.subnets, ...parsed.pools]) {
    const subnet = record.subnet ?? record.cidr;
    const key = JSON.stringify([record.network, subnet]);
    if (!bySubnet.has(key)) bySubnet.set(key, { network: record.network, subnet, pools: [] });
    if (record.ranges) bySubnet.get(key).pools.push(record);
  }
  for (const { network, subnet, pools } of bySubnet.values()) {
    const [address, bits] = subnet.split('/');
    const mask = ipText(2 ** 32 - 2 ** (32 - Number(bits)));
    const block = pools.map(pool => {
      const ranges = pool.ranges.map(([low, high]) => 'range ' + ipText(low) + ' ' + ipText(high) + ';');
      if (pool.peer) ranges.unshift('failover peer ' + quote(pool.peer) + ';');
      return (pool.type === 'subnet' ? 'group' : 'pool') + ' { ' + ranges.join(' ') + ' }';
    });
    const scope = 'subnet ' + address + ' netmask ' + mask + ' {\n  ' + block.join('\n  ') + '\n}';
    sections.push(network ? 'shared-network ' + quote(network) + ' {\n' + scope + '\n}' : scope);
  }
  for (const peer of parsed.peers) {
    const properties = [];
    if (peer.role) properties.push(peer.role + ';');
    if (endpoint(peer.address)) properties.push('address ' + peer.address + ';');
    if (endpoint(peer.partnerAddress)) properties.push('peer address ' + peer.partnerAddress + ';');
    sections.push('failover peer ' + quote(peer.name) + ' { ' + properties.join(' ') + ' }');
  }
  for (const row of parsed.reservations) {
    sections.push('host ' + quote(row.hostname) + ' { fixed-address ' + row.ip + ';' +
      (row.mac ? ' hardware ethernet ' + row.mac + ';' : '') + ' }');
  }
  const text = sections.join('\n') + '\n';
  if (Buffer.byteLength(text) > 2 * 1024 ** 2) throw new Error('Monitor inventory exceeds the configuration file size limit');
  return { text, warnings: parsed.warnings };
}
