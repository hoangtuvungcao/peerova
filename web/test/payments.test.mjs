import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/crypto.js';
import { payosSignString } from '../src/app.js';
import { makeApp } from './helpers.mjs';

const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);

async function setup(currency = 'VND', plan = 'indie', months = 1) {
  const app = await makeApp();
  const s = await app.signup(`buyer-${currency}-${months}@game.vn`);
  const r = await s.u('POST', '/api/v1/orders', { body: { license_id: s.licenseId, plan, months, currency } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { app, ...s, order: r.data.order, payment: r.data.payment };
}

const lic = (app, id) => app.DB.prepare('SELECT * FROM licenses WHERE id = ?').bind(id).first();

test('order creation: VND gives VietQR, USD gives Lemon Squeezy redirect; yearly = 10x', async () => {
  const { order, payment } = await setup('VND', 'indie', 1);
  assert.equal(order.amount, 49000);
  assert.equal(payment.content, `PEEROVA ${order.code}`);
  assert.equal(payment.qr_url, `https://img.vietqr.io/image/VCB-0123456789-compact2.png?amount=49000&addInfo=PEEROVA%20${order.code}&accountName=PEEROVA%20TEST`);
  const y = await setup('USD', 'studio', 12);
  assert.equal(y.order.amount, 1600 * 10);
  assert.equal(y.payment.method, 'redirect');
  assert.equal(new URL(y.payment.url).searchParams.get('checkout[custom][order_code]'), y.order.code);
  const bad = await y.u('POST', '/api/v1/orders', { body: { license_id: y.licenseId, plan: 'trial', months: 1, currency: 'VND' } });
  assert.equal(bad.status, 400);
  assert.equal((await y.u('POST', '/api/v1/orders', { body: { license_id: y.licenseId, plan: 'enterprise', months: 1, currency: 'USD' } })).status, 400, 'enterprise is contact-only');
  const pro = await y.u('POST', '/api/v1/orders', { body: { license_id: y.licenseId, plan: 'pro', months: 1, currency: 'VND' } });
  assert.equal(pro.status, 201); assert.equal(pro.data.order.amount, 129000);
  const proY = await y.u('POST', '/api/v1/orders', { body: { license_id: y.licenseId, plan: 'pro', months: 12, currency: 'USD' } });
  assert.equal(proY.data.order.amount, 500 * 10);
});

async function payosBody(key, data) {
  return { code: '00', desc: 'success', success: true, data, signature: await C.hmacSha256Hex(key, payosSignString(data)) };
}

test('PayOS webhook: valid signature extends license, bad signature rejected, replay idempotent', async () => {
  const { app, order, licenseId } = await setup('VND');
  const data = { orderCode: Number(order.code), amount: 49000, description: `PEEROVA ${order.code}`, accountNumber: '12345678',
    reference: 'FT2611010001', transactionDateTime: '2026-11-01 10:00:00', currency: 'VND', paymentLinkId: 'plink1',
    code: '00', desc: 'success', counterAccountBankId: '', counterAccountBankName: '', counterAccountName: null,
    counterAccountNumber: null, virtualAccountName: null, virtualAccountNumber: null };
  const body = await payosBody(app.env.PAYOS_CHECKSUM_KEY, data);

  const forged = { ...body, data: { ...data, amount: 1 } };
  let r = await app.call('POST', '/api/v1/pay/payos/webhook', { body: forged });
  assert.equal(r.status, 401);
  r = await app.call('POST', '/api/v1/pay/payos/webhook', { body: { ...body, signature: 'deadbeef' } });
  assert.equal(r.status, 401);
  assert.equal((await lic(app, licenseId)).plan, 'trial');

  r = await app.call('POST', '/api/v1/pay/payos/webhook', { body });
  assert.equal(r.status, 200);
  assert.equal(r.data.result, 'applied');
  let l = await lic(app, licenseId);
  assert.equal(l.plan, 'indie'); assert.equal(l.srv, 2); assert.equal(l.ccu, 200);
  assert.ok(Math.abs(l.expires_at - (now() + 30 * DAY)) < 5);
  const exp1 = l.expires_at;

  r = await app.call('POST', '/api/v1/pay/payos/webhook', { body });
  assert.equal(r.status, 200);
  assert.equal(r.data.duplicate, true);
  l = await lic(app, licenseId);
  assert.equal(l.expires_at, exp1, 'replay must not extend twice');
  const o = await app.DB.prepare('SELECT * FROM orders WHERE code = ?').bind(order.code).first();
  assert.equal(o.status, 'paid'); assert.equal(o.provider, 'payos');
});

test('SePay webhook: Apikey auth, content match, underpaid ignored, replay idempotent', async () => {
  const { app, order, licenseId, u } = await setup('VND', 'indie', 3);
  const tx = (id, amount) => ({ id, gateway: 'Vietcombank', transactionDate: '2026-11-01 10:00:00', accountNumber: '0123456789',
    code: null, content: `CT DEN:0123 PEEROVA${order.code} chuyen tien`, transferType: 'in', transferAmount: amount, accumulated: 0,
    subAccount: null, referenceCode: 'FT' + id, description: 'BankAPINotify' });
  let r = await app.call('POST', '/api/v1/pay/sepay/webhook', { body: tx(1, 597000), headers: { authorization: 'Apikey wrong' } });
  assert.equal(r.status, 401);
  r = await app.call('POST', '/api/v1/pay/sepay/webhook', { body: tx(1, 597000) });
  assert.equal(r.status, 401);

  r = await app.call('POST', '/api/v1/pay/sepay/webhook', { body: tx(2, 1000), headers: { authorization: 'Apikey sepay-test-key' } });
  assert.equal(r.status, 200); assert.equal(r.data.result, 'underpaid');
  assert.equal((await lic(app, licenseId)).plan, 'trial');

  r = await app.call('POST', '/api/v1/pay/sepay/webhook', { body: tx(3, 597000), headers: { authorization: 'Apikey sepay-test-key' } });
  assert.equal(r.status, 200); assert.equal(r.data.result, 'applied');
  const l = await lic(app, licenseId);
  assert.equal(l.plan, 'indie');
  assert.ok(Math.abs(l.expires_at - (now() + 90 * DAY)) < 5);

  r = await app.call('POST', '/api/v1/pay/sepay/webhook', { body: tx(3, 597000), headers: { authorization: 'Apikey sepay-test-key' } });
  assert.equal(r.data.duplicate, true);
  // A different transfer for an already-paid order does not extend again.
  r = await app.call('POST', '/api/v1/pay/sepay/webhook', { body: tx(4, 597000), headers: { authorization: 'Apikey sepay-test-key' } });
  assert.equal(r.data.result, 'already_paid');
  assert.equal((await lic(app, licenseId)).expires_at, l.expires_at);
  // Unrelated transfer -> unmatched, 200 so SePay doesn't retry.
  r = await app.call('POST', '/api/v1/pay/sepay/webhook', { body: { ...tx(5, 5), content: 'tien an trua' }, headers: { authorization: 'Apikey sepay-test-key' } });
  assert.equal(r.data.result, 'unmatched');
  // Dashboard shows the order as paid.
  const d = await u('GET', '/api/v1/dashboard');
  assert.equal(d.data.orders[0].status, 'paid');
  assert.equal(d.data.projects[0].licenses[0].plan, 'indie');
});

test('Lemon Squeezy webhook: X-Signature HMAC, extends license, replay idempotent', async () => {
  const { app, order, licenseId } = await setup('USD', 'studio', 1);
  const body = JSON.stringify({
    meta: { event_name: 'order_created', custom_data: { order_code: order.code } },
    data: { type: 'orders', id: '998877', attributes: { status: 'paid', currency: 'USD', subtotal: 1600, total: 1600, subtotal_usd: 1600, total_usd: 1600, identifier: 'abc' } },
  });
  const sig = await C.hmacSha256Hex(app.env.LEMONSQUEEZY_WEBHOOK_SECRET, body);
  let r = await app.call('POST', '/api/v1/pay/lemonsqueezy/webhook', { raw: body, headers: { 'content-type': 'application/json', 'x-signature': 'ab'.repeat(32) } });
  assert.equal(r.status, 401);
  r = await app.call('POST', '/api/v1/pay/lemonsqueezy/webhook', { raw: body + ' ', headers: { 'content-type': 'application/json', 'x-signature': sig } });
  assert.equal(r.status, 401, 'signature covers the raw body');
  r = await app.call('POST', '/api/v1/pay/lemonsqueezy/webhook', { raw: body, headers: { 'content-type': 'application/json', 'x-signature': sig } });
  assert.equal(r.status, 200); assert.equal(r.data.result, 'applied');
  const l = await lic(app, licenseId);
  assert.equal(l.plan, 'studio'); assert.equal(l.srv, 15); assert.equal(l.ccu, 5000);
  r = await app.call('POST', '/api/v1/pay/lemonsqueezy/webhook', { raw: body, headers: { 'content-type': 'application/json', 'x-signature': sig } });
  assert.equal(r.data.duplicate, true);
  assert.equal((await lic(app, licenseId)).expires_at, l.expires_at);
});

test('paid plan renewal extends from current expiry; admin mark-paid is idempotent', async () => {
  const { app, order, licenseId, u } = await setup('VND');
  const admin = await app.signup('boss@peerova.test');
  assert.equal((await u('POST', `/api/v1/admin/orders/${order.code}/mark-paid`, { body: {} })).status, 404);
  let r = await admin.u('POST', `/api/v1/admin/orders/${order.code}/mark-paid`, { body: { note: 'cash' } });
  assert.equal(r.status, 200); assert.equal(r.data.result, 'applied');
  const e1 = (await lic(app, licenseId)).expires_at;
  r = await admin.u('POST', `/api/v1/admin/orders/${order.code}/mark-paid`, { body: {} });
  assert.equal(r.data.duplicate, true);
  // Second order (renewal) stacks on top.
  const o2 = (await u('POST', '/api/v1/orders', { body: { license_id: licenseId, plan: 'indie', months: 12, currency: 'VND' } })).data.order;
  assert.equal(o2.amount, 490000);
  r = await admin.u('POST', `/api/v1/admin/orders/${o2.code}/mark-paid`, { body: {} });
  assert.equal(r.data.result, 'applied');
  assert.equal((await lic(app, licenseId)).expires_at, e1 + 365 * DAY);
  const pending = await admin.u('GET', '/api/v1/admin/orders?status=paid');
  assert.equal(pending.data.orders.length, 2);
});
