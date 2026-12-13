import { createHash } from 'node:crypto';
import { closeSync } from 'node:fs';
import { fileSignature, inputError, openInput, readBytes, readInput, withResource } from './input.js';
import { canonicalMac, ipNumber } from './ipv4.js';

const MiB = 1024 ** 2;
const batchBytes = 512 * 1024;
const maxLines = 1500;
const maxLine = 8192;
const hour = 3600_000;
const day = 24 * hour;
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const wireTypes = ['DISCOVER', 'OFFER', 'REQUEST', 'ACK', 'NAK', 'RELEASE', 'DECLINE', 'INFORM'];
export const eventTypes = [...wireTypes, 'EXHAUSTION', 'CONFLICT', 'FAILOVER', 'PEER_STATE', 'POOL_BALANCE', 'SERVICE', 'OTHER'];
const wirePattern = new RegExp('\\bDHCP(' + wireTypes.join('|') + ')\\b', 'i');
const macPattern = /(?<![\da-f:])(?:[\da-f]{2}:){5}[\da-f]{2}(?![\da-f:])/i;
const ipPattern = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const digest = value => createHash('sha256').update(value).digest('hex');
const bounded = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : null;

function classify(message) {
  if (/\bno (?:free|available) leases\b|\bpool\b.{0,80}\bexhausted\b/i.test(message)) return 'EXHAUSTION';
  if (/^(?:(?:failover )?peer\s+[^:]+:\s*)?(?:(?:I|peer|partner)\s+moves?\s+from\b|(?:my |peer |partner )?state (?:changed|transitioned)\b)/i.test(message) ||
      /^(?:failover )?peer [^:]+:.*\b(?:moves? from|changed state|state change)\b/i.test(message)) return 'PEER_STATE';
  if (/^(?:balanc(?:ing|ed) pool\b|pool (?:request|response):)|\b(?:POOLREQ|POOLRESP|requesting peer rebalance)\b/i.test(message)) return 'POOL_BALANCE';
  const wire = wirePattern.exec(message);
  if (wire) return wire[1].toUpperCase();
  if (/\babandon(?:ing|ed)?\b|\baddress conflict\b|\bpinged before offer\b/i.test(message)) return 'CONFLICT';
  if (/^(?:failover peer\b|peer [^:]+:)|\b(?:partner-down|communications-interrupted)\b/i.test(message)) return 'FAILOVER';
  if (/^(?:Internet Systems Consortium DHCP Server\b|Listening on |Sending on |Server starting service\b|Wrote \d+ (?:leases|host decls|group decls)\b|Config file:|Database file:|PID file:|Running in foreground\b)/i.test(message)) return 'SERVICE';
  return 'OTHER';
}

function syslogTime(match, now, offset) {
  const [, month, date, hours, mins, secs] = match;
  const year = new Date(now + offset * 60_000).getUTCFullYear();
  const options = [year - 1, year, year + 1].flatMap(candidate => {
    const time = Date.UTC(candidate, months.indexOf(month), Number(date), Number(hours), Number(mins), Number(secs));
    if (new Date(time).getUTCMonth() !== months.indexOf(month) || +hours > 23 || +mins > 59 || +secs > 59) return [];
    return [time - offset * 60_000];
  });
  return options.sort((a, b) => Math.abs(now - a) - Math.abs(now - b))[0];
}

export function parseEvent(raw, { format, unit, utcOffsetMinutes = 0, now = Date.now() }) {
  let time;
  let message = raw;
  let server = null;
  let cursor = null;
  let assumedTime = false;
  if (format === 'journal-json') {
    try {
      const entry = JSON.parse(raw);
      if (!entry || typeof entry !== 'object' || (unit && entry._SYSTEMD_UNIT !== unit)) return null;
      if (typeof entry.MESSAGE === 'string') message = entry.MESSAGE;
      else if (Array.isArray(entry.MESSAGE) && entry.MESSAGE.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
        message = Buffer.from(entry.MESSAGE).toString('utf8');
      } else return null;
      server = bounded(entry._HOSTNAME, 150);
      cursor = bounded(entry.__CURSOR, 512);
      time = /^\d{1,18}$/.test(entry.__REALTIME_TIMESTAMP ?? '') ? Math.floor(Number(entry.__REALTIME_TIMESTAMP) / 1000) : NaN;
      // Journal metadata can include command lines and environment details. Keep only the original message.
      raw = message;
    } catch {
      return null;
    }
  } else {
    const old = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d\d):(\d\d):(\d\d)\s+/.exec(raw);
    const iso = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d))\s+/.exec(raw);
    if (old) {
      time = syslogTime(old, now, utcOffsetMinutes);
      assumedTime = true;
      message = raw.slice(old[0].length);
    } else if (iso) {
      time = Date.parse(iso[1]);
      message = raw.slice(iso[0].length);
    }
    const envelope = /^(?:(\S+)\s+)?(?:dhcpd|isc-dhcp-server)(?:\[\d+\])?:\s*/i.exec(message);
    if (envelope) {
      server = bounded(envelope[1], 150);
      message = message.slice(envelope[0].length);
    } else if (/^\S+\s+\S+(?:\[\d+\])?:\s/.test(message) && classify(message) === 'OTHER') return null;
  }
  const kind = classify(message);
  const macMatch = macPattern.exec(message);
  const mac = canonicalMac(macMatch?.[0]);
  const afterMac = macMatch ? message.slice(macMatch.index + macMatch[0].length) : '';
  const hostname = bounded(/^\s+\(([^)]{1,255})\)/.exec(afterMac)?.[1], 120);
  const via = bounded(/\bvia\s+([a-z0-9][a-z0-9_.:@-]{0,80})/i.exec(message)?.[1], 80);
  const ip = [...message.matchAll(ipPattern)].map(match => match[0]).find(address => ipNumber(address) !== null) ?? null;
  const acceptedTime = Number.isFinite(time) && time >= 0 && time <= now + day;
  return {
    time: acceptedTime ? time : now, hasTimestamp: acceptedTime,
    confidence: !acceptedTime || kind === 'OTHER' ? 'low' : assumedTime ? 'inferred' : 'parsed',
    kind, ip, address: ipNumber(ip), mac, hostname, via, server, cursor,
    message: message.slice(0, 800), raw: raw.slice(0, 1600),
  };
}

function checkpoint(file, offset) {
  const start = Math.max(0, offset - 128);
  return digest(readBytes(file, start, offset - start));
}

function fileId(stat) {
  return String(stat.dev) + ':' + String(stat.ino) + ':' + String(stat.birthtimeMs);
}

function readBatch(path, previous, settings, now, rotated = false) {
  const { file, stat } = openInput(path);
  try {
    const identity = fileId(stat);
    if (rotated && previous?.identity !== identity) return null;
    const same = previous?.identity === identity;
    const signature = fileSignature(stat);
    if (same && previous.signature === signature && previous.caughtUp) {
      return { events: [], malformed: 0, gap: false, pending: false, partial: stat.size > previous.offset, cursor: previous };
    }
    const resume = same && previous.offset <= stat.size && checkpoint(file, previous.offset) === previous.checkpoint;
    const initial = Math.max(0, stat.size - settings.initialMiB * MiB);
    const start = resume ? previous.offset : previous && !same ? 0 : initial;
    const generation = resume ? previous.generation : digest(identity + ':' + now + ':' + stat.size);
    const segment = readBytes(file, start, Math.min(batchBytes, Math.max(0, stat.size - start)));
    let dropping = resume ? previous.dropping : start > 0;
    let position = 0;
    let lines = 0;
    let malformed = 0;
    const events = [];
    while (position < segment.length && lines < maxLines) {
      const next = segment.indexOf(10, position);
      if (next === -1) {
        if (dropping || segment.length - position > maxLine) {
          if (!dropping) malformed++;
          position = segment.length;
          dropping = true;
        }
        break;
      }
      if (!dropping && next - position <= maxLine) {
        const line = segment.subarray(position, next).toString('utf8').trimEnd();
        if (line) {
          const event = parseEvent(line, { ...settings, now });
          if (event) {
            const key = event.cursor ? 'j:' + event.cursor : generation + ':' + (start + position);
            events.push({ ...event, key: digest(key) });
          } else if (settings.format === 'journal-json') malformed++;
        }
      } else if (!dropping) malformed++;
      dropping = false;
      position = next + 1;
      lines++;
    }
    const offset = start + position;
    const pending = stat.size > offset && (lines === maxLines || segment.length === batchBytes);
    return {
      events, malformed, gap: Boolean(!resume && (same || initial > 0) && !rotated),
      pending, partial: stat.size > offset && !pending,
      cursor: { identity, generation, offset, checkpoint: checkpoint(file, offset), dropping, signature, caughtUp: !pending },
    };
  } finally { closeSync(file); }
}

export function ingestHistory(store, source, now = Date.now(), afterFailure = false) {
  if (!source.history) return { status: 'disabled' };
  const settings = { ...source.history, unit: source.unit };
  const previous = store.getCursor(source.id);
  try {
    let rotated = null;
    if (previous && settings.rotatedPath) {
      try {
        const current = openInput(settings.path);
        closeSync(current.file);
        if (fileId(current.stat) !== previous.identity) rotated = readBatch(settings.rotatedPath, previous, settings, now, true);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    if (rotated?.pending) {
      store.recordBatch(source.id, rotated.events, rotated.cursor, now, rotated.gap);
      return { status: 'catchingUp', updatedAt: now, malformed: rotated.malformed, gap: rotated.gap || previous?.gap };
    }
    const fresh = readBatch(settings.path, previous, settings, now);
    const rotatedPartial = rotated && (rotated.cursor.dropping || rotated.partial);
    const lostRotation = previous && previous.identity !== fresh.cursor.identity && !rotated && settings.format !== 'journal-json';
    const gap = Boolean(fresh.gap || rotatedPartial || lostRotation || afterFailure);
    const events = [...(rotated?.events ?? []), ...fresh.events];
    const earliest = events.reduce((first, event) => event.hasTimestamp ? Math.min(first, event.time) : first, now);
    const coverageSince = gap || previous?.coverageSince === undefined ? earliest : previous.coverageSince;
    if (fresh.cursor !== previous || events.length || gap) {
      store.recordBatch(source.id, events, { ...fresh.cursor, coverageSince }, now, gap);
    }
    return {
      status: fresh.pending ? 'catchingUp' : 'ready', updatedAt: now, coverageSince, malformed: fresh.malformed + (rotated?.malformed ?? 0),
      gap: gap || previous?.gap || false,
    };
  } catch (error) {
    return { status: 'historyUnavailable', issue: inputError(error) };
  }
}

export function importJournal(store, source, path, now = Date.now()) {
  if (!source.unit || source.history?.format !== 'journal-json') {
    throw new Error('Journal import requires a journal-json source with an exact systemd unit');
  }
  const { text } = withResource('journal import file', () => readInput(path, 16 * MiB));
  const lines = text.trimEnd().split('\n');
  if (lines.length > 10_000) throw new Error('Journal import exceeds the 10,000 line limit');
  let inserted = 0;
  let skipped = 0;
  for (let start = 0; start < lines.length; start += 500) {
    const events = [];
    for (const line of lines.slice(start, start + 500)) {
      const event = line.length <= maxLine && parseEvent(line, { format: 'journal-json', unit: source.unit, now });
      if (!event?.cursor || !event.hasTimestamp) skipped++;
      else events.push({ ...event, key: digest('j:' + event.cursor) });
    }
    if (events.length) inserted += store.recordBatch(source.id, events, null, now);
  }
  return { inserted, skipped };
}
