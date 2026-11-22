// Developer docs pages (/developers, /developers/<platform>): copy buttons on code blocks,
// site URL filled in from the current origin, current-section highlight in the table of contents.
import { $$, el, tr, initChrome, copyText, toast } from './common.js';

initChrome();

for (const s of $$('.site-origin')) s.textContent = location.origin;

for (const pre of $$('.doc.mdoc pre')) {
  if (pre.parentElement.classList.contains('code-wrap')) continue;
  const wrap = el('div', { class: 'code-wrap' });
  pre.replaceWith(wrap);
  const lang = (/language-([\w+#-]+)/.exec((pre.querySelector('code') || pre).className) || [])[1];
  const btn = el('button', { class: 'btn btn-sm code-copy', type: 'button', 'aria-label': tr('Sao chép mã', 'Copy code') }, 'Copy');
  btn.addEventListener('click', async () => {
    await copyText((pre.querySelector('code') || pre).textContent);
    toast(tr('Đã sao chép', 'Copied'));
  });
  wrap.append(lang ? el('span', { class: 'code-lang' }, lang) : '', btn, pre);
}

// highlight the heading currently in view (only links of the visible language)
const links = $$('.docs-nav a[href^="#"]');
const byId = new Map(links.map((a) => [decodeURIComponent(a.getAttribute('href').slice(1)), a]));
if ('IntersectionObserver' in window && links.length) {
  const obs = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) {
      const a = byId.get(e.target.id);
      if (!a) continue;
      links.forEach((x) => x.classList.remove('active'));
      a.classList.add('active');
    }
  }, { rootMargin: '-15% 0px -75% 0px' });
  for (const id of byId.keys()) { const h = document.getElementById(id); if (h) obs.observe(h); }
}
