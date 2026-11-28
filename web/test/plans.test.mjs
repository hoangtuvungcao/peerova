// Pricing rules without a database/schema, so these regressions also run alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PLANS, getPlans, mergePlanEdits, mergePlans, orderAmount, sanitizePlanEdit } from '../src/plans.js';

test('pricing defaults and annual billing retain the current paid and free plans', () => {
  assert.deepEqual(['indie', 'pro', 'studio', 'enterprise'].map((k) => DEFAULT_PLANS[k].vnd), [49000, 129000, 399000, 1490000]);
  assert.equal(DEFAULT_PLANS.dev.vnd, 0);
  assert.equal(DEFAULT_PLANS.trial.vnd, 0);
  assert.equal(orderAmount(DEFAULT_PLANS, 'indie', 12, 'VND'), 490000);
  assert.equal(orderAmount(DEFAULT_PLANS, 'indie', 12, 'USD'), 2000);
});

test('admin edits accept explicit zero, decimal numeric strings and boolean availability', () => {
  assert.deepEqual(sanitizePlanEdit({ indie: { srv: 0, ccu: ' 200 ', vnd: '0', usd: '8.99', days: 0, buyable: false } }), {
    indie: { srv: 0, ccu: 200, vnd: 0, usd: 8.99, days: 0, buyable: false },
  });
  assert.deepEqual(sanitizePlanEdit({ pro: { srv: 1e9, ccu: 1e9, vnd: 1e9, usd: 1e6, days: 1e9, buyable: true } }), {
    pro: { srv: 1e9, ccu: 1e9, vnd: 1e9, usd: 1e6, days: 1e9, buyable: true },
  });
  assert.equal(sanitizePlanEdit({ indie: { usd: 0.1 + 0.2 } }).indie.usd, 0.3);
});

test('invalid numeric inputs cannot silently become zero', () => {
  const invalid = [null, '', ' \t\n ', true, false, [], {}, undefined, NaN, Infinity, -Infinity, -1, -0.001, 'NaN', 'Infinity', '0x10', 'not a number'];
  for (const field of ['srv', 'ccu', 'vnd', 'days', 'usd']) for (const value of invalid) {
    assert.throws(() => sanitizePlanEdit({ indie: { [field]: value } }), { message: 'bad_value:indie.' + field }, `${field}: ${String(value)}`);
  }
});

test('integer limits and currency bounds are validated without truncation or rounding to free', () => {
  for (const field of ['srv', 'ccu', 'vnd', 'days']) for (const value of [0.5, '1.9', 1e9 + 1]) {
    assert.throws(() => sanitizePlanEdit({ pro: { [field]: value } }), { message: 'bad_value:pro.' + field });
  }
  for (const usd of [0.001, 1.235, 1e6 + 0.01]) assert.throws(() => sanitizePlanEdit({ pro: { usd } }), { message: 'bad_value:pro.usd' });
});

test('malformed plan objects and nonboolean availability are rejected', () => {
  for (const input of [null, false, 0, '', [], 'plans']) assert.throws(() => sanitizePlanEdit(input), { message: 'bad_plan:plans' });
  for (const indie of [null, false, 0, '', [], 'plan']) assert.throws(() => sanitizePlanEdit({ indie }), { message: 'bad_plan:indie' });
  for (const buyable of [null, '', 'false', 0, 1, [], {}]) assert.throws(() => sanitizePlanEdit({ indie: { buyable } }), { message: 'bad_value:indie.buyable' });
  assert.throws(() => sanitizePlanEdit({ unknown: { vnd: 1 } }), { message: 'bad_plan:unknown' });
  assert.deepEqual(sanitizePlanEdit({ dev: { buyable: true } }), { dev: {} }, 'the edit cannot make a non-purchasable plan buyable');
});

test('partial edits retain prior fields, other plans and intentional zero without mutating inputs', () => {
  const previous = { indie: { vnd: 0, usd: 10, srv: 4, buyable: false }, pro: { vnd: 140000 } };
  const edit = { indie: { ccu: 250 }, studio: { usd: 20 } };
  const snapshot = JSON.stringify({ previous, edit });
  const merged = mergePlanEdits(previous, edit);
  assert.deepEqual(merged, { indie: { vnd: 0, usd: 10, srv: 4, buyable: false, ccu: 250 }, pro: { vnd: 140000 }, studio: { usd: 20 } });
  assert.equal(JSON.stringify({ previous, edit }), snapshot);
});

test('a malformed saved field does not discard neighboring valid overrides on the next edit', () => {
  const saved = { indie: { vnd: null, usd: 10, srv: 4, buyable: 'false' }, pro: { vnd: 0 }, trial: [], unknown: { usd: 1 } };
  assert.deepEqual(mergePlanEdits(saved, { indie: { ccu: 300 } }), { indie: { srv: 4, usd: 10, ccu: 300 }, pro: { vnd: 0 } });
  assert.deepEqual(mergePlanEdits(null, { indie: { vnd: 50000 } }), { indie: { vnd: 50000 } });
  assert.throws(() => mergePlanEdits(saved, { indie: { vnd: null } }), { message: 'bad_value:indie.vnd' });
});

test('saved edits still override environment values while untouched prices retain their defaults', () => {
  const base = getPlans({ PLANS_JSON: JSON.stringify({ indie: { vnd: 60000, usd: 3 } }) });
  const plans = mergePlans(base, mergePlanEdits({ indie: { usd: 4 } }, { pro: { vnd: 0 } }));
  assert.equal(plans.indie.vnd, 60000);
  assert.equal(plans.indie.usd, 4);
  assert.equal(plans.pro.vnd, 0);
  assert.equal(plans.studio.vnd, DEFAULT_PLANS.studio.vnd);
  assert.equal(DEFAULT_PLANS.indie.vnd, 49000);
});
