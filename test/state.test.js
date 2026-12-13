import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { normalizeConfig } from '../src/config.js';
import { parseEvent } from '../src/history.js';
import { Store, inspectState, stateFile } from '../src/store.js';

test('database migrations and online backups preserve credentials, event cursors and notes', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'dhcp-monitor-state-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = normalizeConfig({ version: 1, stateDir: 'state', sources: [
    { id: 'local', leases: 'leases', config: 'configuration' },
  ] }, directory);
  assert.equal(inspectState(config).directory, false);
  const file = stateFile(config);
  const prepared = new Store(file, config.collection);
  const now = Date.now();
  const row = { ...parseEvent(new Date(now).toISOString() + ' sample dhcpd[1]: DHCPACK to 02:00:00:00:00:01',
    { format: 'syslog', now }), key: 'synthetic' };
  prepared.setAccount('fixture-admin', 'fixture-digest');
  prepared.recordBatch('local', [row], { offset: 123 }, now);
  prepared.saveNote('local', '02:00:00:00:00:01', { alias: 'Fixture alias', tag: '', note: '' }, now);
  prepared.db.exec('DROP TABLE metadata; PRAGMA user_version=1');
  prepared.close();
  assert.equal(inspectState(config).schema, 1);
  const upgraded = new Store(file, config.collection);
  try {
    assert.equal(inspectState(config).schema, 2);
    const backupPath = join(directory, 'backup.sqlite3');
    await upgraded.backupTo(backupPath);
    await assert.rejects(() => upgraded.backupTo(backupPath), { code: 'EEXIST' });
    if (process.getuid) assert.equal(statSync(backupPath).mode & 0o777, 0o600);
    const restored = new Store(backupPath, config.collection);
    try {
      assert.equal(restored.account().username, 'fixture-admin');
      assert.equal(restored.history('local', {}).total, 1);
      assert.equal(restored.getCursor('local').offset, 123);
      assert.equal(restored.profile('local', '02:00:00:00:00:01').note.alias, 'Fixture alias');
      restored.discardObservations(now + 1);
      restored.recordBatch('local', [row], null, now + 5);
      assert.equal(restored.history('local', {}).total, 0);
      assert.equal(restored.getCursor('local').offset, 123);
      assert.equal(restored.account().username, 'fixture-admin');
    } finally { restored.close(); }
  } finally { upgraded.close(); }
});
