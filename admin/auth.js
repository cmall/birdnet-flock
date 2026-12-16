/**
 * Admin authentication: one password from the worker's .env, and a signed,
 * HttpOnly, SameSite=Strict session cookie. No user database, no dependency.
 *
 * The cookie is `<expiresAt>.<nonce>.<hmac>`; the HMAC key is
 * BIRD_ADMIN_SESSION_SECRET, or a random secret generated once and kept in
 * `<dataDir>/admin-session-secret` (mode 600). Deleting that file — or
 * changing the password — signs everyone out.
 * @module admin/auth
 */

import {createHash, createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';

export const COOKIE_NAME = 'birds_admin';
export const MIN_PASSWORD_LENGTH = 12;

/** @param {string} s */
const sha256 = (s) => createHash('sha256').update(s).digest();

/**
 * @param {string | undefined} configured
 * @param {string} dataDir
 */
async function loadSecret(configured, dataDir) {
  if (configured) return configured;
  const file = path.join(dataDir, 'admin-session-secret');
  try {
    const existing = (await fs.readFile(file, 'utf8')).trim();
    if (existing.length >= 32) return existing;
  } catch {
    /* create below */
  }
  const fresh = randomBytes(32).toString('hex');
  await fs.mkdir(dataDir, {recursive: true});
  await fs.writeFile(file, fresh, {mode: 0o600});
  return fresh;
}

/**
 * @param {{password: string, secret?: string, dataDir: string, sessionDays?: number}} opts
 */
export async function createAuth(opts) {
  if (!opts.password || opts.password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(
      `Set BIRD_ADMIN_PASSWORD in the worker's .env (at least ${MIN_PASSWORD_LENGTH} characters) before starting the admin site.`
    );
  }
  // The password is folded into the key, so changing it invalidates sessions.
  const key = sha256(`${await loadSecret(opts.secret, opts.dataDir)}:${opts.password}`);
  const passwordDigest = sha256(opts.password);
  const maxAgeSeconds = Math.max(1, opts.sessionDays ?? 14) * 86400;

  /** @param {string} payload */
  const mac = (payload) => createHmac('sha256', key).update(payload).digest('base64url');

  return {
    maxAgeSeconds,

    /** Constant-time password check. @param {unknown} input */
    checkPassword(input) {
      if (typeof input !== 'string' || input.length > 1024) return false;
      return timingSafeEqual(sha256(input), passwordDigest);
    },

    /** A new session token. */
    issue() {
      const payload = `${Date.now() + maxAgeSeconds * 1000}.${randomBytes(12).toString('base64url')}`;
      return `${payload}.${mac(payload)}`;
    },

    /** @param {string | undefined} token */
    verify(token) {
      if (!token) return false;
      const parts = token.split('.');
      if (parts.length !== 3) return false;
      const [exp, nonce, sig] = /** @type {[string, string, string]} */ (parts);
      const expected = Buffer.from(mac(`${exp}.${nonce}`));
      const given = Buffer.from(sig);
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
      return Number(exp) > Date.now();
    },
  };
}

/**
 * @param {string | undefined} header
 * @returns {Record<string, string>}
 */
export function parseCookies(header) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/**
 * Failed-login throttle: N failures per window per client.
 * @param {{max?: number, windowMs?: number}} [opts]
 */
export function createLoginThrottle(opts = {}) {
  const max = opts.max ?? 8;
  const windowMs = opts.windowMs ?? 15 * 60 * 1000;
  /** @type {Map<string, {count: number, resetAt: number}>} */
  const hits = new Map();
  return {
    /** @param {string} who */
    blocked(who) {
      const h = hits.get(who);
      if (!h) return false;
      if (h.resetAt < Date.now()) {
        hits.delete(who);
        return false;
      }
      return h.count >= max;
    },
    /** @param {string} who */
    fail(who) {
      const now = Date.now();
      const h = hits.get(who);
      if (!h || h.resetAt < now) hits.set(who, {count: 1, resetAt: now + windowMs});
      else h.count++;
      if (hits.size > 5000) hits.clear(); // keep memory bounded
    },
    /** @param {string} who */
    clear(who) {
      hits.delete(who);
    },
  };
}
