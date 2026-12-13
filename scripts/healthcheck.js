import { get as http } from 'node:http';
import { get as https } from 'node:https';
import { loadConfig } from '../src/config.js';

const { listen } = loadConfig(process.argv[2]);
const tls = listen.transport === 'tls';
const proxy = listen.transport === 'proxy';
const request = (tls ? https : http)({
  hostname: listen.host === '::' ? '::1' : listen.host === '0.0.0.0' ? '127.0.0.1' : listen.host,
  port: listen.port,
  path: proxy ? '/healthz/local' : '/healthz',
  headers: { Host: listen.allowedHosts[0] },
  timeout: 3000,
  // This local liveness check sends no credentials. Operators verify the external TLS trust chain separately.
  ...(tls ? { rejectUnauthorized: false } : {}),
}, response => {
  response.resume();
  process.exitCode = response.statusCode === 200 ? 0 : 1;
});
request.on('timeout', () => request.destroy(new Error('Health check timed out')));
request.on('error', () => { process.exitCode = 1; });
