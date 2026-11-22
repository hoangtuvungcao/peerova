import { $, el, initChrome, brandMark, brandWord } from './common.js';
initChrome();
const row = $('#size-row');
if (row) for (const s of [16, 24, 32, 48, 64]) row.append(el('figure', {}, brandMark(s), el('figcaption', {}, `${s}px`)));
const w = $('#word-demo');
if (w) w.append(brandWord(44));
