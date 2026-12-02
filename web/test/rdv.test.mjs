// CONTRACT §8: website as rendezvous.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/crypto.js';
import { normalizeEndpoint } from '../src/app.js';
import { createApp } from '../server/node-server.mjs';
import { makeApp, VECTOR } from './helpers.mjs';

const SID = C.b64urlEncode(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
const SID2 = C.b64urlEncode(Uint8Array.from({ length: 32 }, (_, i) => 200 - i));
const now = () => Math.floor(Date.now() / 1000);
// Dev pollers echo the poll token they were given (CONTRACT §8.4); `tok: null` in the body sends none.
const toks = new WeakMap();
async function poll(app, body, ip = '198.51.100.10') {
  const m = toks.get(app) || new Map(); toks.set(app, m);
  const b = { ...body };
  if (b.tok === undefined && m.has(b.sid)) b.tok = m.get(b.sid);
  if (b.tok === null) delete b.tok;
  const r = await app.call('POST', '/api/v1/rdv/poll', { body: b, ip, headers: app.leaseAuth ? { authorization: app.leaseAuth } : {} });
  if (r.data && r.data.tok) m.set(body.sid, r.data.tok);
  return r;
}
/** Licensed server lease (no spk -> valid for any sid). */
async function licensed(app) {
  const s = await app.signup(`srv${Math.random().toString(36).slice(2, 8)}@peerova.test`);
  const r = await app.call('POST', '/api/v1/lease', { body: { key: s.key, mid: 'abcdef0123456789' } });
  app.leaseAuth = `Lease ${r.data.lease}`;
}
const connect = (app, body, ip = '203.0.113.20') => app.call('POST', '/api/v1/rdv/connect', { body, ip });

test('rdv: poll upserts the server; connect returns it with age; queued clients delivered once', async () => {
  const app = await makeApp();
  await licensed(app);
  let r = await connect(app, { sid: SID, session: 'abc123', port: 50000 });
  assert.equal(r.status, 404); assert.deepEqual(r.data, { error: 'offline' });

  r = await poll(app, { sid: SID, port: 47000, lan: ['10.1.0.2:47000'], v6: ['[2001:db8::1]:47000'], tcp: true });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const { tok, now: srvNow, ...first } = r.data;
  assert.ok(Math.abs(srvNow - Date.now()) < 5000, 'poll carries the website clock (ms)');
  assert.deepEqual(first, { ip: '198.51.100.10', poll: 5, mode: 'licensed', clients: [] });
  assert.equal(typeof tok, 'string', 'spk-less lease: poll token binds the sid');

  // second poll from a new address updates the entry (upsert, not duplicate)
  r = await poll(app, { sid: SID, port: 47001, lan: ['10.1.0.2:47001'], v6: [], tcp: false }, '198.51.100.11');
  assert.equal((await app.DB.prepare('SELECT COUNT(*) AS n FROM rdv_servers').first()).n, 1);
  await poll(app, { sid: SID, port: 47000, lan: ['10.1.0.2:47000'], v6: ['[2001:DB8::1]:47000'], tcp: true });

  r = await connect(app, { sid: SID, session: 'DEADBEEF00000001', port: 50000, lan: ['192.168.1.5:50000'], v6: ['[2001:db8::99]:50000'] });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.data.ip, '203.0.113.20');
  assert.deepEqual(r.data.server, { ip: '198.51.100.10', port: 47000, lan: ['10.1.0.2:47000'], v6: ['[2001:db8::1]:47000'], tcp: true, age: 0 });
  // retry of the same session refreshes instead of duplicating; another client queues separately
  await connect(app, { sid: SID, session: 'deadbeef00000001', port: 50001 });
  await connect(app, { sid: SID, session: '2', port: 51000 }, '203.0.113.21');
  // a request for another sid is not delivered to this server
  await poll(app, { sid: SID2, port: 47000 }, '198.51.100.50');
  await connect(app, { sid: SID2, session: '3', port: 52000 });

  r = await poll(app, { sid: SID, port: 47000 });
  assert.ok(r.data.clients.every((q) => q.punch_at >= r.data.now), 'punch_at never in the past');
  assert.deepEqual(r.data.clients.map(({ punch_at, ...q }) => q), [
    { session: 'deadbeef00000001', ip: '203.0.113.20', port: 50001, lan: [], v6: [] },
    { session: '2', ip: '203.0.113.21', port: 51000, lan: [], v6: [] },
  ]);
  r = await poll(app, { sid: SID, port: 47000 });
  assert.deepEqual(r.data.clients, [], 'each request is delivered once');
  r = await poll(app, { sid: SID2, port: 47000 }, '198.51.100.50');
  assert.equal(r.data.clients.length, 1);

  // age reflects time since last poll
  await app.DB.prepare('UPDATE rdv_servers SET ts = ? WHERE sid = ?').bind(now() - 12, SID).run();
  r = await connect(app, { sid: SID, session: '4', port: 50000 });
  assert.ok(r.data.server.age >= 12 && r.data.server.age <= 13);
  // offline after 30 s without a poll
  await app.DB.prepare('UPDATE rdv_servers SET ts = ? WHERE sid = ?').bind(now() - 31, SID).run();
  r = await connect(app, { sid: SID, session: '5', port: 50000 });
  assert.equal(r.status, 404); assert.equal(r.data.error, 'offline');
  // expired client requests are not delivered
  await poll(app, { sid: SID, port: 47000 });
  await connect(app, { sid: SID, session: '6', port: 50000 });
  await app.DB.prepare('UPDATE rdv_requests SET ts = ? WHERE sid = ?').bind(now() - 31, SID).run();
  r = await poll(app, { sid: SID, port: 47000 });
  assert.deepEqual(r.data.clients, []);

  // admin KPI shows servers currently announced
  const admin = await app.signup('admin@peerova.test');
  const o = await admin.u('GET', '/api/v1/admin/overview');
  assert.equal(o.data.rdv_servers, 2);
});

test('rdv: at most 64 pending requests per sid (oldest dropped)', async () => {
  const app = await makeApp({ RL_RDV_CONNECT: '1000' });
  await licensed(app);
  await poll(app, { sid: SID, port: 47000 });
  for (let i = 1; i <= 70; i++) assert.equal((await connect(app, { sid: SID, session: i.toString(16), port: 50000 })).status, 200);
  const r = await poll(app, { sid: SID, port: 47000 });
  assert.equal(r.data.clients.length, 64);
  assert.equal(r.data.clients[0].session, (7).toString(16));
});

test('rdv: validation failures', async () => {
  const app = await makeApp({ RL_RDV_POLL: '1000', RL_RDV_CONNECT: '1000' });
  const bad = async (path, body, code) => {
    const r = await app.call('POST', path, { body, ip: '198.51.100.1' });
    assert.equal(r.status, 400, JSON.stringify(body)); assert.equal(r.data.error, code, JSON.stringify(body));
  };
  const P = '/api/v1/rdv/poll', K = '/api/v1/rdv/connect';
  await bad(P, { port: 47000 }, 'bad_sid');
  await bad(P, { sid: 'short', port: 47000 }, 'bad_sid');
  await bad(P, { sid: C.b64urlEncode(new Uint8Array(31)), port: 47000 }, 'bad_sid');
  await bad(P, { sid: SID + '==', port: 47000 }, 'bad_sid');
  await bad(P, { sid: SID }, 'bad_port');
  await bad(P, { sid: SID, port: 0 }, 'bad_port');
  await bad(P, { sid: SID, port: 70000 }, 'bad_port');
  await bad(P, { sid: SID, port: '47000' }, 'bad_port');
  await bad(P, { sid: SID, port: 47000, lan: Array.from({ length: 9 }, (_, i) => `10.0.0.${i + 1}:47000`) }, 'bad_lan');
  await bad(P, { sid: SID, port: 47000, v6: Array.from({ length: 9 }, (_, i) => `[2001:db8::${i + 1}]:47000`) }, 'bad_v6');
  for (const e of ['10.0.0.1', '10.0.0.1:0', '10.0.0.1:65536', '300.1.1.1:5', 'host.lan:47000', '10.0.0.1:47000; rm -rf', '<script>:1', 'a'.repeat(80)]) {
    await bad(P, { sid: SID, port: 47000, lan: [e] }, 'bad_lan');
  }
  for (const e of ['2001:db8::1:47000', '[2001:db8::1]', '[zz::1]:5', '[1::2::3]:5', '10.0.0.1:47000']) await bad(P, { sid: SID, port: 47000, v6: [e] }, 'bad_v6');
  await bad(P, { sid: SID, port: 47000, lan: 'not-an-array' }, 'bad_lan');
  await bad(K, { sid: SID, port: 47000 }, 'bad_session');
  await bad(K, { sid: SID, session: 'xyz', port: 47000 }, 'bad_session');
  await bad(K, { sid: SID, session: '12345678901234567', port: 47000 }, 'bad_session');
  // accepted forms
  assert.equal(normalizeEndpoint('10.1.0.2:47000'), '10.1.0.2:47000');
  assert.equal(normalizeEndpoint('[2001:DB8::1]:47000'), '[2001:db8::1]:47000');
  assert.equal((await app.call('POST', P, { body: { sid: SID, port: 47000, lan: Array.from({ length: 8 }, (_, i) => `10.0.0.${i + 1}:47000`) } })).status, 200);
  assert.equal((await app.call('POST', P, { raw: 'not json', headers: { 'content-type': 'application/json' } })).status, 400);
});

test('rdv: per-IP rate limits (poll 60/min, connect 30/min)', async () => {
  // fixed one-minute windows: do not start right before a window boundary
  const left = 60 - (Math.floor(Date.now() / 1000) % 60);
  if (left < 15) await new Promise((r) => setTimeout(r, left * 1000 + 200));
  const app = await makeApp();
  for (let i = 0; i < 60; i++) assert.equal((await poll(app, { sid: SID, port: 47000 }, '198.51.100.99')).status, 200);
  let r = await poll(app, { sid: SID, port: 47000 }, '198.51.100.99');
  assert.equal(r.status, 429); assert.deepEqual(r.data, { error: 'rate_limited' });
  assert.equal((await poll(app, { sid: SID, port: 47000 }, '198.51.100.98')).status, 200, 'other IPs unaffected');
  for (let i = 0; i < 30; i++) assert.equal((await connect(app, { sid: SID, session: '1', port: 1 }, '203.0.113.99')).status, 200);
  r = await connect(app, { sid: SID, session: '1', port: 1 }, '203.0.113.99');
  assert.equal(r.status, 429); assert.equal(r.data.error, 'rate_limited');
});

async function httpApp(env) {
  const { server } = await createApp({ env: { LICENSE_SIGNING_KEY: VECTOR.seed_b64url, ...env }, dbFile: ':memory:' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body, headers = {}) => {
    const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  return { server, post };
}

test('rdv: observed IP — socket address on Node, CF header ignored, X-Forwarded-For only with TRUST_PROXY=1', async () => {
  // Cloudflare: CF-Connecting-IP is authoritative.
  const app = await makeApp();
  assert.equal((await poll(app, { sid: SID, port: 47000 }, '2001:db8::77')).data.ip, '2001:db8::77');

  // Node adapter without TRUST_PROXY: socket peer address; spoofed headers ignored.
  let h = await httpApp({});
  try {
    const r = await h.post('/api/v1/rdv/poll', { sid: SID, port: 47000 }, { 'cf-connecting-ip': '6.6.6.6', 'x-forwarded-for': '7.7.7.7' });
    assert.equal(r.status, 200);
    assert.equal(r.data.ip, '127.0.0.1');
    const k = await h.post('/api/v1/rdv/connect', { sid: SID, session: 'a1', port: 50000 }, { 'x-forwarded-for': '7.7.7.7' });
    assert.equal(k.data.ip, '127.0.0.1');
    assert.equal(k.data.server.ip, '127.0.0.1');
  } finally { h.server.close(); }

  // Node adapter behind a trusted proxy: first X-Forwarded-For hop.
  h = await httpApp({ TRUST_PROXY: '1' });
  try {
    // the right-most hop is the one our proxy appended; anything left of it is client-controlled
    const r = await h.post('/api/v1/rdv/poll', { sid: SID, port: 47000 }, { 'x-forwarded-for': '6.6.6.6, 203.0.113.5', 'cf-connecting-ip': '6.6.6.6' });
    assert.equal(r.data.ip, '203.0.113.5');
    const k = await h.post('/api/v1/rdv/connect', { sid: SID, session: 'b2', port: 50000 }, { 'x-forwarded-for': '198.51.100.8' });
    assert.equal(k.data.ip, '198.51.100.8');
    assert.equal(k.data.server.ip, '203.0.113.5');
    const n = await h.post('/api/v1/rdv/poll', { sid: SID, port: 47000, tok: r.data.tok });
    assert.equal(n.data.ip, '127.0.0.1', 'falls back to the socket address without the header');
  } finally { h.server.close(); }
});

test('rdv: long-poll is off by default — `wait` is ignored, answer at once, client told to poll every 5 s', async () => {
  const app = await makeApp({ RL_RDV_POLL: '1000' });
  await licensed(app);
  const t0 = Date.now();
  const r = await poll(app, { sid: SID, port: 47000, wait: 15 });
  assert.ok(Date.now() - t0 < 400, 'no long-poll on Workers Free');
  assert.equal(r.data.poll, 5);
  const fast = await makeApp({ RDV_POLL_SECS: '3' });
  await licensed(fast);
  assert.equal((await poll(fast, { sid: SID, port: 47000 })).data.poll, 3);
});

test('rdv: idle polls do not rewrite the server entry; changes and stale entries do', async () => {
  const app = await makeApp({ RL_RDV_POLL: '1000' });
  await licensed(app);
  await poll(app, { sid: SID, port: 47000 });
  await app.DB.prepare('UPDATE rdv_servers SET ts = ? WHERE sid = ?').bind(now() - 5, SID).run();
  await poll(app, { sid: SID, port: 47000 });
  const ts = async () => (await app.DB.prepare('SELECT ts FROM rdv_servers WHERE sid = ?').bind(SID).first()).ts;
  assert.equal(await ts(), now() - 5, 'fresh and unchanged: no write');
  await poll(app, { sid: SID, port: 47001 });
  assert.ok(await ts() >= now() - 1, 'port changed: written');
  await app.DB.prepare('UPDATE rdv_servers SET ts = ? WHERE sid = ?').bind(now() - 11, SID).run();
  await poll(app, { sid: SID, port: 47001 });
  assert.ok(await ts() >= now() - 1, 'older than 10 s: refreshed');
});

test('rdv: long-poll `wait` (RDV_MAX_WAIT=25) returns as soon as a client arrives; times out empty; no wait = immediate', async () => {
  const app = await makeApp({ RL_RDV_POLL: '1000', RL_RDV_CONNECT: '1000', RDV_MAX_WAIT: '25' });
  await licensed(app);
  const SIDW = C.b64urlEncode(Uint8Array.from({ length: 32 }, (_, i) => 90 + i));
  // no `wait`: immediate response, same shape as before (+ mode)
  let t0 = Date.now();
  let r = await poll(app, { sid: SIDW, port: 47000 });
  assert.ok(Date.now() - t0 < 400); assert.deepEqual(r.data.clients, []); assert.ok(!('relay' in r.data));
  // wait=1 with nobody: ~1 s then empty
  t0 = Date.now();
  r = await poll(app, { sid: SIDW, port: 47000, wait: 1 });
  const dt = Date.now() - t0;
  assert.ok(dt >= 900 && dt < 2500, `waited ${dt} ms`); assert.deepEqual(r.data.clients, []);
  // wait=10, client connects after ~600 ms -> returned well before 10 s
  t0 = Date.now();
  const pending = poll(app, { sid: SIDW, port: 47000, wait: 10 });
  setTimeout(() => connect(app, { sid: SIDW, session: 'beef', port: 51000 }), 600);
  r = await pending;
  const dt2 = Date.now() - t0;
  assert.ok(dt2 < 3000, `returned after ${dt2} ms`);
  assert.deepEqual(r.data.clients.map((x) => x.session), ['beef']);
  assert.equal(r.data.mode, 'licensed');
  // clamp: wait > 25 is treated as 25 (checked indirectly: request with a pending client returns immediately)
  await connect(app, { sid: SIDW, session: 'cafe', port: 51000 });
  t0 = Date.now();
  r = await poll(app, { sid: SIDW, port: 47000, wait: 999 });
  assert.ok(Date.now() - t0 < 400); assert.equal(r.data.clients.length, 1);
});

test('rdv: optional "relay" URL in poll and connect responses when RELAY_URL is set', async () => {
  const app = await makeApp({ RELAY_URL: 'https://relay.example.net/' });
  await licensed(app);
  const SIDR = C.b64urlEncode(Uint8Array.from({ length: 32 }, (_, i) => 150 + i));
  const p = await poll(app, { sid: SIDR, port: 47000 });
  assert.equal(p.data.relay, 'https://relay.example.net');
  const k = await connect(app, { sid: SIDR, session: 'a1', port: 51000 });
  assert.equal(k.data.relay, 'https://relay.example.net');
  const bad = await makeApp({ RELAY_URL: 'javascript:alert(1)' });
  await licensed(bad);
  assert.ok(!('relay' in (await poll(bad, { sid: SIDR, port: 47000 })).data), 'only http(s) URLs are published');
});

test('rdv: synchronised punch_at + NAT hints (CONTRACT §8.5)', async () => {
  const app = await makeApp();
  await licensed(app);
  await poll(app, { sid: SID, port: 47000 });
  const t0 = Date.now();
  let r = await connect(app, { sid: SID, session: 'a1', port: 50000, nat: 'hard', peer_nat: 'easy' });
  assert.equal(r.status, 200);
  assert.ok(r.data.now >= t0 && r.data.now <= Date.now(), 'website clock in ms');
  assert.ok(r.data.punch_at > r.data.now && r.data.punch_at - r.data.now <= 1200, 'punch a little in the future');
  const at = r.data.punch_at;
  await connect(app, { sid: SID, session: 'a2', port: 50001, nat: 'bogus', peer_nat: 7 }, '203.0.113.21');
  r = await poll(app, { sid: SID, port: 47000 });
  const [c1, c2] = r.data.clients;
  assert.equal(c1.punch_at, Math.max(at, r.data.now), 'server gets the same punch time');
  assert.equal(c1.nat, 'hard'); assert.equal(c1.peer_nat, 'easy');
  assert.ok(!('nat' in c2) && !('peer_nat' in c2), 'unknown hint values are dropped');
  assert.ok(c2.punch_at >= r.data.now);
});

test('rdv: websites whose DB lacks the extras column keep working', async () => {
  const app = await makeApp();
  await licensed(app);
  await poll(app, { sid: SID, port: 47000 });
  // Simulate an old D1 schema: any statement naming column `x` fails.
  const prep = app.DB.prepare.bind(app.DB);
  const bad = { bind: () => bad, run: async () => { throw new Error('no such column: x'); }, all: async () => { throw new Error('no such column: x'); }, first: async () => { throw new Error('no such column: x'); } };
  app.DB.prepare = (sql) => (/\bx\b/.test(sql) && /rdv_requests/.test(sql) ? bad : prep(sql));
  let r = await connect(app, { sid: SID, session: 'b1', port: 50000, nat: 'hard' });
  assert.equal(r.status, 200);
  r = await poll(app, { sid: SID, port: 47000 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.clients.map((q) => [q.session, q.port, q.punch_at, q.nat]), [['b1', 50000, undefined, undefined]]);
});
