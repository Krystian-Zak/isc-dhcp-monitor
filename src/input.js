import { closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs';

export class ResourceAccessError extends Error {}

export function resourceFailure(error, resource) {
  const code = error.code === 'ERR_SQLITE_ERROR' ?
    ({ 8: 'SQLITE_READONLY', 14: 'SQLITE_CANTOPEN' })[error.errcode & 0xff] ?? error.code : error.code;
  if (!['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR', 'SQLITE_READONLY', 'SQLITE_CANTOPEN'].includes(code)) return error;
  return new ResourceAccessError('Cannot access ' + resource + ' (' + code + '). Check the service UID/GID, file permissions and parent-directory access.', { cause: error });
}

export function withResource(resource, operation) {
  try { return operation(); }
  catch (error) { throw resourceFailure(error, resource); }
}

export function fileSignature(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs ?? stat.mtimeMs, stat.ctimeNs ?? stat.ctimeMs].join(':');
}

export function inputSignature(path) {
  try { return fileSignature(statSync(path, { bigint: true })); }
  catch (error) { return error.code ?? 'unreadable'; }
}

export function openInput(path) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    if (!stat.isFile()) throw new Error('Input is not a regular file');
    return { file, stat };
  } catch (error) {
    closeSync(file);
    throw error;
  }
}

export function readBytes(file, offset, length) {
  const buffer = Buffer.alloc(length);
  let total = 0;
  while (total < length) {
    const count = readSync(file, buffer, total, length - total, offset + total);
    if (!count) break;
    total += count;
  }
  return buffer.subarray(0, total);
}

export function readInput(path, maxBytes, cached, parse = text => text) {
  const { file } = openInput(path);
  try {
    const stat = fstatSync(file, { bigint: true });
    if (stat.size > maxBytes) throw new Error('Input exceeds configured size limit');
    const size = Number(stat.size);
    const signature = fileSignature(stat);
    if (signature === cached?.signature) return cached;
    const text = readBytes(file, 0, size);
    if (text.length !== size || signature !== fileSignature(fstatSync(file, { bigint: true }))) {
      throw new Error('Input changed during read');
    }
    return { text: parse(text.toString('utf8')), modified: Number(stat.mtimeNs) / 1e6, signature };
  } finally { closeSync(file); }
}

export function inputError(error) {
  switch (error.code) {
    case 'ENOENT': return 'missingInput';
    case 'EACCES':
    case 'EPERM': return 'permissionDenied';
    default: return 'inputUnreadable';
  }
}
