import { createInterface } from 'node:readline/promises';
import { checkServerIdentity, createSecureContext } from 'node:tls';
import { createServer } from 'node:net';
import { cpus, freemem, platform } from 'node:os';
import { accessSync, closeSync, constants, existsSync, statfsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { passwordDigest, validUsername } from './auth.js';
import { loadConfig } from './config.js';
import { demoConfig } from './demo.js';
import { checkCollectorFile, createApplication, loadAssets, readTlsFiles, version } from './http.js';
import { openInput, ResourceAccessError, resourceFailure, withResource } from './input.js';
import { safeCollect } from './snapshot.js';
import { inspectState, stateFile, Store } from './store.js';
import { exportConfiguration } from './export-config.js';
import { importJournal } from './history.js';

const help = [
  'DHCP Monitor ' + version,
  '',
  '  node src/cli.js demo [--port 3005]',
  '  node src/cli.js doctor --config FILE [--probe-port]',
  '  node src/cli.js init-admin --config FILE',
  '  node src/cli.js reset-password --config FILE',
  '  node src/cli.js serve --config FILE',
  '  node src/cli.js backup --config FILE --output FILE',
  '  node src/cli.js export-config --config FILE --source ID',
  '  node src/cli.js import-journal --config FILE --source ID --input FILE',
  '  node src/cli.js delete-observations --config FILE',
  '  node src/cli.js --version',
].join('\n');

function argumentsFor(command, args) {
  const allowed = {
    demo: ['--port'], serve: ['--config'], doctor: ['--config', '--probe-port'],
    'init-admin': ['--config'], 'reset-password': ['--config'], backup: ['--config', '--output'],
    'delete-observations': ['--config'],
    'export-config': ['--config', '--source'], 'import-journal': ['--config', '--source', '--input'],
  }[command];
  if (!allowed) throw new Error('Unknown command. Run with --help.');
  const parsed = new Map();
  for (let index = 0; index < args.length; index++) {
    const option = args[index];
    if (!allowed.includes(option) || parsed.has(option)) throw new Error('Unexpected or repeated option. Run with --help.');
    const value = option === '--probe-port' ? true : args[++index];
    if (!value || String(value).startsWith('--')) throw new Error('Missing option value');
    parsed.set(option, value);
  }
  return parsed;
}

function requireTerminal() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('An interactive terminal is required');
}

async function question(prompt) {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try { return await input.question(prompt); }
  finally { input.close(); }
}

function secret(prompt) {
  const input = process.stdin;
  const previous = input.isRaw;
  requireTerminal();
  process.stdout.write(prompt);
  input.setRawMode(true);
  input.setEncoding('utf8');
  input.resume();
  return new Promise((resolveSecret, reject) => {
    let value = [];
    function finish(error) {
      input.off('data', onData);
      input.off('end', onEnd);
      input.setRawMode(previous);
      input.pause();
      process.stdout.write('\n');
      if (error) reject(error);
      else resolveSecret(value.join(''));
      value = [];
    }
    const onEnd = () => finish(new Error('Input cancelled'));
    function onData(chunk) {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') { finish(); break; }
        if (char === '\u0003' || char === '\u0004' || char === '\u001b') { onEnd(); break; }
        if (char === '\u007f' || char === '\b') value.pop();
        else if (char >= ' ' && value.length < 513) value.push(char);
        else if (value.length >= 513) { finish(new Error('Password is too long')); break; }
      }
    }
    input.on('data', onData);
    input.once('end', onEnd);
  });
}

async function checkPort(listen) {
  const probe = createServer();
  await new Promise((pass, fail) => {
    probe.once('error', fail);
    probe.listen({ host: listen.host, port: listen.port, exclusive: true }, () => probe.close(pass));
  });
}

async function doctor(config, probe) {
  let failed = false;
  function report(status, message) {
    console.log(status.padEnd(5) + ' ' + message);
    if (status === 'FAIL') failed = true;
  }
  report(platform() === 'linux' ? 'OK' : 'NOTE', 'Node ' + process.versions.node + ' on ' + platform() +
    ', ' + cpus().length + ' logical CPUs, ' + Math.round(freemem() / 1024 ** 2) + ' MiB free RAM');
  if (process.getuid) report('NOTE', 'Effective service UID/GID: ' + process.geteuid() + '/' + process.getegid() + '.');
  report('NOTE', 'Local timezone: ' + Intl.DateTimeFormat().resolvedOptions().timeZone + '. Verify time synchronization and ISC DHCPv4 service identity on the host.');
  try {
    const { locales } = loadAssets();
    checkCollectorFile();
    withResource('healthcheck script scripts/healthcheck.js', () => accessSync(new URL('../scripts/healthcheck.js', import.meta.url), constants.R_OK));
    report('OK', 'Web assets, ' + locales.length + ' locale packs, collector and healthcheck script readable.');
  } catch (error) { report('FAIL', error instanceof ResourceAccessError ? error.message : 'Application assets or locales could not be loaded. Verify the release files.'); }
  try {
    const state = withResource('state directory or database files', () => inspectState(config));
    const directory = state.directory ? config.stateDir : dirname(config.stateDir);
    const disk = withResource('state filesystem', () => {
      accessSync(directory, constants.W_OK | constants.X_OK);
      return statfsSync(directory);
    });
    const free = Math.floor(disk.bsize * disk.bavail / 1024 ** 2);
    report(free < 128 ? 'FAIL' : 'OK', free + ' MiB free on the state filesystem (allow space for backups and WAL).');
    if (state.compatible === false) report('FAIL', 'State database requires a newer release.');
    else report(state.initialized ? 'OK' : 'NOTE', state.initialized ? 'Administrator configured. Confirm a recent backup.' : 'Administrator setup is still required.');
  } catch (error) { report('FAIL', error instanceof ResourceAccessError ? error.message : 'State access: owner, mode or schema check failed.'); }
  if (config.listen.transport === 'tls') {
    try {
      const { cert, key } = readTlsFiles(config.listen);
      createSecureContext({ minVersion: 'TLSv1.2', cert, key });
      const { X509Certificate } = await import('node:crypto');
      const leaf = new X509Certificate(cert);
      if (Date.parse(leaf.validFrom) > Date.now() || Date.parse(leaf.validTo) <= Date.now()) throw new Error('invalid date');
      if (config.listen.allowedHosts.some(host => checkServerIdentity(new URL('https://' + host).hostname.replace(/^\[|\]$/g, ''), leaf.toLegacyObject()))) {
        report('WARN', 'A permitted host is missing from the TLS certificate.');
      }
      report('OK', 'TLS certificate and key readable. Verify the served trust chain from a client.');
    } catch (error) {
      report('FAIL', error instanceof ResourceAccessError ? error.message : 'Cannot validate the TLS certificate and key. Check format, expiry and key match.');
    }
  } else report('OK', config.listen.transport === 'local' ? 'Local-only HTTP configured.' : 'HTTPS proxy mode configured. Verify upstream isolation and overwritten headers.');
  if (probe) {
    try { await checkPort(config.listen); report('OK', 'Listener address and port available.'); }
    catch (error) { report('FAIL', 'Cannot bind listener (' + error.code + ').'); }
  } else report('NOTE', 'Port availability unchecked. Use --probe-port before starting the monitor.');
  for (const source of config.sources) {
    const prefix = source.id + ': ';
    const { snapshot, error } = safeCollect(source, config.collection);
    if (!snapshot) {
      const inputs = [['DHCP lease input', source.leases], ['ISC configuration input', source.config],
        ...source.reservations.map((path, index) => ['reservation input ' + (index + 1), path])];
      for (const [resource, path] of inputs) {
        if (!path) continue;
        try { withResource(resource, () => closeSync(openInput(path).file)); }
        catch (failure) { report('FAIL', prefix + (failure instanceof ResourceAccessError ? failure.message : resource + ' is unreadable.')); }
      }
      report('FAIL', prefix + 'configuration or lease input unavailable (' + error + '). Verify source paths and read permissions.');
    }
    else {
      report('OK', prefix + snapshot.subnets.length + ' subnets, ' + snapshot.pools.length + ' pools, ' +
        snapshot.peers.length + ' recorded or configured peers, ' + snapshot.includeCount + ' included files.');
      for (const warning of snapshot.warnings) report('WARN', prefix + warning);
    }
    if (source.history) {
      try { closeSync(openInput(source.history.path).file); report('OK', prefix + 'history input readable (' + source.history.format + ').'); }
      catch (error) { report('WARN', prefix + 'history input unavailable (' + (error.code ?? 'invalidInput') + ').'); }
    } else report('NOTE', prefix + 'history collection disabled.');
  }
  if (failed) process.exitCode = 1;
}

async function serve(config, store, statePath, demo) {
  const app = createApplication(config, store, { demo, statePath });
  try {
    await new Promise((resolveListen, reject) => {
      app.server.once('error', reject);
      app.server.listen(config.listen.port, config.listen.host, resolveListen);
    });
  } catch (error) {
    await app.stop();
    throw resourceFailure(error, 'listener address or port');
  }
  console.log((demo ? 'Synthetic demo' : 'DHCP Monitor') + ' listening on port ' + config.listen.port +
    (demo ? ' at http://127.0.0.1:' + config.listen.port : ' (' + config.listen.transport + ')'));
  let closed = false;
  async function stop() {
    if (closed) return;
    closed = true;
    app.server.close();
    app.server.closeAllConnections();
    await app.stop();
    store.close();
  }
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}

async function main() {
  const [command = '--help', ...args] = process.argv.slice(2);
  if (command === '--help') return console.log(help);
  if (command === '--version') return console.log(version);
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major !== 24 || minor < 24) throw new Error('This release requires Node.js 24.24+ on the Node 24 LTS line');
  if (process.getuid) process.umask(0o077);
  const options = argumentsFor(command, args);
  if (command === 'demo') {
    const port = Number(options.get('--port') ?? 3005);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Demo port must be between 1024 and 65535');
    const config = demoConfig(port);
    const store = new Store(':memory:', config.collection);
    try { return await serve(config, store, null, true); }
    catch (error) { store.close(); throw error; }
  }
  if (!options.has('--config')) throw new Error('Specify --config FILE for production commands');
  const config = loadConfig(options.get('--config'));
  if (command === 'doctor') return doctor(config, options.has('--probe-port'));
  const source = config.sources.find(item => item.id === options.get('--source'));
  if ((command === 'export-config' || command === 'import-journal') && !source) {
    throw new Error('Select a configured source with --source ID');
  }
  if (command === 'export-config') {
    const { text, warnings } = withResource('ISC configuration or reservation input', () => exportConfiguration(source));
    if (warnings.length) console.error('ISC parser warnings: ' + warnings.join(', '));
    process.stdout.write(text);
    return;
  }
  if (command === 'import-journal' && !options.has('--input')) throw new Error('Specify a private journal export with --input FILE');
  if (process.getuid?.() === 0) throw new Error('Run state and web commands as the dedicated non-root service account');
  if (process.platform !== 'linux') throw new Error('Production mode targets Linux. The demo works on supported desktop runtimes.');
  const file = withResource('state directory or database files', () => stateFile(config));
  const store = withResource('state database', () => new Store(file, config.collection));
  let serving = false;
  try {
    if (command === 'serve') {
      await serve(config, store, file, false);
      serving = true;
    } else if (command === 'init-admin' || command === 'reset-password') {
      requireTerminal();
      const reset = command === 'reset-password';
      if (reset ? !store.account() : store.account()) throw new Error(reset ? 'No initialized administrator' : 'Administrator already initialized');
      const username = reset ? null : (await question('Administrator username: ')).trim();
      if (!reset && !validUsername(username)) throw new Error('Use 1–64 letters, digits, periods, underscores or hyphens for the username');
      const password = await secret('New password (input hidden): ');
      if (password !== await secret('Confirm password (input hidden): ')) throw new Error('Passwords do not match');
      store.setAccount(username, await passwordDigest(password), { reset });
      console.log(reset ? 'Password reset. Existing sessions revoked.' : 'Administrator initialized.');
    } else if (command === 'backup') {
      if (!options.has('--output')) throw new Error('Specify a new backup path with --output FILE');
      const output = resolve(options.get('--output'));
      if (existsSync(output)) throw new Error('Backup destination already exists');
      try { await store.backupTo(output); }
      catch (error) { throw resourceFailure(error, 'SQLite backup destination'); }
      console.log('Monitor state backed up. Keep the backup private.');
    } else if (command === 'import-journal') {
      const result = importJournal(store, source, resolve(options.get('--input')));
      console.log('Journal import complete. Inserted: ' + result.inserted + '; invalid or out-of-scope lines: ' + result.skipped + '.');
    } else if (command === 'delete-observations') {
      requireTerminal();
      if (await question('Stop the monitor service first. Type DELETE to clear observations and notes: ') !== 'DELETE') throw new Error('Deletion cancelled');
      store.discardObservations();
      console.log('Stored events, capacity samples and device notes cleared. Source files are unchanged.');
    }
  } finally { if (!serving) store.close(); }
}

main().catch(error => {
  const failure = resourceFailure(error, 'a required resource (run doctor for a preflight check)');
  console.error('DHCP Monitor: ' + (failure.code ? 'operation failed (' + failure.code + ')' : failure.message));
  process.exitCode = 1;
});
