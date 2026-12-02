// Peerova license authority — portable API.
// export handle(request, env) using only Request/Response/WebCrypto + a D1-compatible env.DB.
// Runs on Cloudflare Pages Functions (functions/api/[[path]].js) and on Node (server/node-server.mjs).
//
// SQL note: queries intentionally stay inside a small SQLite subset (no JOIN / GROUP BY /
// sub-queries) so the in-memory fallback DB used for tests on old Node can execute them.

import * as C from './crypto.js';
import { getPlans, mergePlans, applyFreePricing, sanitizePlanEdit, mergePlanEdits, ALLOWED_MONTHS, orderAmount, monthsToDays, FREE_EXPIRES_AT } from './plans.js';
import { mailConfig, mailConfigured, sendMail } from './mail.js';
import { templates } from './emails.js';
import * as TOTP from './totp.js';
import * as PAY from './paysettings.js';

const DAY = 86400;
const LEASE_TTL = 7 * DAY;          // CONTRACT: exp = now + 7 days (offline grace)
const RENEW_AFTER = 6 * 3600;       // CONTRACT: core renews every 6 h
const ACTIVATION_WINDOW = 8 * DAY;  // CONTRACT: distinct mid seen in last 8 days
const SESSION_TTL = 30 * DAY;      // absolute session lifetime
const SESSION_IDLE = 7 * DAY;      // idle timeout
const CHALLENGE_TTL = 5 * 60;      // second login step
const TOTP_MAX_FAILS = 5, TOTP_LOCK = 15 * 60;
const COOKIE = 'peerova_session';
const MAX_BODY = 64 * 1024;

class HttpError extends Error {
  constructor(status, code, extra = {}, headers = {}) {
    super(code);
    this.status = status; this.code = code; this.extra = extra; this.headers = headers;
  }
}
const fail = (status, code, extra, headers) => { throw new HttpError(status, code, extra, headers); };

function json(data, status = 200, headers = {}) {
  return new Response(data === null ? null : JSON.stringify(data), {
    status,
    headers: {
      ...(data === null ? {} : { 'content-type': 'application/json; charset=utf-8' }),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'strict-transport-security': 'max-age=31536000; includeSubDomains',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'x-frame-options': 'DENY',
      'cross-origin-opener-policy': 'same-origin',
      'x-robots-tag': 'noindex',
      ...headers,
    },
  });
}

const lim = (env, name, def) => {
  const n = parseInt(env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : def;
};
const str = (v, max) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const int = (v, min = 0, max = 1e9) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
};

// ------------------------------------------------------------------ routing
const routes = [];
function route(method, path, fn, opts = {}) {
  const keys = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  routes.push({ method, re, keys, fn, opts });
}

export async function handle(request, env, ctx = {}) {
  const url = new URL(request.url);
  const c = {
    request, env, url, db: env.DB, waitUntil: ctx.waitUntil ? ctx.waitUntil.bind(ctx) : () => {},
    now: Math.floor(Date.now() / 1000),
    ip: request.headers.get('cf-connecting-ip') || '0.0.0.0',
    params: {}, user: null,
    connectSmtp: ctx.connectSmtp || null,
  };
  try {
    if (!env.DB) { console.error('peerova: DB binding missing'); fail(500, 'internal'); }
    const method = request.method.toUpperCase();
    let matched = null, methodMismatch = false;
    for (const r of routes) {
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      if (r.method !== method && !(method === 'HEAD' && r.method === 'GET')) { methodMismatch = true; continue; }
      matched = r;
      r.keys.forEach((k, i) => { c.params[k] = decodeURIComponent(m[i + 1]); });
      break;
    }
    // Unknown route and wrong method look identical (no route discovery).
    if (!matched) fail(404, 'not_found');
    void methodMismatch;
    const { auth, csrf } = matched.opts;
    if ((auth || csrf) && method !== 'GET' && method !== 'HEAD') checkCsrf(c);
    if (auth) {
      c.user = await currentUser(c);
      // Admin API is invisible to everyone else: 404 for anonymous and non-admin users alike.
      // Admin API is invisible unless the caller is an admin WITH 2FA enabled (CONTRACT: admins must use 2FA).
      if (auth === 'admin' && (!c.user || !c.user.is_admin || !c.user.twofa)) fail(404, 'not_found');
      if (!c.user) fail(401, 'unauthorized');
    }
    return await matched.fn(c);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.code, ...e.extra }, e.status, e.headers);
    console.error('peerova api error', e && e.stack || e);
    return json({ error: 'internal' }, 500);
  }
}

// ------------------------------------------------------------------ request helpers
async function readText(c) {
  const t = await c.request.text();
  if (t.length > MAX_BODY) fail(413, 'too_large');
  return t;
}
async function readJson(c) {
  const t = await readText(c);
  if (!t) return {};
  let v;
  try { v = JSON.parse(t); } catch { fail(400, 'bad_json'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(400, 'bad_json');
  return v;
}

/** Cookie-authenticated mutations: JSON content type + custom header + same origin. */
function checkCsrf(c) {
  const h = c.request.headers;
  const ct = (h.get('content-type') || '').toLowerCase();
  if (!ct.startsWith('application/json')) fail(415, 'json_required');
  if (h.get('x-peerova-csrf') !== '1') fail(403, 'csrf');
  const origin = h.get('origin');
  if (origin && origin !== c.url.origin) fail(403, 'csrf');
  if ((h.get('sec-fetch-site') || '') === 'cross-site') fail(403, 'csrf');
}

function getCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

function sessionCookie(c, token, maxAge) {
  const secure = c.env.COOKIE_SECURE === '0' ? '' : '; Secure';
  return `${COOKIE}=${token}; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=${maxAge}`;
}

/** True once the user's current email address was confirmed through a verification link. */
async function isVerified(c, u) {
  const v = await c.db.prepare('SELECT email FROM email_verified WHERE user_id = ?').bind(u.id).first();
  return !!v && String(v.email).toLowerCase() === String(u.email).toLowerCase();
}
const requireVerified = (c) => { if (!c.user || !c.user.email_verified) fail(403, 'email_unverified'); };
const VERIFY_TTL = 24 * 3600;
async function sendVerification(c, user) {
  const token = C.randomToken(32);
  await c.db.prepare('INSERT INTO email_tokens (id, user_id, email, expires_at, used, created_at) VALUES (?, ?, ?, ?, 0, ?)')
    .bind(await C.sha256Hex(token), user.id, user.email, c.now + VERIFY_TTL, c.now).run();
  mailLater(c, user.email, 'verify', { link: `${siteUrl(c)}/verify?token=${token}`, hours: VERIFY_TTL / 3600 });
}

const isAdminEmail = (env, email) =>
  String(env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).includes(String(email).toLowerCase());

async function currentUser(c) {
  const tok = getCookie(c.request, COOKIE);
  if (!tok || tok.length > 100) return null;
  const sid = await C.sha256Hex(tok);
  const s = await c.db.prepare('SELECT user_id, expires_at, last_seen FROM sessions WHERE id = ?').bind(sid).first();
  if (!s || s.expires_at <= c.now || (s.last_seen && s.last_seen < c.now - SESSION_IDLE)) return null;
  const u = await c.db.prepare('SELECT id, email, name, disabled, created_at FROM users WHERE id = ?').bind(s.user_id).first();
  if (!u || u.disabled) return null;
  c.sid = sid;
  if (!s.last_seen || s.last_seen < c.now - 300) await c.db.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?').bind(c.now, sid).run();
  const t = await c.db.prepare('SELECT enabled FROM user_totp WHERE user_id = ?').bind(u.id).first();
  const verified = await isVerified(c, u);
  // ADMIN_EMAILS only counts for a verified address (anyone can sign up with any email).
  return { id: u.id, email: u.email, name: u.name, created_at: u.created_at, is_admin: verified && isAdminEmail(c.env, u.email), twofa: !!(t && t.enabled), email_verified: verified };
}

/** Fixed one-minute window counter in D1. Throws 429 when over limit. */
async function rateLimit(c, bucket, subject, limit) {
  const win = Math.floor(c.now / 60);
  const k = `${bucket}:${subject}`;
  const row = await c.db.prepare('SELECT win, n FROM rate_limits WHERE k = ?').bind(k).first();
  if (!row) {
    const r = await c.db.prepare('INSERT OR IGNORE INTO rate_limits (k, win, n) VALUES (?, ?, 1)').bind(k, win).run();
    if (!r.meta.changes) await c.db.prepare('UPDATE rate_limits SET n = n + 1 WHERE k = ?').bind(k).run();
    return;
  }
  if (row.win !== win) {
    await c.db.prepare('UPDATE rate_limits SET win = ?, n = 1 WHERE k = ?').bind(win, k).run();
    return;
  }
  if (row.n >= limit) fail(429, 'rate_limited', {}, { 'retry-after': String(60 - (c.now % 60)) });
  await c.db.prepare('UPDATE rate_limits SET n = n + 1 WHERE k = ?').bind(k).run();
}

// Sensitive admin actions also email every admin (security alert).
const ADMIN_ALERT = /^admin\.(license\.(create|extend|revoke|restore|set_plan|set_limits)|plans\.(update|reset)|payment\.update|site\.update|project\.(delete|rename)|order\.refund|user\.(suspend|delete|reset_link))$|^payment\.applied$/;

async function audit(c, action, target = '', detail = '', actor) {
  const who = actor || (c.user ? c.user.email : '');
  await c.db.prepare('INSERT INTO audit_log (ts, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(c.now, who, action, String(target), typeof detail === 'string' ? detail : JSON.stringify(detail))
    .run();
  if (ADMIN_ALERT.test(action) && !String(who).startsWith('system:')) {
    for (const to of String(c.env.ADMIN_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) {
      mailLater(c, to, 'adminAction', { actor: who, action, target: String(target), when: c.now });
    }
  }
}

// ------------------------------------------------------------------ email (SMTP via the owner's mailbox)
const siteUrl = (c) => String(c.env.SITE_URL || (c.url ? c.url.origin : '')).replace(/\/+$/, '');
const mailReady = (c) => mailConfigured(c.env) && !!c.connectSmtp;
async function sendTemplate(c, to, name, data = {}) {
  const t = templates[name]({ site: siteUrl(c), ...data });
  return sendMail(mailConfig(c.env), c.connectSmtp, { to, ...t });
}
/** Fire-and-forget (waitUntil); never throws, never logs secrets (mail.js masks them). */
function mailLater(c, to, name, data) {
  if (!mailReady(c) || !to) return;
  c.waitUntil(sendTemplate(c, to, name, data).catch((e) => console.error('mail failed:', name, e && e.code, e && e.message)));
}

async function signingKeys(env) {
  if (!env.LICENSE_SIGNING_KEY) { console.error('peerova: LICENSE_SIGNING_KEY missing'); fail(503, 'unavailable'); }
  return C.loadSigningKey(env.LICENSE_SIGNING_KEY, env.LICENSE_PUBLIC_KEY || '');
}

/** Plans = CONTRACT defaults <- env PLANS_JSON <- admin edits stored in settings('plans'). Cached per request. */
// Admin-editable site info (app_settings 'site.<field>'), env fallback.
export const SITE_FIELDS = {
  contact_email: 'CONTACT_EMAIL', support_url: 'SUPPORT_URL',
  seller_name: 'INVOICE_SELLER_NAME', seller_address: 'INVOICE_SELLER_ADDRESS', seller_tax_id: 'INVOICE_SELLER_TAX_ID',
  seller_phone: 'INVOICE_SELLER_PHONE', seller_website: 'INVOICE_SELLER_WEBSITE',
};
async function siteInfo(c) {
  if (c._site) return c._site;
  let rows = [];
  try { rows = ((await c.db.prepare('SELECT k, v, updated_at, updated_by FROM app_settings').all()).results || []).filter((r) => String(r.k).startsWith('site.')); } catch { rows = []; }
  const db = Object.fromEntries(rows.map((r) => [r.k.slice(5), r]));
  const out = { _src: {}, _meta: { updated_at: 0, updated_by: '' } };
  for (const [f, envName] of Object.entries(SITE_FIELDS)) {
    if (db[f]) { out[f] = String(db[f].v); out._src[f] = 'db'; if (db[f].updated_at > out._meta.updated_at) out._meta = { updated_at: db[f].updated_at, updated_by: db[f].updated_by || '' }; }
    else { out[f] = String((c.env && c.env[envName]) || ''); out._src[f] = out[f] ? 'env' : ''; }
  }
  c._site = out;
  return out;
}

async function plansFor(c) {
  if (c._plans) return c._plans;
  let stored = null;
  const row = await c.db.prepare("SELECT v FROM settings WHERE k = 'plans'").first();
  if (row) { try { stored = JSON.parse(row.v); } catch { stored = null; } }
  c._plans = applyFreePricing(mergePlans(getPlans(c.env), stored));
  return c._plans;
}

const placeholders = (n) => new Array(n).fill('?').join(', ');

// ------------------------------------------------------------------ licenses
async function createLicense(c, { userId, projectId, plan, days, srv, ccu, note = '', permanent = false }) {
  const plans = (await plansFor(c));
  const p = plans[plan] || plans.none;
  const key = C.generateLicenseKey();
  const id = C.randomId('lic');
  const expires = permanent ? FREE_EXPIRES_AT : days > 0 ? c.now + days * DAY : c.now;
  await c.db.prepare(
    'INSERT INTO licenses (id, project_id, user_id, key_hash, key_hint, plan, srv, ccu, status, expires_at, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(id, projectId, userId, await C.sha256Hex(key), key.slice(-5), plan, srv ?? p.srv, ccu ?? p.ccu, 'active', expires, note, c.now, c.now).run();
  return { id, key, plan, expires_at: expires };
}

async function createProject(c, userId, name) {
  const id = C.randomId('prj');
  await c.db.prepare('INSERT INTO projects (id, user_id, name, created_at) VALUES (?, ?, ?, ?)').bind(id, userId, name, c.now).run();
  return { id, name, created_at: c.now };
}

function publicLicense(l, activeCount = 0) {
  return {
    id: l.id, project_id: l.project_id, key_hint: l.key_hint, plan: l.plan, srv: l.srv, ccu: l.ccu,
    status: l.status, expires_at: l.expires_at, created_at: l.created_at, note: l.note || '', active_servers: activeCount,
  };
}

async function ownedLicense(c, id) {
  const l = await c.db.prepare('SELECT * FROM licenses WHERE id = ?').bind(id).first();
  if (!l || l.user_id !== c.user.id) fail(404, 'not_found');
  return l;
}

// ================================================================== PUBLIC API
route('GET', '/api/v1/health', async () => json({ ok: true }));

route('GET', '/api/v1/pubkey', async (c) => {
  const k = await signingKeys(c.env);
  return json({ alg: 'Ed25519', key: C.b64urlEncode(k.publicRaw) }, 200, { 'cache-control': 'public, max-age=3600' });
});

route('POST', '/api/v1/lease', async (c) => {
  const b = await readJson(c);
  await rateLimit(c, 'lease-ip', c.ip, lim(c.env, 'RL_LEASE_IP', 60));
  const mid = str(b.mid, 200);
  if (!/^[0-9a-fA-F]{8,128}$/.test(mid)) fail(400, 'bad_mid');
  const key = C.normalizeLicenseKey(b.key);
  if (!key) fail(403, 'invalid_key');
  // CONTRACT §7: optional spk (b64url 32-byte server static public key) and supernode announce.
  let spk = '';
  if (b.spk !== undefined && b.spk !== null && b.spk !== '') {
    spk = str(b.spk, 64);
    let raw = null;
    try { raw = C.b64urlDecode(spk); } catch { raw = null; }
    if (!raw || raw.length !== 32) fail(400, 'bad_spk');
  }
  let supernode = '';
  if (b.supernode !== undefined && b.supernode !== null && b.supernode !== '') {
    supernode = normalizeSupernodeAddr(b.supernode);
    if (!supernode) fail(400, 'bad_supernode');
  }
  const keyHash = await C.sha256Hex(key);
  await rateLimit(c, 'lease-key', keyHash.slice(0, 32), lim(c.env, 'RL_LEASE_KEY', 20));

  const lic = await c.db.prepare('SELECT * FROM licenses WHERE key_hash = ?').bind(keyHash).first();
  if (!lic) fail(403, 'invalid_key');
  if (lic.status === 'revoked') fail(403, 'revoked');
  if (lic.expires_at <= c.now) fail(403, 'expired');

  const act = await c.db.prepare('SELECT id, revoked, last_seen FROM activations WHERE license_id = ? AND mid = ?').bind(lic.id, mid).first();
  if (act && act.revoked) fail(403, 'revoked');
  const since = c.now - ACTIVATION_WINDOW;
  if (!act || act.last_seen < since) {
    const row = await c.db.prepare('SELECT COUNT(*) AS n FROM activations WHERE license_id = ? AND revoked = 0 AND last_seen >= ? AND mid != ?')
      .bind(lic.id, since, mid).first();
    if ((row ? row.n : 0) + 1 > lic.srv) fail(403, 'server_limit');
  }

  const hostname = str(b.hostname, 128), version = str(b.version, 32);
  if (act) {
    await c.db.prepare('UPDATE activations SET last_seen = ?, hostname = ?, version = ?, ip = ? WHERE id = ?').bind(c.now, hostname, version, c.ip, act.id).run();
  } else {
    await c.db.prepare('INSERT OR IGNORE INTO activations (license_id, mid, hostname, version, ip, first_seen, last_seen, revoked) VALUES (?, ?, ?, ?, ?, ?, ?, 0)')
      .bind(lic.id, mid, hostname, version, c.ip, c.now, c.now).run();
  }
  const exp = c.now + LEASE_TTL;
  await c.db.prepare('INSERT INTO leases (license_id, mid, iat, exp, ip) VALUES (?, ?, ?, ?, ?)').bind(lic.id, mid, c.now, exp, c.ip).run();

  if (supernode && SUPERNODE_PLANS(lic.plan)) {
    const r = await c.db.prepare('UPDATE supernodes SET addr = ?, last_seen = ? WHERE license_id = ? AND mid = ?').bind(supernode, c.now, lic.id, mid).run();
    if (!r.meta.changes) {
      await c.db.prepare('INSERT OR IGNORE INTO supernodes (license_id, mid, addr, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)').bind(lic.id, mid, supernode, c.now, c.now).run();
    }
  }
  const lease = await C.signLease(await signingKeys(c.env), {
    v: 1, lid: lic.id, pid: lic.project_id, plan: lic.plan, srv: lic.srv, ccu: lic.ccu, mid, iat: c.now, exp, ...(spk ? { spk } : {}),
  });
  return json({ lease, exp, renew_after: c.now + RENEW_AFTER });
});

// ------------------------------------------------------------------ supernodes (CONTRACT §7)
const SUPERNODE_WINDOW = 30 * 60;
const SUPERNODE_PLANS = (plan) => plan !== 'trial' && plan !== 'none' && plan !== 'dev';

/** Accepts "a.b.c.d:port" or "[ipv6]:port" with a public-looking address; returns canonical string or ''. */
export function normalizeSupernodeAddr(v) {
  const s = str(v, 80).trim();
  let host, port;
  let m = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(s);
  if (m) {
    const o = m[1].split('.').map(Number);
    if (o.some((x) => x > 255)) return '';
    const [a, b2] = o;
    if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b2 === 254) || (a === 172 && b2 >= 16 && b2 <= 31) || (a === 192 && b2 === 168) || (a === 100 && b2 >= 64 && b2 <= 127)) return '';
    host = o.join('.'); port = +m[2];
  } else if ((m = /^\[([0-9a-fA-F:]{2,39})\]:(\d{1,5})$/.exec(s))) {
    const h = m[1].toLowerCase();
    if (!h.includes(':') || h === '::' || h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || /^ff/.test(h)) return '';
    host = `[${h}]`; port = +m[2];
  } else return '';
  if (!(port >= 1 && port <= 65535)) return '';
  return `${host}:${port}`;
}

/** Most recent first, distinct addresses, only valid / non-revoked / paid licenses. */
async function liveSupernodes(c, limit = 32) {
  const rows = (await c.db.prepare('SELECT license_id, addr, last_seen FROM supernodes WHERE last_seen >= ? ORDER BY last_seen DESC LIMIT 1000')
    .bind(c.now - SUPERNODE_WINDOW).all()).results;
  if (!rows.length) return [];
  const ids = [...new Set(rows.map((r) => r.license_id))];
  const ok = new Set();
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    const ls = (await c.db.prepare(`SELECT id, plan, status, expires_at FROM licenses WHERE id IN (${placeholders(part.length)})`).bind(...part).all()).results;
    for (const l of ls) if (l.status === 'active' && l.expires_at > c.now && SUPERNODE_PLANS(l.plan)) ok.add(l.id);
  }
  const out = [];
  for (const r of rows) {
    if (ok.has(r.license_id) && !out.includes(r.addr)) out.push(r.addr);
    if (out.length >= limit) break;
  }
  return out;
}

// ------------------------------------------------------------------ CONTRACT §11: lease-gated service
/** Reads `Authorization: Lease <token>`; returns the verified payload if the license is currently valid, else null. */
async function leaseFromAuth(c) {
  const m = /^Lease\s+(\S{10,4096})$/i.exec((c.request.headers.get('authorization') || '').trim());
  if (!m || !c.env.LICENSE_SIGNING_KEY) return null;
  const keys = await signingKeys(c.env);
  const p = await C.verifyLease(keys.publicKey, m[1]);
  if (!p || !p.lid || !(Number(p.exp) > c.now)) return null;
  const l = await c.db.prepare('SELECT status, expires_at FROM licenses WHERE id = ?').bind(String(p.lid)).first();
  if (!l || l.status !== 'active' || !(l.expires_at > c.now)) return null;
  return p;
}

// ------------------------------------------------------------------ last-resort relay (CONTRACT §12)
export { RELAY_LIMITS } from './relay-limits.js';

/**
 * Checks a relay WebSocket request: GET /api/v1/relay/<room>?role=s|c&lane=0..3 with
 * `Upgrade: websocket`. The server side may send `Authorization: Lease …`; a valid lease
 * makes the room "licensed", otherwise it is a "dev" room with small limits.
 * Returns { room, role, lane, tier } or { status, error }. Shared by every deployment
 * target (Cloudflare Durable Object, Node/VPS).
 */
export async function relayAuthorize(request, env) {
  const url = new URL(request.url);
  const m = /^\/api\/v1\/relay\/([0-9a-f]{32})\/?$/.exec(url.pathname);
  if (!m) return { status: 404, error: 'not_found' };
  if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return { status: 426, error: 'websocket_required' };
  const role = url.searchParams.get('role');
  const lane = Number(url.searchParams.get('lane') || 0);
  if (!['s', 'c'].includes(role) || !Number.isInteger(lane) || lane < 0 || lane > 3) return { status: 400, error: 'bad_request' };
  let tier = 'dev';
  if (role === 's' && env.DB) {
    const c = { request, env, db: env.DB, now: Math.floor(Date.now() / 1000) };
    try { if (await leaseFromAuth(c)) tier = 'licensed'; } catch { /* stay dev */ }
  }
  return { room: m[1], role, lane, tier };
}

/** Adds `add` to a fixed-window counter (window `winSec`) and returns the new total. */
async function windowCount(c, key, winSec, add = 1) {
  const win = Math.floor(c.now / winSec);
  const row = await c.db.prepare('SELECT win, n FROM rate_limits WHERE k = ?').bind(key).first();
  if (!row || row.win !== win) {
    if (!row) await c.db.prepare('INSERT OR IGNORE INTO rate_limits (k, win, n) VALUES (?, ?, ?)').bind(key, win, add).run();
    else await c.db.prepare('UPDATE rate_limits SET win = ?, n = ? WHERE k = ?').bind(win, add, key).run();
    return add;
  }
  await c.db.prepare('UPDATE rate_limits SET n = n + ? WHERE k = ?').bind(add, key).run();
  return row.n + add;
}
async function windowPeek(c, key, winSec) {
  const row = await c.db.prepare('SELECT win, n FROM rate_limits WHERE k = ?').bind(key).first();
  return row && row.win === Math.floor(c.now / winSec) ? row.n : 0;
}
const DEV_RDV_PER_MIN = 3, DEV_LOBBY_MAX = 3, DEV_RESOLVE_PER_HOUR = 10, DEV_LOBBIES_PER_APP = 5;

// ------------------------------------------------------------------ rendezvous (CONTRACT §8)
// The website only exchanges addresses at connection start; data always flows peer-to-peer.
const RDV_TTL = 30;
const RDV_MAX_PENDING = 64;
/**
 * Seconds between server polls, sent back as `poll` (env RDV_POLL_SECS, 1..10, default 5). Short polling keeps every
 * request a few ms of CPU (Workers Free allows 10 ms); clients still connect at once over the relay meanwhile.
 */
const rdvPollSecs = (env) => Math.max(1, Math.min(10, Math.trunc(Number(env.RDV_POLL_SECS)) || 5));
/** Rewrite an unchanged server entry / poll binding only this often (s), so idle polls cost no D1 writes. */
const RDV_REFRESH = 10, RDV_BIND_REFRESH = 30;

/** "a.b.c.d:port" or "[v6]:port" (private/LAN addresses allowed here). Returns canonical string or ''. */
export function normalizeEndpoint(v) {
  if (typeof v !== 'string' || v.length > 64) return '';
  let m = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(v.trim());
  let host;
  if (m) {
    const o = m[1].split('.').map(Number);
    if (o.some((x) => x > 255)) return '';
    host = o.join('.');
  } else if ((m = /^\[([0-9a-fA-F:.]{2,45})\]:(\d{1,5})$/.exec(v.trim()))) {
    const h = m[1].toLowerCase();
    if (!h.includes(':') || (h.match(/::/g) || []).length > 1 || h.split(':').some((g) => g.length > 4 && !g.includes('.'))) return '';
    host = `[${h}]`;
  } else return '';
  const port = Number(m[2]);
  return port >= 1 && port <= 65535 ? `${host}:${port}` : '';
}

function rdvInput(b, { needSession = false } = {}) {
  const sid = typeof b.sid === 'string' ? b.sid : '';
  let raw = null;
  try { raw = sid.length <= 64 ? C.b64urlDecode(sid) : null; } catch { raw = null; }
  if (!raw || raw.length !== 32) fail(400, 'bad_sid');
  const port = b.port;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) fail(400, 'bad_port');
  const list = (v, name) => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > 8) fail(400, `bad_${name}`);
    return v.map((e) => { const n = normalizeEndpoint(e); if (!n) fail(400, `bad_${name}`); return n; });
  };
  const out = { sid, port, lan: list(b.lan, 'lan'), v6: list(b.v6, 'v6') };
  if (out.v6.some((e) => !e.startsWith('['))) fail(400, 'bad_v6');
  if (needSession) {
    const session = typeof b.session === 'string' ? b.session.toLowerCase() : '';
    if (!/^[0-9a-f]{1,16}$/.test(session)) fail(400, 'bad_session');
    out.session = session;
  }
  return out;
}
const parseList = (t) => { try { const v = JSON.parse(t); return Array.isArray(v) ? v : []; } catch { return []; } };

/** Optional runtime relay base URL (CONTRACT §12) — lets the relay move without rebuilding clients. */
// RELAY_URL may list several relays ("https://a,https://b"): clients race them and fail over.
const relayField = (c) => {
  const list = String(c.env.RELAY_URL || '').split(/[\s,]+/)
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter((u) => /^https?:\/\/[^\s,]+$/i.test(u))
    .slice(0, 8);
  return list.length ? { relay: list.join(',') } : {};
};
/**
 * Longest long-poll `wait` honoured (s, env RDV_MAX_WAIT, 0..25). Default 0 = long-polling off: a waiting request
 * re-queries D1 every tick, which costs ~30 ms CPU and trips the Workers Free CPU limit. Enable on a paid plan.
 */
const rdvMaxWait = (env) => Math.max(0, Math.min(25, Math.trunc(Number(env.RDV_MAX_WAIT)) || 0));
/** Long-poll DB check interval (ms): how late a waiting server can learn about a new client (env RDV_TICK_MS). */
const rdvTick = (env) => Math.max(50, Math.min(1000, Number(env.RDV_TICK_MS) || 250));
/** Synchronised punching: both sides get the same `punch_at` (ms, website clock) a little after the server's
 * next long-poll check, plus `now` (ms) so each side can map it onto its own clock. */
const RDV_PUNCH_LEAD_MS = 150;
const NAT_HINTS = new Set(['easy', 'seq', 'hard']);
const natHint = (v) => (typeof v === 'string' && NAT_HINTS.has(v) ? v : '');
/** Per-request extras (`x` column, JSON): {at, nat, peer_nat}. Websites whose DB lacks the column still work. */
function rdvExtras(raw) {
  try { const v = JSON.parse(raw || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const RDV_OWNER_TTL = 24 * 3600, RDV_TOK_TTL = 120;
/**
 * Anti-impersonation for rendezvous polls (CONTRACT §8.4). Returns the poll token to send back (non-owner polls)
 * or '' (owner polls). Throws 401 when the caller may not poll as `sid`:
 *  - a sid polled with a licensed lease whose spk == sid within 24 h only accepts such leases;
 *  - otherwise the first poller gets a random token; while it is fresh (< 2 min since the last poll) other pollers
 *    without it are rejected. Old servers that never send `tok` still get the first poll after the token expires.
 */
async function rdvBind(c, sid, ownerLease, tokIn) {
  const row = await c.db.prepare('SELECT lid, owner_ts, tok_hash, tok_ts FROM rdv_bind WHERE sid = ?').bind(sid).first();
  const save = async (f) => {
    if (row) await c.db.prepare('UPDATE rdv_bind SET lid = ?, owner_ts = ?, tok_hash = ?, tok_ts = ? WHERE sid = ?').bind(f.lid, f.owner_ts, f.tok_hash, f.tok_ts, sid).run();
    else await c.db.prepare('INSERT OR REPLACE INTO rdv_bind (sid, lid, owner_ts, tok_hash, tok_ts) VALUES (?, ?, ?, ?, ?)').bind(sid, f.lid, f.owner_ts, f.tok_hash, f.tok_ts).run();
  };
  if (Math.random() < 0.01) await c.db.prepare('DELETE FROM rdv_bind WHERE owner_ts < ? AND tok_ts < ?').bind(c.now - RDV_OWNER_TTL, c.now - RDV_TOK_TTL).run();
  if (ownerLease) {
    const lid = String(ownerLease.lid);
    // Same owner polling again: refresh owner_ts only now and then (TTL is 24 h).
    if (!row || row.lid !== lid || row.tok_hash || !(row.owner_ts >= c.now - RDV_BIND_REFRESH)) {
      await save({ lid, owner_ts: c.now, tok_hash: '', tok_ts: 0 });
    }
    return '';
  }
  if (row && row.owner_ts >= c.now - RDV_OWNER_TTL) fail(401, 'unauthorized');
  const given = typeof tokIn === 'string' && tokIn.length >= 16 && tokIn.length <= 100 ? tokIn : '';
  if (row && row.tok_hash && row.tok_ts >= c.now - RDV_TOK_TTL) {
    if (!given || !C.timingSafeEqual(await C.sha256Hex(given), row.tok_hash)) fail(401, 'unauthorized');
    // Keep the token fresh (TTL 2 min) without a write on every poll.
    if (row.tok_ts < c.now - RDV_BIND_REFRESH) await save({ lid: row.lid || '', owner_ts: row.owner_ts || 0, tok_hash: row.tok_hash, tok_ts: c.now });
    return given;
  }
  const tok = C.randomToken(24);
  await save({ lid: row ? row.lid || '' : '', owner_ts: row ? row.owner_ts || 0 : 0, tok_hash: await C.sha256Hex(tok), tok_ts: c.now });
  return tok;
}

route('POST', '/api/v1/rdv/poll', async (c) => {
  await rateLimit(c, 'rdv-poll', c.ip, lim(c.env, 'RL_RDV_POLL', 60));
  const b = await readJson(c);
  const r = rdvInput(b);
  // Long-polling (optional): wait up to `wait` seconds (capped by RDV_MAX_WAIT, default 0 = off) for a client request.
  const wait = b.wait === undefined || b.wait === null ? 0 : Math.max(0, Math.min(rdvMaxWait(c.env), Math.trunc(Number(b.wait)) || 0));
  const lease = await leaseFromAuth(c);
  const owner = !!lease && lease.spk === r.sid;
  const licensed = owner || (!!lease && !lease.spk);
  const tok = await rdvBind(c, r.sid, owner ? lease : null, b.tok);
  const tcp = b.tcp === true ? 1 : 0;
  const lan = JSON.stringify(r.lan), v6 = JSON.stringify(r.v6);
  // Write only when something changed or the entry is getting old (it expires after RDV_TTL without a refresh).
  const up = await c.db.prepare('UPDATE rdv_servers SET ip = ?, port = ?, lan = ?, v6 = ?, tcp = ?, ts = ? WHERE sid = ? AND (ts < ? OR ip != ? OR port != ? OR lan != ? OR v6 != ? OR tcp != ?)')
    .bind(c.ip, r.port, lan, v6, tcp, c.now, r.sid, c.now - RDV_REFRESH, c.ip, r.port, lan, v6, tcp).run();
  if (!up.meta.changes) {
    await c.db.prepare('INSERT OR IGNORE INTO rdv_servers (sid, ip, port, lan, v6, tcp, ts) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(r.sid, c.ip, r.port, lan, v6, tcp, c.now).run();
  }
  const pendingSql = async (cols) => c.db.prepare(`SELECT ${cols} FROM rdv_requests WHERE sid = ? AND ts >= ? ORDER BY id ASC LIMIT ?`)
    .bind(r.sid, Math.floor(Date.now() / 1000) - RDV_TTL, RDV_MAX_PENDING).all();
  const pending = () => pendingSql('id, session, ip, port, lan, v6, x').catch(() => pendingSql('id, session, ip, port, lan, v6'));
  const tick = rdvTick(c.env);
  let rows = (await pending()).results;
  if (!rows.length && wait > 0) {
    const until = Date.now() + wait * 1000;
    while (!rows.length && Date.now() < until) {
      await sleep(Math.min(tick, until - Date.now()));
      rows = (await pending()).results;
    }
    // keep the server entry fresh after a long wait
    c.now = Math.floor(Date.now() / 1000);
    await c.db.prepare('UPDATE rdv_servers SET ts = ? WHERE sid = ?').bind(c.now, r.sid).run();
  }
  if (!licensed && rows.length) {
    // Dev mode: at most 3 client requests per minute per sid; the rest are dropped silently.
    const key = `rdv-dev:${r.sid}`;
    const room = Math.max(0, DEV_RDV_PER_MIN - (await windowPeek(c, key, 60)));
    const deliver = rows.slice(0, room);
    if (deliver.length) await windowCount(c, key, 60, deliver.length);
    const all = rows;
    rows = deliver;
    if (all.length) await c.db.prepare('DELETE FROM rdv_requests WHERE sid = ? AND id <= ?').bind(r.sid, all[all.length - 1].id).run();
  }
  // Deliver once: drop everything we return plus anything expired for this sid.
  if (rows.length) await c.db.prepare('DELETE FROM rdv_requests WHERE sid = ? AND id <= ?').bind(r.sid, rows[rows.length - 1].id).run();
  await c.db.prepare('DELETE FROM rdv_requests WHERE sid = ? AND ts < ?').bind(r.sid, c.now - RDV_TTL).run();
  if (Math.random() < 0.02) {
    await c.db.prepare('DELETE FROM rdv_servers WHERE ts < ?').bind(c.now - RDV_TTL * 10).run();
    await c.db.prepare('DELETE FROM rdv_requests WHERE ts < ?').bind(c.now - RDV_TTL).run();
  }
  const nowMs = Date.now();
  return json({
    ip: c.ip, poll: rdvPollSecs(c.env), mode: licensed ? 'licensed' : 'dev', ...relayField(c), ...(tok ? { tok } : {}),
    now: nowMs,
    clients: rows.map((q) => {
      const x = rdvExtras(q.x);
      const at = Number.isFinite(x.at) ? Math.max(x.at, nowMs) : 0;
      return {
        session: q.session, ip: q.ip, port: q.port, lan: parseList(q.lan), v6: parseList(q.v6),
        ...(at ? { punch_at: at } : {}), ...(natHint(x.nat) ? { nat: x.nat } : {}), ...(natHint(x.peer_nat) ? { peer_nat: x.peer_nat } : {}),
      };
    }),
  });
});

route('POST', '/api/v1/rdv/connect', async (c) => {
  await rateLimit(c, 'rdv-connect', c.ip, lim(c.env, 'RL_RDV_CONNECT', 30));
  const b = await readJson(c);
  const r = rdvInput(b, { needSession: true });
  const srv = await c.db.prepare('SELECT ip, port, lan, v6, tcp, ts FROM rdv_servers WHERE sid = ?').bind(r.sid).first();
  if (!srv || srv.ts < c.now - RDV_TTL) fail(404, 'offline');
  const lan = JSON.stringify(r.lan), v6 = JSON.stringify(r.v6);
  // The server learns about us at its next long-poll check (<= tick): both sides punch at `punch_at`.
  const nowMs = Date.now(), punchAt = nowMs + rdvTick(c.env) + RDV_PUNCH_LEAD_MS;
  const x = JSON.stringify({ at: punchAt, ...(natHint(b.nat) ? { nat: b.nat } : {}), ...(natHint(b.peer_nat) ? { peer_nat: b.peer_nat } : {}) });
  // Same client session retried -> refresh its pending request instead of queueing a duplicate.
  const update = async (withX) => c.db.prepare(`UPDATE rdv_requests SET ip = ?, port = ?, lan = ?, v6 = ?, ts = ?${withX ? ', x = ?' : ''} WHERE sid = ? AND session = ?`)
    .bind(...[c.ip, r.port, lan, v6, c.now, ...(withX ? [x] : []), r.sid, r.session]).run();
  const up = await update(true).catch(() => update(false));
  if (!up.meta.changes) {
    try {
      await c.db.prepare('INSERT INTO rdv_requests (sid, session, ip, port, lan, v6, ts, x) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(r.sid, r.session, c.ip, r.port, lan, v6, c.now, x).run();
    } catch {
      await c.db.prepare('INSERT INTO rdv_requests (sid, session, ip, port, lan, v6, ts) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(r.sid, r.session, c.ip, r.port, lan, v6, c.now).run();
    }
    // Keep at most RDV_MAX_PENDING fresh requests per sid (oldest dropped first).
    const pend = (await c.db.prepare('SELECT id FROM rdv_requests WHERE sid = ? ORDER BY id DESC LIMIT 1000').bind(r.sid).all()).results;
    if (pend.length > RDV_MAX_PENDING) await c.db.prepare('DELETE FROM rdv_requests WHERE sid = ? AND id <= ?').bind(r.sid, pend[RDV_MAX_PENDING].id).run();
  }
  return json({
    ip: c.ip, ...relayField(c), now: nowMs, punch_at: punchAt,
    server: { ip: srv.ip, port: srv.port, lan: parseList(srv.lan), v6: parseList(srv.v6), tcp: !!srv.tcp, age: Math.max(0, c.now - srv.ts) },
  });
});

// ------------------------------------------------------------------ lobbies / connect codes (CONTRACT §9)
const LOBBY_TTL = 45;
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

function roomCode() {
  const b = C.randomBytes(6);
  let s = '';
  for (let i = 0; i < 6; i++) s += ROOM_ALPHABET[b[i] & 31]; // 32 symbols, no modulo bias
  return s;
}

const cleanText = (v, max, field) => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') fail(400, `bad_${field}`);
  const t = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (t.length > max) fail(400, `bad_${field}`);
  return t;
};
const cleanCount = (v, field) => {
  if (v === undefined || v === null) return 0;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 100000) fail(400, `bad_${field}`);
  return v;
};

async function lobbySample(c, app) {
  const t = await c.db.prepare('SELECT COUNT(*) AS n, SUM(players) AS p FROM lobbies WHERE app = ? AND dev = 0 AND ts >= ?').bind(app, c.now - LOBBY_TTL).first();
  const minute = Math.floor(c.now / 60);
  const players = Number(t && t.p) || 0, n = Number(t && t.n) || 0;
  const r = await c.db.prepare('UPDATE lobby_samples SET players = ?, lobbies = ? WHERE app = ? AND minute = ? AND players <= ?').bind(players, n, app, minute, players).run();
  if (!r.meta.changes) await c.db.prepare('INSERT OR IGNORE INTO lobby_samples (app, minute, players, lobbies) VALUES (?, ?, ?, ?)').bind(app, minute, players, n).run();
  if (Math.random() < 0.02) {
    await c.db.prepare('DELETE FROM lobby_samples WHERE minute < ?').bind(minute - 24 * 60).run();
    await c.db.prepare('DELETE FROM lobbies WHERE ts < ?').bind(c.now - LOBBY_TTL * 20).run();
  }
}

route('POST', '/api/v1/lobby/upsert', async (c) => {
  await rateLimit(c, 'lobby-up', c.ip, lim(c.env, 'RL_LOBBY', 30));
  const b = await readJson(c);
  const app = typeof b.app === 'string' && /^prj_[a-z0-9]{1,40}$/.test(b.app) ? b.app : '';
  const ticket = typeof b.ticket === 'string' ? b.ticket : '';
  if (!ticket.startsWith('pvt_') || ticket.length > 2048 || !/^pvt_[\x21-\x7e]+$/.test(ticket)) fail(400, 'bad_ticket');
  const name = cleanText(b.name, 64, 'name');
  const mode = cleanText(b.mode, 32, 'mode'), region = cleanText(b.region, 32, 'region'), version = cleanText(b.version, 32, 'version');
  if (b.tags !== undefined && b.tags !== null && (!Array.isArray(b.tags) || b.tags.length > 8)) fail(400, 'bad_tags');
  const tags = (b.tags || []).map((t) => cleanText(t, 16, 'tags')).filter(Boolean);
  let players = cleanCount(b.players, 'players'), max = cleanCount(b.max, 'max');
  const pub = b.public === true ? 1 : 0;
  const lease = await leaseFromAuth(c);
  const dev = lease ? 0 : 1;
  if (lease) {
    const cap = Math.max(0, Math.trunc(Number(lease.ccu) || 0));
    players = Math.min(players, cap); max = Math.min(max || cap, cap);
  } else if (pub || max > DEV_LOBBY_MAX || max === 0) {
    // Dev mode (no valid lease): private only, at most 3 players.
    fail(403, 'license_required');
  }
  if (b.secret !== undefined && b.secret !== null && typeof b.secret !== 'string') fail(400, 'bad_secret');
  const proj = app ? await c.db.prepare('SELECT id, user_id FROM projects WHERE id = ?').bind(app).first() : null;
  if (!proj) fail(404, 'unknown_app');
  if (lease) {
    // A licensed room must use a lease of the app owner's own license — nobody can list rooms under someone else's app.
    const owner = await c.db.prepare('SELECT user_id FROM licenses WHERE id = ?').bind(String(lease.lid)).first();
    if (!owner || owner.user_id !== proj.user_id) fail(403, 'license_required');
  }

  const live = c.now - LOBBY_TTL;
  if (b.secret) {
    const sh = await C.sha256Hex(String(b.secret).slice(0, 100));
    const cur = await c.db.prepare('SELECT code, app FROM lobbies WHERE secret_hash = ? AND ts >= ?').bind(sh, live).first();
    if (cur && cur.app === app) {
      await c.db.prepare('UPDATE lobbies SET ticket = ?, name = ?, public = ?, players = ?, max = ?, mode = ?, region = ?, version = ?, tags = ?, ip = ?, ts = ?, dev = ? WHERE code = ?')
        .bind(ticket, name, pub, players, max, mode, region, version, JSON.stringify(tags), c.ip, c.now, dev, cur.code).run();
      await lobbySample(c, app);
      return json({ code: cur.code, secret: b.secret, ttl: LOBBY_TTL, mode: dev ? 'dev' : 'licensed' });
    }
  }
  if (dev) {
    // New dev rooms (private, ≤ 3 players) are capped per app so nobody can flood another app with them.
    const n = await c.db.prepare('SELECT COUNT(*) AS n FROM lobbies WHERE app = ? AND dev = 1 AND ts >= ?').bind(app, live).first();
    if ((Number(n && n.n) || 0) >= DEV_LOBBIES_PER_APP) fail(403, 'license_required');
  }
  const secret = C.randomToken(32);
  const sh = await C.sha256Hex(secret);
  for (let i = 0; i < 10; i++) {
    const code = roomCode();
    // A code is free if no LIVE lobby uses it; a stale row with the same code is replaced.
    await c.db.prepare('DELETE FROM lobbies WHERE code = ? AND ts < ?').bind(code, live).run();
    const ins = await c.db.prepare('INSERT OR IGNORE INTO lobbies (code, app, ticket, name, public, players, max, dev, mode, region, version, tags, secret_hash, ip, created_at, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(code, app, ticket, name, pub, players, max, dev, mode, region, version, JSON.stringify(tags), sh, c.ip, c.now, c.now).run();
    if (ins.meta.changes) {
      await lobbySample(c, app);
      return json({ code, secret, ttl: LOBBY_TTL, mode: dev ? 'dev' : 'licensed' });
    }
  }
  fail(503, 'no_code_available');
});

route('POST', '/api/v1/lobby/close', async (c) => {
  await rateLimit(c, 'lobby-up', c.ip, lim(c.env, 'RL_LOBBY', 30));
  const b = await readJson(c);
  const code = typeof b.code === 'string' ? b.code.trim().toUpperCase() : '';
  const secret = typeof b.secret === 'string' ? b.secret.slice(0, 100) : '';
  if (!ROOM_RE.test(code) || !secret) fail(404, 'not_found');
  const row = await c.db.prepare('SELECT app FROM lobbies WHERE code = ? AND secret_hash = ?').bind(code, await C.sha256Hex(secret)).first();
  if (!row) fail(404, 'not_found');
  await c.db.prepare('DELETE FROM lobbies WHERE code = ?').bind(code).run();
  await lobbySample(c, row.app);
  return json(null, 204);
});

route('GET', '/api/v1/lobby/resolve', async (c) => {
  await rateLimit(c, 'lobby-resolve', c.ip, lim(c.env, 'RL_LOBBY_RESOLVE', 60));
  const raw = String(c.url.searchParams.get('code') || '').trim().toUpperCase();
  // Always run the same lookup (invalid codes query a value that cannot exist) -> uniform 404s, no hints.
  const code = ROOM_RE.test(raw) ? raw : '!';
  const l = await c.db.prepare('SELECT ticket, name, players, max, app, ts, dev FROM lobbies WHERE code = ?').bind(code).first();
  if (!l || l.ts < c.now - LOBBY_TTL) fail(404, 'not_found');
  if (l.dev && (await windowCount(c, `lobby-dev-res:${code}`, 3600)) > DEV_RESOLVE_PER_HOUR) fail(404, 'not_found');
  return json({ ticket: l.ticket, name: l.name, players: l.players, max: l.max, app: l.app });
});

const appParam = (c) => { const a = String(c.url.searchParams.get('app') || ''); return /^prj_[a-z0-9]{1,40}$/.test(a) ? a : ''; };

route('GET', '/api/v1/lobby/list', async (c) => {
  await rateLimit(c, 'lobby-list', c.ip, lim(c.env, 'RL_LOBBY_LIST', 120));
  const app = appParam(c);
  const sp = c.url.searchParams;
  const limit = int(sp.get('limit') || 50, 1, 100);
  let rows = [];
  if (app) {
    const conds = ['app = ?', 'public = 1', 'ts >= ?'], params = [app, c.now - LOBBY_TTL];
    const mode = String(sp.get('mode') || '').slice(0, 32), region = String(sp.get('region') || '').slice(0, 32), q = String(sp.get('q') || '').slice(0, 64).trim();
    if (mode) { conds.push('mode = ?'); params.push(mode); }
    if (region) { conds.push('region = ?'); params.push(region); }
    if (q) { conds.push('name LIKE ?'); params.push(`%${q.replace(/[%_]/g, '')}%`); }
    rows = (await c.db.prepare(`SELECT code, name, players, max, mode, region, version, tags, ts FROM lobbies WHERE ${conds.join(' AND ')} ORDER BY players DESC, created_at DESC LIMIT ?`)
      .bind(...params, limit).all()).results;
  }
  return json({ lobbies: rows.map((l) => ({ code: l.code, name: l.name, players: l.players, max: l.max, mode: l.mode, region: l.region, version: l.version, tags: parseList(l.tags), age: Math.max(0, c.now - l.ts) })) },
    200, { 'cache-control': 'public, max-age=5' });
});

route('GET', '/api/v1/lobby/stats', async (c) => {
  await rateLimit(c, 'lobby-list', c.ip, lim(c.env, 'RL_LOBBY_LIST', 120));
  const app = appParam(c);
  let lobbies = 0, players = 0;
  if (app) {
    const t = await c.db.prepare('SELECT COUNT(*) AS n, SUM(players) AS p FROM lobbies WHERE app = ? AND dev = 0 AND ts >= ?').bind(app, c.now - LOBBY_TTL).first();
    lobbies = Number(t && t.n) || 0; players = Number(t && t.p) || 0;
  }
  return json({ lobbies, players }, 200, { 'cache-control': 'public, max-age=5' });
});

// Owner view: all live lobbies of a project (incl. private) + per-minute players for the last 60 min.
route('GET', '/api/v1/projects/:id/lobbies', async (c) => {
  const p = await c.db.prepare('SELECT id, user_id FROM projects WHERE id = ?').bind(c.params.id).first();
  if (!p || (p.user_id !== c.user.id && !c.user.is_admin)) fail(404, 'not_found');
  const rows = (await c.db.prepare('SELECT code, name, public, players, max, mode, region, version, tags, ip, created_at, ts FROM lobbies WHERE app = ? AND ts >= ? ORDER BY players DESC, created_at DESC LIMIT 500')
    .bind(p.id, c.now - LOBBY_TTL).all()).results;
  const minute = Math.floor(c.now / 60);
  const samples = (await c.db.prepare('SELECT minute, players, lobbies FROM lobby_samples WHERE app = ? AND minute > ? ORDER BY minute ASC').bind(p.id, minute - 60).all()).results;
  return json({
    app: p.id, now: c.now, ttl: LOBBY_TTL,
    lobbies: rows.map((l) => ({ ...l, public: !!l.public, tags: parseList(l.tags), age: Math.max(0, c.now - l.ts) })),
    players: rows.reduce((a, l) => a + l.players, 0),
    series: samples,
  });
}, { auth: 'user' });

// CONTRACT §10: supernode addresses are customers' server IPs -> only for holders of a valid paid lease.
route('GET', '/api/v1/supernodes', async (c) => {
  await rateLimit(c, 'supernodes-ip', c.ip, lim(c.env, 'RL_SUPERNODES_IP', 60));
  const m = /^Lease\s+(\S+)$/i.exec((c.request.headers.get('authorization') || '').trim());
  const keys = await signingKeys(c.env);
  const p = m ? await C.verifyLease(keys.publicKey, m[1]) : null;
  if (!p || !p.lid || !(Number(p.exp) > c.now)) fail(401, 'unauthorized');
  const l = await c.db.prepare('SELECT status, plan, expires_at FROM licenses WHERE id = ?').bind(String(p.lid)).first();
  if (!l || l.status !== 'active' || !(l.expires_at > c.now) || !SUPERNODE_PLANS(l.plan)) fail(401, 'unauthorized');
  await rateLimit(c, 'supernodes', String(p.lid).slice(0, 64), lim(c.env, 'RL_SUPERNODES', 30));
  return json({ supernodes: await liveSupernodes(c, 32) }, 200, { 'cache-control': 'private, max-age=60' });
});

route('POST', '/api/v1/telemetry', async (c) => {
  const b = await readJson(c);
  const keys = await signingKeys(c.env);
  const p = await C.verifyLease(keys.publicKey, b.lease);
  if (!p || !p.lid || !p.mid) fail(401, 'invalid_lease');
  if (Number(p.exp) < c.now - DAY) fail(401, 'lease_expired');
  await rateLimit(c, 'telemetry', `${p.lid}:${p.mid}`.slice(0, 200), lim(c.env, 'RL_TELEMETRY', 30));
  const cn = b.connects && typeof b.connects === 'object' ? b.connects : {};
  const M = 1e6;
  await c.db.prepare('INSERT INTO telemetry (license_id, mid, ts, ccu, c_ipv6, c_mapped, c_punched, c_lan, failures) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(String(p.lid), String(p.mid), c.now, int(b.ccu, 0, M), int(cn.ipv6, 0, M), int(cn.mapped, 0, M), int(cn.punched, 0, M), int(cn.lan, 0, M), int(b.failures, 0, M))
    .run();
  await c.db.prepare('UPDATE activations SET ccu = ?, last_telemetry = ? WHERE license_id = ? AND mid = ?')
    .bind(int(b.ccu, 0, M), c.now, String(p.lid), String(p.mid)).run();
  if (Math.random() < 0.01) {
    await c.db.prepare('DELETE FROM telemetry WHERE ts < ?').bind(c.now - 180 * DAY).run();
    await c.db.prepare('DELETE FROM rate_limits WHERE win < ?').bind(Math.floor(c.now / 60) - 5).run();
    await c.db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(c.now).run();
  }
  return json(null, 204);
});

// CONTRACT §10: only coarse, rounded marketing aggregates — or {} until enough samples exist.
const roundDown2 = (n) => { if (n < 100) return n; const p = 10 ** (Math.floor(Math.log10(n)) - 1); return Math.floor(n / p) * p; };
route('GET', '/api/v1/stats/public', async (c) => {
  const since = c.now - 30 * DAY;
  const t = (await c.db.prepare('SELECT SUM(c_ipv6) AS ipv6, SUM(c_mapped) AS mapped, SUM(c_punched) AS punched, SUM(c_lan) AS lan, SUM(failures) AS failures FROM telemetry WHERE ts >= ?').bind(since).first()) || {};
  const total = ['ipv6', 'mapped', 'punched', 'lan'].reduce((a, k) => a + (Number(t[k]) || 0), 0);
  const failures = Number(t.failures) || 0;
  const min = lim(c.env, 'STATS_MIN_SAMPLE', 1000);
  const cacheHdr = { 'cache-control': 'public, max-age=300' };
  if (total + failures < min) return json({}, 200, cacheHdr);
  return json({
    connections_30d: roundDown2(total),                                            // e.g. 12345 -> 12000
    success_rate: Math.floor((total / (total + failures)) * 100) / 100,           // floor to whole percent
  }, 200, cacheHdr);
});

route('GET', '/api/v1/plans', async (c) => {
  const plans = (await plansFor(c));
  const out = {};
  for (const [k, p] of Object.entries(plans)) if (k !== 'none' && k !== 'trial') out[k] = { srv: p.srv, ccu: p.ccu, vnd: p.vnd, usd: p.usd, buyable: !!p.buyable, contact: !!p.contact, days: 0, features: { hide_ip: !!(p.features && p.features.hide_ip), ban: !!(p.features && p.features.ban), vpn: !!(p.features && p.features.vpn) } };
  const site = await siteInfo(c);
  const body = { plans: out, free: true, trial_available: false, months: ALLOWED_MONTHS, yearly_multiplier: 10, contact: site.contact_email, support_url: site.support_url };
  // Prices must be checked on every request after an admin edit. Keep the ETag
  // for explicit conditional requests, without allowing stale browser/CDN copies.
  const etag = `W/"p-${(await C.sha256Hex(JSON.stringify(body))).slice(0, 20)}"`;
  const h = { 'cache-control': 'no-store', etag };
  if ((c.request.headers.get('if-none-match') || '') === etag) return json(null, 304, h);
  return json(body, 200, h);
});

route('GET', '/api/v1/downloads', async (c) => {
  const base = (c.env.DOWNLOAD_BASE_URL || `${c.url.origin}/downloads`).replace(/\/+$/, '');
  let items = [
    { os: 'windows', arch: 'x86_64', file: 'peerova-windows-x86_64.zip' },
    { os: 'windows', arch: 'x86_64-legacy', file: 'peerova-windows-legacy-x86_64.zip' },
    { os: 'linux', arch: 'x86_64', file: 'peerova-linux-x86_64.tar.gz' },
    { os: 'sdk', arch: 'all', file: 'peerova-sdk.zip' },
  ];
  if (c.env.DOWNLOADS_JSON) { try { items = JSON.parse(c.env.DOWNLOADS_JSON); } catch { /* keep default */ } }
  items = items.map((i) => ({ ...i, url: i.url || `${base}/${i.file}` }));
  return json({ items }, 200, { 'cache-control': 'public, max-age=300' });
});

// ================================================================== AUTH
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

let pepperWarned = false;
/** PASSWORD_PEPPER (b64url ≥ 32 bytes). Missing → legacy v1 hashes (dev), warned once; never logged. */
function pepper(c) {
  const p = C.decodePepper(c.env.PASSWORD_PEPPER);
  if (!p && !pepperWarned) { pepperWarned = true; console.warn('peerova: PASSWORD_PEPPER not set (or < 32 bytes) — using v1 password hashes'); }
  return p;
}

/** New session (always a fresh id — rotation on every login / 2FA completion); drops the caller's previous session. */
async function startSession(c, userId) {
  const old = getCookie(c.request, COOKIE);
  if (old && old.length <= 100) await c.db.prepare('DELETE FROM sessions WHERE id = ?').bind(await C.sha256Hex(old)).run();
  const token = C.randomToken(32);
  await c.db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, ip, ua, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(await C.sha256Hex(token), userId, c.now, c.now + SESSION_TTL, c.ip, str(c.request.headers.get('user-agent'), 200), c.now).run();
  return sessionCookie(c, token, SESSION_TTL);
}

/** Records the device; emails a "new sign-in" alert if this IP + user agent was never seen for the user. */
async function noteDevice(c, user, alert = true) {
  const ua = str(c.request.headers.get('user-agent'), 200);
  const fp = (await C.sha256Hex(`${c.ip}|${ua}`)).slice(0, 32);
  const r = await c.db.prepare('INSERT OR IGNORE INTO known_devices (user_id, fp, first_seen) VALUES (?, ?, ?)').bind(user.id, fp, c.now).run();
  if (r.meta.changes && alert) {
    const country = c.request.headers.get('cf-ipcountry') || '';
    const city = (c.request.cf && c.request.cf.city) || '';
    mailLater(c, user.email, 'newLogin', { when: c.now, ip: c.ip, ua, location: [city, country].filter(Boolean).join(', ') });
  }
}

/** Completes a login: device alert, fresh session cookie. */
async function finishLogin(c, u) {
  await c.db.prepare('UPDATE users SET last_login = ? WHERE id = ?').bind(c.now, u.id).run();
  const known = await c.db.prepare('SELECT COUNT(*) AS n FROM known_devices WHERE user_id = ?').bind(u.id).first();
  await noteDevice(c, u, !!(known && known.n));
  return startSession(c, u.id);
}

route('POST', '/api/v1/auth/signup', async (c) => {
  const b = await readJson(c);
  await rateLimit(c, 'signup', c.ip, lim(c.env, 'RL_SIGNUP', 5));
  const email = str(b.email, 300).trim().toLowerCase();
  const password = typeof b.password === 'string' ? b.password : '';
  const name = str(b.name, 80).trim();
  if (!EMAIL_RE.test(email) || email.length > 254) fail(400, 'bad_email');
  if (password.length < 8 || password.length > 256) fail(400, 'weak_password');
  // Same work (PBKDF2) whether or not the email exists, so timing does not reveal accounts; signup is rate limited.
  const pwHash = await C.hashPassword(password, pepper(c));
  if (await c.db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first()) fail(409, 'email_taken');
  const uid = C.randomId('usr');
  const r = await c.db.prepare('INSERT OR IGNORE INTO users (id, email, name, pw_hash, disabled, created_at, last_login) VALUES (?, ?, ?, ?, 0, ?, ?)')
    .bind(uid, email, name, pwHash, c.now, c.now).run();
  if (!r.meta.changes) fail(409, 'email_taken');
  const project = await createProject(c, uid, str(b.project, 80).trim() || 'My first project');
  c.user = { email };
  await audit(c, 'user.signup', uid, '');
  // Free access (and admin rights) starts only after the email address is verified.
  await sendVerification(c, { id: uid, email });
  await noteDevice(c, { id: uid, email }, false);
  const cookie = await startSession(c, uid);
  return json({
    ok: true,
    user: { id: uid, email, name, is_admin: false, email_verified: false },
    project,
    license: null,
    trial: null,
    verify_required: true,
  }, 201, { 'set-cookie': cookie });
}, { csrf: true });

// ------------------------------------------------------------------ email verification
route('POST', '/api/v1/auth/verify', async (c) => {
  await rateLimit(c, 'verify', c.ip, lim(c.env, 'RL_VERIFY', 20));
  const b = await readJson(c);
  const token = typeof b.token === 'string' && b.token.length <= 100 ? b.token : '';
  const row = token ? await c.db.prepare('SELECT id, user_id, email, expires_at, used FROM email_tokens WHERE id = ?').bind(await C.sha256Hex(token)).first() : null;
  if (!row || row.used || row.expires_at <= c.now) fail(400, 'bad_token');
  const u = await c.db.prepare('SELECT id, email, name, disabled FROM users WHERE id = ?').bind(row.user_id).first();
  if (!u || u.disabled || String(u.email).toLowerCase() !== String(row.email).toLowerCase()) fail(400, 'bad_token');
  const used = await c.db.prepare('UPDATE email_tokens SET used = 1 WHERE id = ? AND used = 0').bind(row.id).run();
  if (!used.meta.changes) fail(400, 'bad_token');
  await c.db.prepare('INSERT OR REPLACE INTO email_verified (user_id, email, verified_at) VALUES (?, ?, ?)').bind(u.id, u.email, c.now).run();
  c.user = { email: u.email };
  // First verification grants a free license, with no trial or renewal deadline.
  let license = null;
  const had = await c.db.prepare("SELECT id FROM licenses WHERE user_id = ? AND plan != 'none' LIMIT 1").bind(u.id).first();
  if (!had) {
    let project = await c.db.prepare('SELECT id FROM projects WHERE user_id = ? ORDER BY created_at ASC LIMIT 1').bind(u.id).first();
    if (!project) project = await createProject(c, u.id, 'My first project');
    const t = await createLicense(c, { userId: u.id, projectId: project.id, plan: 'dev', permanent: true });
    license = { id: t.id, license_id: t.id, key: t.key, plan: t.plan, expires_at: t.expires_at };
    const p = (await plansFor(c)).dev;
    mailLater(c, u.email, 'welcome', { name: u.name, keyHint: t.key.slice(-5), srv: p.srv, ccu: p.ccu });
  }
  await audit(c, 'user.verify_email', u.id, { license: license ? license.license_id : '' });
  return json({ ok: true, license, trial: null });
});

route('POST', '/api/v1/auth/verify/resend', async (c) => {
  if (c.user.email_verified) return json({ ok: true, already: true });
  await rateLimit(c, 'verify-resend', c.user.id, lim(c.env, 'RL_VERIFY_RESEND', 3));
  await rateLimit(c, 'verify-resend-ip', c.ip, lim(c.env, 'RL_VERIFY_RESEND_IP', 10));
  await sendVerification(c, c.user);
  return json({ ok: true });
}, { auth: 'user' });

route('POST', '/api/v1/auth/login', async (c) => {
  const b = await readJson(c);
  await rateLimit(c, 'login', c.ip, lim(c.env, 'RL_LOGIN', 10));
  const email = str(b.email, 300).trim().toLowerCase();
  const password = typeof b.password === 'string' ? b.password.slice(0, 256) : '';
  await rateLimit(c, 'login-email', (await C.sha256Hex(email)).slice(0, 24), lim(c.env, 'RL_LOGIN_EMAIL', 10));
  const u = await c.db.prepare('SELECT id, email, name, pw_hash, disabled FROM users WHERE email = ?').bind(email).first();
  // Always run PBKDF2 to keep timing similar for unknown emails.
  const pp = pepper(c);
  const chk = await C.checkPassword(password, u ? u.pw_hash : 'pbkdf2-sha256$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', pp);
  if (!u || !chk.ok) fail(401, 'bad_credentials');
  if (u.disabled) fail(403, 'disabled');
  // Transparent upgrade of legacy v1 hashes once a pepper is configured.
  if (chk.upgrade) await c.db.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').bind(await C.hashPassword(password, pp), u.id).run();
  if (Math.random() < 0.05) {
    await c.db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(c.now).run();
    await c.db.prepare('DELETE FROM login_challenges WHERE expires_at < ?').bind(c.now).run();
  }
  const t = await c.db.prepare('SELECT enabled FROM user_totp WHERE user_id = ?').bind(u.id).first();
  if (t && t.enabled) {
    // Second step: short-lived one-time challenge (only its hash is stored).
    const challenge = C.randomToken(32);
    await c.db.prepare('INSERT INTO login_challenges (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').bind(await C.sha256Hex(challenge), u.id, c.now + CHALLENGE_TTL, c.now).run();
    return json({ ok: true, twofa_required: true, challenge });
  }
  const cookie = await finishLogin(c, u);
  return json({ ok: true, user: { id: u.id, email: u.email, name: u.name, is_admin: (await isVerified(c, u)) && isAdminEmail(c.env, u.email), twofa: false } }, 200, { 'set-cookie': cookie });
}, { csrf: true });

route('POST', '/api/v1/auth/logout', async (c) => {
  const tok = getCookie(c.request, COOKIE);
  if (tok) await c.db.prepare('DELETE FROM sessions WHERE id = ?').bind(await C.sha256Hex(tok)).run();
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(c, '', 0) });
}, { csrf: true });

route('GET', '/api/v1/me', async (c) => json({ user: c.user }), { auth: 'user' });

// ------------------------------------------------------------------ 2FA (TOTP)
const totpAad = (userId) => `totp:${userId}`;
async function totpRow(c, userId) { return c.db.prepare('SELECT * FROM user_totp WHERE user_id = ?').bind(userId).first(); }

/** Checks a TOTP code (replay-protected) or a one-time recovery code. Handles lockout. Returns 'totp' | 'recovery' | null. */
async function checkSecondFactor(c, row, code) {
  if (row.locked_until > c.now) fail(429, 'locked', {}, { 'retry-after': String(row.locked_until - c.now) });
  const raw = String(code || '').trim();
  let kind = null;
  if (/^\d{6}$/.test(raw)) {
    const secret = await TOTP.decryptSecret(c.env, row.secret_enc, totpAad(row.user_id));
    const step = await TOTP.verifyTotp(secret, raw, c.now, row.last_step);
    if (step >= 0) {
      const r = await c.db.prepare('UPDATE user_totp SET last_step = ?, failures = 0 WHERE user_id = ? AND last_step < ?').bind(step, row.user_id, step).run();
      if (r.meta.changes) kind = 'totp';
    }
  } else if (raw) {
    const h = await C.sha256Hex('recovery:' + TOTP.normalizeRecovery(raw));
    const list = JSON.parse(row.recovery || '[]');
    if (list.includes(h)) {
      await c.db.prepare('UPDATE user_totp SET recovery = ?, failures = 0 WHERE user_id = ?').bind(JSON.stringify(list.filter((x) => x !== h)), row.user_id).run();
      kind = 'recovery';
    }
  }
  if (!kind) {
    const fails = row.failures + 1;
    const lock = fails >= TOTP_MAX_FAILS ? c.now + TOTP_LOCK : 0;
    await c.db.prepare('UPDATE user_totp SET failures = ?, locked_until = ? WHERE user_id = ?').bind(lock ? 0 : fails, lock || row.locked_until, row.user_id).run();
    if (lock) await audit(c, 'user.2fa.locked', row.user_id, '', 'system');
  }
  return kind;
}

route('POST', '/api/v1/auth/2fa', async (c) => {
  const b = await readJson(c);
  await rateLimit(c, '2fa-ip', c.ip, lim(c.env, 'RL_LOGIN', 10));
  const id = await C.sha256Hex(str(b.challenge, 100));
  const ch = await c.db.prepare('SELECT user_id, expires_at FROM login_challenges WHERE id = ?').bind(id).first();
  if (!ch || ch.expires_at <= c.now) fail(401, 'challenge_expired');
  const row = await totpRow(c, ch.user_id);
  const u = await c.db.prepare('SELECT id, email, name, disabled FROM users WHERE id = ?').bind(ch.user_id).first();
  if (!row || !row.enabled || !u || u.disabled) fail(401, 'challenge_expired');
  const kind = await checkSecondFactor(c, row, b.code);
  if (!kind) fail(401, 'bad_code');
  await c.db.prepare('DELETE FROM login_challenges WHERE id = ?').bind(id).run();
  if (kind === 'recovery') await audit(c, 'user.2fa.recovery_used', u.id, '', u.email);
  const cookie = await finishLogin(c, u);
  return json({ ok: true, user: { id: u.id, email: u.email, name: u.name, is_admin: (await isVerified(c, u)) && isAdminEmail(c.env, u.email), twofa: true } }, 200, { 'set-cookie': cookie });
}, { csrf: true });

route('POST', '/api/v1/me/2fa/setup', async (c) => {
  const row = await totpRow(c, c.user.id);
  if (row && row.enabled) fail(409, 'already_enabled');
  const secret = TOTP.newSecret();
  const enc = await TOTP.encryptSecret(c.env, secret, totpAad(c.user.id));
  if (row) await c.db.prepare('UPDATE user_totp SET secret_enc = ?, last_step = -1, failures = 0, created_at = ? WHERE user_id = ?').bind(enc, c.now, c.user.id).run();
  else await c.db.prepare('INSERT INTO user_totp (user_id, secret_enc, enabled, created_at) VALUES (?, ?, 0, ?)').bind(c.user.id, enc, c.now).run();
  return json({ secret, otpauth: TOTP.otpauthUri(secret, c.user.email) });
}, { auth: 'user' });

route('POST', '/api/v1/me/2fa/enable', async (c) => {
  const b = await readJson(c);
  const row = await totpRow(c, c.user.id);
  if (!row) fail(400, 'setup_required');
  if (row.enabled) fail(409, 'already_enabled');
  if (!/^\d{6}$/.test(String(b.code || ''))) fail(400, 'bad_code');
  if ((await checkSecondFactor(c, row, b.code)) !== 'totp') fail(400, 'bad_code');
  const codes = TOTP.newRecoveryCodes(10);
  const hashes = await Promise.all(codes.map((x) => C.sha256Hex('recovery:' + x)));
  await c.db.prepare('UPDATE user_totp SET enabled = 1, enabled_at = ?, recovery = ? WHERE user_id = ?').bind(c.now, JSON.stringify(hashes), c.user.id).run();
  await audit(c, 'user.2fa.enable', c.user.id);
  mailLater(c, c.user.email, 'twofaChanged', { enabled: true, when: c.now });
  return json({ ok: true, recovery_codes: codes });
}, { auth: 'user' });

route('POST', '/api/v1/me/2fa/disable', async (c) => {
  const b = await readJson(c);
  const row = await totpRow(c, c.user.id);
  if (!row || !row.enabled) fail(400, 'not_enabled');
  const u = await c.db.prepare('SELECT pw_hash FROM users WHERE id = ?').bind(c.user.id).first();
  if (!(await C.verifyPassword(typeof b.password === 'string' ? b.password.slice(0, 256) : '', u.pw_hash, pepper(c)))) fail(403, 'bad_credentials');
  if (!(await checkSecondFactor(c, row, b.code))) fail(403, 'bad_code');
  await c.db.prepare('DELETE FROM user_totp WHERE user_id = ?').bind(c.user.id).run();
  await audit(c, 'user.2fa.disable', c.user.id);
  mailLater(c, c.user.email, 'twofaChanged', { enabled: false, when: c.now });
  return json({ ok: true });
}, { auth: 'user' });

// ------------------------------------------------------------------ sessions
route('GET', '/api/v1/me/sessions', async (c) => {
  const rows = (await c.db.prepare('SELECT id, created_at, last_seen, expires_at, ip, ua FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen DESC LIMIT 50').bind(c.user.id, c.now).all()).results;
  return json({ sessions: rows.filter((r) => !r.last_seen || r.last_seen >= c.now - SESSION_IDLE).map((r) => ({ id: r.id.slice(0, 16), created_at: r.created_at, last_seen: r.last_seen || r.created_at, ip: r.ip, ua: r.ua, current: r.id === c.sid })) });
}, { auth: 'user' });

route('POST', '/api/v1/me/sessions/revoke-all', async (c) => {
  await c.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(c.user.id, c.sid).run();
  await audit(c, 'user.sessions.revoke_all', c.user.id);
  return json({ ok: true });
}, { auth: 'user' });

route('POST', '/api/v1/me/sessions/:id/revoke', async (c) => {
  const prefix = str(c.params.id, 16);
  if (!/^[0-9a-f]{16}$/.test(prefix)) fail(404, 'not_found');
  const rows = (await c.db.prepare('SELECT id FROM sessions WHERE user_id = ?').bind(c.user.id).all()).results.filter((r) => r.id.startsWith(prefix));
  if (rows.length !== 1) fail(404, 'not_found');
  await c.db.prepare('DELETE FROM sessions WHERE id = ?').bind(rows[0].id).run();
  return json({ ok: true, current: rows[0].id === c.sid });
}, { auth: 'user' });
// Non-failing session probe for public pages (avoids 401 noise): { user } or { user: null }.
route('GET', '/api/v1/session', async (c) => json({ user: await currentUser(c) }));

// ================================================================== DASHBOARD
async function activeCounts(c, licenseIds) {
  const counts = {};
  if (!licenseIds.length) return counts;
  const rows = (await c.db.prepare(`SELECT license_id, last_seen, revoked FROM activations WHERE license_id IN (${placeholders(licenseIds.length)})`)
    .bind(...licenseIds).all()).results;
  const since = c.now - ACTIVATION_WINDOW;
  for (const r of rows) if (!r.revoked && r.last_seen >= since) counts[r.license_id] = (counts[r.license_id] || 0) + 1;
  return counts;
}

/** Everything the user dashboard shows. Also used by the admin read-only "view as user". */
async function dashboardData(c, user) {
  const projects = (await c.db.prepare('SELECT id, name, created_at FROM projects WHERE user_id = ? ORDER BY created_at ASC').bind(user.id).all()).results;
  const lics = (await c.db.prepare('SELECT * FROM licenses WHERE user_id = ? ORDER BY created_at ASC').bind(user.id).all()).results;
  const counts = await activeCounts(c, lics.map((l) => l.id));
  const orders = (await c.db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 50').bind(user.id).all()).results;
  const notifications = [];
  for (const l of lics) {
    if (l.status === 'revoked' || l.plan === 'none') continue;
    const left = l.expires_at - c.now;
    if (left <= 0) notifications.push({ level: 'bad', type: 'expired', license_id: l.id, plan: l.plan, expires_at: l.expires_at, grace_until: l.expires_at + LEASE_TTL });
    else if (left <= 7 * DAY) notifications.push({ level: 'warn', type: 'expiring', license_id: l.id, plan: l.plan, expires_at: l.expires_at, days_left: Math.ceil(left / DAY) });
    const n = counts[l.id] || 0;
    if (n >= l.srv && l.srv > 0) notifications.push({ level: 'info', type: 'server_limit_reached', license_id: l.id, used: n, srv: l.srv });
  }
  const pending = orders.filter((o) => o.status === 'pending').length;
  if (pending) notifications.push({ level: 'info', type: 'pending_orders', count: pending });
  return {
    user, now: c.now, notifications,
    projects: projects.map((p) => ({ ...p, licenses: lics.filter((l) => l.project_id === p.id).map((l) => publicLicense(l, counts[l.id] || 0)) })),
    orders: orders.map(publicOrder),
  };
}

const publicOrder = (o) => ({ code: o.code, license_id: o.license_id, plan: o.plan, months: o.months, currency: o.currency, amount: o.amount, status: o.status, provider: o.provider, created_at: o.created_at, paid_at: o.paid_at });

route('GET', '/api/v1/dashboard', async (c) => json(await dashboardData(c, c.user)), { auth: 'user' });

// ------------------------------------------------------------------ profile
route('POST', '/api/v1/me', async (c) => {
  const b = await readJson(c);
  const name = str(b.name, 80).trim();
  await c.db.prepare('UPDATE users SET name = ? WHERE id = ?').bind(name, c.user.id).run();
  await audit(c, 'user.profile', c.user.id);
  return json({ user: { ...c.user, name } });
}, { auth: 'user' });

route('POST', '/api/v1/me/password', async (c) => {
  const b = await readJson(c);
  await rateLimit(c, 'pwchange', c.user.id, lim(c.env, 'RL_LOGIN', 10));
  const u = await c.db.prepare('SELECT pw_hash FROM users WHERE id = ?').bind(c.user.id).first();
  if (!(await C.verifyPassword(typeof b.current === 'string' ? b.current.slice(0, 256) : '', u.pw_hash, pepper(c)))) fail(403, 'bad_credentials');
  const pw = typeof b.password === 'string' ? b.password : '';
  if (pw.length < 8 || pw.length > 256) fail(400, 'weak_password');
  await c.db.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').bind(await C.hashPassword(pw, pepper(c)), c.user.id).run();
  await c.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(c.user.id, c.sid).run();
  await audit(c, 'user.password_change', c.user.id);
  mailLater(c, c.user.email, 'passwordChanged', { when: c.now });
  return json({ ok: true });
}, { auth: 'user' });

// Password reset via one-time link (links are generated by an admin; no e-mail infrastructure needed).
route('POST', '/api/v1/auth/reset', async (c) => {
  const b = await readJson(c);
  await rateLimit(c, 'reset', c.ip, lim(c.env, 'RL_LOGIN', 10));
  const token = str(b.token, 100);
  const pw = typeof b.password === 'string' ? b.password : '';
  if (pw.length < 8 || pw.length > 256) fail(400, 'weak_password');
  const id = await C.sha256Hex(token);
  const r = await c.db.prepare('SELECT * FROM password_resets WHERE id = ?').bind(id).first();
  if (!r || r.used || r.expires_at <= c.now) fail(400, 'invalid_token');
  const claim = await c.db.prepare('UPDATE password_resets SET used = 1 WHERE id = ? AND used = 0').bind(id).run();
  if (!claim.meta.changes) fail(400, 'invalid_token');
  await c.db.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').bind(await C.hashPassword(pw, pepper(c)), r.user_id).run();
  await c.db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(r.user_id).run();
  await audit(c, 'user.password_reset', r.user_id, '', 'reset-link');
  const ru = await c.db.prepare('SELECT email FROM users WHERE id = ?').bind(r.user_id).first();
  if (ru) mailLater(c, ru.email, 'passwordChanged', { when: c.now });
  return json({ ok: true });
}, { csrf: true });

// Self-service "forgot password": always the same generic 200 (no user enumeration).
const FORGOT_TTL = 30 * 60;
route('POST', '/api/v1/auth/forgot', async (c) => {
  const b = await readJson(c);
  await rateLimit(c, 'forgot-ip', c.ip, lim(c.env, 'RL_FORGOT', 5));
  const email = str(b.email, 300).trim().toLowerCase();
  await rateLimit(c, 'forgot-email', (await C.sha256Hex('forgot:' + email)).slice(0, 24), lim(c.env, 'RL_FORGOT_EMAIL', 3));
  const u = EMAIL_RE.test(email) ? await c.db.prepare('SELECT id, email, disabled FROM users WHERE email = ?').bind(email).first() : null;
  if (u && !u.disabled && mailReady(c)) {
    const token = C.randomToken(32);
    await c.db.prepare('INSERT INTO password_resets (id, user_id, expires_at, used, created_at) VALUES (?, ?, ?, 0, ?)')
      .bind(await C.sha256Hex(token), u.id, c.now + FORGOT_TTL, c.now).run();
    await audit(c, 'user.forgot', u.id, '', 'self-service');
    mailLater(c, u.email, 'forgot', { link: `${siteUrl(c)}/reset?token=${token}`, minutes: FORGOT_TTL / 60 });
  }
  return json({ ok: true });
}, { csrf: true });

// ------------------------------------------------------------------ invoice
route('GET', '/api/v1/orders/:code/invoice', async (c) => {
  const o = await c.db.prepare('SELECT * FROM orders WHERE code = ?').bind(c.params.code).first();
  if (!o || (o.user_id !== c.user.id && !c.user.is_admin)) fail(404, 'not_found');
  const u = await c.db.prepare('SELECT id, email, name FROM users WHERE id = ?').bind(o.user_id).first();
  const l = await c.db.prepare('SELECT id, project_id, plan FROM licenses WHERE id = ?').bind(o.license_id).first();
  const p = l ? await c.db.prepare('SELECT name FROM projects WHERE id = ?').bind(l.project_id).first() : null;
  const e = c.env;
  const plan = (await plansFor(c))[o.plan] || {};
  const si = await siteInfo(c);
  return json({
    order: publicOrder(o),
    buyer: { email: u ? u.email : '', name: u ? u.name : '' },
    license: l ? { id: l.id, project: p ? p.name : '' } : null,
    // plan limits shown on the line item (servers, concurrent players per server)
    item: { srv: Number(plan.srv) || 0, ccu: Number(plan.ccu) || 0 },
    seller: {
      name: si.seller_name || 'Peerova', address: si.seller_address, tax_id: si.seller_tax_id,
      email: si.contact_email, phone: si.seller_phone, website: si.seller_website,
    },
  });
}, { auth: 'user' });

route('POST', '/api/v1/projects', async (c) => {
  requireVerified(c);
  const b = await readJson(c);
  const name = str(b.name, 80).trim();
  if (!name) fail(400, 'name_required');
  const n = await c.db.prepare('SELECT COUNT(*) AS n FROM projects WHERE user_id = ?').bind(c.user.id).first();
  if (n && n.n >= 20) fail(400, 'too_many_projects');
  const project = await createProject(c, c.user.id, name);
  const lic = await createLicense(c, { userId: c.user.id, projectId: project.id, plan: 'dev', permanent: true });
  await audit(c, 'project.create', project.id, { license: lic.id });
  return json({ project, license: { id: lic.id, key: lic.key, plan: lic.plan, expires_at: lic.expires_at } }, 201);
}, { auth: 'user' });

// ------------------------------------------------------------------ project rename / delete
const PAID_PLANS = ['indie', 'pro', 'studio', 'enterprise'];
const projectName = (v) => {
  const n = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
  if (!n || n.length > 60) fail(400, 'bad_name');
  return n;
};
async function ownedProject(c, id) {
  const p = await c.db.prepare('SELECT id, user_id, name, created_at FROM projects WHERE id = ?').bind(String(id)).first();
  if (!p || p.user_id !== c.user.id) fail(404, 'not_found');
  return p;
}
async function renameProject(c, p, raw, action) {
  const name = projectName(raw);
  await c.db.prepare('UPDATE projects SET name = ? WHERE id = ?').bind(name, p.id).run();
  await audit(c, action, p.id, { from: p.name, to: name });
  return { id: p.id, name, created_at: p.created_at };
}
/**
 * Deletes a project: revokes its licenses, cancels pending orders, removes its lobbies / connect codes.
 * Refuses (409 project_has_paid_license) while a paid license is active and unexpired, unless `force` (admin).
 */
async function deleteProject(c, p, { force = false, confirm, action, byAdmin = false }) {
  if (typeof confirm !== 'string' || confirm.trim() !== p.name) fail(400, 'confirm_mismatch');
  const lics = (await c.db.prepare('SELECT id, plan, status, expires_at FROM licenses WHERE project_id = ?').bind(p.id).all()).results;
  const paid = lics.filter((l) => PAID_PLANS.includes(l.plan) && l.status === 'active' && l.expires_at > c.now && l.expires_at < FREE_EXPIRES_AT);
  if (paid.length && !force) fail(409, 'project_has_paid_license');
  const ids = lics.map((l) => l.id);
  let orders = 0;
  if (ids.length) {
    await c.db.prepare(`UPDATE licenses SET status = 'revoked', updated_at = ? WHERE id IN (${placeholders(ids.length)}) AND status != 'revoked'`).bind(c.now, ...ids).run();
    await c.db.prepare(`UPDATE activations SET revoked = 1 WHERE license_id IN (${placeholders(ids.length)})`).bind(...ids).run();
    const o = await c.db.prepare(`UPDATE orders SET status = 'cancelled' WHERE status = 'pending' AND license_id IN (${placeholders(ids.length)})`).bind(...ids).run();
    orders = o.meta.changes || 0;
  }
  const lob = await c.db.prepare('DELETE FROM lobbies WHERE app = ?').bind(p.id).run();
  await c.db.prepare('DELETE FROM lobby_samples WHERE app = ?').bind(p.id).run();
  await c.db.prepare('DELETE FROM projects WHERE id = ?').bind(p.id).run();
  await audit(c, action, p.id, { name: p.name, licenses: ids, paid_revoked: paid.map((l) => l.id), orders_cancelled: orders, lobbies: lob.meta.changes || 0, force: !!force });
  const owner = await c.db.prepare('SELECT email FROM users WHERE id = ?').bind(p.user_id).first();
  if (owner) mailLater(c, owner.email, 'projectDeleted', { project: p.name, when: c.now, by: byAdmin });
  return { ok: true, licenses_revoked: ids.length, orders_cancelled: orders, lobbies_removed: lob.meta.changes || 0 };
}

for (const m of ['POST', 'PATCH']) {
  route(m, '/api/v1/projects/:id', async (c) => {
    const b = await readJson(c);
    return json({ project: await renameProject(c, await ownedProject(c, c.params.id), b.name, 'project.rename') });
  }, { auth: 'user' });
}
route('DELETE', '/api/v1/projects/:id', async (c) => {
  const b = await readJson(c);
  return json(await deleteProject(c, await ownedProject(c, c.params.id), { confirm: b.confirm, action: 'project.delete' }));
}, { auth: 'user' });

route('POST', '/api/v1/licenses/:id/regenerate', async (c) => {
  const l = await ownedLicense(c, c.params.id);
  const key = C.generateLicenseKey();
  await c.db.prepare('UPDATE licenses SET key_hash = ?, key_hint = ?, updated_at = ? WHERE id = ?').bind(await C.sha256Hex(key), key.slice(-5), c.now, l.id).run();
  await audit(c, 'license.regenerate', l.id);
  mailLater(c, c.user.email, 'keyRegenerated', { license: { id: l.id, key_hint: key.slice(-5) } });
  return json({ license_id: l.id, key });
}, { auth: 'user' });

route('GET', '/api/v1/licenses/:id/activations', async (c) => {
  const l = await ownedLicense(c, c.params.id);
  const rows = (await c.db.prepare('SELECT id, mid, hostname, version, ip, first_seen, last_seen, revoked, ccu, last_telemetry FROM activations WHERE license_id = ? ORDER BY last_seen DESC LIMIT 200').bind(l.id).all()).results;
  const since = c.now - ACTIVATION_WINDOW;
  return json({ license_id: l.id, srv: l.srv, activations: rows.map((r) => ({ ...r, active: !r.revoked && r.last_seen >= since })) });
}, { auth: 'user' });

async function setActivationRevoked(c, value) {
  const a = await c.db.prepare('SELECT id, license_id FROM activations WHERE id = ?').bind(int(c.params.id, 0, 2 ** 52)).first();
  if (!a) fail(404, 'not_found');
  await ownedLicense(c, a.license_id);
  await c.db.prepare('UPDATE activations SET revoked = ? WHERE id = ?').bind(value, a.id).run();
  await audit(c, value ? 'activation.revoke' : 'activation.restore', a.license_id, { activation: a.id });
  return json({ ok: true });
}
route('POST', '/api/v1/activations/:id/revoke', (c) => setActivationRevoked(c, 1), { auth: 'user' });
route('POST', '/api/v1/activations/:id/restore', (c) => setActivationRevoked(c, 0), { auth: 'user' });

route('GET', '/api/v1/usage', async (c) => {
  const days = int(c.url.searchParams.get('days') || 14, 1, 90);
  let lids = (await c.db.prepare('SELECT id FROM licenses WHERE user_id = ?').bind(c.user.id).all()).results.map((r) => r.id);
  const only = c.url.searchParams.get('license');
  if (only) lids = lids.filter((x) => x === only);
  const today = Math.floor(c.now / DAY) * DAY;
  const start = today - (days - 1) * DAY;
  const series = [];
  for (let d = start; d <= today; d += DAY) series.push({ day: new Date(d * 1000).toISOString().slice(0, 10), ccu_peak: 0, ipv6: 0, mapped: 0, punched: 0, lan: 0, failures: 0 });
  if (lids.length) {
    const rows = (await c.db.prepare(`SELECT mid, ts, ccu, c_ipv6, c_mapped, c_punched, c_lan, failures FROM telemetry WHERE license_id IN (${placeholders(lids.length)}) AND ts >= ? ORDER BY ts ASC LIMIT 100000`)
      .bind(...lids, start).all()).results;
    const peak = {};
    for (const r of rows) {
      const i = Math.floor((r.ts - start) / DAY);
      const s = series[i];
      if (!s) continue;
      s.ipv6 += r.c_ipv6; s.mapped += r.c_mapped; s.punched += r.c_punched; s.lan += r.c_lan; s.failures += r.failures;
      const pk = i + ':' + r.mid;
      peak[pk] = Math.max(peak[pk] || 0, r.ccu);
    }
    for (const [pk, v] of Object.entries(peak)) series[+pk.split(':')[0]].ccu_peak += v;
  }
  return json({ days, series });
}, { auth: 'user' });

// ================================================================== ORDERS / CHECKOUT
async function newOrderCode(c) {
  for (let i = 0; i < 8; i++) {
    const b = C.randomBytes(4);
    const n = 10000000 + (((b[0] << 24) >>> 0) + (b[1] << 16) + (b[2] << 8) + b[3]) % 90000000;
    const code = String(n);
    if (!(await c.db.prepare('SELECT code FROM orders WHERE code = ?').bind(code).first())) return code;
  }
  fail(500, 'order_code');
}

function lemonCheckoutUrl(lemon, order, email) {
  const m = lemon.checkouts || {};
  const base = m[`${order.plan}:${order.months}`] || m[order.plan] || lemon.checkout_url || '';
  if (!base) return '';
  const u = new URL(base);
  u.searchParams.set('checkout[custom][order_code]', order.code);
  if (email) u.searchParams.set('checkout[email]', email);
  return u.toString();
}

async function payosCreateLink(c, order) {
  const cfg = await PAY.payConfig(c);
  if (!PAY.methodReady(cfg, 'payos')) return null;
  const e = { PAYOS_CLIENT_ID: cfg.payos.client_id, PAYOS_API_KEY: cfg.payos.api_key, PAYOS_CHECKSUM_KEY: cfg.payos.checksum_key };
  const returnUrl = `${siteUrl(c)}/dashboard?order=${order.code}`;
  const body = { orderCode: Number(order.code), amount: order.amount, description: `PEEROVA ${order.code}`, returnUrl, cancelUrl: returnUrl };
  body.signature = await C.hmacSha256Hex(e.PAYOS_CHECKSUM_KEY,
    `amount=${body.amount}&cancelUrl=${body.cancelUrl}&description=${body.description}&orderCode=${body.orderCode}&returnUrl=${body.returnUrl}`);
  try {
    const r = await fetch(cfg.payos.api_base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-id': e.PAYOS_CLIENT_ID, 'x-api-key': e.PAYOS_API_KEY },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    if (j && j.code === '00' && j.data && /^https:\/\//.test(String(j.data.checkoutUrl))) return { checkout_url: String(j.data.checkoutUrl), qr_code: String(j.data.qrCode || '') };
  } catch (err) { console.error('payos create link failed', err); }
  return null;
}

async function paymentInstructions(c, order) {
  const cfg = await PAY.payConfig(c);
  const content = `PEEROVA ${order.code}`;
  if (order.currency === 'VND') {
    const out = { method: 'bank_transfer', content, amount: order.amount, currency: 'VND' };
    if (PAY.methodReady(cfg, 'bank')) {
      const b = cfg.bank;
      out.bank_id = b.bank_id; out.account = b.account; out.account_name = b.account_name || '';
      out.qr_url = PAY.vietqrUrl(b, order.amount, content);
    }
    const payos = order.status === 'pending' ? await payosCreateLink(c, order) : null;
    if (payos) out.payos = payos;
    if (!out.qr_url && !payos) out.method = 'manual';
    return out;
  }
  const url = PAY.methodReady(cfg, 'lemon') ? lemonCheckoutUrl(cfg.lemon, order, c.user && c.user.email) : '';
  return url ? { method: 'redirect', url, amount: order.amount, currency: 'USD' } : { method: 'manual', amount: order.amount, currency: 'USD', content };
}

route('GET', '/api/v1/orders', async (c) => {
  const rows = (await c.db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 100').bind(c.user.id).all()).results;
  return json({ orders: rows });
}, { auth: 'user' });

route('POST', '/api/v1/orders', async (c) => {
  requireVerified(c);
  const b = await readJson(c);
  await rateLimit(c, 'order', c.user.id, lim(c.env, 'RL_ORDER', 10));
  const plan = str(b.plan, 20), months = int(b.months, 0, 120), currency = str(b.currency, 3).toUpperCase();
  if (!ALLOWED_MONTHS.includes(months)) fail(400, 'bad_months');
  if (currency !== 'VND' && currency !== 'USD') fail(400, 'bad_currency');
  const plans = await plansFor(c);
  const amount = orderAmount(plans, plan, months, currency);
  if (amount === null || !Number.isSafeInteger(amount) || amount < 0) fail(400, 'bad_plan');
  const lic = await ownedLicense(c, str(b.license_id, 64));
  if (lic.status !== 'active') fail(403, 'revoked');
  const code = await newOrderCode(c);
  if (amount === 0) {
    const p = plans[plan];
    await c.db.batch([
      c.db.prepare('UPDATE licenses SET plan = ?, srv = ?, ccu = ?, expires_at = ?, updated_at = ? WHERE id = ? AND status = ?')
        .bind(plan, p.srv, p.ccu, FREE_EXPIRES_AT, c.now, lic.id, 'active'),
      c.db.prepare('INSERT INTO orders (code, user_id, license_id, plan, months, currency, amount, status, provider, created_at, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(code, c.user.id, lic.id, plan, months, currency, 0, 'paid', 'free', c.now, c.now),
    ]);
    const license = await c.db.prepare('SELECT * FROM licenses WHERE id = ?').bind(lic.id).first();
    if (!license || license.status !== 'active') fail(409, 'revoked');
    const order = await c.db.prepare('SELECT * FROM orders WHERE code = ?').bind(code).first();
    await audit(c, 'license.activate_free', lic.id, { order: code, plan, from: lic.plan, amount: 0 });
    return json({ free: true, activated: true, order: publicOrder(order), license: publicLicense(license), payment: null }, 201);
  }
  await c.db.prepare('INSERT INTO orders (code, user_id, license_id, plan, months, currency, amount, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(code, c.user.id, lic.id, plan, months, currency, amount, 'pending', c.now).run();
  const order = await c.db.prepare('SELECT * FROM orders WHERE code = ?').bind(code).first();
  await audit(c, 'order.create', code, { plan, months, currency, amount, license: lic.id });
  const payment = await paymentInstructions(c, order);
  mailLater(c, c.user.email, 'orderCreated', { order, payment });
  return json({ order, payment }, 201);
}, { auth: 'user' });

route('GET', '/api/v1/orders/:code', async (c) => {
  const o = await c.db.prepare('SELECT * FROM orders WHERE code = ?').bind(c.params.code).first();
  if (!o || o.user_id !== c.user.id) fail(404, 'not_found');
  return json({ order: o, payment: o.status === 'pending' ? await paymentInstructions(c, o) : null });
}, { auth: 'user' });

route('POST', '/api/v1/orders/:code/cancel', async (c) => {
  const o = await c.db.prepare('SELECT * FROM orders WHERE code = ?').bind(c.params.code).first();
  if (!o || o.user_id !== c.user.id) fail(404, 'not_found');
  if (o.status !== 'pending') fail(409, 'not_pending');
  await c.db.prepare("UPDATE orders SET status = 'cancelled' WHERE code = ? AND status = 'pending'").bind(o.code).run();
  return json({ ok: true });
}, { auth: 'user' });

// ------------------------------------------------------------------ payment application
/** Marks the order paid (once) and extends / upgrades its license. */
async function fulfillOrder(c, order, provider, ref) {
  const r = await c.db.prepare("UPDATE orders SET status = 'paid', paid_at = ?, provider = ?, provider_ref = ? WHERE code = ? AND status != 'paid' AND status != 'refunded'")
    .bind(c.now, provider, str(ref, 200), order.code).run();
  if (!r.meta.changes) return false;
  const lic = await c.db.prepare('SELECT * FROM licenses WHERE id = ?').bind(order.license_id).first();
  if (!lic) return true;
  const plans = (await plansFor(c));
  const p = plans[order.plan];
  const paidPlan = plans[lic.plan] && plans[lic.plan].buyable;
  // Paid & still valid -> extend from current expiry; trial/none/expired -> start now.
  const base = paidPlan && lic.expires_at > c.now ? lic.expires_at : c.now;
  let keepFree = lic.expires_at >= FREE_EXPIRES_AT;
  let expires = keepFree ? FREE_EXPIRES_AT : Math.min(FREE_EXPIRES_AT, base + monthsToDays(order.months) * DAY);
  // A delayed payment for an old order must not replace a plan already chosen for free.
  if (!keepFree) {
    const updated = await c.db.prepare('UPDATE licenses SET plan = ?, srv = ?, ccu = ?, expires_at = ?, updated_at = ? WHERE id = ? AND expires_at < ?')
      .bind(order.plan, p.srv, p.ccu, expires, c.now, lic.id, FREE_EXPIRES_AT).run();
    if (!updated.meta.changes) {
      const current = await c.db.prepare('SELECT plan, expires_at FROM licenses WHERE id = ?').bind(lic.id).first();
      if (current && current.expires_at >= FREE_EXPIRES_AT) { keepFree = true; expires = FREE_EXPIRES_AT; lic.plan = current.plan; }
    }
  }
  await audit(c, 'license.extend', lic.id, { order: order.code, plan: keepFree ? lic.plan : order.plan, from: lic.expires_at, to: expires, retained_free: keepFree }, `system:${provider}`);
  const buyer = await c.db.prepare('SELECT email FROM users WHERE id = ?').bind(order.user_id).first();
  if (buyer) mailLater(c, buyer.email, 'paymentConfirmed', { order, expires, permanent: keepFree, currentPlan: lic.plan });
  return true;
}

async function applyPayment(c, { provider, eventId, orderCode, amount, currency, raw, force = false, actor }) {
  const pid = `${provider}:${str(eventId, 200)}`;
  const ins = await c.db.prepare('INSERT OR IGNORE INTO payments (id, provider, order_code, amount, currency, result, raw, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(pid, provider, str(orderCode, 40), int(amount, 0, 1e13), str(currency, 8), 'processing', str(raw, 8000), c.now).run();
  if (!ins.meta.changes) {
    const prev = await c.db.prepare('SELECT result FROM payments WHERE id = ?').bind(pid).first();
    return { duplicate: true, result: prev ? prev.result : '' };
  }
  let result;
  const order = orderCode ? await c.db.prepare('SELECT * FROM orders WHERE code = ?').bind(String(orderCode)).first() : null;
  if (!order) result = 'unmatched';
  else if (order.status === 'paid') result = 'already_paid';
  else if (order.status === 'refunded') result = 'order_refunded';
  else if (!force && currency && currency !== order.currency) result = 'currency_mismatch';
  else if (!force && int(amount, 0, 1e13) < order.amount) result = 'underpaid';
  else result = (await fulfillOrder(c, order, provider, eventId)) ? 'applied' : 'already_paid';
  await c.db.prepare('UPDATE payments SET result = ? WHERE id = ?').bind(result, pid).run();
  await audit(c, `payment.${result}`, orderCode || '-', { provider, event: pid, amount, currency }, actor || `system:${provider}`);
  return { duplicate: false, result };
}

async function recordIgnored(c, provider, eventId, raw) {
  await c.db.prepare('INSERT OR IGNORE INTO payments (id, provider, result, raw, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(`${provider}:${str(eventId, 200)}`, provider, 'ignored', str(raw, 8000), c.now).run();
}

// PayOS: signature = HMAC-SHA256(checksumKey, "k1=v1&k2=v2..." over data keys sorted).
function sortObj(o) {
  if (Array.isArray(o)) return o.map(sortObj);
  if (o && typeof o === 'object') return Object.keys(o).sort().reduce((a, k) => { a[k] = sortObj(o[k]); return a; }, {});
  return o;
}
export function payosSignString(data) {
  return Object.keys(data).sort().map((k) => {
    let v = data[k];
    if (v === null || v === undefined || v === 'null' || v === 'undefined') v = '';
    else if (typeof v === 'object') v = JSON.stringify(sortObj(v));
    return `${k}=${v}`;
  }).join('&');
}

route('GET', '/api/v1/pay/payos/webhook', async () => json({ ok: true }));
route('POST', '/api/v1/pay/payos/webhook', async (c) => {
  // Webhooks keep verifying while a key is configured, even if the method is hidden at checkout,
  // so payments already started are never lost.
  const payosKey = (await PAY.payConfig(c)).payos.checksum_key;
  if (!payosKey) fail(404, 'not_found');
  const raw = await readText(c);
  let body;
  try { body = JSON.parse(raw); } catch { fail(400, 'bad_json'); }
  const data = body && body.data;
  if (!data || typeof data !== 'object' || typeof body.signature !== 'string') fail(400, 'bad_payload');
  const expected = await C.hmacSha256Hex(payosKey, payosSignString(data));
  if (!C.timingSafeEqual(expected, body.signature.toLowerCase())) fail(401, 'bad_signature');
  const eventId = data.reference || `${data.paymentLinkId || ''}:${data.orderCode}`;
  const ok = (body.code === '00' || body.success === true) && (data.code === undefined || data.code === '00');
  if (!ok) { await recordIgnored(c, 'payos', eventId, raw); return json({ success: true, result: 'ignored' }); }
  const r = await applyPayment(c, { provider: 'payos', eventId, orderCode: String(data.orderCode), amount: data.amount, currency: data.currency || 'VND', raw });
  return json({ success: true, ...r });
});

// SePay: header "Authorization: Apikey <SEPAY_API_KEY>", transfer content contains "PEEROVA <code>".
route('POST', '/api/v1/pay/sepay/webhook', async (c) => {
  const sp = (await PAY.payConfig(c)).sepay;
  if (!sp.api_key || !sp.enabled) fail(404, 'not_found');
  const auth = (c.request.headers.get('authorization') || '').trim();
  const m = /^apikey\s+(.+)$/i.exec(auth);
  if (!m || !C.timingSafeEqual(m[1].trim(), sp.api_key)) fail(401, 'bad_signature');
  const raw = await readText(c);
  let b;
  try { b = JSON.parse(raw); } catch { fail(400, 'bad_json'); }
  if (!b || b.id === undefined || b.id === null) fail(400, 'bad_payload');
  if (b.transferType && b.transferType !== 'in') { await recordIgnored(c, 'sepay', b.id, raw); return json({ success: true, result: 'ignored' }); }
  const text = `${b.content || ''} ${b.description || ''} ${b.code || ''}`;
  const mm = /PEEROVA[\s\-_.:]*(\d{8})(?!\d)/i.exec(text);
  const r = await applyPayment(c, { provider: 'sepay', eventId: b.id, orderCode: mm ? mm[1] : '', amount: b.transferAmount, currency: 'VND', raw });
  return json({ success: true, ...r });
});

// Lemon Squeezy: X-Signature = hex HMAC-SHA256(raw body, webhook secret).
route('POST', '/api/v1/pay/lemonsqueezy/webhook', async (c) => {
  const lemonSecret = (await PAY.payConfig(c)).lemon.webhook_secret;
  if (!lemonSecret) fail(404, 'not_found');
  const raw = await readText(c);
  const sig = (c.request.headers.get('x-signature') || '').trim().toLowerCase();
  const expected = await C.hmacSha256Hex(lemonSecret, raw);
  if (!sig || !C.timingSafeEqual(expected, sig)) fail(401, 'bad_signature');
  let b;
  try { b = JSON.parse(raw); } catch { fail(400, 'bad_json'); }
  const meta = (b && b.meta) || {};
  const data = (b && b.data) || {};
  const attr = data.attributes || {};
  const event = str(meta.event_name, 64);
  const eventId = `${event}:${data.id}`;
  if (event !== 'order_created' || attr.status !== 'paid') { await recordIgnored(c, 'lemonsqueezy', eventId, raw); return json({ ok: true, result: 'ignored' }); }
  const custom = meta.custom_data || {};
  const usd = attr.subtotal_usd !== undefined ? attr.subtotal_usd : attr.subtotal;
  const r = await applyPayment(c, {
    provider: 'lemonsqueezy', eventId, orderCode: str(custom.order_code, 20),
    amount: usd, currency: attr.subtotal_usd !== undefined ? 'USD' : str(attr.currency, 8).toUpperCase(), raw,
  });
  return json({ ok: true, ...r });
});

// ================================================================== ADMIN
const A = { auth: 'admin' };

async function usersById(c, ids) {
  const uniq = [...new Set(ids)].filter(Boolean);
  const map = {};
  for (let i = 0; i < uniq.length; i += 50) {
    const part = uniq.slice(i, i + 50);
    const rows = (await c.db.prepare(`SELECT id, email, name FROM users WHERE id IN (${placeholders(part.length)})`).bind(...part).all()).results;
    for (const r of rows) map[r.id] = r;
  }
  return map;
}

route('GET', '/api/v1/admin/overview', async (c) => {
  const one = async (sql, ...p) => { const r = await c.db.prepare(sql).bind(...p).first(); return (r && Number(r.n)) || 0; };
  // MRR: paid orders whose term still covers "now", normalised to one month.
  const paid = (await c.db.prepare("SELECT user_id, amount, months, currency, paid_at FROM orders WHERE status = 'paid'").all()).results;
  const mrr = { VND: 0, USD: 0 };
  const payingUsers = new Set();
  for (const o of paid) {
    if (o.amount <= 0) continue;
    payingUsers.add(o.user_id);
    if (o.paid_at + monthsToDays(o.months) * DAY > c.now) mrr[o.currency] = (mrr[o.currency] || 0) + o.amount / o.months;
  }
  const users = await one('SELECT COUNT(*) AS n FROM users');
  const plansRows = (await c.db.prepare("SELECT plan FROM licenses WHERE status = 'active' AND expires_at > ?").bind(c.now).all()).results;
  const byPlan = {};
  for (const r of plansRows) byPlan[r.plan] = (byPlan[r.plan] || 0) + 1;
  return json({
    users,
    users_suspended: await one('SELECT COUNT(*) AS n FROM users WHERE disabled = 1'),
    licenses_active: plansRows.length,
    licenses_by_plan: byPlan,
    servers_online: await one('SELECT COUNT(*) AS n FROM activations WHERE revoked = 0 AND last_seen >= ?', c.now - RENEW_AFTER - 3600),
    servers_active: await one('SELECT COUNT(*) AS n FROM activations WHERE revoked = 0 AND last_seen >= ?', c.now - ACTIVATION_WINDOW),
    ccu_now: await one('SELECT SUM(ccu) AS n FROM activations WHERE last_telemetry >= ?', c.now - 1800),
    rdv_nodes: (await liveSupernodes(c, 1000)).length,
    rdv_servers: await one('SELECT COUNT(*) AS n FROM rdv_servers WHERE ts >= ?', c.now - RDV_TTL),
    lobbies_live: await one('SELECT COUNT(*) AS n FROM lobbies WHERE ts >= ?', c.now - LOBBY_TTL),
    players_online: await one('SELECT SUM(players) AS n FROM lobbies WHERE ts >= ?', c.now - LOBBY_TTL),
    orders_pending: await one("SELECT COUNT(*) AS n FROM orders WHERE status = 'pending'"),
    revenue_vnd: await one("SELECT SUM(amount) AS n FROM orders WHERE status = 'paid' AND currency = 'VND'"),
    revenue_usd_cents: await one("SELECT SUM(amount) AS n FROM orders WHERE status = 'paid' AND currency = 'USD'"),
    mrr_vnd: Math.round(mrr.VND), mrr_usd_cents: Math.round(mrr.USD),
    paying_users: payingUsers.size,
    conversion_trial_to_paid: users ? +(payingUsers.size / users).toFixed(4) : 0,
    ...(await overviewTrends(c, paid)),
  });
}, A);

/** Revenue today / this month (Vietnam time, UTC+7) and 30-day daily series of signups and paid revenue. */
async function overviewTrends(c, paid) {
  const TZ = 7 * 3600, DAYS = 30;
  const dayOf = (ts) => new Date((ts + TZ) * 1000).toISOString().slice(0, 10);
  const today = dayOf(c.now), month = today.slice(0, 7);
  const from = c.now - DAYS * DAY;
  const series = [];
  for (let i = DAYS - 1; i >= 0; i--) series.push({ day: dayOf(c.now - i * DAY), signups: 0, revenue_vnd: 0, revenue_usd_cents: 0, orders_paid: 0 });
  const byDay = new Map(series.map((d) => [d.day, d]));
  const signups = (await c.db.prepare('SELECT created_at FROM users WHERE created_at >= ?').bind(from).all()).results;
  for (const u of signups) { const d = byDay.get(dayOf(u.created_at)); if (d) d.signups++; }
  const out = { revenue_today_vnd: 0, revenue_today_usd_cents: 0, revenue_month_vnd: 0, revenue_month_usd_cents: 0, new_users_today: 0, new_users_7d: 0 };
  for (const o of paid) {
    if (!o.paid_at) continue;
    const day = dayOf(o.paid_at), vnd = o.currency === 'VND' ? o.amount : 0, usd = o.currency === 'USD' ? o.amount : 0;
    if (day === today) { out.revenue_today_vnd += vnd; out.revenue_today_usd_cents += usd; }
    if (day.startsWith(month)) { out.revenue_month_vnd += vnd; out.revenue_month_usd_cents += usd; }
    const d = byDay.get(day);
    if (d) { d.revenue_vnd += vnd; d.revenue_usd_cents += usd; d.orders_paid++; }
  }
  for (const u of signups) { if (dayOf(u.created_at) === today) out.new_users_today++; if (u.created_at >= c.now - 7 * DAY) out.new_users_7d++; }
  return { ...out, series };
}

route('GET', '/api/v1/admin/users', async (c) => {
  const q = str(c.url.searchParams.get('q'), 100).trim().toLowerCase();
  const rows = q
    ? (await c.db.prepare('SELECT id, email, name, disabled, created_at, last_login FROM users WHERE email LIKE ? OR id = ? ORDER BY created_at DESC LIMIT 100').bind(`%${q}%`, q).all()).results
    : (await c.db.prepare('SELECT id, email, name, disabled, created_at, last_login FROM users ORDER BY created_at DESC LIMIT 100').all()).results;
  const ids = rows.map((r) => r.id);
  const counts = {};
  if (ids.length) {
    const ls = (await c.db.prepare(`SELECT user_id FROM licenses WHERE user_id IN (${placeholders(ids.length)})`).bind(...ids).all()).results;
    for (const l of ls) counts[l.user_id] = (counts[l.user_id] || 0) + 1;
  }
  const ver = new Map((await c.db.prepare('SELECT user_id, email FROM email_verified').all()).results.map((v) => [v.user_id, String(v.email).toLowerCase()]));
  const verified = (r) => ver.get(r.id) === String(r.email).toLowerCase();
  return json({ users: rows.map((r) => ({ ...r, licenses: counts[r.id] || 0, email_verified: verified(r), is_admin: verified(r) && isAdminEmail(c.env, r.email) })) });
}, A);

route('GET', '/api/v1/admin/licenses', async (c) => {
  const q = str(c.url.searchParams.get('q'), 100).trim();
  let rows;
  if (!q) rows = (await c.db.prepare('SELECT * FROM licenses ORDER BY created_at DESC LIMIT 200').all()).results;
  else {
    const key = C.normalizeLicenseKey(q);
    const kh = key ? await C.sha256Hex(key) : '-';
    const users = (await c.db.prepare('SELECT id FROM users WHERE email LIKE ? LIMIT 50').bind(`%${q.toLowerCase()}%`).all()).results.map((u) => u.id);
    const userCond = users.length ? ` OR user_id IN (${placeholders(users.length)})` : '';
    rows = (await c.db.prepare(`SELECT * FROM licenses WHERE id = ? OR project_id = ? OR key_hash = ? OR key_hint = ? OR plan = ?${userCond} ORDER BY created_at DESC LIMIT 200`)
      .bind(q, q, kh, q.toUpperCase(), q.toLowerCase(), ...users).all()).results;
  }
  const umap = await usersById(c, rows.map((r) => r.user_id));
  const counts = await activeCounts(c, rows.map((r) => r.id));
  return json({ licenses: rows.map((r) => ({ ...publicLicense(r, counts[r.id] || 0), user_id: r.user_id, email: (umap[r.user_id] || {}).email || '' })) });
}, A);

route('POST', '/api/v1/admin/licenses', async (c) => {
  const b = await readJson(c);
  const email = str(b.email, 300).trim().toLowerCase();
  const u = await c.db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (!u) fail(404, 'user_not_found');
  const plans = (await plansFor(c));
  const plan = str(b.plan, 20);
  if (!plans[plan] || plan === 'none' || plan === 'trial') fail(400, 'bad_plan');
  const days = int(b.days, 1, 3650);
  let project = b.project_id ? await c.db.prepare('SELECT id, user_id FROM projects WHERE id = ?').bind(str(b.project_id, 64)).first() : null;
  if (project && project.user_id !== u.id) fail(400, 'bad_project');
  if (!project) project = await createProject(c, u.id, str(b.project_name, 80).trim() || 'Manual license');
  const lic = await createLicense(c, {
    userId: u.id, projectId: project.id, plan, days, permanent: true,
    srv: b.srv !== undefined ? int(b.srv, 0, 1e6) : undefined, ccu: b.ccu !== undefined ? int(b.ccu, 0, 1e9) : undefined, note: str(b.note, 200),
  });
  await audit(c, 'admin.license.create', lic.id, { email, plan, days });
  return json({ license_id: lic.id, project_id: project.id, key: lic.key, expires_at: lic.expires_at }, 201);
}, A);

route('POST', '/api/v1/admin/licenses/:id', async (c) => {
  const b = await readJson(c);
  const l = await c.db.prepare('SELECT * FROM licenses WHERE id = ?').bind(c.params.id).first();
  if (!l) fail(404, 'not_found');
  const plans = (await plansFor(c));
  const action = str(b.action, 20);
  if (action === 'extend') {
    const days = int(b.days, -3650, 3650);
    if (!days) fail(400, 'bad_days');
    const expires = Math.min(FREE_EXPIRES_AT, Math.max(l.expires_at, c.now) + days * DAY);
    if (l.expires_at < FREE_EXPIRES_AT) await c.db.prepare('UPDATE licenses SET expires_at = ?, updated_at = ? WHERE id = ? AND expires_at < ?')
      .bind(expires, c.now, l.id, FREE_EXPIRES_AT).run();
  } else if (action === 'set_plan') {
    const plan = str(b.plan, 20);
    if (!plans[plan] || plan === 'trial') fail(400, 'bad_plan');
    const srv = b.srv !== undefined && b.srv !== '' ? int(b.srv, 0, 1e6) : plans[plan].srv;
    const ccu = b.ccu !== undefined && b.ccu !== '' ? int(b.ccu, 0, 1e9) : plans[plan].ccu;
    await c.db.prepare('UPDATE licenses SET plan = ?, srv = ?, ccu = ?, updated_at = ? WHERE id = ?').bind(plan, srv, ccu, c.now, l.id).run();
  } else if (action === 'revoke' || action === 'restore') {
    await c.db.prepare('UPDATE licenses SET status = ?, updated_at = ? WHERE id = ?').bind(action === 'revoke' ? 'revoked' : 'active', c.now, l.id).run();
  } else if (action === 'set_limits') {
    await c.db.prepare('UPDATE licenses SET srv = ?, ccu = ?, updated_at = ? WHERE id = ?').bind(int(b.srv, 0, 1e6), int(b.ccu, 0, 1e9), c.now, l.id).run();
  } else if (action === 'note') {
    await c.db.prepare('UPDATE licenses SET note = ?, updated_at = ? WHERE id = ?').bind(str(b.note, 200), c.now, l.id).run();
  } else fail(400, 'bad_action');
  await audit(c, `admin.license.${action}`, l.id, b);
  const fresh = await c.db.prepare('SELECT * FROM licenses WHERE id = ?').bind(l.id).first();
  return json({ license: publicLicense(fresh) });
}, A);

route('GET', '/api/v1/admin/orders', async (c) => {
  const status = str(c.url.searchParams.get('status'), 20);
  const provider = str(c.url.searchParams.get('provider'), 20);
  const q = str(c.url.searchParams.get('q'), 60).trim();
  const conds = [], params = [];
  if (status) { conds.push('status = ?'); params.push(status); }
  if (provider) { conds.push('provider = ?'); params.push(provider); }
  if (q) {
    const users = (await c.db.prepare('SELECT id FROM users WHERE email LIKE ? LIMIT 50').bind(`%${q.toLowerCase()}%`).all()).results.map((u) => u.id);
    conds.push(`(code = ? OR license_id = ? OR user_id = ?${users.length ? ` OR user_id IN (${placeholders(users.length)})` : ''})`);
    params.push(q, q, q, ...users);
  }
  const rows = (await c.db.prepare(`SELECT * FROM orders${conds.length ? ' WHERE ' + conds.join(' AND ') : ''} ORDER BY created_at DESC LIMIT 300`).bind(...params).all()).results;
  const umap = await usersById(c, rows.map((r) => r.user_id));
  return json({ orders: rows.map((r) => ({ ...r, email: (umap[r.user_id] || {}).email || '' })) });
}, A);

route('POST', '/api/v1/admin/orders/:code/refund', async (c) => {
  const o = await c.db.prepare('SELECT * FROM orders WHERE code = ?').bind(c.params.code).first();
  if (!o) fail(404, 'not_found');
  if (o.status !== 'paid') fail(409, 'not_paid');
  if (o.amount === 0 || o.provider === 'free') fail(409, 'free_order');
  const b = await readJson(c);
  const note = str(b.note, 300).trim();
  if (!note) fail(400, 'note_required');
  await c.db.prepare("UPDATE orders SET status = 'refunded', note = ? WHERE code = ?").bind(note, o.code).run();
  let license = null;
  if (b.shorten_license) {
    // Remove the time this order granted (never below "now").
    const l = await c.db.prepare('SELECT * FROM licenses WHERE id = ?').bind(o.license_id).first();
    if (l && l.expires_at < FREE_EXPIRES_AT) {
      const expires = Math.max(c.now, l.expires_at - monthsToDays(o.months) * DAY);
      await c.db.prepare('UPDATE licenses SET expires_at = ?, updated_at = ? WHERE id = ? AND expires_at < ?')
        .bind(expires, c.now, l.id, FREE_EXPIRES_AT).run();
      license = await c.db.prepare('SELECT id, expires_at FROM licenses WHERE id = ?').bind(l.id).first();
    }
  }
  await audit(c, 'admin.order.refund', o.code, { note, shorten_license: !!b.shorten_license });
  return json({ ok: true, license });
}, A);

route('GET', '/api/v1/admin/payments', async (c) => {
  const provider = str(c.url.searchParams.get('provider'), 20);
  const rows = provider
    ? (await c.db.prepare('SELECT id, provider, order_code, amount, currency, result, created_at FROM payments WHERE provider = ? ORDER BY created_at DESC LIMIT 300').bind(provider).all()).results
    : (await c.db.prepare('SELECT id, provider, order_code, amount, currency, result, created_at FROM payments ORDER BY created_at DESC LIMIT 300').all()).results;
  return json({ payments: rows });
}, A);

// ------------------------------------------------------------------ admin: users CRUD
async function adminUser(c, id) {
  const u = await c.db.prepare('SELECT id, email, name, disabled, created_at, last_login FROM users WHERE id = ?').bind(id).first();
  if (!u) fail(404, 'not_found');
  return u;
}

route('POST', '/api/v1/admin/users', async (c) => {
  const b = await readJson(c);
  const email = str(b.email, 300).trim().toLowerCase();
  if (!EMAIL_RE.test(email)) fail(400, 'bad_email');
  if (await c.db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first()) fail(409, 'email_taken');
  const uid = C.randomId('usr');
  // Random unusable password; the admin hands out a reset link.
  await c.db.prepare('INSERT INTO users (id, email, name, pw_hash, disabled, created_at, last_login) VALUES (?, ?, ?, ?, 0, ?, 0)')
    .bind(uid, email, str(b.name, 80).trim(), await C.hashPassword(C.randomToken(24), pepper(c)), c.now).run();
  const project = await createProject(c, uid, str(b.project, 80).trim() || 'My first project');
  const license = await createLicense(c, { userId: uid, projectId: project.id, plan: 'dev', permanent: true });
  const reset = await makeResetLink(c, uid);
  await audit(c, 'admin.user.create', uid, { email, license: license.id });
  return json({ user: await adminUser(c, uid), reset_url: reset, license_key: license.key, license: { id: license.id, plan: license.plan, expires_at: license.expires_at }, trial_key: null }, 201);
}, A);

async function makeResetLink(c, userId) {
  const token = C.randomToken(32);
  await c.db.prepare('INSERT INTO password_resets (id, user_id, expires_at, used, created_at) VALUES (?, ?, ?, 0, ?)')
    .bind(await C.sha256Hex(token), userId, c.now + DAY, c.now).run();
  return `${siteUrl(c)}/reset?token=${token}`;
}

route('GET', '/api/v1/admin/users/:id', async (c) => {
  const u = await adminUser(c, c.params.id);
  const sessions = await c.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND expires_at > ?').bind(u.id, c.now).first();
  const uv = await isVerified(c, u);
  const view = await dashboardData(c, { id: u.id, email: u.email, name: u.name, created_at: u.created_at, is_admin: uv && isAdminEmail(c.env, u.email), email_verified: uv });
  const log = (await c.db.prepare('SELECT * FROM audit_log WHERE target = ? OR actor = ? ORDER BY id DESC LIMIT 50').bind(u.id, u.email).all()).results;
  return json({ user: { ...u, is_admin: uv && isAdminEmail(c.env, u.email), email_verified: uv, active_sessions: sessions ? sessions.n : 0 }, view, audit: log });
}, A);

route('POST', '/api/v1/admin/users/:id', async (c) => {
  const u = await adminUser(c, c.params.id);
  const b = await readJson(c);
  const action = str(b.action, 30);
  let extra = {};
  if (action === 'suspend' || action === 'unsuspend') {
    if (action === 'suspend' && u.email === c.user.email) fail(400, 'cannot_suspend_self');
    await c.db.prepare('UPDATE users SET disabled = ? WHERE id = ?').bind(action === 'suspend' ? 1 : 0, u.id).run();
    if (action === 'suspend') await c.db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id).run();
  } else if (action === 'update') {
    const name = b.name !== undefined ? str(b.name, 80).trim() : u.name;
    let email = u.email;
    if (b.email !== undefined) {
      email = str(b.email, 300).trim().toLowerCase();
      if (!EMAIL_RE.test(email)) fail(400, 'bad_email');
      const other = await c.db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
      if (other && other.id !== u.id) fail(409, 'email_taken');
    }
    await c.db.prepare('UPDATE users SET name = ?, email = ? WHERE id = ?').bind(name, email, u.id).run();
  } else if (action === 'reset_link') {
    extra.reset_url = await makeResetLink(c, u.id);
  } else if (action === 'logout_all') {
    await c.db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id).run();
  } else fail(400, 'bad_action');
  await audit(c, `admin.user.${action}`, u.id, action === 'update' ? { name: b.name, email: b.email } : '');
  return json({ user: await adminUser(c, u.id), ...extra });
}, A);

route('DELETE', '/api/v1/admin/users/:id', async (c) => {
  const u = await adminUser(c, c.params.id);
  if (u.email === c.user.email) fail(400, 'cannot_delete_self');
  const paidOrders = await c.db.prepare("SELECT COUNT(*) AS n FROM orders WHERE user_id = ? AND status IN ('paid', 'refunded')").bind(u.id).first();
  if (paidOrders && paidOrders.n) fail(409, 'has_paid_orders', { hint: 'suspend instead (invoices must be kept)' });
  const lics = (await c.db.prepare('SELECT id FROM licenses WHERE user_id = ?').bind(u.id).all()).results.map((l) => l.id);
  const stmts = [];
  if (lics.length) stmts.push(c.db.prepare(`DELETE FROM activations WHERE license_id IN (${placeholders(lics.length)})`).bind(...lics));
  for (const t of ['licenses', 'projects', 'sessions', 'orders', 'password_resets']) stmts.push(c.db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(u.id));
  stmts.push(c.db.prepare('DELETE FROM users WHERE id = ?').bind(u.id));
  await c.db.batch(stmts);
  await audit(c, 'admin.user.delete', u.id, { email: u.email });
  return json({ ok: true });
}, A);

// ------------------------------------------------------------------ admin: machines (activations)
route('GET', '/api/v1/admin/licenses/:id/activations', async (c) => {
  const l = await c.db.prepare('SELECT id, srv FROM licenses WHERE id = ?').bind(c.params.id).first();
  if (!l) fail(404, 'not_found');
  const rows = (await c.db.prepare('SELECT * FROM activations WHERE license_id = ? ORDER BY last_seen DESC LIMIT 500').bind(l.id).all()).results;
  const since = c.now - ACTIVATION_WINDOW;
  return json({ license_id: l.id, srv: l.srv, activations: rows.map((r) => ({ ...r, active: !r.revoked && r.last_seen >= since })) });
}, A);

route('POST', '/api/v1/admin/activations/:id', async (c) => {
  const a = await c.db.prepare('SELECT * FROM activations WHERE id = ?').bind(int(c.params.id, 0, 2 ** 52)).first();
  if (!a) fail(404, 'not_found');
  const b = await readJson(c);
  const action = str(b.action, 20);
  // kick = forget the machine (frees the slot; it may lease again). revoke = block this machine.
  if (action === 'kick') await c.db.prepare('DELETE FROM activations WHERE id = ?').bind(a.id).run();
  else if (action === 'revoke' || action === 'restore') await c.db.prepare('UPDATE activations SET revoked = ? WHERE id = ?').bind(action === 'revoke' ? 1 : 0, a.id).run();
  else fail(400, 'bad_action');
  await audit(c, `admin.activation.${action}`, a.license_id, { activation: a.id, mid: a.mid });
  return json({ ok: true });
}, A);

// ------------------------------------------------------------------ admin: plans editor (stored in DB)
route('GET', '/api/v1/admin/plans', async (c) => {
  const row = await c.db.prepare("SELECT v, updated_at FROM settings WHERE k = 'plans'").first();
  return json({ plans: await plansFor(c), defaults: getPlans(c.env), override: row ? JSON.parse(row.v) : {}, updated_at: row ? row.updated_at : 0 });
}, A);

route('POST', '/api/v1/admin/plans', async (c) => {
  const b = await readJson(c);
  let clean;
  try { clean = sanitizePlanEdit(b.plans === undefined ? {} : b.plans); } catch (e) { console.error('bad plans edit:', e.message); fail(400, 'bad_plans', { field: String(e.message).split(':')[1] || '' }); }
  const existing = await c.db.prepare("SELECT v FROM settings WHERE k = 'plans'").first();
  let previous = {};
  if (existing) { try { previous = JSON.parse(existing.v); } catch { /* ignore a malformed saved override */ } }
  const merged = mergePlanEdits(previous, clean);
  if (b.reset) await c.db.prepare("DELETE FROM settings WHERE k = 'plans'").run();
  else if (existing) await c.db.prepare("UPDATE settings SET v = ?, updated_at = ? WHERE k = 'plans'").bind(JSON.stringify(merged), c.now).run();
  else await c.db.prepare("INSERT INTO settings (k, v, updated_at) VALUES ('plans', ?, ?)").bind(JSON.stringify(merged), c.now).run();
  c._plans = null;
  await audit(c, b.reset ? 'admin.plans.reset' : 'admin.plans.update', 'plans', b.reset ? '' : clean);
  return json({ plans: await plansFor(c) });
}, A);

// ------------------------------------------------------------------ payment settings (admin + 2FA)
route('GET', '/api/v1/admin/settings/site', async (c) => {
  const si = await siteInfo(c);
  const fields = {};
  for (const [f, env] of Object.entries(SITE_FIELDS)) fields[f] = { value: si[f], source: si._src[f], env };
  return json({ fields, updated_at: si._meta.updated_at, updated_by: si._meta.updated_by });
}, A);
route('POST', '/api/v1/admin/settings/site', async (c) => {
  const b = await readJson(c);
  const input = b.fields && typeof b.fields === 'object' ? b.fields : {};
  const changed = [];
  for (const [f, raw] of Object.entries(input)) {
    if (!(f in SITE_FIELDS)) fail(400, 'bad_setting', { field: f });
    const k = `site.${f}`;
    if (raw === null || raw === '') { await c.db.prepare('DELETE FROM app_settings WHERE k = ?').bind(k).run(); changed.push(f + ':cleared'); continue; }
    if (typeof raw !== 'string') fail(400, 'bad_setting', { field: f });
    const v = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!v || v.length > 300) fail(400, 'bad_setting', { field: f });
    if (f === 'contact_email' && !EMAIL_RE.test(v)) fail(400, 'bad_setting', { field: f });
    if ((f === 'support_url' || f === 'seller_website') && !/^https:\/\/[^\s]+$/i.test(v)) fail(400, 'bad_setting', { field: f });
    const ex = await c.db.prepare('SELECT k FROM app_settings WHERE k = ?').bind(k).first();
    if (ex) await c.db.prepare('UPDATE app_settings SET v = ?, updated_at = ?, updated_by = ? WHERE k = ?').bind(v, c.now, c.user.email, k).run();
    else await c.db.prepare('INSERT INTO app_settings (k, v, updated_at, updated_by) VALUES (?, ?, ?, ?)').bind(k, v, c.now, c.user.email).run();
    changed.push(f);
  }
  if (!changed.length) fail(400, 'bad_setting', { field: '' });
  c._site = null;
  await audit(c, 'admin.site.update', 'site', { fields: changed });
  return json({ ok: true, changed });
}, A);

route('GET', '/api/v1/admin/settings/payment', async (c) => json(PAY.adminView(await PAY.payConfig(c), siteUrl(c))), A);

route('POST', '/api/v1/admin/settings/payment', async (c) => {
  const b = await readJson(c);
  let ops;
  try { ops = PAY.sanitizeEdit(b.settings || {}); } catch (e) { fail(400, 'bad_setting', { field: String(e.message).split(':')[1] || '' }); }
  if (!ops.length) fail(400, 'bad_setting', { field: '' });
  try { await PAY.applyEdit(c, ops); } catch (e) { console.error('payment settings write failed:', e && e.message); fail(503, 'unavailable'); }
  // Audit + admin alert list only which fields changed, never their values.
  await audit(c, 'admin.payment.update', 'payment', { fields: ops.map((o) => o.field + (o.v === null ? ':cleared' : '')) });
  return json(PAY.adminView(await PAY.payConfig(c), siteUrl(c)));
}, A);

route('POST', '/api/v1/admin/settings/payment/test', async (c) => {
  const b = await readJson(c);
  const m = str(b.method, 10);
  if (!PAY.METHODS.includes(m)) fail(400, 'bad_method');
  return json(await PAY.testMethod(await PAY.payConfig(c), m, siteUrl(c)));
}, A);

// admin: rename / delete any project (force-delete with paid licenses needs force + typed name)
async function adminProject(c, id) {
  const p = await c.db.prepare('SELECT id, user_id, name, created_at FROM projects WHERE id = ?').bind(String(id)).first();
  if (!p) fail(404, 'not_found');
  return p;
}
route('POST', '/api/v1/admin/projects/:id', async (c) => {
  const b = await readJson(c);
  return json({ project: await renameProject(c, await adminProject(c, c.params.id), b.name, 'admin.project.rename') });
}, A);
route('DELETE', '/api/v1/admin/projects/:id', async (c) => {
  const b = await readJson(c);
  return json(await deleteProject(c, await adminProject(c, c.params.id), { confirm: b.confirm, force: b.force === true, action: 'admin.project.delete', byAdmin: true }));
}, A);

route('POST', '/api/v1/admin/orders/:code/mark-paid', async (c) => {
  const o = await c.db.prepare('SELECT * FROM orders WHERE code = ?').bind(c.params.code).first();
  if (!o) fail(404, 'not_found');
  const b = await readJson(c);
  const r = await applyPayment(c, {
    provider: 'manual', eventId: o.code, orderCode: o.code, amount: o.amount, currency: o.currency,
    raw: JSON.stringify({ by: c.user.email, note: str(b.note, 200) }), force: true, actor: c.user.email,
  });
  return json({ ok: true, ...r });
}, A);

route('GET', '/api/v1/admin/audit', async (c) => {
  const q = str(c.url.searchParams.get('q'), 100).trim();
  const rows = q
    ? (await c.db.prepare('SELECT * FROM audit_log WHERE action LIKE ? OR target = ? OR actor LIKE ? ORDER BY id DESC LIMIT 300').bind(`%${q}%`, q, `%${q}%`).all()).results
    : (await c.db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 300').all()).results;
  return json({ entries: rows });
}, A);


// ================================================================== EMAIL: admin test + scheduled reminders
route('GET', '/api/v1/admin/mail', async (c) => {
  const cfg = mailConfig(c.env);
  return json({ configured: mailConfigured(c.env), transport: !!c.connectSmtp, host: cfg.host, port: cfg.port, tls: cfg.tls, from: cfg.from, user: cfg.user ? cfg.user.replace(/^(.).*(@.*)$/, '$1***$2') : '' });
}, A);

route('POST', '/api/v1/admin/mail/test', async (c) => {
  if (!mailReady(c)) fail(503, 'mail_not_configured');
  await rateLimit(c, 'mail-test', c.user.id, 5);
  try {
    const r = await sendTemplate(c, c.user.email, 'test', {});
    await audit(c, 'admin.mail.test', c.user.email, { code: r.code });
    return json({ ok: true, to: c.user.email, code: r.code, response: r.response });
  } catch (e) {
    await audit(c, 'admin.mail.test_failed', c.user.email, { code: e.code || 0 });
    console.error('admin test mail failed:', e && e.code, e && e.message);
    return json({ error: 'mail_failed', code: e.code || 0 }, 502);
  }
}, A);

/** Expiry reminders (7/3/1 days, expired). Idempotent via sent_notifications. Returns the list sent. */
export async function runReminders(c) {
  const sent = [];
  if (!mailReady(c)) return sent;
  const rows = (await c.db.prepare("SELECT id, user_id, plan, status, expires_at FROM licenses WHERE status = 'active' AND plan != 'none' AND expires_at >= ? AND expires_at <= ?")
    .bind(c.now - 2 * DAY, c.now + 7 * DAY).all()).results;
  const users = await usersById(c, rows.map((r) => r.user_id));
  const disabled = new Set();
  for (const id of Object.keys(users)) {
    const u = await c.db.prepare('SELECT disabled FROM users WHERE id = ?').bind(id).first();
    if (u && u.disabled) disabled.add(id);
  }
  for (const l of rows) {
    const u = users[l.user_id];
    if (!u || disabled.has(l.user_id)) continue;
    const left = l.expires_at - c.now;
    const kind = left <= 0 ? 'expired' : left <= DAY ? 'exp1' : left <= 3 * DAY ? 'exp3' : 'exp7';
    const id = `${l.id}:${kind}:${l.expires_at}`;
    const ins = await c.db.prepare('INSERT OR IGNORE INTO sent_notifications (id, kind, target, created_at) VALUES (?, ?, ?, ?)').bind(id, kind, u.email, c.now).run();
    if (!ins.meta.changes) continue;
    try {
      if (kind === 'expired') await sendTemplate(c, u.email, 'expired', { license: l });
      else await sendTemplate(c, u.email, 'expiring', { license: l, days: Math.max(1, Math.ceil(left / DAY)) });
      sent.push({ license: l.id, kind, to: u.email });
    } catch (e) {
      // allow a retry on the next run
      await c.db.prepare('DELETE FROM sent_notifications WHERE id = ?').bind(id).run();
      console.error('reminder mail failed:', l.id, kind, e && e.code, e && e.message);
    }
  }
  return sent;
}

/** Entry point for schedulers (Cloudflare Cron Worker, Node setInterval). */
export async function runScheduled(env, ctx = {}) {
  const c = { env, db: env.DB, now: Math.floor(Date.now() / 1000), url: null, connectSmtp: ctx.connectSmtp || null, waitUntil: () => {} };
  return runReminders(c);
}

route('POST', '/api/v1/admin/reminders/run', async (c) => {
  const sent = await runReminders(c);
  await audit(c, 'admin.reminders.run', '', { sent: sent.length });
  return json({ ok: true, sent });
}, A);
