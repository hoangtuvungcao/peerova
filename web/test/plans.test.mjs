// Pricing rules without a database/schema, so these regressions also run alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyFreePricing, BUYABLE_ORDER, DEFAULT_PLANS, FREE_EXPIRES_AT, getPlans, mergePlanEdits, mergePlans, orderAmount, sanitizePlanEdit } from '../src/plans.js';

test('all five selectable plans cost zero in both currencies and all billing periods', () => {
  assert.deepEqual(BUYABLE_ORDER, ['dev', 'indie', 'pro', 'studio', 'enterprise']);
  assert.equal(FREE_EXPIRES_AT, 253402300799);
  for (const plan of BUYABLE_ORDER) {
    assert.deepEqual([DEFAULT_PLANS[plan].vnd, DEFAULT_PLANS[plan].usd], [0, 0], plan);
    for (const months of [1, 3, 6, 12]) for (const currency of ['VND', 'USD']) assert.equal(orderAmount(DEFAULT_PLANS, plan, months, currency), 0, `${plan}/${months}/${currency}`);
  }
  for (const plan of ['none', 'trial', 'unknown']) assert.equal(orderAmount(DEFAULT_PLANS, plan, 1, 'VND'), null);
});

test('admin edits accept explicit zero, numeric limit strings and boolean availability', () => {
  assert.deepEqual(sanitizePlanEdit({ indie: { srv: 0, ccu: ' 200 ', vnd: '0', usd: '0.00', days: 0, buyable: false } }), {
    indie: { srv: 0, ccu: 200, vnd: 0, usd: 0, days: 0, buyable: false },
  });
  assert.deepEqual(sanitizePlanEdit({ pro: { srv: 1e9, ccu: 1e9, vnd: 0, usd: 0, days: 1e9, buyable: true } }), {
    pro: { srv: 1e9, ccu: 1e9, vnd: 0, usd: 0, days: 1e9, buyable: true },
  });
  for (const plan of BUYABLE_ORDER) for (const [field, values] of [['vnd', [1, '49000', 1e9]], ['usd', [0.01, '2', 1e6]]]) {
    for (const value of values) assert.throws(() => sanitizePlanEdit({ [plan]: { [field]: value } }), { message: `bad_value:${plan}.${field}` });
  }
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
  assert.deepEqual(sanitizePlanEdit({ dev: { buyable: true } }), { dev: { buyable: true } }, 'Dev is selectable for free');
  assert.deepEqual(sanitizePlanEdit({ trial: { buyable: true } }), { trial: {} }, 'legacy trial remains unavailable');
});

test('partial edits retain prior fields, other plans and intentional zero without mutating inputs', () => {
  const previous = { indie: { vnd: 0, usd: 0, srv: 4, buyable: false }, pro: { ccu: 1400 } };
  const edit = { indie: { ccu: 250 }, studio: { usd: 0 } };
  const snapshot = JSON.stringify({ previous, edit });
  const merged = mergePlanEdits(previous, edit);
  assert.deepEqual(merged, { indie: { vnd: 0, usd: 0, srv: 4, buyable: false, ccu: 250 }, pro: { ccu: 1400 }, studio: { usd: 0 } });
  assert.equal(JSON.stringify({ previous, edit }), snapshot);
});

test('a malformed saved field does not discard neighboring valid overrides on the next edit', () => {
  const saved = { indie: { vnd: null, usd: 10, srv: 4, buyable: 'false' }, pro: { vnd: 0 }, trial: [], unknown: { usd: 1 } };
  assert.deepEqual(mergePlanEdits(saved, { indie: { ccu: 300 } }), { indie: { srv: 4, ccu: 300 }, pro: { vnd: 0 } });
  assert.deepEqual(mergePlanEdits(null, { indie: { vnd: 0 } }), { indie: { vnd: 0 } });
  assert.throws(() => mergePlanEdits(saved, { indie: { vnd: null } }), { message: 'bad_value:indie.vnd' });
});

test('free policy overrides environment and saved paid prices while retaining capacity edits', () => {
  const base = getPlans({ PLANS_JSON: JSON.stringify({ indie: { vnd: 60000, usd: 3 } }) });
  const plans = applyFreePricing(mergePlans(base, { indie: { usd: 4, srv: 4 }, trial: { days: 90, buyable: true }, pro: { vnd: 140000 } }));
  assert.equal(plans.indie.vnd, 0);
  assert.equal(plans.indie.usd, 0);
  assert.equal(plans.indie.srv, 4);
  assert.equal(plans.trial.days, 0);
  assert.equal(plans.trial.buyable, false);
  assert.equal(plans.pro.vnd, 0);
  assert.equal(plans.studio.vnd, DEFAULT_PLANS.studio.vnd);
  assert.equal(DEFAULT_PLANS.indie.vnd, 0);
});
