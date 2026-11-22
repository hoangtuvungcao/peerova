// Homepage hero: a realistic product scene instead of a diagram.
//  - top: a terminal running `peerova server --expose tcp:25565 --share`, printing what a real session prints
//    (license, open port, connect code, players joining with their path and ping);
//  - bottom: a live map — your server behind its home router, players on Wi-Fi / 4G / abroad, encrypted packets
//    flowing straight between them, one player on the automatic fallback route, latencies that move like real ones.
// Crisp DOM + SVG (no canvas, no libraries). Respects prefers-reduced-motion (final state, no motion).
// With ?debug=1 the label boxes (relative to #hero-canvas) are exposed as window.__heroBoxes for the layout check.

const NS = 'http://www.w3.org/2000/svg';
const T = {
  vi: {
    title: 'peerova — máy chủ', you: 'Máy chủ của bạn', home: 'Wi-Fi gia đình · sau NAT',
    players: [['Người chơi 1', 'Hà Nội · Wi-Fi'], ['Người chơi 2', 'TP.HCM · 4G'], ['Người chơi 3', 'Singapore']],
    direct: 'trực tiếp', fallback: 'đường dự phòng', e2e: 'mã hoá đầu-cuối', live: 'trực tiếp · không cần mở cổng',
    lines: (ms) => [
      ['cmd', '$ peerova server --expose tcp:25565 --share'],
      ['ok', '✔ License Pro · 5 server · 1.000 người chơi / server'],
      ['ok', '✔ Đang mở tcp 127.0.0.1:25565 (Minecraft)'],
      ['code', '✔ Mã kết nối: K7Q2XD — gửi cho bạn bè'],
      ['join', `→ Người chơi 1 đã vào (trực tiếp) · ${ms[0]} ms`],
      ['join', `→ Người chơi 2 đã vào (trực tiếp) · ${ms[1]} ms`],
      ['fb', `→ Người chơi 3 đã vào (đường dự phòng) · ${ms[2]} ms`],
    ],
  },
  en: {
    title: 'peerova — server', you: 'Your server', home: 'Home Wi-Fi · behind NAT',
    players: [['Player 1', 'Hanoi · Wi-Fi'], ['Player 2', 'HCMC · 4G'], ['Player 3', 'Singapore']],
    direct: 'direct', fallback: 'fallback route', e2e: 'end-to-end encrypted', live: 'direct · no port forwarding',
    lines: (ms) => [
      ['cmd', '$ peerova server --expose tcp:25565 --share'],
      ['ok', '✔ License Pro · 5 servers · 1,000 players / server'],
      ['ok', '✔ Serving tcp 127.0.0.1:25565 (Minecraft)'],
      ['code', '✔ Connect code: K7Q2XD — share it with friends'],
      ['join', `→ Player 1 joined (direct) · ${ms[0]} ms`],
      ['join', `→ Player 2 joined (direct) · ${ms[1]} ms`],
      ['fb', `→ Player 3 joined (fallback route) · ${ms[2]} ms`],
    ],
  },
};

const s = (tag, attrs = {}, ...kids) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) n.setAttribute(k, String(v));
  for (const k of kids) n.append(k);
  return n;
};
const h = (tag, cls, ...kids) => { const n = document.createElement(tag); if (cls) n.className = cls; n.append(...kids); return n; };

// Small, recognisable device glyphs drawn with strokes (inherit currentColor).
function glyph(kind, x, y) {
  const g = s('g', { transform: `translate(${x - 14} ${y - 12})`, class: 'hs-glyph', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  if (kind === 'server') g.append(s('rect', { x: 3, y: 1, width: 22, height: 9, rx: 2 }), s('rect', { x: 3, y: 13, width: 22, height: 9, rx: 2 }), s('circle', { cx: 8, cy: 5.5, r: 1, fill: 'currentColor' }), s('circle', { cx: 8, cy: 17.5, r: 1, fill: 'currentColor' }));
  else if (kind === 'laptop') g.append(s('rect', { x: 5, y: 3, width: 18, height: 12, rx: 1.5 }), s('path', { d: 'M2 19h24' }));
  else if (kind === 'phone') g.append(s('rect', { x: 9, y: 1, width: 11, height: 21, rx: 2.5 }), s('path', { d: 'M13 18.5h3' }));
  else g.append(s('rect', { x: 3, y: 2, width: 22, height: 14, rx: 1.5 }), s('path', { d: 'M10 21h8M14 16v5' }));
  return g;
}

export function startHero(host) {
  const root = host || document.getElementById('hero-canvas');
  if (!root) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const debug = new URLSearchParams(location.search).get('debug') === '1';
  const base = [18, 27, 61];
  let ms = base.slice();
  let shown = reduce ? 99 : 1; // terminal lines visible
  let raf = 0, timers = [];
  const lang = () => (document.documentElement.getAttribute('data-lang') === 'en' ? 'en' : 'vi');

  function build() {
    cancelAnimationFrame(raf); timers.forEach(clearTimeout); timers = [];
    const L = T[lang()];
    const narrow = root.clientWidth < 520;
    // ---------------- terminal
    const term = h('div', 'hs-term');
    const bar = h('div', 'hs-bar', h('span', 'hs-dot'), h('span', 'hs-dot'), h('span', 'hs-dot'), h('span', 'hs-title', L.title));
    const out = h('div', 'hs-out');
    out.setAttribute('aria-hidden', 'true');
    term.append(bar, out);
    const paint = () => {
      out.replaceChildren(...L.lines(ms).slice(0, shown).map(([k, t]) => h('div', `hs-l hs-${k}`, t.normalize('NFC'))),
        ...(shown < 7 ? [h('span', 'hs-caret', '▍')] : []));
    };
    paint();
    // ---------------- map
    const W = narrow ? 360 : 560, H = narrow ? 346 : 250;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'hs-map', 'aria-hidden': 'true' });
    const srv = narrow ? { x: 180, y: 54 } : { x: 92, y: 118 };
    const P = narrow
      ? [{ x: 64, y: 252, g: 'laptop' }, { x: 180, y: 252, g: 'phone' }, { x: 296, y: 252, g: 'desktop' }]
      : [{ x: 430, y: 40, g: 'laptop' }, { x: 430, y: 118, g: 'phone' }, { x: 430, y: 196, g: 'desktop' }];
    const defs = s('defs', {}, s('filter', { id: 'hs-glow', x: '-50%', y: '-50%', width: '200%', height: '200%' }, s('feGaussianBlur', { stdDeviation: 2.2 })));
    svg.append(defs);
    // home network outline around the server
    const box = narrow ? { x: 92, y: 12, w: 176, h: 114 } : { x: 12, y: 60, w: 160, h: 128 };
    svg.append(s('rect', { x: box.x, y: box.y, width: box.w, height: box.h, rx: 12, class: 'hs-lan' }));
    const paths = P.map((p, i) => {
      const d = narrow
        ? `M${srv.x} ${box.y + box.h} C ${srv.x} ${box.y + box.h + 70}, ${p.x} ${p.y - 100}, ${p.x} ${p.y - 26}`
        : `M${box.x + box.w} ${srv.y} C ${srv.x + 170} ${srv.y}, ${p.x - 170} ${p.y}, ${p.x - 30} ${p.y}`;
      const path = s('path', { d, class: i === 2 ? 'hs-link hs-fallback' : 'hs-link' });
      svg.append(path);
      return path;
    });
    const labels = [];
    const label = (x, y, text, cls, anchor = 'middle') => { const t = s('text', { x, y, class: cls, 'text-anchor': anchor }, String(text).normalize('NFC')); svg.append(t); labels.push(t); return t; };
    svg.append(s('g', { class: 'hs-node hs-you' }, glyph('server', srv.x, srv.y)));
    label(srv.x, srv.y + (narrow ? 34 : 36), L.you, 'hs-name');
    label(srv.x, srv.y + (narrow ? 51 : 54), L.home, 'hs-sub');
    const msText = [];
    P.forEach((p, i) => {
      svg.append(s('g', { class: 'hs-node' + (i === 2 ? ' hs-far' : '') }, glyph(p.g, p.x, p.y)));
      if (narrow) {
        label(p.x, p.y + 30, L.players[i][0], 'hs-name');
        label(p.x, p.y + 47, L.players[i][1], 'hs-sub');
        msText.push(label(p.x, p.y + 63, '', i === 2 ? 'hs-ms hs-ms-fb' : 'hs-ms'));
      } else {
        label(p.x + 24, p.y - 8, L.players[i][0], 'hs-name', 'start');
        label(p.x + 24, p.y + 9, L.players[i][1], 'hs-sub', 'start');
        msText.push(label(p.x + 24, p.y + 25, '', i === 2 ? 'hs-ms hs-ms-fb' : 'hs-ms', 'start'));
      }
    });
    // route caption on the fallback link + the encryption note
    if (!narrow) { label(262, 196, L.fallback, 'hs-route hs-route-fb'); label(262, 60, L.direct, 'hs-route'); }
    label(W / 2, H - 7, narrow ? L.e2e : `${L.live} · ${L.e2e}`, 'hs-route');
    const setMs = () => msText.forEach((t, i) => { t.textContent = `${ms[i]} ms`; });
    setMs();
    // packets: a few dots per link travelling both ways
    const dots = paths.map((path, i) => [0, 0.5].map((off, k) => {
      const c = s('circle', { r: i === 2 ? 2.6 : 3, class: i === 2 ? 'hs-pkt hs-pkt-fb' : 'hs-pkt', filter: 'url(#hs-glow)' });
      svg.append(c);
      return { c, off, back: k === 1, len: path.getTotalLength ? path.getTotalLength() : 0, path, speed: i === 2 ? 0.16 : 0.27 + i * 0.03 };
    })).flat();
    const place = (t) => {
      for (const d of dots) {
        if (!d.len) continue;
        let f = ((t / 1000) * d.speed + d.off) % 1;
        if (d.back) f = 1 - f;
        const pt = d.path.getPointAtLength(f * d.len);
        d.c.setAttribute('cx', pt.x.toFixed(1)); d.c.setAttribute('cy', pt.y.toFixed(1));
        d.c.setAttribute('opacity', (Math.sin(f * Math.PI) * 0.9 + 0.1).toFixed(2));
      }
    };
    root.replaceChildren(term, svg);
    place(1200);
    // ---------------- motion
    if (!reduce) {
      const tick = (t) => { place(t); raf = requestAnimationFrame(tick); };
      raf = requestAnimationFrame(tick);
      const step = () => { if (shown < 7) { shown++; paint(); timers.push(setTimeout(step, shown < 4 ? 650 : 1100)); } };
      if (shown < 7) timers.push(setTimeout(step, 700));
      const jitter = () => {
        ms = base.map((b, i) => Math.max(4, Math.round(b + (Math.random() - 0.5) * (i === 2 ? 10 : 6))));
        setMs(); if (shown >= 5) paint();
        timers.push(setTimeout(jitter, 1400));
      };
      timers.push(setTimeout(jitter, 1400));
    }
    if (debug) {
      const exposeBoxes = () => {
        const r = root.getBoundingClientRect();
        window.__heroBoxes = labels.filter((t) => t.textContent).map((t, i) => {
          const b = t.getBoundingClientRect();
          return { id: 'l' + i, text: t.textContent, x: b.left - r.left, y: b.top - r.top, w: b.width, h: b.height };
        });
      };
      exposeBoxes();
      timers.push(setInterval(exposeBoxes, 500));
    }
  }

  build();
  document.addEventListener('langchange', () => { shown = 99; build(); });
  let lastNarrow = root.clientWidth < 520;
  addEventListener('resize', () => { const n = root.clientWidth < 520; if (n !== lastNarrow) { lastNarrow = n; shown = 99; build(); } });
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelAnimationFrame(raf); else if (!reduce) build(); });
}
