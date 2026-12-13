import { backup, DatabaseSync } from 'node:sqlite';
import { accessSync, constants, closeSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { within } from './config.js';
import { withResource } from './input.js';

const day = 86_400_000;
const schema = 2;
const migrations = [
  null,
  [
    'CREATE TABLE account (id INTEGER PRIMARY KEY CHECK(id=1), username TEXT NOT NULL, digest TEXT NOT NULL, changed INTEGER NOT NULL)',
    'CREATE TABLE sessions (token TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires INTEGER NOT NULL)',
    'CREATE INDEX sessions_expiry ON sessions(expires)',
    'CREATE TABLE events (id INTEGER PRIMARY KEY, source TEXT NOT NULL, event_key TEXT NOT NULL, time INTEGER NOT NULL, kind TEXT NOT NULL, ip TEXT, address INTEGER, mac TEXT, hostname TEXT, via TEXT, server TEXT, confidence TEXT NOT NULL, message TEXT NOT NULL, raw TEXT NOT NULL, UNIQUE(source,event_key))',
    'CREATE INDEX events_source_time ON events(source,time DESC,id DESC)',
    'CREATE INDEX events_source_mac ON events(source,mac,time DESC)',
    'CREATE INDEX events_source_kind ON events(source,kind,time DESC)',
    'CREATE INDEX events_source_address ON events(source,address,time DESC)',
    'CREATE INDEX events_time ON events(time DESC,id DESC)',
    'CREATE TABLE cursors (source TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL)',
    'CREATE TABLE samples (source TEXT NOT NULL, pool TEXT NOT NULL, bucket INTEGER NOT NULL, capacity INTEGER NOT NULL, active INTEGER NOT NULL, available INTEGER NOT NULL, PRIMARY KEY(source,pool,bucket))',
    'CREATE INDEX samples_time ON samples(bucket)',
    'CREATE TABLE devices (source TEXT NOT NULL, mac TEXT NOT NULL, alias TEXT NOT NULL, tag TEXT NOT NULL, note TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(source,mac))',
  ],
  ['CREATE TABLE metadata (name TEXT PRIMARY KEY, value INTEGER NOT NULL)'],
];

export function stateFile(config, { create = true } = {}) {
  const dir = config.stateDir;
  const lexical = resolve(dir);
  for (const source of config.sources) {
    for (const input of [source.leases, source.config, ...source.reservations, source.history?.path, source.history?.rotatedPath, source.vendors].filter(Boolean)) {
      if (within(input, lexical, relative)) throw new Error('Monitor state must be separate from input files');
    }
  }
  if (!existsSync(dir) && create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const directory = lstatSync(dir);
  if (!directory.isDirectory() || directory.isSymbolicLink() ||
      (process.getuid && (directory.uid !== process.getuid() || (directory.mode & 0o077)))) {
    throw new Error('State directory must be owned by the service account with mode 0700');
  }
  const actual = realpathSync(dir);
  for (const source of config.sources) {
    for (const input of [source.leases, source.config, ...source.reservations, source.history?.path, source.history?.rotatedPath, source.vendors].filter(Boolean)) {
      if (existsSync(input) && within(realpathSync(input), actual, relative)) throw new Error('Monitor state must be separate from input files');
    }
  }
  const file = join(actual, 'monitor.sqlite3');
  for (const path of [file, file + '-wal', file + '-shm', file + '-journal']) {
    let info;
    try { info = lstatSync(path); } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 ||
        (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
      throw new Error('State files must be private, regular files owned by the service account');
    }
  }
  if (create && !existsSync(file)) {
    try { closeSync(openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  return file;
}

export function inspectState(config) {
  let file;
  try { file = stateFile(config, { create: false }); }
  catch (error) {
    if (error.code === 'ENOENT') return { directory: false, initialized: false, schema: null };
    throw error;
  }
  if (!existsSync(file)) return { directory: true, initialized: false, schema: null };
  withResource('state database', () => accessSync(file, constants.R_OK | constants.W_OK));
  const db = new DatabaseSync(file, { readOnly: true, timeout: 500, enableLoadExtension: false });
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    const initialized = version > 0 && version <= schema && Boolean(db.prepare('SELECT 1 FROM account WHERE id=1').get());
    return { directory: true, initialized, schema: version, compatible: version <= schema };
  } finally { db.close(); }
}

function filterEvents(source, filters) {
  const clauses = ['source = ?'];
  const values = [source];
  for (const [key, column, operator] of [
    ['kind', 'kind', '='], ['confidence', 'confidence', '='], ['mac', 'mac', '='],
    ['ip', 'ip', '='], ['server', 'server', '='], ['from', 'time', '>='], ['until', 'time', '<'],
    ['low', 'address', '>='], ['high', 'address', '<='],
  ]) {
    if (filters[key] === null || filters[key] === undefined || filters[key] === '') continue;
    clauses.push(column + ' ' + operator + ' ?');
    values.push(filters[key]);
  }
  if (filters.search) {
    clauses.push('(instr(lower(message), ?) > 0 OR instr(lower(coalesce(hostname, \'\')), ?) > 0 OR instr(lower(coalesce(ip, \'\')), ?) > 0 OR instr(lower(coalesce(mac, \'\')), ?) > 0 OR instr(lower(coalesce(server, \'\')), ?) > 0 OR instr(lower(coalesce(via, \'\')), ?) > 0)');
    values.push(...Array(6).fill(filters.search));
  }
  return { where: clauses.join(' AND '), values };
}

export class Store {
  constructor(file, limits) {
    this.limits = limits;
    this.db = new DatabaseSync(file, { timeout: 1200, enableLoadExtension: false });
    try {
      this.db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA secure_delete=ON;');
      this.transaction(() => {
        const version = this.db.prepare('PRAGMA user_version').get().user_version;
        if (version > schema) throw new Error('State belongs to a newer version of DHCP Monitor');
        for (let next = version + 1; next <= schema; next++) {
          for (const statement of migrations[next]) this.db.exec(statement);
          this.db.exec('PRAGMA user_version=' + next);
        }
      });
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=256; PRAGMA journal_size_limit=8388608;');
      const size = this.db.prepare('PRAGMA page_size').get().page_size;
      this.db.exec('PRAGMA max_page_count=' + Math.floor(limits.maxDatabaseMiB * 1024 ** 2 / size));
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() { this.db.close(); }
  get(sql, ...params) { return this.db.prepare(sql).get(...params); }
  all(sql, ...params) { return this.db.prepare(sql).all(...params); }
  run(sql, ...params) { return this.db.prepare(sql).run(...params); }

  transaction(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  account() { return this.get('SELECT username,digest,changed FROM account WHERE id=1'); }

  setAccount(username, digest, { reset = false, previousDigest = null } = {}) {
    return this.transaction(() => {
      const previous = this.account();
      if (reset ? !previous : previous) throw new Error(reset ? 'No initialized administrator' : 'Administrator already initialized');
      if (previousDigest !== null && previous?.digest !== previousDigest) throw new Error('Account changed while updating password');
      this.run('INSERT INTO account(id,username,digest,changed) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET username=excluded.username,digest=excluded.digest,changed=excluded.changed',
        previous?.username ?? username, digest, Date.now());
      this.run('DELETE FROM sessions');
    });
  }

  createSession(token, csrf, expires, now, digest) {
    return this.transaction(() => {
      if (this.account()?.digest !== digest) return false;
      this.run('DELETE FROM sessions WHERE expires<=?', now);
      this.run('DELETE FROM sessions WHERE token IN (SELECT token FROM sessions ORDER BY expires DESC LIMIT -1 OFFSET 63)');
      this.run('INSERT INTO sessions(token,csrf,expires) VALUES(?,?,?)', token, csrf, expires);
      return true;
    });
  }

  session(hash, now) { return this.get('SELECT csrf,expires FROM sessions WHERE token=? AND expires>?', hash, now); }
  revoke(hash) { this.run('DELETE FROM sessions WHERE token=?', hash); }
  getCursor(source) {
    const record = this.get('SELECT value FROM cursors WHERE source=?', source);
    return record ? JSON.parse(record.value) : null;
  }

  prune(now) {
    const cutoff = now - this.limits.retentionDays * day;
    this.transaction(() => {
      this.run('DELETE FROM events WHERE time<?', cutoff);
      this.run('DELETE FROM samples WHERE bucket<?', cutoff);
      this.run('DELETE FROM sessions WHERE expires<=?', now);
    });
  }

  recordBatch(source, events, cursor, now, gap = false) {
    return this.transaction(() => {
      const observedAfter = this.get("SELECT value FROM metadata WHERE name='history_floor'")?.value ?? 0;
      const keepAfter = Math.max(now - this.limits.retentionDays * day, observedAfter);
      this.run('DELETE FROM events WHERE time<?', keepAfter);
      const record = this.db.prepare('INSERT OR IGNORE INTO events(source,event_key,time,kind,ip,address,mac,hostname,via,server,confidence,message,raw) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
      let inserted = 0;
      for (const event of events) if (event.time >= keepAfter) {
        inserted += record.run(source, event.key, event.time, event.kind, event.ip, event.address, event.mac, event.hostname, event.via, event.server, event.confidence, event.message, event.raw).changes;
      }
      if (cursor) {
        const value = JSON.stringify({ ...cursor, gap: gap || Boolean(this.getCursor(source)?.gap) });
        this.run('INSERT INTO cursors(source,value,updated) VALUES(?,?,?) ON CONFLICT(source) DO UPDATE SET value=excluded.value,updated=excluded.updated', source, value, now);
      }
      if (inserted) this.run('DELETE FROM events WHERE (time,id) < (SELECT time,id FROM events ORDER BY time DESC,id DESC LIMIT 1 OFFSET ?)', this.limits.maxEvents - 1);
      return inserted;
    });
  }

  history(source, filters, { page = 1, limit = 50, asc = false, raw = false, stats = false } = {}) {
    const { where, values } = filterEvents(source, filters);
    const order = asc ? 'ASC' : 'DESC';
    const rows = this.all('SELECT id,time,kind,ip,mac,hostname,via,server,confidence,message' + (raw ? ',raw' : '') +
      ' FROM events WHERE ' + where + ' ORDER BY time ' + order + ',id ' + order + ' LIMIT ? OFFSET ?', ...values, limit, (page - 1) * limit);
    const result = { rows, total: this.get('SELECT count(*) AS total FROM events WHERE ' + where, ...values).total };
    if (stats) {
      const width = (filters.until - filters.from) > 48 * 3600_000 ? day : 3600_000;
      result.bucketSize = width;
      result.types = this.all('SELECT kind,count(*) AS count FROM events WHERE ' + where + ' GROUP BY kind ORDER BY count DESC,kind', ...values);
      result.buckets = this.all('SELECT CAST(time / ? AS INTEGER) * ? AS time,count(*) AS count FROM events WHERE ' + where + ' GROUP BY 1 ORDER BY 1', width, width, ...values);
      result.top = this.all('SELECT mac,count(*) AS count FROM events WHERE mac IS NOT NULL AND ' + where +
        ' GROUP BY mac ORDER BY count DESC,mac LIMIT 5', ...values);
      result.oldest = this.get('SELECT min(time) AS time FROM events WHERE source=?', source).time;
      result.newest = this.get('SELECT max(time) AS time FROM events WHERE source=?', source).time;
    }
    return result;
  }

  event(source, id) { return this.get('SELECT * FROM events WHERE source=? AND id=?', source, id); }

  profile(source, mac) {
    return {
      note: this.get('SELECT alias,tag,note,updated FROM devices WHERE source=? AND mac=?', source, mac) ?? {},
      observed: this.get('SELECT min(time) AS first,max(time) AS last,count(*) AS count FROM events WHERE source=? AND mac=?', source, mac),
      events: this.history(source, { mac }, { limit: 25 }).rows,
    };
  }

  saveNote(source, mac, { alias, tag, note }, now) {
    if (![alias, tag, note].some(Boolean)) return this.run('DELETE FROM devices WHERE source=? AND mac=?', source, mac);
    this.run('INSERT INTO devices(source,mac,alias,tag,note,updated) VALUES(?,?,?,?,?,?) ON CONFLICT(source,mac) DO UPDATE SET alias=excluded.alias,tag=excluded.tag,note=excluded.note,updated=excluded.updated',
      source, mac, alias, tag, note, now);
  }

  sample(snapshot, now) {
    const bucket = Math.floor(now / 900_000) * 900_000;
    this.transaction(() => {
      const write = this.db.prepare('INSERT INTO samples(source,pool,bucket,capacity,active,available) VALUES(?,?,?,?,?,?) ON CONFLICT(source,pool,bucket) DO UPDATE SET capacity=excluded.capacity,active=excluded.active,available=excluded.available');
      for (const pool of [{ id: '', ...snapshot }, ...snapshot.pools]) {
        write.run(snapshot.source, pool.id, bucket, pool.capacity, pool.counts.active, pool.counts.free + pool.counts.backup);
      }
    });
  }

  trend(source, pool, now) {
    return this.all('SELECT bucket AS time,capacity,active,available FROM samples WHERE source=? AND pool=? AND bucket>=? ORDER BY bucket',
      source, pool, now - 7 * day);
  }

  discardObservations(now = Date.now()) {
    this.transaction(() => {
      this.run('DELETE FROM events');
      this.run('DELETE FROM samples');
      this.run('DELETE FROM devices');
      this.run("INSERT INTO metadata(name,value) VALUES('history_floor',?) ON CONFLICT(name) DO UPDATE SET value=max(value,excluded.value)", now);
    });
    // Keep file cursors and exclude the old part of future journal snapshots.
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  async backupTo(file) {
    const directory = mkdtempSync(join(dirname(file), '.dhcp-monitor-backup-'));
    const temp = join(directory, 'backup.sqlite3');
    try {
      closeSync(openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600));
      await backup(this.db, temp);
      linkSync(temp, file);
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
      rmdirSync(directory);
    }
  }
}
