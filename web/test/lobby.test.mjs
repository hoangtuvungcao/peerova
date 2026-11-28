// CONTRACT §9: lobbies / connect codes, plus the Pro plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers.mjs';

const now = () => Math.floor(Date.now() / 1000);
const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const T = (n = 1) => `pvt_${'A'.repeat(40)}${n}`;

/** A licensed server: lobby calls carry `Authorization: Lease <token>` (CONTRACT §11). */
async function withLease(app, key) {
  const r = await app.call('POST', '/api/v1/lease', { body: { key, mid: 'abcdef0123456789' } });
  app.leaseAuth = `Lease ${r.data.lease}`;
}
async function setup(extra = {}) {
  const app = await makeApp({ RL_LOBBY: '1000', RL_LOBBY_RESOLVE: '1000', RL_LOBBY_LIST: '1000', ...extra });
  const owner = await app.signup('owner@peerova.test');
  // Exercise room behavior with a finite capacity independent of the starter tier.
  await app.DB.prepare('UPDATE licenses SET ccu = 50 WHERE id = ?').bind(owner.licenseId).run();
  await withLease(app, owner.key);
  return { app, owner, appId: owner.data.project.id };
}
const up = (app, body, ip = '198.51.100.7') => app.call('POST', '/api/v1/lobby/upsert', { body, ip, headers: app.leaseAuth ? { authorization: app.leaseAuth } : {} });

test('lobby: upsert creates code + secret; heartbeat with secret keeps the code; resolve is case-insensitive', async () => {
  const { app, appId } = await setup();
  let r = await up(app, { app: appId, ticket: T(1), name: 'Demo web cho khách', public: true, players: 3, max: 16, mode: 'web', region: 'VN', version: '1.2', tags: ['https', 'demo'], secret: '' });
  assert.equal(r.status, 200);
  assert.match(r.data.code, CODE_RE);
  assert.equal(r.data.ttl, 45);
  assert.ok(r.data.secret.length >= 43);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const { code, secret } = r.data;
  // heartbeat: same code, updated fields
  r = await up(app, { app: appId, ticket: T(2), name: 'Demo web v2', public: true, players: 5, max: 16, secret });
  assert.equal(r.data.code, code); assert.equal(r.data.secret, secret);
  assert.equal((await app.DB.prepare('SELECT COUNT(*) AS n FROM lobbies').first()).n, 1);
  // unknown secret -> new lobby
  r = await up(app, { app: appId, ticket: T(3), name: 'SSH văn phòng', secret: 'not-a-real-secret' });
  assert.notEqual(r.data.code, code);
  // resolve
  r = await app.call('GET', `/api/v1/lobby/resolve?code=${code.toLowerCase()}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { ticket: T(2), name: 'Demo web v2', players: 5, max: 16, app: appId });
  for (const bad of ['ZZZZZZ', 'abc', 'I0O1AA', '', '%27%20OR%201']) {
    r = await app.call('GET', `/api/v1/lobby/resolve?code=${bad}`);
    assert.equal(r.status, 404); assert.deepEqual(r.data, { error: 'not_found' });
  }
  // expiry after 45 s without heartbeat
  await app.DB.prepare('UPDATE lobbies SET ts = ? WHERE code = ?').bind(now() - 46, code).run();
  assert.equal((await app.call('GET', `/api/v1/lobby/resolve?code=${code}`)).status, 404);
  // after expiry the old secret no longer revives it: a fresh code is issued
  r = await up(app, { app: appId, ticket: T(4), secret });
  assert.notEqual(r.data.code, code);
});

test('lobby: close with secret -> 204; wrong secret -> 404', async () => {
  const { app, appId } = await setup();
  const { code, secret } = (await up(app, { app: appId, ticket: T(), name: 'x' })).data;
  assert.equal((await app.call('POST', '/api/v1/lobby/close', { body: { code, secret: 'nope' } })).status, 404);
  assert.equal((await app.call('POST', '/api/v1/lobby/close', { body: { code: 'bad', secret } })).status, 404);
  const r = await app.call('POST', '/api/v1/lobby/close', { body: { code: code.toLowerCase(), secret } });
  assert.equal(r.status, 204);
  assert.equal((await app.call('GET', `/api/v1/lobby/resolve?code=${code}`)).status, 404);
});

test('lobby: validation and unknown app', async () => {
  const { app, appId } = await setup();
  const bad = async (body, status, error) => {
    const r = await up(app, { app: appId, ticket: T(), ...body });
    assert.equal(r.status, status, JSON.stringify(body)); assert.equal(r.data.error, error, JSON.stringify(body));
  };
  await bad({ app: 'prj_doesnotexist' }, 404, 'unknown_app');
  await bad({ app: 'lic_abc' }, 404, 'unknown_app');
  await bad({ ticket: 'p2pt1_old' }, 400, 'bad_ticket');
  await bad({ ticket: 'pvt_' + 'a'.repeat(2045) }, 400, 'bad_ticket');
  await bad({ ticket: 'pvt_has space' }, 400, 'bad_ticket');
  await bad({ name: 'n'.repeat(65) }, 400, 'bad_name');
  await bad({ mode: 'm'.repeat(33) }, 400, 'bad_mode');
  await bad({ region: 'r'.repeat(33) }, 400, 'bad_region');
  await bad({ version: 'v'.repeat(33) }, 400, 'bad_version');
  await bad({ tags: Array.from({ length: 9 }, (_, i) => `t${i}`) }, 400, 'bad_tags');
  await bad({ tags: ['t'.repeat(17)] }, 400, 'bad_tags');
  await bad({ tags: 'pvp' }, 400, 'bad_tags');
  await bad({ players: -1 }, 400, 'bad_players');
  await bad({ players: 100001 }, 400, 'bad_players');
  await bad({ max: 1.5 }, 400, 'bad_max');
  await bad({ max: '16' }, 400, 'bad_max');
  // limits exactly at the edge are fine
  const ok = await up(app, { app: appId, ticket: 'pvt_' + 'a'.repeat(2044), name: 'n'.repeat(64), mode: 'm'.repeat(32), tags: Array.from({ length: 8 }, () => 't'.repeat(16)), players: 100000, max: 100000 });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.mode, 'licensed');
  const row = await app.DB.prepare('SELECT players, max FROM lobbies WHERE code = ?').bind(ok.data.code).first();
  assert.deepEqual([row.players, row.max], [50, 50], 'players/max capped at the signed lease ccu');
});

test('lobby: list (public only, no tickets, filters, sorting) and stats', async () => {
  const { app, appId } = await setup();
  const other = await app.signup('other@peerova.test');
  await up(app, { app: appId, ticket: T(1), name: 'Demo web A', public: true, players: 2, max: 10, mode: 'web', region: 'VN' });
  await up(app, { app: appId, ticket: T(2), name: 'Game room B', public: true, players: 9, max: 16, mode: 'game', region: 'SG', tags: ['pvp'] });
  await up(app, { app: appId, ticket: T(3), name: 'Private DB', public: false, players: 4, max: 4, mode: 'db' });
  await up(app, { app: other.data.project.id, ticket: T(4), name: 'Other app', public: true, players: 50 });
  let r = await app.call('GET', `/api/v1/lobby/list?app=${appId}`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control'), /max-age=5/);
  assert.deepEqual(r.data.lobbies.map((l) => l.name), ['Game room B', 'Demo web A']);
  assert.ok(r.data.lobbies.every((l) => !('ticket' in l) && CODE_RE.test(l.code) && typeof l.age === 'number'));
  assert.deepEqual(r.data.lobbies[0].tags, ['pvp']);
  r = await app.call('GET', `/api/v1/lobby/list?app=${appId}&mode=web`);
  assert.deepEqual(r.data.lobbies.map((l) => l.name), ['Demo web A']);
  r = await app.call('GET', `/api/v1/lobby/list?app=${appId}&region=SG`);
  assert.equal(r.data.lobbies.length, 1);
  r = await app.call('GET', `/api/v1/lobby/list?app=${appId}&q=room`);
  assert.deepEqual(r.data.lobbies.map((l) => l.name), ['Game room B']);
  r = await app.call('GET', `/api/v1/lobby/list?app=${appId}&limit=1`);
  assert.equal(r.data.lobbies.length, 1);
  r = await app.call('GET', '/api/v1/lobby/list?app=bogus');
  assert.deepEqual(r.data, { lobbies: [] });
  r = await app.call('GET', `/api/v1/lobby/stats?app=${appId}`);
  assert.deepEqual(r.data, { lobbies: 3, players: 15 }, 'stats count private lobbies too');
  await app.DB.prepare('UPDATE lobbies SET ts = ? WHERE name = ?').bind(now() - 50, 'Game room B').run();
  r = await app.call('GET', `/api/v1/lobby/stats?app=${appId}`);
  assert.deepEqual(r.data, { lobbies: 2, players: 6 });
});

test('lobby: rate limits (upsert 30/min, resolve 60/min per IP)', async () => {
  const app = await makeApp();
  const owner = await app.signup('rl@peerova.test');
  await withLease(app, owner.key);
  const appId = owner.data.project.id;
  for (let i = 0; i < 30; i++) assert.equal((await up(app, { app: appId, ticket: T(i) }, '203.0.113.50')).status, 200);
  let r = await up(app, { app: appId, ticket: T() }, '203.0.113.50');
  assert.equal(r.status, 429); assert.equal(r.data.error, 'rate_limited');
  for (let i = 0; i < 60; i++) assert.equal((await app.call('GET', '/api/v1/lobby/resolve?code=ZZZZZZ', { ip: '203.0.113.51' })).status, 404);
  r = await app.call('GET', '/api/v1/lobby/resolve?code=ZZZZZZ', { ip: '203.0.113.51' });
  assert.equal(r.status, 429);
});

test('lobby: owner dashboard view, sparkline samples, admin KPIs; others cannot see it', async () => {
  const { app, owner, appId } = await setup();
  await up(app, { app: appId, ticket: T(1), name: 'Demo', public: false, players: 7, max: 20, version: '2.0', region: 'VN' });
  await up(app, { app: appId, ticket: T(2), name: 'SSH', public: true, players: 1, max: 5 });
  let r = await owner.u('GET', `/api/v1/projects/${appId}/lobbies`);
  assert.equal(r.status, 200);
  assert.equal(r.data.players, 8);
  assert.equal(r.data.lobbies.length, 2);
  assert.equal(r.data.lobbies[0].name, 'Demo');
  assert.equal(r.data.lobbies[0].public, false);
  assert.ok(!('ticket' in r.data.lobbies[0]) && !('secret_hash' in r.data.lobbies[0]));
  assert.ok(r.data.series.length >= 1);
  assert.equal(r.data.series[r.data.series.length - 1].players, 8);
  const stranger = await app.signup('stranger@peerova.test');
  assert.equal((await stranger.u('GET', `/api/v1/projects/${appId}/lobbies`)).status, 404);
  assert.equal((await app.call('GET', `/api/v1/projects/${appId}/lobbies`)).status, 401);
  const admin = await app.signup('admin@peerova.test');
  r = await admin.u('GET', '/api/v1/admin/overview');
  assert.equal(r.data.lobbies_live, 2);
  assert.equal(r.data.players_online, 8);
});

test('plans: Pro capacity stays editable and Enterprise is selectable for free', async () => {
  const { app } = await setup();
  const admin = await app.signup('admin@peerova.test');
  let r = await admin.u('POST', '/api/v1/admin/plans', { body: { plans: { pro: { vnd: 0, srv: 6 } } } });
  assert.equal(r.status, 200);
  assert.equal(r.data.plans.pro.vnd, 0);
  r = await app.call('GET', '/api/v1/plans');
  assert.deepEqual([r.data.plans.indie.srv, r.data.plans.pro.srv, r.data.plans.studio.srv], [2, 6, 15]);
  assert.equal(r.data.plans.pro.buyable, true);
  assert.equal(r.data.plans.enterprise.buyable, true);
  assert.equal(r.data.plans.enterprise.usd, 0);
});
