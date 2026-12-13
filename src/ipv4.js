export function ipNumber(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value)) return null;
  const octets = value.split('.').map(Number);
  return octets.some(octet => octet > 255) ? null : octets.reduce((total, octet) => total * 256 + octet, 0);
}

export function ipText(value) {
  return [24, 16, 8, 0].map(shift => (value >>> shift) & 255).join('.');
}

export function network(address, mask) {
  const ip = ipNumber(address);
  const bits = ipNumber(mask);
  if (ip === null || bits === null) return null;
  const size = 2 ** 32 - bits;
  const hostBits = Math.log2(size);
  if (!Number.isInteger(hostBits) || ip % size !== 0) return null;
  return { cidr: `${address}/${32 - hostBits}`, low: ip, high: ip + size - 1 };
}

export function cidrRange(value) {
  const match = /^(.*?)\/(0|[1-9]|[12]\d|3[0-2])$/.exec(value ?? '');
  if (!match) return null;
  return network(match[1], ipText(2 ** 32 - 2 ** (32 - Number(match[2]))));
}

export function canonicalMac(value) {
  return /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(value ?? '') ? value.toLowerCase() : null;
}

export function union(ranges) {
  const sorted = ranges.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  const result = [];
  for (const [low, high] of sorted) {
    const previous = result.at(-1);
    if (previous && low <= previous[1] + 1) previous[1] = Math.max(previous[1], high);
    else result.push([low, high]);
  }
  return result;
}

export function lowerBound(rows, value, key = row => row.address) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (key(rows[middle]) < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function inRanges(ranges, address) {
  const index = lowerBound(ranges, address + 1, interval => interval[0]) - 1;
  return index >= 0 && address <= ranges[index][1];
}

export const capacity = ranges => ranges.reduce((sum, [low, high]) => sum + high - low + 1, 0);
