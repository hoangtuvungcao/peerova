// Payment settings: admin-editable in D1 (table app_settings), env vars stay as defaults.
// Effective value = DB row if present, else env var. Secrets are stored AES-GCM encrypted
// (key derived with HKDF from TOTP_KEY, fallback LICENSE_SIGNING_KEY — same scheme as TOTP secrets)
// and are never returned to the browser: the admin view only shows { set, hint: '••••1234' }.
import * as TOTP from './totp.js';
import { hmacSha256Hex } from './crypto.js';

/** Common Vietnamese banks (VietQR short codes). */
export const VN_BANKS = [
  ['VCB', 'Vietcombank'], ['MB', 'MB Bank'], ['TCB', 'Techcombank'], ['ACB', 'ACB'], ['BIDV', 'BIDV'],
  ['ICB', 'VietinBank'], ['VBA', 'Agribank'], ['VPB', 'VPBank'], ['TPB', 'TPBank'], ['VIB', 'VIB'],
  ['STB', 'Sacombank'], ['SHB', 'SHB'], ['HDB', 'HDBank'], ['OCB', 'OCB'], ['MSB', 'MSB'],
  ['SEAB', 'SeABank'], ['LPB', 'LPBank'], ['EIB', 'Eximbank'], ['NAB', 'Nam A Bank'], ['VCCB', 'BVBank'],
  ['ABB', 'ABBANK'], ['BAB', 'Bac A Bank'], ['PGB', 'PGBank'], ['KLB', 'KienlongBank'], ['CAKE', 'CAKE by VPBank'],
  ['TIMO', 'Timo'], ['UBANK', 'Ubank by VPBank'],
];

// [method, field, env var, kind]  kind: 'bool' | 'text' | 'secret' | 'json'
export const FIELDS = [
  ['bank', 'enabled', null, 'bool'],
  ['bank', 'bank_id', 'BANK_ID', 'text'],
  ['bank', 'account', 'BANK_ACCOUNT', 'text'],
  ['bank', 'account_name', 'BANK_ACCOUNT_NAME', 'text'],
  ['payos', 'enabled', null, 'bool'],
  ['payos', 'client_id', 'PAYOS_CLIENT_ID', 'text'],
  ['payos', 'api_key', 'PAYOS_API_KEY', 'secret'],
  ['payos', 'checksum_key', 'PAYOS_CHECKSUM_KEY', 'secret'],
  ['sepay', 'enabled', null, 'bool'],
  ['sepay', 'api_key', 'SEPAY_API_KEY', 'secret'],
  ['lemon', 'enabled', null, 'bool'],
  ['lemon', 'checkout_url', 'LEMONSQUEEZY_CHECKOUT_URL', 'text'],
  ['lemon', 'checkouts', 'LEMONSQUEEZY_CHECKOUTS', 'json'],
  ['lemon', 'webhook_secret', 'LEMONSQUEEZY_WEBHOOK_SECRET', 'secret'],
];
export const METHODS = ['bank', 'payos', 'sepay', 'lemon'];
const dbKey = (m, f) => `pay.${m}.${f}`;
const aad = (k) => `peerova/settings/${k}`;

function parseJsonMap(s) {
  if (!s) return {};
  if (typeof s === 'object') return s;
  try { const o = JSON.parse(s); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; }
}

async function readRows(db) {
  try {
    return ((await db.prepare("SELECT k, v, updated_at, updated_by FROM app_settings").all()).results || []).filter((r) => String(r.k).startsWith('pay.'));
  } catch (e) {
    // Table not migrated yet: behave exactly like the env-only configuration.
    console.error('app_settings unavailable, using env payment config:', e && e.message);
    return [];
  }
}

/** Effective payment configuration (DB over env). Cached per request on c._pay. */
export async function payConfig(c) {
  if (c._pay) return c._pay;
  const rows = await readRows(c.db);
  const byKey = Object.fromEntries(rows.map((r) => [r.k, r]));
  const cfg = { _src: {}, _meta: { updated_at: 0, updated_by: '' } };
  for (const r of rows) if (r.updated_at > cfg._meta.updated_at) cfg._meta = { updated_at: r.updated_at, updated_by: r.updated_by || '' };
  for (const m of METHODS) cfg[m] = {};
  for (const [m, f, envName, kind] of FIELDS) {
    const k = dbKey(m, f);
    const row = byKey[k];
    let v; let src = '';
    if (row) {
      src = 'db';
      if (kind === 'secret') {
        try { v = await TOTP.decryptSecret(c.env, String(row.v).replace(/^enc:/, ''), aad(k)); } catch (e) { console.error('cannot decrypt setting', k); v = ''; src = ''; }
      } else v = row.v;
    } else if (envName && c.env && c.env[envName]) { v = String(c.env[envName]); src = 'env'; }
    if (kind === 'bool') v = row ? row.v === '1' : true;
    else if (kind === 'json') v = parseJsonMap(v);
    else v = v ? String(v) : '';
    cfg[m][f] = v; cfg._src[k] = src;
  }
  cfg.payos.api_base = (c.env && c.env.PAYOS_API_BASE) || 'https://api-merchant.payos.vn/v2/payment-requests';
  c._pay = cfg;
  return cfg;
}

/** Whether a method is usable at checkout (enabled + fully configured). */
export function methodReady(cfg, m) {
  const x = cfg[m];
  if (!x || !x.enabled) return false;
  if (m === 'bank') return !!(x.bank_id && x.account);
  if (m === 'payos') return !!(x.client_id && x.api_key && x.checksum_key);
  if (m === 'sepay') return !!x.api_key;
  if (m === 'lemon') return !!(x.checkout_url || Object.keys(x.checkouts).length);
  return false;
}

export function vietqrUrl(bank, amount, content) {
  if (!bank.bank_id || !bank.account) return '';
  const q = new URLSearchParams();
  if (amount) q.set('amount', String(amount));
  if (content) q.set('addInfo', content);
  if (bank.account_name) q.set('accountName', bank.account_name);
  return `https://img.vietqr.io/image/${encodeURIComponent(bank.bank_id)}-${encodeURIComponent(bank.account)}-compact2.png?${q.toString().replace(/\+/g, '%20')}`;
}

const hint = (s) => (s ? '••••' + String(s).slice(-4) : '');

/** Admin view: values for text/bool/json fields, { set, hint, source } for secrets. Never includes a secret. */
export function adminView(cfg, origin) {
  const out = {};
  for (const m of METHODS) out[m] = {};
  for (const [m, f, envName, kind] of FIELDS) {
    const k = dbKey(m, f); const v = cfg[m][f]; const source = cfg._src[k] || '';
    out[m][f] = kind === 'secret' ? { set: !!v, hint: hint(v), source } : { value: v, source, env: envName || '' };
  }
  for (const m of METHODS) out[m].ready = methodReady(cfg, m);
  return {
    settings: out,
    banks: VN_BANKS.map(([code, name]) => ({ code, name })),
    webhooks: {
      payos: `${origin}/api/v1/pay/payos/webhook`,
      sepay: `${origin}/api/v1/pay/sepay/webhook`,
      lemon: `${origin}/api/v1/pay/lemonsqueezy/webhook`,
    },
    updated_at: cfg._meta.updated_at, updated_by: cfg._meta.updated_by,
  };
}

const LEMON_PLANS = ['indie', 'pro', 'studio'];
const LEMON_MONTHS = [1, 3, 6, 12];
const isHttps = (s) => { try { return new URL(s).protocol === 'https:'; } catch { return false; } };

/**
 * Validates an edit { bank:{...}, payos:{...}, ... } and returns [{ k, v, kind }] where v === null deletes the
 * DB override (fall back to env). Throws Error('bad_setting:<method.field>').
 */
export function sanitizeEdit(input) {
  const ops = [];
  const bad = (m, f) => { throw new Error(`bad_setting:${m}.${f}`); };
  for (const [m, obj] of Object.entries(input || {})) {
    if (!METHODS.includes(m) || !obj || typeof obj !== 'object') bad(m, '*');
    for (const [f, raw] of Object.entries(obj)) {
      const def = FIELDS.find(([mm, ff]) => mm === m && ff === f);
      if (!def) bad(m, f);
      const kind = def[3]; const k = dbKey(m, f);
      if (raw === null || raw === '') { if (kind === 'bool') bad(m, f); ops.push({ k, v: null, kind, field: `${m}.${f}` }); continue; }
      let v;
      if (kind === 'bool') { if (typeof raw !== 'boolean') bad(m, f); v = raw ? '1' : '0'; }
      else if (kind === 'json') {
        const o = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return bad(m, f); } })() : raw;
        if (!o || typeof o !== 'object' || Array.isArray(o)) bad(m, f);
        const clean = {};
        for (const [kk, url] of Object.entries(o)) {
          const [p, mo] = kk.split(':');
          if (!LEMON_PLANS.includes(p) || (mo !== undefined && !LEMON_MONTHS.includes(Number(mo)))) bad(m, f);
          if (url === '' || url === null) continue;
          if (typeof url !== 'string' || url.length > 500 || !isHttps(url)) bad(m, f);
          clean[kk] = url;
        }
        v = JSON.stringify(clean);
      } else {
        if (typeof raw !== 'string') bad(m, f);
        v = raw.trim();
        if (!v || v.length > 500 || /[\u0000-\u001f\u007f]/.test(v)) bad(m, f);
        if (f === 'bank_id' && !/^[A-Za-z0-9]{2,12}$/.test(v)) bad(m, f);
        if (f === 'account' && !/^[0-9A-Za-z]{4,30}$/.test(v)) bad(m, f);
        if (f === 'account_name' && v.length > 80) bad(m, f);
        if (f === 'client_id' && !/^[A-Za-z0-9-]{8,100}$/.test(v)) bad(m, f);
        if (kind === 'secret' && (v.length < 8 || v.length > 300)) bad(m, f);
        if (f === 'checkout_url' && !isHttps(v)) bad(m, f);
        if (f === 'bank_id') v = v.toUpperCase();
      }
      ops.push({ k, v, kind, field: `${m}.${f}` });
    }
  }
  return ops;
}

/** Writes sanitized ops; secrets are encrypted first. */
export async function applyEdit(c, ops) {
  for (const op of ops) {
    if (op.v === null) { await c.db.prepare('DELETE FROM app_settings WHERE k = ?').bind(op.k).run(); continue; }
    const v = op.kind === 'secret' ? 'enc:' + await TOTP.encryptSecret(c.env, op.v, aad(op.k)) : op.v;
    const ex = await c.db.prepare('SELECT k FROM app_settings WHERE k = ?').bind(op.k).first();
    if (ex) await c.db.prepare('UPDATE app_settings SET v = ?, updated_at = ?, updated_by = ? WHERE k = ?').bind(v, c.now, c.user ? c.user.email : '', op.k).run();
    else await c.db.prepare('INSERT INTO app_settings (k, v, updated_at, updated_by) VALUES (?, ?, ?, ?)').bind(op.k, v, c.now, c.user ? c.user.email : '').run();
  }
  c._pay = null;
}

/** "Kiểm tra": offline checks per method. Returns { ok, checks: [{ id, ok }], ...extra }. Never echoes secrets. */
export async function testMethod(cfg, m, origin) {
  const x = cfg[m];
  const checks = [];
  const add = (id, ok) => checks.push({ id, ok: !!ok });
  const extra = {};
  if (m === 'bank') {
    add('bank_id', x.bank_id && VN_BANKS.some(([code]) => code === x.bank_id.toUpperCase()));
    add('account', /^[0-9A-Za-z]{4,30}$/.test(x.account));
    add('account_name', !!x.account_name);
    extra.qr_url = vietqrUrl(x, 10000, 'PEEROVA 12345678');
    add('qr', !!extra.qr_url);
  } else if (m === 'payos') {
    const uuidish = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    add('client_id', uuidish.test(x.client_id));
    add('api_key', uuidish.test(x.api_key));
    add('checksum_key', /^[0-9a-f]{32,128}$/i.test(x.checksum_key));
    // Sign a sample payload exactly like a checkout would (proves the key is usable).
    let sig = '';
    if (x.checksum_key) sig = await hmacSha256Hex(x.checksum_key, 'amount=10000&cancelUrl=https://x/&description=PEEROVA 12345678&orderCode=12345678&returnUrl=https://x/');
    add('signature', /^[0-9a-f]{64}$/.test(sig));
    extra.webhook = `${origin}/api/v1/pay/payos/webhook`;
  } else if (m === 'sepay') {
    add('api_key', x.api_key && x.api_key.length >= 8);
    extra.header = x.api_key ? `Authorization: Apikey ${hint(x.api_key)}` : 'Authorization: Apikey <SePay API key>';
    extra.webhook = `${origin}/api/v1/pay/sepay/webhook`;
    add('bank', methodReady({ bank: { ...cfg.bank, enabled: true } }, 'bank'));
  } else if (m === 'lemon') {
    const urls = [x.checkout_url, ...Object.values(x.checkouts)].filter(Boolean);
    add('checkout_urls', urls.length > 0 && urls.every(isHttps));
    add('webhook_secret', x.webhook_secret && x.webhook_secret.length >= 8);
    extra.missing = LEMON_PLANS.filter((p) => !x.checkout_url && !x.checkouts[p] && !LEMON_MONTHS.every((mo) => x.checkouts[`${p}:${mo}`]));
    extra.webhook = `${origin}/api/v1/pay/lemonsqueezy/webhook`;
  }
  add('enabled', x.enabled);
  return { ok: checks.every((ch) => ch.ok), checks, ...extra };
}
