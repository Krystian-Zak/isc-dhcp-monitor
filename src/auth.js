import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const kdf = { N: 2 ** 16, r: 8, p: 2, maxmem: 96 * 1024 ** 2 };
const sessionLife = 8 * 3600_000;
const csrfLife = 10 * 60_000;
const rateWindow = 10 * 60_000;
export const token = () => randomBytes(32).toString('base64url');
export const tokenHash = value => createHash('sha256').update(value).digest('hex');
const isToken = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(value);

function same(first, second) {
  if (typeof first !== 'string' || typeof second !== 'string') return false;
  const left = Buffer.from(first);
  const right = Buffer.from(second);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function validPassword(password) {
  return typeof password === 'string' && [...password].length >= 14 && Buffer.byteLength(password) <= 512 && !password.includes('\0');
}

export function validUsername(username) {
  return typeof username === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(username);
}

export async function passwordDigest(password) {
  if (!validPassword(password)) throw new Error('Password must contain at least 14 characters and at most 512 UTF-8 bytes');
  const salt = randomBytes(24);
  const hash = await derive(password, salt, 64, kdf);
  return ['scrypt-v1', salt.toString('hex'), hash.toString('hex')].join('$');
}

async function verifyPassword(password, digest) {
  if (!validPassword(password) || !/^scrypt-v1\$[a-f0-9]{48}\$[a-f0-9]{128}$/.test(digest ?? '')) return false;
  const [, salt, hash] = digest.split('$');
  const derived = await derive(password, Buffer.from(salt, 'hex'), 64, kdf);
  return timingSafeEqual(derived, Buffer.from(hash, 'hex'));
}

function readCookie(request, name) {
  const matches = (request.headers.cookie ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith(name + '='));
  return matches.length === 1 ? matches[0].slice(name.length + 1) : '';
}

function cookie(name, value, maxAge, secure) {
  return name + '=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + maxAge + (secure ? '; Secure' : '');
}

export class Auth {
  constructor(store, secure, now = Date.now) {
    this.store = store;
    this.secure = secure;
    this.now = now;
    this.secret = randomBytes(32);
    this.active = 0;
    this.attempts = new Map();
    this.sessionName = secure ? '__Host-dhcp-session' : 'dhcp-session';
    this.challengeName = secure ? '__Host-dhcp-login' : 'dhcp-login';
  }

  signature(value) {
    return createHmac('sha256', this.secret).update(value).digest('base64url');
  }

  challenge() {
    const body = this.now() + '.' + token();
    const value = body + '.' + this.signature(body);
    return { value, cookie: cookie(this.challengeName, value, csrfLife / 1000, this.secure) };
  }

  validChallenge(request, value) {
    if (typeof value !== 'string' || !/^\d{1,15}\.[a-zA-Z0-9_-]{43}\.[a-zA-Z0-9_-]{43}$/.test(value)) return false;
    const [issued, nonce, signature] = value.split('.');
    const elapsed = this.now() - Number(issued);
    return elapsed >= 0 && elapsed <= csrfLife && same(value, readCookie(request, this.challengeName)) && same(signature, this.signature(issued + '.' + nonce));
  }

  session(request) {
    const value = readCookie(request, this.sessionName);
    if (!isToken(value)) return null;
    const hash = tokenHash(value);
    const row = this.store.session(hash, this.now());
    return row ? { ...row, hash } : null;
  }

  validCsrf(session, value) { return isToken(value) && same(session?.csrf, value); }

  countAttempt(ip) {
    const now = this.now();
    for (const [key, record] of this.attempts) if (now >= record.until) this.attempts.delete(key);
    if (!this.attempts.has(ip) && this.attempts.size >= 4096) return false;
    const global = this.attempts.get('*') ?? { count: 0, until: now + rateWindow };
    const client = this.attempts.get(ip) ?? { count: 0, until: now + rateWindow };
    if (global.count >= 80 || client.count >= 8 || this.active >= 2) return false;
    global.count++;
    client.count++;
    this.attempts.set('*', global);
    this.attempts.set(ip, client);
    return true;
  }

  async login(ip, username, password, oldSession) {
    if (!this.countAttempt(ip)) return { code: 'rateLimited' };
    this.active++;
    try {
      const account = this.store.account();
      if (!account) return { code: 'setupRequired' };
      const valid = await verifyPassword(password, account.digest);
      if (!valid || !same(username, account.username)) return { code: 'invalidCredentials' };
      const session = token();
      const csrf = token();
      if (!this.store.createSession(tokenHash(session), csrf, this.now() + sessionLife, this.now(), account.digest)) return { code: 'invalidCredentials' };
      if (oldSession) this.store.revoke(oldSession.hash);
      this.attempts.delete(ip);
      return {
        csrf, cookies: [cookie(this.sessionName, session, sessionLife / 1000, this.secure), cookie(this.challengeName, '', 0, this.secure)],
      };
    } finally { this.active--; }
  }

  logout(session) {
    if (session) this.store.revoke(session.hash);
    return cookie(this.sessionName, '', 0, this.secure);
  }

  async change(ip, oldPassword, newPassword) {
    if (!validPassword(newPassword)) return 'passwordPolicy';
    if (!this.countAttempt(ip)) return 'rateLimited';
    this.active++;
    try {
      const account = this.store.account();
      if (!account || !await verifyPassword(oldPassword, account.digest)) return 'invalidCredentials';
      const digest = await passwordDigest(newPassword);
      try { this.store.setAccount(null, digest, { reset: true, previousDigest: account.digest }); }
      catch { return 'accountChanged'; }
      return null;
    } finally { this.active--; }
  }
}
