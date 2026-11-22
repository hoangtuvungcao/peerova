import { $$, initChrome, initTabs } from './common.js';
initChrome();
initTabs();
// highlight the current section in the sidebar
const links = $$('.docs-nav a');
const byId = new Map(links.map((a) => [a.getAttribute('href').slice(1), a]));
const obs = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) {
    links.forEach((a) => a.classList.remove('active'));
    const a = byId.get(e.target.id);
    if (a) a.classList.add('active');
  }
}, { rootMargin: '-20% 0px -70% 0px' });
for (const s of $$('.doc section[id]')) obs.observe(s);
