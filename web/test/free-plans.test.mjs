// New all-free enrollment/activation plus compatibility with historical paid records.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/crypto.js';
import { BUYABLE_ORDER, FREE_EXPIRES_AT } from '../src/plans.js';
import { historicalOrder, makeApp, mid } from './helpers.mjs';

const now = () => Math.floor(Date.now() / 1000);
const license = (app, id) => app.DB.prepare('SELECT * FROM licenses WHERE id = ?').bind(id).first();
const activate = (buyer, plan, extra = {}) => buyer.u('POST', '/api/v1/orders', { body: { license_id: buyer.licenseId, plan, months: 1, currency: 'VND', ...extra } });

test('public and admin effective plans cannot expose stale paid prices or a trial', async () => {
  const app = await makeApp({ PLANS_JSON: JSON.stringify({ indie: { vnd: 49000, usd: 2, srv: 4 }, enterprise: { vnd: 1490000, usd: 59 }, trial: { days: 14, buyable: true } }) });
  await app.DB.prepare("INSERT INTO settings (k, v, updated_at) VALUES ('plans', ?, ?)")
    .bind(JSON.stringify({ indie: { vnd: 77000, usd: 3, ccu: 270 }, trial: { days: 30 }, pro: { vnd: 129000 } }), now()).run();
  const response = await app.call('GET', '/api/v1/plans');
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(response.data.plans).sort(), [...BUYABLE_ORDER].sort());
  for (const [plan, value] of Object.entries(response.data.plans)) {
    assert.deepEqual([value.vnd, value.usd, value.days], [0, 0, 0], plan);
    assert.equal(value.contact, false, plan);
  }
  assert.deepEqual([response.data.plans.indie.srv, response.data.plans.indie.ccu], [4, 270]);
  const admin = await app.signup('admin@peerova.test');
  const view = await admin.u('GET', '/api/v1/admin/plans');
  for (const value of Object.values(view.data.plans)) assert.deepEqual([value.vnd, value.usd, value.days], [0, 0, 0]);
  assert.equal((await admin.u('POST', '/api/v1/admin/plans', { body: { plans: { indie: { usd: 0.01 } } } })).status, 400);
});

test('verified enrollment and each new project receive permanent Dev access without a trial', async () => {
  const app = await makeApp();
  const pending = await app.signup('verify-free@peerova.test', 'correct horse battery', { verify: false });
  assert.equal(pending.data.trial, null);
  assert.equal((await app.DB.prepare('SELECT COUNT(*) AS n FROM licenses').first()).n, 0);
  assert.equal((await pending.u('POST', '/api/v1/projects', { body: { name: 'unverified shortcut' } })).status, 403);
  const verified = await app.verifyEmail(pending.userId, pending.data.user.email);
  assert.equal(verified.trial, null);
  assert.equal(verified.license.plan, 'dev');
  assert.equal(verified.license.expires_at, FREE_EXPIRES_AT);
  assert.match(verified.license.key, /^PVA-/);
  const next = await pending.u('POST', '/api/v1/projects', { body: { name: 'Second game' } });
  assert.equal(next.status, 201);
  assert.equal(next.data.license.plan, 'dev');
  assert.equal(next.data.license.expires_at, FREE_EXPIRES_AT);
  assert.equal((await app.DB.prepare("SELECT COUNT(*) AS n FROM licenses WHERE plan = 'trial'").first()).n, 0);
  const again = await app.verifyEmail(pending.userId, pending.data.user.email);
  assert.equal(again.license, null, 'verification does not mint another license');
});

test('every plan activates immediately for zero VND or USD without consulting payment settings', async () => {
  const app = await makeApp({ RL_ORDER: '1000', RL_LEASE_KEY: '1000', PAYOS_CHECKSUM_KEY: '', SEPAY_API_KEY: '', LEMONSQUEEZY_WEBHOOK_SECRET: '', BANK_ID: '', BANK_ACCOUNT: '', LEMONSQUEEZY_CHECKOUT_URL: '' });
  const buyer = await app.signup('all-free@peerova.test');
  const plans = (await app.call('GET', '/api/v1/plans')).data.plans;
  const storedHash = (await license(app, buyer.licenseId)).key_hash;
  const real = app.env.DB;
  app.env.DB = {
    prepare(sql) {
      if (/app_settings/.test(sql)) throw new Error('free activation must not load provider settings');
      return real.prepare(sql);
    },
    batch: real.batch.bind(real),
  };
  let count = 0;
  for (const plan of BUYABLE_ORDER) for (const currency of ['VND', 'USD']) for (const months of [1, 12]) {
    const response = await activate(buyer, plan, { currency, months });
    assert.equal(response.status, 201, JSON.stringify(response.data));
    assert.equal(response.data.free, true);
    assert.equal(response.data.activated, true);
    assert.equal(response.data.payment, null);
    assert.deepEqual([response.data.order.amount, response.data.order.status, response.data.order.provider], [0, 'paid', 'free']);
    assert.deepEqual([response.data.license.plan, response.data.license.srv, response.data.license.ccu, response.data.license.expires_at], [plan, plans[plan].srv, plans[plan].ccu, FREE_EXPIRES_AT]);
    assert.ok(!JSON.stringify(response.data).includes(buyer.key), 'activation metadata does not repeat the secret key');
    const leased = await app.call('POST', '/api/v1/lease', { body: { key: buyer.key, mid: mid(1) } });
    assert.equal(leased.status, 200, JSON.stringify(leased.data));
    const payload = JSON.parse(new TextDecoder().decode(C.b64urlDecode(leased.data.lease.split('.')[1])));
    assert.deepEqual([payload.plan, payload.srv, payload.ccu], [plan, plans[plan].srv, plans[plan].ccu]);
    assert.equal((await buyer.u('GET', `/api/v1/orders/${response.data.order.code}`)).data.payment, null);
    count++;
  }
  assert.equal((await license(app, buyer.licenseId)).key_hash, storedHash);
  assert.equal((await app.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE status = 'pending'").first()).n, 0);
  assert.equal((await app.DB.prepare('SELECT COUNT(*) AS n FROM orders').first()).n, count);
  assert.equal((await app.DB.prepare('SELECT COUNT(*) AS n FROM payments').first()).n, 0);
});

test('free activation retains verification, ownership, revocation and availability guards', async () => {
  const app = await makeApp({ RL_ORDER: '1000' });
  const buyer = await app.signup('guard-free@peerova.test');
  const stranger = await app.signup('stranger-free@peerova.test');
  const unverified = await app.signup('unverified-free@peerova.test', 'correct horse battery', { verify: false });
  assert.equal((await activate(unverified, 'pro', { license_id: buyer.licenseId })).status, 403);
  assert.equal((await activate(stranger, 'pro', { license_id: buyer.licenseId })).status, 404);
  for (const plan of ['trial', 'none', 'unknown']) assert.equal((await activate(buyer, plan)).status, 400, plan);
  assert.equal((await activate(buyer, 'pro', { currency: 'EUR' })).status, 400);
  assert.equal((await activate(buyer, 'pro', { months: 2 })).status, 400);
  await app.DB.prepare("INSERT INTO settings (k, v, updated_at) VALUES ('plans', ?, ?)").bind(JSON.stringify({ pro: { buyable: false } }), now()).run();
  assert.equal((await activate(buyer, 'pro')).status, 400, 'unavailable plan cannot be selected');
  await app.DB.prepare("UPDATE licenses SET status = 'revoked' WHERE id = ?").bind(buyer.licenseId).run();
  assert.equal((await activate(buyer, 'indie')).status, 403, 'free selection must not restore revoked licenses');
  assert.equal((await app.DB.prepare('SELECT COUNT(*) AS n FROM orders').first()).n, 0);
});

test('free orders cannot be refunded, stack time, or count as paying customers', async () => {
  const app = await makeApp();
  const admin = await app.signup('admin@peerova.test');
  const buyer = await app.signup('zero-metrics@peerova.test');
  const first = await activate(buyer, 'studio');
  const second = await activate(buyer, 'studio', { months: 12, currency: 'USD' });
  assert.equal(first.status, 201); assert.equal(second.status, 201);
  assert.equal(second.data.license.expires_at, FREE_EXPIRES_AT);
  const refund = await admin.u('POST', `/api/v1/admin/orders/${first.data.order.code}/refund`, { body: { note: 'nothing was paid', shorten_license: true } });
  assert.equal(refund.status, 409);
  assert.equal(refund.data.error, 'free_order');
  assert.equal((await license(app, buyer.licenseId)).expires_at, FREE_EXPIRES_AT);
  const overview = await admin.u('GET', '/api/v1/admin/overview');
  assert.equal(overview.data.paying_users, 0);
  assert.equal(overview.data.mrr_vnd, 0);
  assert.equal(overview.data.mrr_usd_cents, 0);
});

test('late historical payment and refund preserve an already permanent plan and custom limits', async () => {
  const app = await makeApp();
  const admin = await app.signup('admin@peerova.test');
  const buyer = await app.signup('late-paid@peerova.test');
  const old = (await historicalOrder(app, buyer)).order;
  assert.equal((await activate(buyer, 'enterprise')).status, 201);
  await app.DB.prepare('UPDATE licenses SET srv = 123, ccu = 45678 WHERE id = ?').bind(buyer.licenseId).run();
  const before = await license(app, buyer.licenseId);
  const payment = await app.call('POST', '/api/v1/pay/sepay/webhook', { headers: { authorization: 'Apikey sepay-test-key' }, body: { id: 2401, transferType: 'in', transferAmount: old.amount, content: `PEEROVA ${old.code}` } });
  assert.equal(payment.data.result, 'applied');
  const after = await license(app, buyer.licenseId);
  for (const key of ['plan', 'srv', 'ccu', 'expires_at', 'key_hash', 'status']) assert.equal(after[key], before[key], key);
  assert.equal((await buyer.u('GET', `/api/v1/orders/${old.code}`)).data.order.status, 'paid');
  const refund = await admin.u('POST', `/api/v1/admin/orders/${old.code}/refund`, { body: { note: 'historical refund', shorten_license: true } });
  assert.equal(refund.status, 200);
  assert.equal((await license(app, buyer.licenseId)).expires_at, FREE_EXPIRES_AT, 'historical refund cannot shorten perpetual access');
});

test('an expired active legacy trial can explicitly activate a free plan with the same key', async () => {
  const app = await makeApp();
  const buyer = await app.signup('legacy-trial@peerova.test');
  await app.DB.prepare("UPDATE licenses SET plan = 'trial', srv = 1, ccu = 50, expires_at = ? WHERE id = ?").bind(now() - 1, buyer.licenseId).run();
  const before = await license(app, buyer.licenseId);
  const expired = await app.call('POST', '/api/v1/lease', { body: { key: buyer.key, mid: mid(1) } });
  assert.equal(expired.data.error, 'expired', 'read paths do not silently migrate an expired trial');
  const response = await activate(buyer, 'pro');
  assert.equal(response.status, 201);
  assert.equal(response.data.license.plan, 'pro');
  assert.equal(response.data.license.expires_at, FREE_EXPIRES_AT);
  assert.equal((await license(app, buyer.licenseId)).key_hash, before.key_hash);
  assert.equal((await app.call('POST', '/api/v1/lease', { body: { key: buyer.key, mid: mid(1) } })).status, 200);
});

test('admin enrollment cannot mint a trial and duration actions preserve permanent access', async () => {
  const app = await makeApp();
  const admin = await app.signup('admin@peerova.test');
  const created = await admin.u('POST', '/api/v1/admin/users', { body: { email: 'admin-added-free@peerova.test', with_trial: true } });
  assert.equal(created.status, 201);
  assert.equal(created.data.trial_key, null, 'a legacy client flag cannot restore trial enrollment');
  assert.match(created.data.license_key, /^PVA-/);
  assert.equal(created.data.license.plan, 'dev');
  assert.equal(created.data.license.expires_at, FREE_EXPIRES_AT);
  const id = created.data.license.id;
  const trial = await admin.u('POST', '/api/v1/admin/licenses', { body: { email: created.data.user.email, plan: 'trial', days: 14 } });
  assert.equal(trial.status, 400);
  const relabel = await admin.u('POST', `/api/v1/admin/licenses/${id}`, { body: { action: 'set_plan', plan: 'trial' } });
  assert.equal(relabel.status, 400);
  for (const days of [-30, 30]) {
    const extend = await admin.u('POST', `/api/v1/admin/licenses/${id}`, { body: { action: 'extend', days } });
    assert.equal(extend.status, 200);
    assert.equal(extend.data.license.expires_at, FREE_EXPIRES_AT, 'duration changes cannot shorten or overflow permanent access');
  }
  const manual = await admin.u('POST', '/api/v1/admin/licenses', { body: { email: created.data.user.email, plan: 'pro', days: 14 } });
  assert.equal(manual.status, 201);
  assert.equal(manual.data.expires_at, FREE_EXPIRES_AT);
  assert.equal((await app.DB.prepare("SELECT COUNT(*) AS n FROM licenses WHERE plan = 'trial'").first()).n, 0);
});
