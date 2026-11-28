// SMTP client + transactional emails, against an in-process fake SMTP server (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendMail, mailConfig, dotStuff, encodeHeaderWord, quotedPrintable, buildMessage } from '../src/mail.js';
import { connectSmtpNode } from '../server/smtp-node.mjs';
import { startFakeSmtp, decodeHeader, header, parts } from './fake-smtp.mjs';
import { historicalOrder, makeApp } from './helpers.mjs';
import { templates } from '../src/emails.js';

const now = () => Math.floor(Date.now() / 1000);
const DAY = 86400;

test('mail: AUTH LOGIN, multipart message, UTF-8 subject, dot-stuffing', async () => {
  const smtp = await startFakeSmtp();
  try {
    const text = 'Dòng 1 tiếng Việt\n.dòng bắt đầu bằng dấu chấm\n..hai chấm\n.';
    const r = await sendMail(mailConfig(smtp.env), connectSmtpNode, { to: 'Khách Hàng <khach@example.test>', subject: 'Xin chào — Peerova ✓ kết nối trực tiếp mọi dịch vụ', text, html: '<p>Xin chào <b>bạn</b></p>' });
    assert.equal(r.code, 250);
    assert.equal(smtp.messages.length, 1);
    const m = smtp.messages[0];
    assert.equal(m.from, smtp.env.SMTP_USER);
    assert.deepEqual(m.to, ['khach@example.test']);
    assert.ok(smtp.transcript.includes('C: AUTH LOGIN'));
    assert.ok(!smtp.transcript.some((l) => l.includes(smtp.env.SMTP_PASS)), 'password never in clear text on the wire log');
    assert.equal(decodeHeader(header(m.raw, 'Subject')), 'Xin chào — Peerova ✓ kết nối trực tiếp mọi dịch vụ');
    assert.match(header(m.raw, 'Subject'), /^=\?UTF-8\?B\?/);
    assert.equal(decodeHeader(header(m.raw, 'From')), `Peerova Hệ thống <${smtp.env.SMTP_USER}>`);
    assert.match(header(m.raw, 'Date'), /^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} \+0000$/);
    assert.match(header(m.raw, 'Message-ID'), /^<[0-9a-f]+\.\d+@example\.test>$/);
    assert.match(header(m.raw, 'Content-Type'), /^multipart\/alternative; boundary="/);
    const ps = parts(m.raw);
    assert.deepEqual(ps.map((p) => p.type), ['text/plain', 'text/html']);
    assert.equal(ps[0].body, text.replace(/\n/g, '\r\n'));
    assert.equal(ps[1].body, '<p>Xin chào <b>bạn</b></p>');
    // dot-stuffing actually happened on the wire for lines starting with "."
    assert.ok(/\r\n\.\.d/.test(m.stuffed) || /\r\n\.\.=/.test(m.stuffed) || /\r\n\.\.\./.test(m.stuffed));
  } finally { await smtp.close(); }
});

test('mail: AUTH failure is reported with the SMTP code and never leaks the password', async () => {
  const smtp = await startFakeSmtp();
  try {
    const cfg = mailConfig({ ...smtp.env, SMTP_PASS: 'wrong-secret-pass' });
    await assert.rejects(sendMail(cfg, connectSmtpNode, { to: 'a@example.test', subject: 's', text: 't' }), (e) => {
      assert.equal(e.code, 535);
      assert.ok(!e.message.includes('wrong-secret-pass'));
      assert.ok(!e.message.includes(Buffer.from('wrong-secret-pass').toString('base64')));
      return true;
    });
    assert.equal(smtp.messages.length, 0);
  } finally { await smtp.close(); }
});

test('mail: falls back to AUTH PLAIN when LOGIN is not offered; helpers', async () => {
  const smtp = await startFakeSmtp({ authMethods: ['PLAIN'] });
  try {
    const r = await sendMail(mailConfig(smtp.env), connectSmtpNode, { to: 'b@example.test', subject: 'plain', text: 'hi' });
    assert.equal(r.code, 250);
    assert.ok(smtp.transcript.some((l) => l.startsWith('C: AUTH PLAIN ')));
  } finally { await smtp.close(); }
  assert.equal(dotStuff('.a\r\nb\r\n.c'), '..a\r\nb\r\n..c');
  assert.equal(encodeHeaderWord('ascii only'), 'ascii only');
  assert.ok(encodeHeaderWord('ă'.repeat(60)).split('\r\n ').every((w) => w.length <= 75));
  assert.ok(quotedPrintable('x'.repeat(200)).split('\r\n').every((l) => l.length <= 76));
  assert.match(buildMessage({ from: 'a@b.c', to: 'd@e.f', subject: 'x', text: 'y' }), /\r\nMIME-Version: 1\.0\r\n/);
  await assert.rejects(sendMail(mailConfig({}), connectSmtpNode, { to: 'x@y.z', subject: 's', text: 't' }), /not configured/);
});

test('forgot password: generic response, no enumeration, single-use token, 30-min expiry, emails sent', async () => {
  const smtp = await startFakeSmtp();
  const app = await makeApp({ ...smtp.env, RL_FORGOT_EMAIL: '100', RL_FORGOT: '100' });
  try {
    await app.signup('member@peerova.test', 'oldpassword1');
    await app.flush();
    smtp.messages.length = 0;
    const anon = app.client();
    const a = await anon('POST', '/api/v1/auth/forgot', { body: { email: 'member@peerova.test' } });
    const b = await anon('POST', '/api/v1/auth/forgot', { body: { email: 'nobody@peerova.test' } });
    const c = await anon('POST', '/api/v1/auth/forgot', { body: { email: 'not-an-email' } });
    assert.deepEqual([a.status, b.status, c.status], [200, 200, 200]);
    assert.deepEqual(a.data, b.data); assert.deepEqual(b.data, c.data);
    await app.flush();
    assert.equal(smtp.messages.length, 1, 'only the existing account gets an email');
    assert.deepEqual(smtp.messages[0].to, ['member@peerova.test']);
    const body = parts(smtp.messages[0].raw)[0].body;
    const link = /https:\/\/peerova\.test\/reset\?token=([A-Za-z0-9_-]+)/.exec(body);
    assert.ok(link, 'reset link in the email');
    const row = await app.DB.prepare('SELECT expires_at FROM password_resets ORDER BY created_at DESC LIMIT 1').first();
    assert.ok(Math.abs(row.expires_at - (now() + 1800)) < 5, '30 minute token');
    assert.equal((await anon('POST', '/api/v1/auth/reset', { body: { token: link[1], password: 'newpassword1' } })).status, 200);
    assert.equal((await anon('POST', '/api/v1/auth/reset', { body: { token: link[1], password: 'again-pass1' } })).status, 400, 'single use');
    assert.equal((await app.client()('POST', '/api/v1/auth/login', { body: { email: 'member@peerova.test', password: 'newpassword1' } })).status, 200);
    await app.flush();
    assert.ok(smtp.messages.some((m) => /password changed/i.test(decodeHeader(header(m.raw, 'Subject')))), 'security notice after reset');
    // expired token
    await anon('POST', '/api/v1/auth/forgot', { body: { email: 'member@peerova.test' } });
    await app.flush();
    const t2 = /reset\?token=([A-Za-z0-9_-]+)/.exec(parts(smtp.messages[smtp.messages.length - 1].raw)[0].body)[1];
    await app.DB.prepare('UPDATE password_resets SET expires_at = ? WHERE used = 0').bind(now() - 1).run();
    assert.equal((await anon('POST', '/api/v1/auth/reset', { body: { token: t2, password: 'newpassword2' } })).status, 400);
  } finally { await smtp.close(); }
});

test('forgot password: rate limited per IP and per email; works (silently) without SMTP', async () => {
  const app = await makeApp({ RL_FORGOT: '3', RL_FORGOT_EMAIL: '2' });
  await app.signup('rl@peerova.test');
  const ip = '198.51.100.77';
  const f = (email, i = ip) => app.call('POST', '/api/v1/auth/forgot', { ip: i, headers: { 'x-peerova-csrf': '1' }, body: { email } });
  assert.equal((await f('rl@peerova.test')).status, 200);
  assert.equal((await f('rl@peerova.test')).status, 200);
  assert.equal((await f('rl@peerova.test', '198.51.100.78')).status, 429, 'per-email limit across IPs');
  assert.equal((await f('other1@peerova.test')).status, 200);
  assert.equal((await f('other2@peerova.test')).status, 429, 'per-IP limit');
  assert.equal((await app.DB.prepare('SELECT COUNT(*) AS n FROM password_resets').first()).n, 0, 'no tokens when mail is not configured');
});

test('transactional emails: welcome (no full key), order, payment, key regenerated, password changed', async () => {
  const smtp = await startFakeSmtp();
  const app = await makeApp({ ...smtp.env });
  try {
    const s = await app.signup('buyer@peerova.test', 'buyerpass1');
    await app.flush();
    let m = smtp.messages.at(-1);
    let txt = parts(m.raw)[0].body;
    assert.match(decodeHeader(header(m.raw, 'Subject')), /Welcome/);
    assert.ok(!m.raw.includes(s.key) && !txt.includes(s.key), 'full license key never emailed');
    assert.ok(txt.includes(s.key.slice(-5)));
    assert.ok(!/14.day trial|14 ngày|dùng thử/i.test(txt), 'welcome promises permanent free access');
    const o = (await historicalOrder(app, s, { plan: 'pro' })).order;
    const view = await s.u('GET', `/api/v1/orders/${o.code}`);
    const legacyMail = templates.orderCreated({ order: o, payment: view.data.payment, site: 'https://peerova.test' });
    assert.ok(legacyMail.text.includes(`PEEROVA ${o.code}`) && legacyMail.text.includes('img.vietqr.io'), 'historical payment instructions remain available');
    await app.call('POST', '/api/v1/pay/sepay/webhook', { headers: { authorization: 'Apikey sepay-test-key' }, body: { id: 991, transferType: 'in', transferAmount: 129000, content: `PEEROVA ${o.code}` } });
    await app.flush();
    m = smtp.messages.at(-1);
    assert.match(decodeHeader(header(m.raw, 'Subject')), /payment received/);
    assert.ok(parts(m.raw)[0].body.includes(`/invoice?code=${o.code}`));
    const k = await s.u('POST', `/api/v1/licenses/${s.licenseId}/regenerate`, { body: {} });
    await app.flush();
    m = smtp.messages.at(-1);
    assert.match(decodeHeader(header(m.raw, 'Subject')), /regenerated/);
    assert.ok(!m.raw.includes(k.data.key));
    await s.u('POST', '/api/v1/me/password', { body: { current: 'buyerpass1', password: 'buyerpass2' } });
    await app.flush();
    assert.match(decodeHeader(header(smtp.messages.at(-1).raw, 'Subject')), /password changed/);
    assert.ok(smtp.messages.every((x) => x.to[0] === 'buyer@peerova.test'));
  } finally { await smtp.close(); }
});

test('expiry reminders (7/3/1 days, expired) are sent once; admin test email + status', async () => {
  const smtp = await startFakeSmtp();
  const app = await makeApp({ ...smtp.env });
  try {
    const admin = await app.signup('admin@peerova.test');
    const u = await app.signup('remind@peerova.test');
    await app.flush();
    smtp.messages.length = 0;
    await app.DB.prepare('UPDATE licenses SET expires_at = ? WHERE id = ?').bind(now() + 6 * DAY, u.licenseId).run();
    await app.DB.prepare('UPDATE licenses SET expires_at = ? WHERE id = ?').bind(now() + 30 * DAY, admin.licenseId).run();
    let r = await admin.u('POST', '/api/v1/admin/reminders/run', { body: {} });
    assert.deepEqual(r.data.sent.map((x) => [x.kind, x.to]), [['exp7', 'remind@peerova.test']]);
    r = await admin.u('POST', '/api/v1/admin/reminders/run', { body: {} });
    assert.deepEqual(r.data.sent, [], 'idempotent');
    await app.DB.prepare('UPDATE licenses SET expires_at = ? WHERE id = ?').bind(now() + 2 * DAY, u.licenseId).run();
    r = await admin.u('POST', '/api/v1/admin/reminders/run', { body: {} });
    assert.deepEqual(r.data.sent.map((x) => x.kind), ['exp3']);
    await app.DB.prepare('UPDATE licenses SET expires_at = ? WHERE id = ?').bind(now() + 3600, u.licenseId).run();
    assert.deepEqual((await admin.u('POST', '/api/v1/admin/reminders/run', { body: {} })).data.sent.map((x) => x.kind), ['exp1']);
    await app.DB.prepare('UPDATE licenses SET expires_at = ? WHERE id = ?').bind(now() - 60, u.licenseId).run();
    assert.deepEqual((await admin.u('POST', '/api/v1/admin/reminders/run', { body: {} })).data.sent.map((x) => x.kind), ['expired']);
    assert.deepEqual((await admin.u('POST', '/api/v1/admin/reminders/run', { body: {} })).data.sent, []);
    assert.equal(smtp.messages.length, 4);
    assert.match(decodeHeader(header(smtp.messages[0].raw, 'Subject')), /expires in 6 day/);
    // admin-only test email + status
    assert.equal((await u.u('POST', '/api/v1/admin/mail/test', { body: {} })).status, 404);
    const st = await admin.u('GET', '/api/v1/admin/mail');
    assert.equal(st.data.configured, true);
    assert.ok(!JSON.stringify(st.data).includes(smtp.env.SMTP_PASS));
    const t = await admin.u('POST', '/api/v1/admin/mail/test', { body: {} });
    assert.equal(t.status, 200); assert.equal(t.data.code, 250); assert.equal(t.data.to, 'admin@peerova.test');
  } finally { await smtp.close(); }
  const noMail = await makeApp();
  const a2 = await noMail.signup('admin@peerova.test');
  assert.equal((await a2.u('POST', '/api/v1/admin/mail/test', { body: {} })).status, 503);
});
