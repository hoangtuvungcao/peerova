// TOTP (RFC 6238 / RFC 4226): SHA-1, 6 digits, 30 s steps, WebCrypto only.
// Secrets are stored encrypted with AES-GCM; the key is derived with HKDF from TOTP_KEY
// (or, if unset, from LICENSE_SIGNING_KEY with a distinct "info" label).
import { b64urlEncode, b64urlDecode, randomBytes, utf8 } from './crypto.js';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP = 30;

export function base32Encode(bytes) {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('bad base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

export const newSecret = () => base32Encode(randomBytes(20));

export async function hotp(secretB32, counter) {
  const key = await crypto.subtle.importKey('raw', base32Decode(secretB32), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new Uint8Array(8);
  let c = BigInt(counter);
  for (let i = 7; i >= 0; i--) { msg[i] = Number(c & 0xffn); c >>= 8n; }
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[h.length - 1] & 0x0f;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

export const totpAt = (secretB32, unixSeconds) => hotp(secretB32, Math.floor(unixSeconds / STEP));

/**
 * Verifies a 6-digit code with ±1 step tolerance. Returns the matched step number or -1.
 * Steps ≤ lastStep are rejected (replay protection).
 */
export async function verifyTotp(secretB32, code, now, lastStep = -1) {
  if (!/^\d{6}$/.test(String(code || ''))) return -1;
  const cur = Math.floor(now / STEP);
  for (const step of [cur, cur - 1, cur + 1]) {
    if (step <= lastStep) continue;
    if ((await hotp(secretB32, step)) === code) return step;
  }
  return -1;
}

export function otpauthUri(secretB32, account, issuer = 'Peerova') {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;
}

// ---------------------------------------------------------------- secret encryption (AES-GCM)
const keyCache = new Map();
async function aesKey(env) {
  const src = env.TOTP_KEY || env.LICENSE_SIGNING_KEY || '';
  if (!src) throw new Error('no key material for TOTP encryption');
  if (keyCache.has(src)) return keyCache.get(src);
  let ikm;
  try { ikm = b64urlDecode(String(src).trim()); } catch { ikm = utf8(String(src)); }
  const base = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: utf8('peerova/totp/v1'), info: utf8(env.TOTP_KEY ? 'totp-secret' : 'totp-secret-from-signing-key') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  keyCache.set(src, key);
  return key;
}
export async function encryptSecret(env, secretB32, aad) {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(aad) }, await aesKey(env), utf8(secretB32)));
  return `v1.${b64urlEncode(iv)}.${b64urlEncode(ct)}`;
}
export async function decryptSecret(env, blob, aad) {
  const [v, iv, ct] = String(blob).split('.');
  if (v !== 'v1') throw new Error('bad secret blob');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64urlDecode(iv), additionalData: utf8(aad) }, await aesKey(env), b64urlDecode(ct));
  return new TextDecoder().decode(pt);
}

/** 10 one-time recovery codes like "k7q2x-dm4pa". */
export function newRecoveryCodes(n = 10) {
  const alpha = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: n }, () => {
    const b = randomBytes(10);
    const s = Array.from(b, (x) => alpha[x % alpha.length]).join('');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
export const normalizeRecovery = (c) => String(c || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^(.{5})(.{5})$/, '$1-$2');
