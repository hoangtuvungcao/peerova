import { test } from 'node:test';
import assert from 'node:assert/strict';
import { staticCheck, lintCss } from '../tools/check-layout.mjs';

test('layout lint: no fixed widths > 360px, no inline script/style, viewport meta everywhere', () => {
  assert.deepEqual(staticCheck(), []);
  assert.equal(lintCss('.x { width: 720px }').length, 1, 'linter catches fixed widths');
});
