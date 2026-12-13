import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const root = new URL('../', import.meta.url);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dhcp-monitor-permissions-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const entry of ['package.json', 'src', 'public']) cpSync(new URL(entry, root), join(dir, entry), { recursive: true });
  mkdirSync(join(dir, 'scripts'));
  cpSync(new URL('scripts/healthcheck.js', root), join(dir, 'scripts', 'healthcheck.js'));
  mkdirSync(join(dir, 'state'), { mode: 0o700 });
  writeFileSync(join(dir, 'lease-fixture'), 'lease 192.0.2.10 { binding state active; ends never; }');
  const config = {
    version: 1,
    listen: { host: '127.0.0.1', port: 33050, transport: 'local' },
    stateDir: 'state',
    sources: [{ id: 'fixture', leases: 'lease-fixture', pools: [{ id: 'sample', subnet: '192.0.2.0/24', ranges: [['192.0.2.10', '192.0.2.14']] }] }],
  };
  const writeConfig = () => writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
  writeConfig();
  const run = (...args) => spawnSync(process.execPath, ['src/cli.js', ...args], { cwd: dir, encoding: 'utf8', timeout: 5000 });
  return { dir, config, writeConfig, run };
}

test('doctor and startup name inaccessible application assets using release-relative labels', t => {
  const { dir, run } = fixture(t);
  const good = run('doctor', '--config', 'config.json');
  assert.match(good.stdout, /3 locale packs, collector and healthcheck script readable/);
  const target = join(dir, 'public');
  const realPermissionCheck = process.platform === 'linux' && process.getuid() !== 0;
  if (realPermissionCheck) chmodSync(target, 0);
  else renameSync(target, join(dir, 'hidden'));
  try {
    const code = realPermissionCheck ? 'EACCES' : 'ENOENT';
    const doctor = run('doctor', '--config', 'config.json');
    const start = run('demo', '--port', '33050');
    assert.equal(doctor.status, 1, doctor.stdout + doctor.stderr);
    assert.equal(start.status, 1, start.stdout + start.stderr);
    assert.ok(doctor.stdout.includes('FAIL  Cannot access web asset public/index.html (' + code + ')'));
    assert.ok(start.stderr.includes('DHCP Monitor: Cannot access web asset public/index.html (' + code + ')'));
    assert.ok(!(doctor.stdout + doctor.stderr + start.stderr).includes(dir));
  } finally { if (realPermissionCheck) chmodSync(target, 0o755); }
});

test('doctor distinguishes a private TLS key from other inputs and redacts its path', t => {
  const { dir, config, writeConfig, run } = fixture(t);
  writeFileSync(join(dir, 'test-certificate'), 'synthetic certificate placeholder');
  config.listen.transport = 'tls';
  config.listen.cert = 'test-certificate';
  config.listen.key = 'test-sensitive-key-path';
  const realPermissionCheck = process.platform === 'linux' && process.getuid() !== 0;
  if (realPermissionCheck) writeFileSync(join(dir, config.listen.key), 'synthetic fixture', { mode: 0 });
  writeConfig();
  const doctor = run('doctor', '--config', 'config.json');
  assert.equal(doctor.status, 1, doctor.stdout + doctor.stderr);
  const code = realPermissionCheck ? 'EACCES' : 'ENOENT';
  assert.ok(doctor.stdout.includes('FAIL  Cannot access TLS private key (' + code + ')'));
  assert.doesNotMatch(doctor.stdout + doctor.stderr, /test-sensitive-key-path/);
});
