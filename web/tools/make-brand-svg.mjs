#!/usr/bin/env node
// Writes the Peerova brand SVGs into public/brand/ (and public/favicon.svg).
//   node tools/make-brand-svg.mjs && node tools/make-brand-png.mjs
//
// The mark (64-unit grid): a "P" drawn as ONE direct path. Peer A sits at the foot of the stem,
// peer B at the end of the bowl; the path pierces a NAT barrier (two bars with a gap) at the
// bowl's apex. No box in the middle — the path itself is the connection.
import { writeFileSync, mkdirSync } from 'node:fs';

const OUT = new URL('../public/brand/', import.meta.url);
mkdirSync(OUT, { recursive: true });

export const PALETTE = {
  dark: { a: '#FF7A59', b: '#5B8CFF', wall: '#64748B', ink: '#EEF2FA', bg: '#070A12' },
  light: { a: '#E2553A', b: '#2F6BEB', wall: '#94A3B8', ink: '#0B1220', bg: '#F7F8FC' },
};
export const MARK = {
  path: 'M14 48V18A6 6 0 0 1 20 12H34A13 13 0 0 1 34 38H31',
  a: { cx: 14, cy: 52, r: 7 },
  b: { cx: 27, cy: 38, r: 6.5 },
  bars: [{ x: 34.5, y: 22.5, w: 6.5, h: 5 }, { x: 53, y: 22.5, w: 6.5, h: 5 }],
};
// Wordmark "Peerova": geometric monoline glyphs, stroke 5, x-height 8..32, cap height 0..32.
export const WORD = {
  w: 179, h: 37,
  ink: ['M2.5 32V2.5H12A9 9 0 0 1 12 20.5H2.5', 'M28.5 20H48.5A10 10 0 1 0 45.57 27.07', 'M54.5 20H74.5A10 10 0 1 0 71.57 27.07',
    'M80.5 32V8M80.5 19A10 10 0 0 1 90.5 9H93', 'M119.5 20A10 10 0 1 1 99.5 20A10 10 0 1 1 119.5 20', 'M153.5 20A10 10 0 1 1 173.5 20A10 10 0 1 1 153.5 20M173.5 8V32'],
  accent: 'M128 8L138 32L148 8',
};

function markSvg(c, id) {
  return `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="14" y1="54" x2="48" y2="12"><stop offset="0" stop-color="${c.a}"/><stop offset="1" stop-color="${c.b}"/></linearGradient></defs>` +
    MARK.bars.map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${r.h / 2}" fill="${c.wall}"/>`).join('') +
    `<path d="${MARK.path}" fill="none" stroke="url(#${id})" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<circle cx="${MARK.a.cx}" cy="${MARK.a.cy}" r="${MARK.a.r}" fill="${c.a}"/><circle cx="${MARK.b.cx}" cy="${MARK.b.cy}" r="${MARK.b.r}" fill="${c.b}"/>`;
}
function wordSvg(c, id) {
  return `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="128" y1="8" x2="148" y2="32"><stop offset="0" stop-color="${c.a}"/><stop offset="1" stop-color="${c.b}"/></linearGradient></defs>` +
    `<g fill="none" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">` +
    WORD.ink.map((d) => `<path d="${d}" stroke="${c.ink}"/>`).join('') + `<path d="${WORD.accent}" stroke="url(#${id})"/></g>`;
}
const w = (name, svg) => writeFileSync(new URL(name, OUT), svg + '\n');

for (const [mode, c] of Object.entries(PALETTE)) {
  const suffix = mode === 'dark' ? '' : '-light';
  w(`logo-mark${suffix}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><title>Peerova</title>${markSvg(c, 'pm')}</svg>`);
  w(`logo-horizontal-${mode}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 268 64" width="268" height="64"><title>Peerova</title>${markSvg(c, 'pm')}<g transform="translate(78 14.5) scale(1)">${wordSvg(c, 'pw')}</g></svg>`);
}
w('logo-horizontal.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 268 64" width="268" height="64"><title>Peerova</title>${markSvg(PALETTE.dark, 'pm')}<g transform="translate(78 14.5)">${wordSvg(PALETTE.dark, 'pw')}</g></svg>`);
const fav = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><title>Peerova</title><rect width="64" height="64" rx="14" fill="${PALETTE.dark.bg}"/><g transform="translate(5.5 5.5) scale(.83)">${markSvg(PALETTE.dark, 'fm')}</g></svg>`;
w('favicon.svg', fav);
writeFileSync(new URL('../favicon.svg', OUT), fav + '\n');

const D = PALETTE.dark;
w('og.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630"><title>Peerova</title><defs>` +
  `<radialGradient id="r1" cx=".78" cy=".12" r=".7"><stop offset="0" stop-color="${D.b}" stop-opacity=".32"/><stop offset="1" stop-color="${D.b}" stop-opacity="0"/></radialGradient>` +
  `<radialGradient id="r2" cx=".12" cy=".85" r=".6"><stop offset="0" stop-color="${D.a}" stop-opacity=".2"/><stop offset="1" stop-color="${D.a}" stop-opacity="0"/></radialGradient>` +
  `<pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="#1B2436" stroke-width="1"/></pattern></defs>` +
  `<style>text{font-family:system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif}</style>` +
  `<rect width="1200" height="630" fill="${D.bg}"/><rect width="1200" height="630" fill="url(#grid)" opacity=".55"/><rect width="1200" height="630" fill="url(#r1)"/><rect width="1200" height="630" fill="url(#r2)"/>` +
  `<g transform="translate(80 70) scale(1.75)">${markSvg(D, 'om')}</g><g transform="translate(212 92) scale(1.9)">${wordSvg(D, 'ow')}</g>` +
  `<text x="80" y="300" fill="${D.ink}" font-size="56" font-weight="800" letter-spacing="-2">Kết nối trực tiếp mọi dịch vụ sau NAT.</text>` +
  `<text x="80" y="370" fill="#A9B4C8" font-size="38" font-weight="600" letter-spacing="-1">Any protocol, peer-to-peer. No relay. No open ports.</text>` +
  `<g font-family="ui-monospace,Menlo,Consolas,monospace" font-size="24" font-weight="700">` +
  `<rect x="80" y="440" width="230" height="54" rx="27" fill="none" stroke="#2A3550"/><text x="195" y="475" fill="${D.a}" text-anchor="middle">E2E encrypted</text>` +
  `<rect x="326" y="440" width="230" height="54" rx="27" fill="none" stroke="#2A3550"/><text x="441" y="475" fill="#8FB0FF" text-anchor="middle">IPv6-first</text>` +
  `<rect x="572" y="440" width="270" height="54" rx="27" fill="none" stroke="#2A3550"/><text x="707" y="475" fill="${D.b}" text-anchor="middle">TCP · UDP · SDK</text></g>` +
  `<text x="80" y="575" fill="#6E7A90" font-size="24" font-family="ui-monospace,Menlo,Consolas,monospace">peerova — direct P2P tunnel &amp; SDK for any service</text></svg>`);
console.log('brand SVGs written');
