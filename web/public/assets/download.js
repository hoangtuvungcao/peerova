import { $, el, bi, initChrome, copyText } from './common.js';

initChrome();
const EXPECTED = [
  { os: 'windows', arch: 'x86_64', name: 'Windows x64' },
  { os: 'linux', arch: 'x86_64', name: 'Linux x64' },
  { os: 'linux', arch: 'aarch64', name: 'Linux ARM64' },
  { os: 'macos', arch: 'universal', name: 'macOS' },
];
/** ?sdk=<key> → package file name (keys used by the developer docs pages). */
export const SDK_KEYS = ['unity', 'godot', 'unreal', 'java', 'dotnet', 'c', 'python', 'nodejs', 'deno-bun', 'go', 'dart', 'php', 'lua', 'ruby', 'swift'];
export function sdkFileFromQuery(search) {
  let k = '';
  try { k = (new URLSearchParams(search).get('sdk') || '').toLowerCase(); } catch { return ''; }
  return SDK_KEYS.includes(k) ? `peerova-sdk-${k}.zip` : '';
}
const OS_NAME = { windows: 'Windows', linux: 'Linux', macos: 'macOS', sdk: 'SDK' };
const norm = (v) => String(v || '').toLowerCase();
const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const safeFile = (f) => typeof f === 'string' && /^[A-Za-z0-9._-]+$/.test(f);
const safeUrl = (u) => (typeof u === 'string' && (/^https:\/\/[^\s]+$/.test(u) || /^\/downloads\/[A-Za-z0-9._-]+$/.test(u)) ? u : '');

async function contactLink() {
  try {
    const r = await fetch('/api/v1/plans');
    const j = r.ok ? await r.json() : null;
    if (j && j.contact) return el('a', { href: `mailto:${j.contact}?subject=Peerova%20build` }, j.contact);
  } catch { /* ignore */ }
  return el('a', { href: '/pricing#enterprise' }, ...bi('liên hệ', 'contact us'));
}

async function load() {
  const root = $('#downloads');
  let items = [];
  try {
    const r = await fetch('/downloads/manifest.json', { cache: 'no-store' });
    if (r.ok) { const j = await r.json(); if (Array.isArray(j)) items = j.filter((i) => i && safeFile(i.file)).map((i) => ({ ...i, os: norm(i.os), arch: norm(i.arch) })); }
  } catch { /* no manifest yet */ }

  const sdks = items.filter((i) => i.os === 'sdk');
  items = items.filter((i) => i.os !== 'sdk');
  const card = (i) => {
    const sha = typeof i.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(i.sha256) ? i.sha256.toLowerCase() : '';
    return el('div', { class: 'card dl-card' },
      el('h3', {}, i.label || `${OS_NAME[i.os] || i.os} ${i.arch || ''}`.trim(), ' ', i.arch ? el('span', { class: 'badge' }, i.arch) : null),
      el('p', { class: 'mono small muted' }, i.file, i.size ? ` · ${fmtSize(Number(i.size))}` : ''),
      sha ? el('div', { class: 'sha' }, el('span', { class: 'stat-label' }, 'SHA-256'), el('code', { class: 'sha-val' }, sha),
        el('button', { class: 'btn btn-sm', type: 'button', on: { click: () => copyText(sha) } }, ...bi('Copy', 'Copy'))) : null,
      /legacy/i.test(i.file) ? el('p', { class: 'small text-2' }, ...bi('Chỉ dùng cho hệ thống đời cũ (Server 2012 / 2012 R2, Windows 8.1, 7). Máy Windows 10/11 hoặc Server 2016 trở lên hãy dùng bản tiêu chuẩn.', 'Only for older systems (Server 2012 / 2012 R2, Windows 8.1, 7). On Windows 10/11 or Server 2016+ use the standard build.'))
        : i.os === 'windows' ? el('p', { class: 'small text-2' }, ...bi('Khuyên dùng cho Windows 10/11 và Windows Server 2016–2025.', 'Recommended for Windows 10/11 and Windows Server 2016–2025.')) : null,
      el('a', { class: 'btn btn-primary', href: safeUrl(i.url) || `/downloads/${i.file}`, download: '' }, ...bi('Tải xuống', 'Download')));
  };
  const blocks = items.map(card);
  if (sdks.length) {
    // Developers pick their platform; one package per engine/language (+ the full bundle).
    const order = sdks.filter((i) => i.arch !== 'all').concat(sdks.filter((i) => i.arch === 'all'));
    const pick = el('select', { class: 'input', 'aria-label': 'SDK' }, ...order.map((i) => el('option', { value: i.file }, i.label || i.arch)));
    const slot = el('div', {});
    const show = () => { const i = order.find((x) => x.file === pick.value) || order[0]; slot.replaceChildren(card({ ...i, arch: '' })); };
    pick.addEventListener('change', show);
    let saved = '';
    try { saved = localStorage.getItem('peerova.sdk') || ''; } catch { /* ignore */ }
    // /download?sdk=<key> (from the developer docs) preselects that platform's package and remembers it
    const wanted = sdkFileFromQuery(location.search);
    if (wanted && order.some((i) => i.file === wanted)) {
      saved = wanted;
      try { localStorage.setItem('peerova.sdk', wanted); } catch { /* ignore */ }
    }
    if (order.some((i) => i.file === saved)) pick.value = saved;
    pick.addEventListener('change', () => { try { localStorage.setItem('peerova.sdk', pick.value); } catch { /* ignore */ } });
    show();
    blocks.push(el('div', { class: 'card dl-card', id: 'sdk' },
      el('h3', {}, ...bi('SDK cho lập trình viên', 'Developer SDK')),
      el('p', { class: 'small text-2' }, ...bi('Chọn engine / ngôn ngữ: mỗi gói có thư viện, hướng dẫn và ví dụ chạy được.', 'Pick your engine / language: each package has the library, guide and runnable examples.')),
      pick, slot,
      el('p', { class: 'small' }, el('a', { href: '/developers' }, ...bi('Đọc tài liệu SDK cho lập trình viên →', 'Read the SDK documentation for developers →')))));
  }
  root.replaceChildren(...blocks);
  if (location.hash === '#sdk' && !load.scrolled) { load.scrolled = true; const c = document.getElementById('sdk'); if (c) c.scrollIntoView({ block: 'start' }); }

  const have = (e) => items.some((i) => i.os === e.os && (i.arch === e.arch || (e.os === 'macos' && i.os === 'macos')));
  const missing = EXPECTED.filter((e) => !have(e)).map((e) => e.name);
  const other = $('#dl-other');
  const contact = await contactLink();
  if (!items.length) other.replaceChildren(...bi('Bản phát hành sẽ có tại đây. Cần bản build ngay? ', 'Release builds will appear here. Need a build now? '), contact);
  else if (missing.length) other.replaceChildren(...bi(`${missing.join(', ')}: liên hệ để nhận bản build — `, `${missing.join(', ')}: contact us for a build — `), contact);
  else other.replaceChildren();
  $('#dl-sums').replaceChildren(...(items.length ? [el('a', { href: '/downloads/SHA256SUMS.txt' }, 'SHA256SUMS.txt')] : []));
}
load();
document.addEventListener('langchange', load);
