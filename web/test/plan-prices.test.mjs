import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planAmount } from '../public/assets/plan-prices.js';

test('display prices preserve actual zero and use backend annual/minor-unit arithmetic', () => {
  assert.equal(planAmount({ vnd: 0 }, 'VND'), 0);
  assert.equal(planAmount({ vnd: 49000 }, 'VND', 12), 490000);
  assert.equal(planAmount({ usd: 3.75 }, 'USD', 12), 3750);
  assert.equal(planAmount({ usd: 1.15 }, 'USD', 3), 345);
});

test('missing, malformed and invalid-precision prices never display as free', () => {
  for (const value of [undefined, null, '', false, '0', NaN, Infinity, -1, 0.001]) {
    assert.equal(planAmount({ usd: value }, 'USD'), null, String(value));
  }
  assert.equal(planAmount({ vnd: .1 }, 'VND'), null);
  assert.equal(planAmount({}, 'VND'), null);
  assert.equal(planAmount(null, 'VND'), null);
  assert.equal(planAmount({ vnd: 49000 }, 'VND', 2), null);
  assert.equal(planAmount({ vnd: 49000 }, 'EUR'), null);
});
