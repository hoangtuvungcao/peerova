// Crypto helpers: WebCrypto only (works on Cloudflare Workers, Node >= 20, Deno, Bun).
const enc = new TextEncoder();
const dec = new TextDecoder();

export const utf8 = (s) => enc.encode(s);
export const fromUtf8 = (b) => dec.decode(b);

export function b64urlEncode(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('bad base64url');
  const pad = str.length % 4;
  if (pad === 1) throw new Error('bad base64url');
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + (pad ? '='.repeat(4 - pad) : '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const toHex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
export function fromHex(h) {
  if (h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Error('bad hex');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}

export function randomBytes(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

export const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Random string over Crockford base32 (256 % 32 == 0 so no modulo bias). */
export function randomBase32(n) {
  const b = randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += CROCKFORD[b[i] & 31];
  return s;
}

export const randomId = (prefix, n = 16) => `${prefix}_${randomBase32(n).toLowerCase()}`;

export function randomToken(n = 32) {
  return b64urlEncode(randomBytes(n));
}

/** CONTRACT §1: PVA-XXXXX-XXXXX-XXXXX-XXXXX, Crockford base32 uppercase, 20 random chars. */
export function generateLicenseKey() {
  const r = randomBase32(20);
  return `PVA-${r.slice(0, 5)}-${r.slice(5, 10)}-${r.slice(10, 15)}-${r.slice(15, 20)}`;
}

const KEY_RE = /^PVA-[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/;

/** Normalise user input (case, whitespace, Crockford aliases). Returns null when malformed. */
export function normalizeLicenseKey(k) {
  if (typeof k !== 'string' || k.length > 64) return null;
  let s = k.trim().toUpperCase().replace(/\s+/g, '');
  if (!s.startsWith('PVA-')) return null; // only the current prefix is accepted
  s = 'PVA-' + s.slice(4).replace(/O/g, '0').replace(/[IL]/g, '1');
  return KEY_RE.test(s) ? s : null;
}

export async function sha256Hex(data) {
  const buf = typeof data === 'string' ? utf8(data) : data;
  return toHex(await crypto.subtle.digest('SHA-256', buf));
}

export async function hmacSha256(key, msg) {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? utf8(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, typeof msg === 'string' ? utf8(msg) : msg));
}

export async function hmacSha256Hex(key, msg) {
  return toHex(await hmacSha256(key, msg));
}

/** Constant-time string compare (length leak only). */
export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = utf8(a), bb = utf8(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

// ---------------- Passwords: PBKDF2-SHA256, 100k iterations (Workers maximum) ----------------
export const PBKDF2_ITER = 100000;

async function pbkdf2(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', utf8(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, 256));
}

/**
 * v2 (with pepper): PBKDF2-SHA256(100k) over HMAC-SHA256(pepper, password), per-user salt.
 *   "pbkdf2-sha256-v2$100000$<salt>$<hash>"
 * v1 (no pepper, legacy/dev): PBKDF2-SHA256(100k) over the password.
 *   "pbkdf2-sha256$100000$<salt>$<hash>"
 */
export function decodePepper(p) {
  if (!p) return null;
  try { const b = b64urlDecode(String(p).trim()); return b.length >= 32 ? b : null; } catch { return null; }
}
async function pepperInput(password, pepper) {
  return hmacSha256(pepper, utf8(password));
}
async function pbkdf2Bytes(input, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', input, 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, 256));
}

export async function hashPassword(password, pepper = null) {
  const salt = randomBytes(16);
  if (pepper) {
    const h = await pbkdf2Bytes(await pepperInput(password, pepper), salt, PBKDF2_ITER);
    return `pbkdf2-sha256-v2$${PBKDF2_ITER}$${b64urlEncode(salt)}$${b64urlEncode(h)}`;
  }
  const h = await pbkdf2(password, salt, PBKDF2_ITER);
  return `pbkdf2-sha256$${PBKDF2_ITER}$${b64urlEncode(salt)}$${b64urlEncode(h)}`;
}

/** Returns { ok, upgrade } — upgrade=true when a v1 hash verified and a pepper is available. */
export async function checkPassword(password, stored, pepper = null) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4) return { ok: false, upgrade: false };
  const iter = parseInt(parts[1], 10);
  if (!(iter > 0 && iter <= PBKDF2_ITER)) return { ok: false, upgrade: false };
  let salt;
  try { salt = b64urlDecode(parts[2]); } catch { return { ok: false, upgrade: false }; }
  if (parts[0] === 'pbkdf2-sha256-v2') {
    if (!pepper) return { ok: false, upgrade: false };
    const h = await pbkdf2Bytes(await pepperInput(password, pepper), salt, iter);
    return { ok: timingSafeEqual(b64urlEncode(h), parts[3]), upgrade: false };
  }
  if (parts[0] === 'pbkdf2-sha256') {
    const h = await pbkdf2(password, salt, iter);
    const ok = timingSafeEqual(b64urlEncode(h), parts[3]);
    return { ok, upgrade: ok && !!pepper };
  }
  return { ok: false, upgrade: false };
}

export async function verifyPassword(password, stored, pepper = null) {
  return (await checkPassword(password, stored, pepper)).ok;
}

// ---------------- Ed25519 lease signing (CONTRACT §2) ----------------
export const PKCS8_ED25519_PREFIX = fromHex('302e020100300506032b657004220420');

const keyCache = new Map();

// Standard WebCrypto name is "Ed25519"; very old Workers runtimes only knew "NODE-ED25519".
let ED_ALG = { name: 'Ed25519' };
async function importEd(format, data, extractable, usages) {
  try {
    return await crypto.subtle.importKey(format, data, ED_ALG, extractable, usages);
  } catch (e) {
    const alt = { name: 'NODE-ED25519', namedCurve: 'NODE-ED25519' };
    try {
      const k = await crypto.subtle.importKey(format, data, alt, extractable, usages);
      ED_ALG = alt;
      return k;
    } catch { throw e; }
  }
}
const edSignAlg = () => ({ name: ED_ALG.name });

/** seedB64: base64url 32-byte Ed25519 seed. Returns { privateKey, publicKey (CryptoKey), publicRaw (Uint8Array) }. */
export async function loadSigningKey(seedB64, publicB64 = '') {
  const cacheKey = seedB64 + '|' + publicB64;
  if (keyCache.has(cacheKey)) return keyCache.get(cacheKey);
  const seed = b64urlDecode(String(seedB64 || '').trim());
  if (seed.length !== 32) throw new Error('LICENSE_SIGNING_KEY must be a base64url 32-byte seed');
  const pkcs8 = new Uint8Array(48);
  pkcs8.set(PKCS8_ED25519_PREFIX, 0);
  pkcs8.set(seed, 16);
  const privateKey = await importEd('pkcs8', pkcs8, true, ['sign']);
  let publicRaw;
  if (publicB64) publicRaw = b64urlDecode(publicB64.trim());
  else {
    const jwk = await crypto.subtle.exportKey('jwk', privateKey);
    publicRaw = b64urlDecode(jwk.x);
  }
  const publicKey = await importEd('raw', publicRaw, true, ['verify']);
  const out = { privateKey, publicKey, publicRaw };
  keyCache.set(cacheKey, out);
  return out;
}

const LEASE_KEYS = ['v', 'lid', 'pid', 'plan', 'srv', 'ccu', 'mid', 'iat', 'exp'];
const LEASE_INT = new Set(['v', 'srv', 'ccu', 'iat', 'exp']);

/** Flat JSON with keys in contract order; integer fields forced to integers. */
export function leasePayloadJson(p) {
  const o = {};
  for (const k of LEASE_KEYS) {
    if (LEASE_INT.has(k)) {
      const n = Math.trunc(Number(p[k]));
      if (!Number.isSafeInteger(n)) throw new Error('lease field ' + k + ' must be an integer');
      o[k] = n;
    } else o[k] = String(p[k]);
  }
  // CONTRACT §7 (v2): optional server static public key, appended after the v1 keys.
  if (p.spk !== undefined && p.spk !== null && p.spk !== '') o.spk = String(p.spk);
  return JSON.stringify(o);
}

export async function signLease(keys, payload) {
  const head = 'pvl1.' + b64urlEncode(utf8(leasePayloadJson(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign(edSignAlg(), keys.privateKey, utf8(head)));
  return head + '.' + b64urlEncode(sig);
}

/** Returns parsed payload or null. Does NOT check exp/mid (caller decides). */
export async function verifyLease(publicKey, token) {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'pvl1') return null;
  try {
    const sig = b64urlDecode(parts[2]);
    if (sig.length !== 64) return null;
    const ok = await crypto.subtle.verify(edSignAlg(), publicKey, sig, utf8(parts[0] + '.' + parts[1]));
    if (!ok) return null;
    const p = JSON.parse(fromUtf8(b64urlDecode(parts[1])));
    return p && typeof p === 'object' && !Array.isArray(p) ? p : null;
  } catch {
    return null;
  }
}
