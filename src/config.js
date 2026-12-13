import { dirname, isAbsolute, resolve } from 'node:path';
import { isIP } from 'node:net';
import { cidrRange, ipNumber } from './ipv4.js';
import { readInput } from './input.js';
import { normalizeAddress } from './proxy.js';

const localHosts = new Set(['127.0.0.1', '::1']);
const identifier = /^[a-z0-9][a-z0-9_-]{0,39}$/;

function requireValue(condition, field) {
  if (!condition) throw new Error('Invalid configuration field: ' + field);
}

function record(value, fields, label) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value), label);
  requireValue(Object.keys(value).every(key => fields.includes(key)), label + ' (unknown property)');
  return value;
}

function integer(value, fallback, min, max, label) {
  value ??= fallback;
  requireValue(Number.isInteger(value) && value >= min && value <= max, label);
  return value;
}

function string(value, label) {
  requireValue(typeof value === 'string' && value.trim() && value.length <= 2048 && !/[\u0000-\u001f]/.test(value), label);
  return value;
}

function list(value, limit, label) {
  requireValue(Array.isArray(value) && value.length <= limit, label);
  return value;
}

function filePath(value, directory, label) {
  return resolve(directory, string(value, label));
}

export function isLocal(host) {
  return localHosts.has(host);
}

export function normalizeConfig(input, directory) {
  record(input, ['version', 'listen', 'stateDir', 'collection', 'sources'], 'root');
  requireValue(input.version === 1, 'version (expected 1)');
  const rawListen = record(input.listen ?? {}, ['host', 'port', 'transport', 'allowedHosts', 'trustedProxies', 'cert', 'key'], 'listen');
  const host = rawListen.host ?? '127.0.0.1';
  const port = integer(rawListen.port, 3005, 1, 65535, 'listen.port');
  const transport = rawListen.transport ?? 'local';
  requireValue(isIP(host) && ['local', 'tls', 'proxy'].includes(transport), 'listen.host/transport');
  requireValue(transport !== 'local' || isLocal(host), 'listen.transport (local requires loopback)');
  const trustedProxies = list(rawListen.trustedProxies ?? [], 16, 'listen.trustedProxies');
  requireValue(trustedProxies.every(ip => normalizeAddress(ip)) && (transport === 'proxy') === Boolean(trustedProxies.length), 'listen.trustedProxies (exact addresses, proxy transport only)');
  const bracketHost = host.includes(':') ? '[' + host + ']' : host;
  const allowedHosts = list(rawListen.allowedHosts ?? (isLocal(host) ? [bracketHost + ':' + port, 'localhost:' + port] : []), 16, 'listen.allowedHosts');
  requireValue(allowedHosts.length && allowedHosts.every(value => {
    if (typeof value !== 'string' || !/^(?:\[[a-f0-9:]+\]|[a-z0-9.-]+)(?::[0-9]{1,5})?$/i.test(value)) return false;
    try { return new URL('https://' + value).hostname && !value.includes('..'); } catch { return false; }
  }), 'listen.allowedHosts');
  const listen = { host, port, transport, trustedProxies, allowedHosts: allowedHosts.map(value => value.toLowerCase()) };
  if (transport === 'tls') {
    listen.cert = filePath(rawListen.cert, directory, 'listen.cert');
    listen.key = filePath(rawListen.key, directory, 'listen.key');
  } else requireValue(rawListen.cert === undefined && rawListen.key === undefined, 'listen.cert/key');

  const stateDir = filePath(input.stateDir ?? './state', directory, 'stateDir');
  const rawCollection = record(input.collection ?? {}, ['intervalSeconds', 'retentionDays', 'maxEvents', 'maxDatabaseMiB', 'maxLeaseMiB', 'warningPercent', 'criticalPercent'], 'collection');
  const collection = {
    intervalSeconds: integer(rawCollection.intervalSeconds, 15, 5, 600, 'collection.intervalSeconds'),
    retentionDays: integer(rawCollection.retentionDays, 14, 1, 90, 'collection.retentionDays'),
    maxEvents: integer(rawCollection.maxEvents, 50000, 1000, 250000, 'collection.maxEvents'),
    maxDatabaseMiB: integer(rawCollection.maxDatabaseMiB, 256, 64, 1024, 'collection.maxDatabaseMiB'),
    maxLeaseMiB: integer(rawCollection.maxLeaseMiB, 16, 1, 64, 'collection.maxLeaseMiB'),
    warningPercent: integer(rawCollection.warningPercent, 75, 1, 99, 'collection.warningPercent'),
    criticalPercent: integer(rawCollection.criticalPercent, 90, 2, 100, 'collection.criticalPercent'),
  };
  requireValue(collection.warningPercent < collection.criticalPercent, 'collection.warningPercent/criticalPercent');
  const sources = list(input.sources, 16, 'sources').map((raw, index) => {
    const field = 'sources[' + index + ']';
    record(raw, ['id', 'label', 'leases', 'config', 'includeRoots', 'reservations', 'pools', 'history', 'vendors', 'unit'], field);
    requireValue(typeof raw.id === 'string' && identifier.test(raw.id), field + '.id');
    const source = {
      id: raw.id,
      label: string(raw.label ?? raw.id, field + '.label').slice(0, 100),
      leases: filePath(raw.leases, directory, field + '.leases'),
    };
    if (raw.config !== undefined) source.config = filePath(raw.config, directory, field + '.config');
    if (raw.vendors !== undefined) source.vendors = filePath(raw.vendors, directory, field + '.vendors');
    source.reservations = list(raw.reservations ?? [], 24, field + '.reservations').map(path => filePath(path, directory, field + '.reservations'));
    source.includeRoots = list(raw.includeRoots ?? [], 24, field + '.includeRoots').map(path => filePath(path, directory, field + '.includeRoots'));
    if (raw.unit !== undefined) {
      requireValue(typeof raw.unit === 'string' && /^[a-zA-Z0-9_.@-]{1,100}\.service$/.test(raw.unit), field + '.unit');
      source.unit = raw.unit;
    }
    if (raw.history !== undefined) {
      record(raw.history, ['format', 'path', 'rotatedPath', 'initialMiB', 'utcOffsetMinutes'], field + '.history');
      requireValue(['syslog', 'journal-json'].includes(raw.history.format), field + '.history.format');
      source.history = {
        format: raw.history.format,
        path: filePath(raw.history.path, directory, field + '.history.path'),
        rotatedPath: raw.history.rotatedPath === undefined ? null : filePath(raw.history.rotatedPath, directory, field + '.history.rotatedPath'),
        initialMiB: integer(raw.history.initialMiB, 2, 1, 16, field + '.history.initialMiB'),
        utcOffsetMinutes: integer(raw.history.utcOffsetMinutes, 0, -840, 840, field + '.history.utcOffsetMinutes'),
      };
      requireValue(source.history.path !== source.history.rotatedPath, field + '.history.rotatedPath');
    }
    if (raw.pools !== undefined) {
      const ids = new Set();
      source.pools = list(raw.pools, 512, field + '.pools').map(pool => {
        record(pool, ['id', 'label', 'subnet', 'network', 'peer', 'ranges'], field + '.pools[]');
        requireValue(typeof pool.id === 'string' && identifier.test(pool.id) && !ids.has(pool.id), field + '.pools[].id');
        ids.add(pool.id);
        const range = cidrRange(pool.subnet);
        requireValue(range, field + '.pools[].subnet');
        const ranges = list(pool.ranges, 256, field + '.pools[].ranges').map(pair => {
          requireValue(Array.isArray(pair) && pair.length === 2, field + '.pools[].ranges[]');
          const [low, high] = pair.map(ipNumber);
          requireValue(low !== null && high !== null && low >= range.low && high <= range.high && low <= high, field + '.pools[].ranges[]');
          return [low, high];
        });
        requireValue(ranges.length, field + '.pools[].ranges');
        return {
          id: pool.id, label: string(pool.label ?? pool.id, field + '.pools[].label').slice(0, 100),
          subnet: range.cidr, network: pool.network === undefined ? null : string(pool.network, field + '.pools[].network').slice(0, 100),
          peer: pool.peer === undefined ? null : string(pool.peer, field + '.pools[].peer').slice(0, 100), ranges,
        };
      });
    }
    requireValue(source.config || source.pools?.length, field + '.config/pools');
    return source;
  });
  requireValue(sources.length && new Set(sources.map(source => source.id)).size === sources.length, 'sources (unique IDs required)');
  return { listen, stateDir, collection, sources };
}

export function loadConfig(path) {
  const file = resolve(path);
  let contents;
  try { ({ text: contents } = readInput(file, 1024 * 1024)); }
  catch (error) { throw new Error('Cannot read application configuration (' + (error.code ?? 'regular file up to 1 MiB required') + ')'); }
  let input;
  try { input = JSON.parse(contents); }
  catch { throw new Error('Application configuration is not valid JSON'); }
  return normalizeConfig(input, dirname(file));
}

export function within(path, root, relative) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\');
}
