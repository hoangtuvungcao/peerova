// Admin payment settings: DB overrides env, secrets are write-only + encrypted, disabled methods hidden at checkout,
// webhooks verify with DB-stored keys, admin + 2FA required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/crypto.js';
import { payosSignString } from '../src/app.js';
import { makeApp } from './helpers.mjs';

const SAVE = '/api/v1/admin/settings/payment';
const DB_PAYOS = 'db-payos-checksum-0123456789abcdef';
const DB_SEPAY = 'db-sepay-key-77665544';
const DB_LEMON = 'db-lemon-secret-99887766';

async function setup(extraEnv = {}) {
  const app = await makeApp(extraEnv);
  const admin = await app.signup('admin@peerova.test');
  const buyer = await app.signup('buyer@game.vn');
  const order = async (currency = 'VND') => {
    const r = await buyer.u('POST', '/api/v1/orders', { body: { license_id: buyer.licenseId, plan: 'indie', months: 1, currency } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return r.data;
  };
  return { app, admin, buyer, order };
}

test('payment settings require admin + 2FA (404 otherwise)', async () => {
  const { app, buyer } = await setup();
  assert.equal((await buyer.u('GET', SAVE)).status, 404);
  assert.equal((await buyer.u('POST', SAVE, { body: { settings: { bank: { enabled: false } } } })).status, 404);
  const late = await app.signup('late@peerova.test');
  app.env.ADMIN_EMAILS += ', late@peerova.test';
  assert.equal((await late.u('GET', SAVE)).status, 404);
});

test('DB settings override env for checkout (empty env bank works after admin config)', async () => {
  const { app, admin, order } = await setup({ BANK_ID: '', BANK_ACCOUNT: '', BANK_ACCOUNT_NAME: '' });
  let p = (await order()).payment;
  assert.equal(p.qr_url, undefined);
  const r = await admin.u('POST', SAVE, { body: { settings: { bank: { bank_id: 'mb', account: '99998888', account_name: 'CONG TY PEEROVA' } } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.settings.bank.bank_id.value, 'MB');
  assert.equal(r.data.settings.bank.bank_id.source, 'db');
  assert.equal(r.data.settings.bank.ready, true);
  const o = await order();
  assert.equal(o.payment.account, '99998888');
  assert.match(o.payment.qr_url, /^https:\/\/img\.vietqr\.io\/image\/MB-99998888-compact2\.png\?amount=49000&addInfo=PEEROVA%20\d{8}&accountName=CONG%20TY%20PEEROVA$/);
  // env still the default for fields not overridden
  const v = (await admin.u('GET', SAVE)).data;
  assert.equal(v.settings.lemon.checkout_url.source, 'env');
  assert.equal(v.webhooks.sepay.endsWith('/api/v1/pay/sepay/webhook'), true);
  assert.ok(v.banks.some((b) => b.code === 'VBA') && v.banks.some((b) => b.code === 'VCB'));
  // clearing the override falls back to env (empty here)
  await admin.u('POST', SAVE, { body: { settings: { bank: { bank_id: null, account: null } } } });
  assert.equal((await order()).payment.method, 'manual');
  // bad values rejected
  assert.equal((await admin.u('POST', SAVE, { body: { settings: { bank: { account: '12 34' } } } })).status, 400);
  assert.equal((await admin.u('POST', SAVE, { body: { settings: { lemon: { checkout_url: 'http://x' } } } })).status, 400);
  assert.equal((await admin.u('POST', SAVE, { body: { settings: { evil: { a: 1 } } } })).status, 400);
});

test('secrets are never returned, stored encrypted, audit/alert omit values', async () => {
  const { app, admin } = await setup();
  const r = await admin.u('POST', SAVE, { body: { settings: { payos: { client_id: 'abc-client-1234', api_key: 'payos-api-key-SECRET-5678', checksum_key: DB_PAYOS }, sepay: { api_key: DB_SEPAY }, lemon: { webhook_secret: DB_LEMON } } } });
  assert.equal(r.status, 200);
  const all = JSON.stringify(r.data) + JSON.stringify((await admin.u('GET', SAVE)).data);
  for (const s of ['payos-api-key-SECRET-5678', DB_PAYOS, DB_SEPAY, DB_LEMON, 'payos-checksum-test', 'sepay-test-key', 'ls-secret-test']) assert.ok(!all.includes(s), s);
  assert.deepEqual(r.data.settings.sepay.api_key, { set: true, hint: '••••5544', source: 'db' });
  assert.equal(r.data.settings.payos.client_id.value, 'abc-client-1234');
  const rows = (await app.DB.prepare('SELECT k, v, updated_by FROM app_settings').all()).results;
  const stored = rows.map((x) => x.v).join('\n');
  for (const s of ['payos-api-key-SECRET-5678', DB_PAYOS, DB_SEPAY, DB_LEMON]) assert.ok(!stored.includes(s), 'plaintext in DB: ' + s);
  assert.ok(rows.find((x) => x.k === 'pay.sepay.api_key').v.startsWith('enc:v1.'));
  assert.equal(rows[0].updated_by, 'admin@peerova.test');
  const log = (await app.DB.prepare("SELECT detail FROM audit_log WHERE action = 'admin.payment.update'").all()).results;
  assert.equal(log.length, 1);
  assert.ok(!log[0].detail.includes(DB_SEPAY) && log[0].detail.includes('sepay.api_key'));
  // test endpoint never echoes secrets either
  const t = await admin.u('POST', SAVE + '/test', { body: { method: 'sepay' } });
  assert.equal(t.status, 200);
  assert.equal(t.data.header, 'Authorization: Apikey ••••5544');
  assert.ok(!JSON.stringify(t.data).includes(DB_SEPAY));
  const tb = await admin.u('POST', SAVE + '/test', { body: { method: 'bank' } });
  assert.equal(tb.data.ok, true, JSON.stringify(tb.data));
  assert.match(tb.data.qr_url, /^https:\/\/img\.vietqr\.io\/image\/VCB-0123456789/);
  const tp = await admin.u('POST', SAVE + '/test', { body: { method: 'payos' } });
  assert.equal(tp.data.ok, false); // client id / api key not in PayOS format
  assert.ok(tp.data.checks.find((x) => x.id === 'signature').ok);
});

test('disabled methods are hidden at checkout', async () => {
  const { admin, order } = await setup();
  assert.ok((await order()).payment.qr_url);
  assert.equal((await order('USD')).payment.method, 'redirect');
  await admin.u('POST', SAVE, { body: { settings: { bank: { enabled: false }, lemon: { enabled: false } } } });
  const v = (await order()).payment;
  assert.equal(v.qr_url, undefined); assert.equal(v.account, undefined); assert.equal(v.method, 'manual');
  assert.equal((await order('USD')).payment.method, 'manual');
  const view = (await admin.u('GET', SAVE)).data.settings;
  assert.equal(view.bank.enabled.value, false); assert.equal(view.bank.ready, false);
  await admin.u('POST', SAVE, { body: { settings: { bank: { enabled: true } } } });
  assert.ok((await order()).payment.qr_url);
});

test('webhooks verify with DB-stored keys (env keys stop working once overridden)', async () => {
  const { app, admin, order } = await setup();
  await admin.u('POST', SAVE, { body: { settings: { payos: { checksum_key: DB_PAYOS }, sepay: { api_key: DB_SEPAY }, lemon: { webhook_secret: DB_LEMON } } } });
  // PayOS
  const o1 = (await order()).order;
  const data = { orderCode: Number(o1.code), amount: o1.amount, description: `PEEROVA ${o1.code}`, reference: 'ref-db-1', code: '00', currency: 'VND' };
  const sign = async (k) => ({ code: '00', success: true, data, signature: await C.hmacSha256Hex(k, payosSignString(data)) });
  assert.equal((await app.call('POST', '/api/v1/pay/payos/webhook', { body: await sign('payos-checksum-test') })).status, 401);
  const ok = await app.call('POST', '/api/v1/pay/payos/webhook', { body: await sign(DB_PAYOS) });
  assert.equal(ok.status, 200); assert.equal(ok.data.result, 'applied');
  // SePay
  const o2 = (await order()).order;
  const tx = { id: 9001, transferType: 'in', transferAmount: o2.amount, content: `PEEROVA ${o2.code}` };
  assert.equal((await app.call('POST', '/api/v1/pay/sepay/webhook', { body: tx, headers: { authorization: 'Apikey sepay-test-key' } })).status, 401);
  const s = await app.call('POST', '/api/v1/pay/sepay/webhook', { body: tx, headers: { authorization: `Apikey ${DB_SEPAY}` } });
  assert.equal(s.status, 200); assert.equal(s.data.result, 'applied');
  // Lemon Squeezy
  const o3 = (await order('USD')).order;
  const raw = JSON.stringify({ meta: { event_name: 'order_created', custom_data: { order_code: o3.code } }, data: { id: 'ls-db-1', attributes: { status: 'paid', subtotal_usd: o3.amount } } });
  assert.equal((await app.call('POST', '/api/v1/pay/lemonsqueezy/webhook', { raw, headers: { 'content-type': 'application/json', 'x-signature': await C.hmacSha256Hex('ls-secret-test', raw) } })).status, 401);
  const l = await app.call('POST', '/api/v1/pay/lemonsqueezy/webhook', { raw, headers: { 'content-type': 'application/json', 'x-signature': await C.hmacSha256Hex(DB_LEMON, raw) } });
  assert.equal(l.status, 200); assert.equal(l.data.result, 'applied');
  // disabling SePay turns its webhook off
  await admin.u('POST', SAVE, { body: { settings: { sepay: { enabled: false } } } });
  assert.equal((await app.call('POST', '/api/v1/pay/sepay/webhook', { body: { ...tx, id: 9002 }, headers: { authorization: `Apikey ${DB_SEPAY}` } })).status, 404);
});

test('payment settings fall back to env when the settings table is missing', async () => {
  const { app, order } = await setup();
  const real = app.env.DB;
  app.env.DB = { ...real, prepare(sql) { if (/app_settings/.test(sql)) throw new Error('no such table: app_settings'); return real.prepare(sql); }, batch: real.batch && real.batch.bind(real) };
  assert.ok((await order()).payment.qr_url);
});
