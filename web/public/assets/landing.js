import { $, initChrome, initTabs, brandMark } from './common.js?v=20261128-free1';
import { startHero } from './hero.js';

initChrome();
initTabs();
const eb = $('#hero-eyebrow');
if (eb) eb.prepend(brandMark(18));
const scene = $('#hero-canvas');
if (scene) startHero(scene);
// The public stats strip is intentionally not shown (no system information on public pages).
