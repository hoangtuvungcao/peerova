import * as C from '../src/crypto.js';
// Shared test helpers: in-process app with a fresh database per test file.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle } from '../src/app.js';
import { openDatabase } from '../server/d1-shim.mjs';
import { connectSmtpNode } from '../server/smtp-node.mjs';
import { totpAt } from '../src/totp.js';
import { readFileSync } from 'node:fs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VECTOR = JSON.parse(readFileSync(path.join(ROOT, 'tools/test-vector.json'), 'utf8'));

export async function makeApp(extraEnv = {}) {
  const DB = await openDatabase({ file: ':memory:', schemaPath: path.join(ROOT, 'schema.sql') });
  const env = {
    DB,
    LICENSE_SIGNING_KEY: VECTOR.seed_b64url,
    ADMIN_EMAILS: 'admin@peerova.test, boss@peerova.test',
    PAYOS_CHECKSUM_KEY: 'payos-checksum-test',
    SEPAY_API_KEY: 'sepay-test-key',
    LEMONSQUEEZY_WEBHOOK_SECRET: 'ls-secret-test',
    BANK_ID: 'VCB', BANK_ACCOUNT: '0123456789', BANK_ACCOUNT_NAME: 'PEEROVA TEST',
    LEMONSQUEEZY_CHECKOUT_URL: 'https://peerova.lemonsqueezy.com/buy/variant-123',
    ...extraEnv,
  };
  const pending = [];
  /** Waits for background work (e.g. emails sent via waitUntil). */
  const flush = async () => { while (pending.length) await Promise.allSettled(pending.splice(0)); };
  let ipCounter = 1;
  const nextIp = () => `10.0.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

  async function call(method, p, { body, cookie, headers = {}, ip, raw } = {}) {
    const h = new Headers(headers);
    h.set('cf-connecting-ip', ip || nextIp());
    if (cookie) h.set('cookie', cookie);
    let payload;
    if (raw !== undefined) payload = raw;
    else if (body !== undefined) {
      payload = JSON.stringify(body);
      if (!h.has('content-type')) h.set('content-type', 'application/json');
    }
    const res = await handle(new Request('https://peerova.test' + p, { method, headers: h, body: payload }), env, { waitUntil: (pr) => pending.push(pr), connectSmtp: connectSmtpNode });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }

  // Cookie-session client (sends CSRF header like the browser JS does).
  function client() {
    let cookie = '';
    const c = async (method, p, opts = {}) => {
      const headers = { ...(opts.headers || {}) };
      if (method !== 'GET' && !opts.noCsrf) headers['x-peerova-csrf'] = '1';
      const r = await call(method, p, { ...opts, headers, cookie: opts.cookie ?? cookie });
      const sc = r.headers.get('set-cookie');
      if (sc) { const m = /peerova_session=([^;]*)/.exec(sc); cookie = m && m[1] ? `peerova_session=${m[1]}` : ''; }
      return r;
    };
    c.cookie = () => cookie;
    return c;
  }

  /** Verifies the user's email through the real endpoint (the emailed token is replaced by one we know). */
  async function verifyEmail(userId, emailAddr) {
    const token = 'test-verify-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    const now = Math.floor(Date.now() / 1000);
    await DB.prepare('INSERT INTO email_tokens (id, user_id, email, expires_at, used, created_at) VALUES (?, ?, ?, ?, 0, ?)')
      .bind(await C.sha256Hex(token), userId, emailAddr.toLowerCase(), now + 3600, now).run();
    const v = await call('POST', '/api/v1/auth/verify', { body: { token } });
    if (v.status !== 200) throw new Error('verify failed ' + JSON.stringify(v.data));
    return v.data;
  }

  async function signup(email, password = 'correct horse battery', { verify = true } = {}) {
    const u = client();
    const r = await u('POST', '/api/v1/auth/signup', { body: { email, password } });
    if (r.status !== 201) throw new Error('signup failed ' + JSON.stringify(r.data));
    if (!verify) return { u, key: null, licenseId: null, data: r.data, userId: r.data.user.id };
    const v = await verifyEmail(r.data.user.id, email);
    const me = await u('GET', '/api/v1/me');
    const data = { ...r.data, license: v.license, trial: v.trial, user: { ...r.data.user, ...me.data.user } };
    const out = { u, key: v.license.key, licenseId: v.license.license_id, data, userId: r.data.user.id };
    // Admins must have 2FA before the admin API answers: enrol automatically in tests.
    if (String(env.ADMIN_EMAILS || '').toLowerCase().split(',').map((x) => x.trim()).includes(email.toLowerCase())) out.totp = await enable2fa(u);
    return out;
  }

  /** Enrols TOTP for a logged-in client; returns { secret, recovery }. */
  async function enable2fa(u) {
    const st = await u('POST', '/api/v1/me/2fa/setup', { body: {} });
    if (st.status !== 200) throw new Error('2fa setup failed ' + JSON.stringify(st.data));
    const en = await u('POST', '/api/v1/me/2fa/enable', { body: { code: await totpAt(st.data.secret, Math.floor(Date.now() / 1000)) } });
    if (en.status !== 200) throw new Error('2fa enable failed ' + JSON.stringify(en.data));
    return { secret: st.data.secret, recovery: en.data.recovery_codes };
  }

  return { env, DB, call, client, signup, flush, enable2fa, verifyEmail };
}

export const mid = (n) => n.toString(16).padStart(32, 'a');

/** For tests against the HTTP adapter: verify email and return its permanent starter license. */
export async function verifyOverHttp(DB, base, email) {
  const u = await DB.prepare('SELECT id FROM users WHERE email = ?').bind(email.toLowerCase()).first();
  const token = 'test-verify-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  const now = Math.floor(Date.now() / 1000);
  await DB.prepare('INSERT INTO email_tokens (id, user_id, email, expires_at, used, created_at) VALUES (?, ?, ?, ?, 0, ?)')
    .bind(await C.sha256Hex(token), u.id, email.toLowerCase(), now + 3600, now).run();
  const r = await fetch(base + '/api/v1/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json', 'x-peerova-csrf': '1' }, body: JSON.stringify({ token }) });
  return (await r.json()).license;
}

/** A pending order issued before all plans became free; new checkout never creates these. */
export async function historicalOrder(app, buyer, { plan = 'indie', months = 1, currency = 'VND', amount } = {}) {
  const old = { indie: { VND: 49000, USD: 200 }, pro: { VND: 129000, USD: 500 }, studio: { VND: 399000, USD: 1600 } };
  const n = (await app.DB.prepare('SELECT COUNT(*) AS n FROM orders').first()).n;
  const code = String(80000000 + n);
  const total = amount ?? old[plan][currency] * (months === 12 ? 10 : months);
  await app.DB.prepare('INSERT INTO orders (code, user_id, license_id, plan, months, currency, amount, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(code, buyer.userId, buyer.licenseId, plan, months, currency, total, 'pending', Math.floor(Date.now() / 1000)).run();
  const response = await buyer.u('GET', `/api/v1/orders/${code}`);
  if (response.status !== 200) throw new Error('historical order failed ' + JSON.stringify(response.data));
  return response.data;
}
