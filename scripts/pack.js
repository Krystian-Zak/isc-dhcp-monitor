import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { gzipSync } from 'node:zlib';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const file = 'dist/dhcp-monitor-' + version + '.tar.gz';
const contents = [
  'package.json', 'package-lock.json',
  'Dockerfile', 'compose.yaml', 'compose.proxy.yaml', '.dockerignore', '.gitattributes', '.gitignore', 'config.example.json',
  'README.md', 'LICENSE', 'CHANGELOG.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md', 'CONTRIBUTING.md',
  'docs/install.md', 'docs/configuration.md', 'docs/operations.md', 'docs/architecture.md', 'docs/container-security.md',
  'docs/release-notes-v1.0.0.md', 'docs/translations.md', 'docs/verification.md',
  'docs/reverse-proxy.md', 'docs/images/logo.svg',
];
const directories = {
  src: /^[a-z][a-z0-9-]*\.js$/,
  public: /^[a-z-]+\.(?:css|html|js|svg)$/,
  'public/locales': /^[a-z]{2,3}(?:-[a-zA-Z0-9]+)*\.json$/,
  deployment: /^(?:[a-z][a-z.-]*\.(?:sh|service|timer|example\.json|example)|Caddyfile\.example)$/,
  scripts: /^[a-z-]+\.(?:js|sh)$/,
  test: /^[a-z-]+\.test\.js$/,
  'docs/images': /^[a-z-]+\.png$/,
};
for (const [directory, namePattern] of Object.entries(directories)) {
  if (!lstatSync(directory).isDirectory()) throw new Error('Expected a release directory: ' + directory);
  for (const name of readdirSync(directory).sort()) {
    if (namePattern.test(name)) contents.push(directory + '/' + name);
  }
}

const blockSize = 512;

// POSIX ustar records make modes, ownership and timestamps independent of the build host.
function tarHeader(path, type, mode, size) {
  if (Buffer.byteLength(path) > 100) throw new Error('Release path exceeds ustar name length: ' + path);
  const header = Buffer.alloc(blockSize);
  function octal(value, offset, length) {
    const digits = value.toString(8);
    if (digits.length >= length) throw new Error('Release entry exceeds a ustar field: ' + path);
    header.write(digits.padStart(length - 1, '0'), offset, 'ascii');
  }
  header.write(path, 0, 'utf8');
  octal(mode, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  header.fill(0x20, 148, 156);
  header.write(type, 156, 'ascii');
  header.write('ustar\0' + '00', 257, 'ascii');
  header.write('root', 265, 'ascii');
  header.write('root', 297, 'ascii');
  octal(header.reduce((sum, byte) => sum + byte, 0), 148, 7);
  header[154] = 0;
  return header;
}

const parents = new Set();
for (const path of contents) {
  for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) parents.add(parent);
}
const blocks = [];
for (const path of [...parents].sort()) {
  if (!lstatSync(path).isDirectory()) throw new Error('Expected a release directory: ' + path);
  blocks.push(tarHeader(path + '/', '5', 0o755, 0));
}
for (const path of contents.sort()) {
  if (!lstatSync(path).isFile()) throw new Error('Expected a regular release file: ' + path);
  const data = readFileSync(path);
  blocks.push(tarHeader(path, '0', path.endsWith('.sh') ? 0o755 : 0o644, data.length));
  blocks.push(data, Buffer.alloc((blockSize - data.length % blockSize) % blockSize));
}
blocks.push(Buffer.alloc(blockSize * 2));
const archive = gzipSync(Buffer.concat(blocks));
mkdirSync('dist', { recursive: true });
writeFileSync(file, archive);
const sha256 = createHash('sha256').update(archive).digest('hex');
writeFileSync(file + '.sha256', sha256 + '  ' + file.split('/').at(-1) + '\n');
console.log(file);
console.log(file + '.sha256');
