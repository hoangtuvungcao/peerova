// Chart axes: integer, strictly increasing tick labels (no "1, 1, 1, 0" for small counts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { niceScale } from '../public/assets/charts.js';

test('niceScale: integer steps ≥ 1, distinct ticks, covers the data', () => {
  for (const v of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 37, 99, 101, 49000, 129000, 399000, 1490000, 2.5]) {
    const { max, step, ticks } = niceScale(v);
    assert.ok(Number.isInteger(step) && step >= 1, `${v}: step ${step}`);
    assert.ok(max >= v, `${v}: max ${max}`);
    assert.ok(ticks >= 1 && ticks <= 5, `${v}: ${ticks} ticks`);
    const labels = Array.from({ length: ticks + 1 }, (_, i) => step * i);
    assert.equal(new Set(labels).size, labels.length, `${v}: duplicate labels`);
    assert.equal(labels[labels.length - 1], max);
  }
  assert.deepEqual(niceScale(1), { max: 1, step: 1, ticks: 1 });
  assert.deepEqual(niceScale(3), { max: 3, step: 1, ticks: 3 });
});

test('hero / terminal Vietnamese text: NFC strings and fonts with Vietnamese coverage', () => {
  const js = readFileSync(new URL('../public/assets/hero.js', import.meta.url), 'utf8');
  assert.equal(js, js.normalize('NFC'), 'hero.js source is NFC');
  assert.ok(js.includes(".normalize('NFC')"), 'rendered strings are normalised');
  const css = readFileSync(new URL('../public/assets/style.css', import.meta.url), 'utf8');
  const mono = /--mono: ([^;]*);/.exec(css)[1];
  assert.ok(mono.indexOf('ui-monospace') > mono.indexOf('Noto Sans Mono'), 'Vietnamese-capable monospace faces come before ui-monospace');
  assert.match(css, /\.hs-route \{ font: 600 10\.5px var\(--sans\)/);
  assert.match(css, /\.hs-out \{[^}]*var\(--mono-vi\)/);
});
