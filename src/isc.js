import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, relative, resolve } from 'node:path';
import { within } from './config.js';
import { readInput } from './input.js';
import { canonicalMac, ipNumber, network } from './ipv4.js';

const MiB = 1024 ** 2;
const MAX_NODES = 800_000;
export const bindingStates = ['active', 'free', 'backup', 'abandoned', 'expired', 'released', 'reset', 'reserved', 'bootp', 'unknown'];

function* tokenize(text) {
  const pattern = /"(?:\\[\s\S]|[^"\\])*"|#[^\n]*|[{};"]|[^\s{};"#]+/g;
  for (const match of text.matchAll(pattern)) {
    if (!match[0].startsWith('#')) yield match[0];
  }
}

function value(token = '') {
  return (token.startsWith('"') ? token.slice(1, -1).replace(/\\(["\\])/g, '$1') : token).slice(0, 255);
}

// The generator yields complete top-level declarations before any interrupted final write.
function* declarations(tokens, diagnostics, budget, depth = 0) {
  if (depth > 40) throw new Error('Exceeded ISC declaration nesting limit');
  let header = [];
  for (let item = tokens.next(); !item.done; item = tokens.next()) {
    const token = item.value;
    if (token === '}' && depth) {
      if (header.length) diagnostics.add('malformedDeclaration');
      return true;
    }
    if (token === '"') break;
    if (token === '{') {
      const parser = declarations(tokens, diagnostics, budget, depth + 1);
      const body = [];
      let child = parser.next();
      while (!child.done) {
        body.push(child.value);
        child = parser.next();
      }
      if (!child.value) break;
      if (header.length) yield { header, body };
      header = [];
    } else if (token === ';' || token === '}') {
      if (token === '}') diagnostics.add('malformedDeclaration');
      else if (header.length) yield { header };
      header = [];
    } else {
      if (++budget.count > MAX_NODES || header.length >= 4096) throw new Error('Exceeded ISC parser limit');
      header.push(token);
    }
  }
  if (depth || header.length) diagnostics.add('incompleteDeclaration');
  return depth === 0;
}

function field(nodes, ...name) {
  return nodes.findLast(node => !node.body && name.every((token, index) => token === node.header[index]))
    ?.header.slice(name.length).map(value) ?? [];
}

export function iscTime(tokens) {
  if (tokens.length === 1 && tokens[0] === 'never') return 'never';
  if (tokens.length === 2 && tokens[0] === 'epoch' && /^-?\d{1,12}$/.test(tokens[1])) {
    return new Date(Number(tokens[1]) * 1000).toISOString();
  }
  if (tokens.length === 3 && /^[0-6]$/.test(tokens[0]) && /^\d{4}\/\d{2}\/\d{2}$/.test(tokens[1]) && /^\d{2}:\d{2}:\d{2}$/.test(tokens[2])) {
    const iso = tokens[1].replaceAll('/', '-') + 'T' + tokens[2] + '.000Z';
    const date = new Date(iso);
    if (Number.isFinite(date.valueOf()) && date.toISOString() === iso) return iso;
  }
  return null;
}

function peerState(nodes, diagnostics, ...key) {
  const tokens = field(nodes, ...key);
  const at = tokens.indexOf('at');
  const recordedAt = at < 0 ? null : iscTime(tokens.slice(at + 1));
  if (at >= 0 && !recordedAt) diagnostics.add('invalidTimestamp');
  return { state: tokens[0] ?? null, at: recordedAt };
}

export function parseLeases(text) {
  const diagnostics = new Set();
  const leases = new Map();
  const peers = new Map();
  for (const { header, body } of declarations(tokenize(text), diagnostics, { count: 0 })) {
    if (!body) continue;
    if (header[0] === 'lease' && header.length === 2) {
      const address = ipNumber(header[1]);
      if (address === null) {
        diagnostics.add('unsupportedLease');
        continue;
      }
      const recordedState = field(body, 'binding', 'state')[0];
      const state = bindingStates.includes(recordedState) ? recordedState : 'unknown';
      if (state === 'unknown') diagnostics.add('unknownBindingState');
      const endsTokens = field(body, 'ends');
      const ends = iscTime(endsTokens);
      if (endsTokens.length && !ends) diagnostics.add('invalidTimestamp');
      leases.set(address, {
        address, ip: header[1], state, ends,
        starts: iscTime(field(body, 'starts')),
        observed: iscTime(field(body, 'cltt')),
        mac: canonicalMac(field(body, 'hardware', 'ethernet')[0]),
        hostname: field(body, 'client-hostname')[0] ?? '',
      });
    } else if (header[0] === 'failover' && header[1] === 'peer' && header[3] === 'state') {
      const name = value(header[2]);
      peers.set(name, { name, local: peerState(body, diagnostics, 'my', 'state'), partner: peerState(body, diagnostics, 'partner', 'state') });
    } else if (header[0] === 'ia-na' || header[0] === 'ia-pd' || header[0] === 'ia-ta') diagnostics.add('unsupportedLease');
  }
  return { leases: [...leases.values()], peers: [...peers.values()], warnings: [...diagnostics] };
}

function loadDeclarations(paths, includeRoots, warnings, watch) {
  const active = new Set();
  const loaded = new Set();
  const allowed = [...new Set([...paths.map(dirname), ...includeRoots])].map(path => {
    watch?.(path);
    return realpathSync(path);
  });
  const parseBudget = { count: 0 };
  let calls = 0;
  let bytes = 0;
  function read(path, depth, isInclude) {
    watch?.(path);
    if (++calls > 192 || depth > 12) throw new Error('Exceeded ISC include limit');
    let actual;
    try { actual = realpathSync(path); }
    catch (error) {
      if (!isInclude) throw error;
      warnings.add('unreadableInclude');
      return [];
    }
    if (isInclude && !allowed.some(root => within(actual, root, relative))) {
      warnings.add('outsideInclude');
      return [];
    }
    if (active.has(actual)) {
      warnings.add('includeCycle');
      return [];
    }
    let text;
    try { ({ text } = readInput(actual, 2 * MiB)); }
    catch (error) {
      if (!isInclude) throw error;
      warnings.add('unreadableInclude');
      return [];
    }
    bytes += Buffer.byteLength(text);
    if (bytes > 8 * MiB) throw new Error('Exceeded ISC configuration size limit');
    active.add(actual);
    loaded.add(actual);
    try {
      const flatten = nodes => {
        const result = [];
        for (const node of nodes) {
          if (node.header[0] === 'include' && node.header.length === 2 && !node.body && node.header[1].startsWith('"')) {
            result.push(...read(resolve(dirname(actual), value(node.header[1])), depth + 1, true));
          } else {
            result.push(node.body ? { ...node, body: flatten(node.body) } : node);
          }
        }
        return result;
      };
      return flatten(declarations(tokenize(text), warnings, parseBudget));
    } finally { active.delete(actual); }
  }
  const nodes = [];
  for (const path of paths) {
    watch?.(path);
    if (!loaded.has(realpathSync(path))) nodes.push(...read(path, 0, false));
  }
  return { nodes, includeCount: Math.max(0, loaded.size - paths.length) };
}

export function parseConfiguration(paths, includeRoots = [], watch) {
  const warnings = new Set();
  const { nodes, includeCount } = loadDeclarations(paths, includeRoots, warnings, watch);
  const pools = [];
  const subnets = new Map();
  const peers = new Map();
  const reservations = [];
  const ordinals = new Map();
  let rangeCount = 0;
  function visit(statements, scope) {
    let loosePool;
    for (const { header, body } of statements) {
      const [kind, name, middle, last] = header;
      if (kind === 'shared-network' && body) {
        visit(body, { ...scope, network: value(name) });
      } else if (kind === 'group' && body) {
        visit(body, scope);
      } else if (kind === 'subnet' && middle === 'netmask' && body) {
        const subnet = network(name, last);
        if (!subnet) {
          warnings.add('unsupportedSubnet');
          continue;
        }
        subnets.set(subnet.cidr, { cidr: subnet.cidr, network: scope.network });
        visit(body, { ...scope, subnet, pool: null });
      } else if (kind === 'pool' && body && scope.subnet) {
        const peer = field(body, 'failover', 'peer')[0] ?? null;
        visit(body, { ...scope, pool: newPool(scope, peer, 'pool') });
      } else if (kind === 'range' && !body) {
        const endpoints = header.slice(name === 'dynamic-bootp' ? 2 : 1);
        const low = ipNumber(endpoints[0]);
        const high = ipNumber(endpoints.at(-1));
        if (!scope.subnet || endpoints.length > 2 || low === null || high === null || high < low ||
            low < scope.subnet.low || high > scope.subnet.high) {
          warnings.add('unsupportedRange');
          continue;
        }
        if (++rangeCount > 4096) throw new Error('Exceeded configured pool range limit');
        if (!scope.pool && !loosePool) loosePool = newPool(scope, null, 'subnet');
        (scope.pool ?? loosePool).ranges.push([low, high]);
      } else if (kind === 'host' && body) {
        const mac = canonicalMac(field(body, 'hardware', 'ethernet')[0]);
        for (const ip of field(body, 'fixed-address').join(' ').split(/[\s,]+/).filter(Boolean)) {
          const address = ipNumber(ip);
          if (address === null) warnings.add('unsupportedReservation');
          else reservations.push({ address, ip, mac, hostname: value(name), state: 'static', ends: null });
          if (reservations.length > 50_000) throw new Error('Exceeded reservation limit');
        }
      } else if (kind === 'failover' && name === 'peer' && body) {
        const peer = value(middle);
        const role = body.find(node => !node.body && ['primary', 'secondary'].includes(node.header[0]))?.header[0] ?? null;
        peers.set(peer, { name: peer, role, address: field(body, 'address')[0] ?? null, partnerAddress: field(body, 'peer', 'address')[0] ?? null });
      } else if (['include', 'subnet6', 'pool6', 'pool', 'if', 'elsif', 'else', 'class', 'subclass'].includes(kind)) {
        warnings.add('unsupportedScope');
      }
    }
  }
  function newPool(scope, peer, type) {
    if (pools.length >= 512) throw new Error('Exceeded pool limit');
    const key = JSON.stringify([scope.subnet.cidr, scope.network, peer, type]);
    const ordinal = (ordinals.get(key) ?? 0) + 1;
    ordinals.set(key, ordinal);
    const id = 'p-' + createHash('sha256').update(key + ordinal).digest('hex').slice(0, 16);
    const pool = { id, ordinal, label: null, subnet: scope.subnet.cidr, network: scope.network, peer, ranges: [], type };
    pools.push(pool);
    return pool;
  }
  visit(nodes, { network: null, subnet: null, pool: null });
  return { pools: pools.filter(pool => pool.ranges.length), subnets: [...subnets.values()], reservations, peers: [...peers.values()], warnings: [...warnings], includeCount };
}
