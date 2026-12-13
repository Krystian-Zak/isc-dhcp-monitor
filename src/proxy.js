import { isIP } from 'node:net';

export function normalizeAddress(value) {
  if (typeof value !== 'string' || value.includes('%')) return null;
  const family = isIP(value);
  if (family === 4) return value;
  if (family !== 6) return null;
  const canonical = new URL('http://[' + value + ']').hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(canonical);
  if (!mapped) return canonical;
  return mapped.slice(1).flatMap(word => {
    const number = parseInt(word, 16);
    return [number >> 8, number & 255];
  }).join('.');
}

export function clientAddress(value, peer, trusted) {
  if (value === undefined) return peer;
  if (typeof value !== 'string' || value.length > 1024) return null;
  const chain = value.split(',').map(part => normalizeAddress(part.trim()));
  if (chain.length > 32 || chain.includes(null)) return null;
  // A trusted edge appends its verified peer, or overwrites the incoming header.
  return chain.findLast(address => !trusted.has(address)) ?? peer;
}
