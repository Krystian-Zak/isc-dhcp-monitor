import { parseConfiguration, parseLeases, bindingStates } from './isc.js';
import { readInput, inputError, inputSignature } from './input.js';
import { capacity, inRanges, ipNumber, ipText, cidrRange, union, lowerBound } from './ipv4.js';

const MiB = 1024 ** 2;
const date = value => new Date(value).toISOString();
const emptyCounts = () => Object.fromEntries([...bindingStates, 'unrecorded', 'elapsed'].map(key => [key, 0]));

function countsFor(ranges, sorted, now) {
  const counts = emptyCounts();
  counts.unrecorded = capacity(ranges);
  for (const [low, high] of ranges) {
    for (let index = lowerBound(sorted, low); index < sorted.length && sorted[index].address <= high; index++) {
      const { state, ends } = sorted[index];
      counts[state]++;
      counts.unrecorded--;
      if (state === 'active' && ends && ends !== 'never' && Date.parse(ends) <= now) counts.elapsed++;
    }
  }
  return counts;
}

function readVendors(text) {
  const result = new Map();
  for (const line of text.split('\n')) {
    const match = /^([\da-f]{6})\s+(.{1,160})$/i.exec(line.trim());
    if (match) result.set(match[1].toLowerCase(), match[2]);
  }
  return result;
}

export function collectSnapshot(source, limits, now = Date.now(), cache = {}) {
  let configuration = cache.configuration;
  if (!configuration || [...configuration.inputs].some(([path, signature]) => inputSignature(path) !== signature)) {
    const inputs = new Map();
    const parsed = parseConfiguration([source.config, ...source.reservations].filter(Boolean), source.includeRoots,
      path => inputs.set(path, inputSignature(path)));
    configuration = { parsed, inputs };
  }
  const file = readInput(source.leases, limits.maxLeaseMiB * MiB, cache.leases, parseLeases);
  const leaseData = file.text;
  if (!leaseData.leases.length && leaseData.warnings.includes('incompleteDeclaration')) {
    throw new Error('Lease input has no complete lease declarations yet');
  }
  let vendorFile = null;
  if (source.vendors) {
    try { vendorFile = readInput(source.vendors, 8 * MiB, cache.vendor, readVendors); } catch { /* Warn in the snapshot. */ }
  }
  if (cache.snapshot && cache.configuration === configuration && cache.leases === file && cache.vendor === vendorFile &&
      now >= cache.builtAt && now < cache.expiresAt) return cache.snapshot;
  const snapshot = buildSnapshot(source, limits, configuration.parsed, leaseData, file.modified, now, vendorFile?.text);
  let expiresAt = Infinity;
  for (const lease of leaseData.leases) {
    if (lease.state !== 'active') continue;
    const ends = Date.parse(lease.ends);
    if (ends > now && ends < expiresAt) expiresAt = ends;
  }
  Object.assign(cache, { configuration, leases: file, vendor: vendorFile, snapshot, builtAt: now, expiresAt });
  return snapshot;
}

export function buildSnapshot(source, limits, parsed, leaseData, modified, now, vendors) {
  const warnings = new Set(parsed.warnings);
  leaseData.warnings.forEach(warning => warnings.add(warning));
  const pools = (source.pools ?? parsed.pools).map(pool => ({ ...pool, ranges: union(pool.ranges), declaredCapacity: capacity(pool.ranges) }));
  const ranges = union(pools.flatMap(pool => pool.ranges));
  const total = capacity(ranges);
  if (pools.reduce((sum, pool) => sum + pool.declaredCapacity, 0) > total) warnings.add('overlappingPools');
  if (!total) warnings.add('noPools');
  const subnets = new Map(parsed.subnets.map(subnet => [subnet.cidr, subnet]));
  for (const pool of pools) if (!subnets.has(pool.subnet)) subnets.set(pool.subnet, { cidr: pool.subnet, network: pool.network });
  if (source.vendors && !vendors) warnings.add('vendorUnavailable');
  const dynamic = leaseData.leases.sort((a, b) => a.address - b.address);
  const ipCounts = new Map();
  const macCounts = new Map();
  for (const row of parsed.reservations) {
    ipCounts.set(row.ip, (ipCounts.get(row.ip) ?? 0) + 1);
    if (row.mac) macCounts.set(row.mac, (macCounts.get(row.mac) ?? 0) + 1);
  }
  let outside = 0;
  for (const row of [...dynamic, ...parsed.reservations]) {
    row.inPool = inRanges(ranges, row.address);
    row.previous = ['free', 'backup'].includes(row.state);
    row.localMac = Boolean(row.mac && parseInt(row.mac.slice(0, 2), 16) & 2);
    row.vendor = row.mac && !row.localMac ? vendors?.get(row.mac.replaceAll(':', '').slice(0, 6)) ?? null : null;
    if (row.state === 'static') {
      row.duplicateIp = ipCounts.get(row.ip) > 1;
      row.duplicateMac = (macCounts.get(row.mac) ?? 0) > 1;
      if (!row.inPool) outside++;
    }
  }
  const duplicateReservations = [...ipCounts].filter(([, count]) => count > 1)
    .map(([ip, count]) => ({ ip, count })).sort((a, b) => ipNumber(a.ip) - ipNumber(b.ip));
  if (duplicateReservations.length) warnings.add('duplicateReservationIp');
  if (parsed.reservations.some(row => row.duplicateMac)) warnings.add('duplicateReservationMac');
  const peers = new Map(parsed.peers.map(peer => [peer.name, peer]));
  for (const peer of leaseData.peers) peers.set(peer.name, { ...peers.get(peer.name), ...peer });
  for (const pool of pools) if (pool.peer && !peers.has(pool.peer)) peers.set(pool.peer, { name: pool.peer });
  const counts = countsFor(ranges, dynamic, now);
  const alerts = [];
  for (const pool of pools) {
    pool.capacity = capacity(pool.ranges);
    pool.counts = countsFor(pool.ranges, dynamic, now);
    pool.percent = Math.round(pool.counts.active / pool.capacity * 100);
    if (pool.percent >= limits.warningPercent) alerts.push({
      key: 'capacityAlert', level: pool.percent >= limits.criticalPercent ? 'critical' : 'warning', pool: pool.id, percent: pool.percent,
    });
  }
  for (const peer of peers.values()) {
    if ([peer.local?.state, peer.partner?.state].some(state => state && state !== 'normal')) {
      alerts.push({ key: 'peerAlert', level: 'warning', name: peer.name });
    }
  }
  return {
    source: source.id, readAt: date(now), modifiedAt: date(modified), includeCount: parsed.includeCount,
    ranges, capacity: total, counts, pools, peers: [...peers.values()], subnets: [...subnets.values()], warnings: [...warnings], alerts,
    reservations: { entries: parsed.reservations.length, unique: ipCounts.size, outside },
    duplicateReservationTotal: duplicateReservations.length, duplicateReservations: duplicateReservations.slice(0, 100),
    detachedLeases: dynamic.filter(row => !row.inPool).length,
    rows: [...dynamic, ...parsed.reservations].sort((a, b) => a.address - b.address),
  };
}

export function summarize(snapshot) {
  const { rows, ranges, ...summary } = snapshot;
  return {
    ...summary, pools: summary.pools.map(pool => ({ ...pool, ranges: pool.ranges.map(pair => pair.map(ipText)) })),
  };
}

function unrecordedPage(ranges, rows, page, size, descending, exact) {
  const occupied = rows.filter(row => row.state !== 'static');
  const gaps = [];
  let total = 0;
  for (const [low, high] of ranges) {
    let start = low;
    for (let index = lowerBound(occupied, low); index < occupied.length && occupied[index].address <= high; index++) {
      const address = occupied[index].address;
      if (start < address) gaps.push([start, address - 1]);
      start = address + 1;
    }
    if (start <= high) gaps.push([start, high]);
  }
  const visible = exact === null ? gaps : gaps.filter(([low, high]) => exact >= low && exact <= high).map(() => [exact, exact]);
  if (descending) visible.reverse();
  const result = [];
  let skip = (page - 1) * size;
  for (const [low, high] of visible) {
    const count = high - low + 1;
    total += count;
    if (skip >= count) {
      skip -= count;
      continue;
    }
    for (let offset = skip; offset < count && result.length < size; offset++) {
      const address = descending ? high - offset : low + offset;
      result.push({ address, ip: ipText(address), state: 'unrecorded', inPool: true });
    }
    skip = 0;
  }
  return { rows: result, total };
}

export function leasePage(snapshot, query) {
  const pool = query.pool ? snapshot.pools.find(item => item.id === query.pool) : null;
  const subnet = query.subnet ? cidrRange(query.subnet) : null;
  if ((query.pool && !pool) || (query.subnet && !subnet)) return { rows: [], total: 0 };
  let ranges = pool?.ranges ?? snapshot.ranges;
  if (subnet) ranges = ranges.map(([low, high]) => [Math.max(low, subnet.low), Math.min(high, subnet.high)]).filter(([a, b]) => a <= b);
  const { page, size, state, sort, descending, search, ip, duplicate } = query;
  const exact = ipNumber(ip || search);
  if (state === 'unrecorded') {
    if (search && exact === null) return { rows: [], total: 0 };
    return unrecordedPage(ranges, snapshot.rows, page, size, descending, exact);
  }
  const filtered = snapshot.rows.filter(row =>
    (!pool || inRanges(ranges, row.address)) &&
    (!subnet || (row.address >= subnet.low && row.address <= subnet.high)) &&
    (!ip || row.ip === ip) && (!duplicate || row.duplicateIp) &&
    (!state || state === row.state || (state === 'available' && ['free', 'backup'].includes(row.state))) &&
    (!search || [row.ip, row.mac, row.hostname, row.vendor].some(value => value?.toLowerCase().includes(search))));
  if (sort === 'ip') {
    if (descending) filtered.reverse();
  } else {
    filtered.sort((a, b) => {
      const first = a[sort] ?? '';
      const second = b[sort] ?? '';
      return first.localeCompare(second, 'en', { numeric: true }) * (descending ? -1 : 1) || a.address - b.address;
    });
  }
  return { total: filtered.length, rows: filtered.slice((page - 1) * size, page * size) };
}

export function safeCollect(source, limits, now, cache) {
  try { return { snapshot: collectSnapshot(source, limits, now, cache), error: null }; }
  catch (error) { return { snapshot: null, error: inputError(error) }; }
}
