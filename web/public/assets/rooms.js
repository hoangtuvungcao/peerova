import { $, el, bi, tr, api, initChrome, fmtNum, copyText, rtable } from './common.js';

initChrome();
const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const input = $('#code');
const msg = $('#code-msg');
const result = $('#room-result');
const qs = new URLSearchParams(location.search);
const app = /^prj_[a-z0-9]{1,40}$/.test(qs.get('app') || '') ? qs.get('app') : '';

const codeBlock = (text) => el('div', { class: 'cmd' }, el('pre', {}, el('code', {}, text)),
  el('button', { class: 'btn btn-sm', type: 'button', on: { click: () => copyText(text) } }, 'Copy'));

const USES = [
  [['Web app / API (HTTPS)', 'Web app / API (HTTPS)'], (c) => `peerova client ${c} --forward tcp:8443=443\n# then open https://localhost:8443`],
  [['SSH / RDP', 'SSH / RDP'], (c) => `peerova client ${c} --forward tcp:2222=22 --forward tcp:3389\nssh -p 2222 you@127.0.0.1`],
  [['Database', 'Database'], (c) => `peerova client ${c} --forward tcp:5432\npsql -h 127.0.0.1 -p 5432`],
  [['Game (UDP)', 'Game (UDP)'], (c) => `peerova client ${c} --forward udp:7777\n# connect the game to 127.0.0.1:7777`],
];

function renderRoom(code, r) {
  const origin = location.origin;
  const sdk = `// Any SDK: pass the connect code where a ticket is expected\n// C#\nusing var cli = Peerova.Client.Connect("${code}");\n// Python\ncli = peerova.Client("${code}")`;
  const tabs = el('div', { class: 'use-grid' }, USES.map(([label, f]) => el('div', { class: 'card' }, el('h3', {}, ...bi(label[0], label[1])), codeBlock(f(code)))));
  result.replaceChildren(el('div', { class: 'card room-card' },
    el('div', { class: 'lic-top' },
      el('div', {}, el('div', { class: 'stat-label' }, ...bi('Mã kết nối', 'Connect code')), el('div', { class: 'room-code big' }, code)),
      el('div', { class: 'room-meta' }, el('h2', {}, r.name || tr('(không tên)', '(unnamed)')),
        el('div', { class: 'text-2' }, ...bi('Đang kết nối: ', 'Connected: '), el('b', {}, `${fmtNum(r.players)} / ${r.max ? fmtNum(r.max) : '∞'}`)),
        el('a', { class: 'small', href: `/connect?app=${encodeURIComponent(r.app)}#directory` }, ...bi('Các dịch vụ công khai khác của ứng dụng này →', 'Other public services of this app →')))),
    el('h3', {}, ...bi('Lệnh kết nối', 'Connect command')),
    el('p', { class: 'small text-2' }, ...bi('Cổng cần forward tuỳ dịch vụ — chọn ví dụ phù hợp (hỏi người gửi mã nếu chưa rõ):', 'The ports to forward depend on the service — pick the matching example (ask whoever sent the code):')),
    tabs,
    el('h3', {}, 'SDK'),
    codeBlock(sdk),
    el('details', {}, el('summary', {}, ...bi('Ticket (nâng cao)', 'Ticket (advanced)')), el('div', {}, codeBlock(r.ticket)))));
}

async function lookup(raw) {
  const code = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  input.value = code;
  msg.className = 'form-msg center';
  msg.textContent = '';
  if (!CODE_RE.test(code)) { msg.className = 'form-msg center err'; msg.textContent = tr('Mã gồm 6 ký tự (A–Z, 2–9; không có I, O, 0, 1).', 'Codes are 6 characters (A–Z, 2–9; no I, O, 0, 1).'); result.replaceChildren(); return; }
  const r = await api('GET', `/api/v1/lobby/resolve?code=${code}`);
  if (r.status === 429) { msg.className = 'form-msg center err'; msg.textContent = tr('Thử nhiều quá, đợi 1 phút.', 'Too many attempts, wait a minute.'); return; }
  if (!r.ok) { msg.className = 'form-msg center err'; msg.textContent = tr('Không tìm thấy mã này, hoặc dịch vụ đã tắt.', 'Code not found, or the service is offline.'); result.replaceChildren(); return; }
  history.replaceState(null, '', `${location.pathname}?code=${code}${app ? '&app=' + app : ''}`);
  renderRoom(code, r.data);
  result.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}

input.addEventListener('input', () => { const p = input.selectionStart; input.value = input.value.toUpperCase(); input.setSelectionRange(p, p); });
$('#code-form').addEventListener('submit', (e) => { e.preventDefault(); lookup(input.value); });
if (qs.get('code')) lookup(qs.get('code'));

// ------------------------------------------------------------------ public directory
const dir = $('#dir');
const f = { q: el('input', { type: 'search', placeholder: tr('Tìm theo tên', 'Search by name') }), mode: el('input', { placeholder: 'mode (web, ssh, game…)' }), region: el('input', { placeholder: 'region (VN, SG…)' }) };
let timer = null;

async function loadDir() {
  const p = new URLSearchParams({ app });
  for (const k of ['q', 'mode', 'region']) if (f[k].value.trim()) p.set(k, f[k].value.trim());
  const [list, stats] = await Promise.all([api('GET', `/api/v1/lobby/list?${p}`), api('GET', `/api/v1/lobby/stats?app=${app}`)]);
  const body = $('#dir-body');
  if (!body) return;
  if (!list.ok) { body.replaceChildren(el('div', { class: 'empty' }, tr('Không tải được danh sách.', 'Could not load the list.'))); return; }
  $('#dir-stats').replaceChildren(...bi(`${fmtNum(stats.ok ? stats.data.players : 0)} người đang kết nối trong ${fmtNum(stats.ok ? stats.data.lobbies : 0)} dịch vụ chia sẻ`,
    `${fmtNum(stats.ok ? stats.data.players : 0)} connected across ${fmtNum(stats.ok ? stats.data.lobbies : 0)} shared services`));
  body.replaceChildren(rtable([['Mã', 'Code'], ['Tên', 'Name'], ['Kết nối', 'Players'], ['Loại', 'Mode'], ['Khu vực', 'Region'], ['Phiên bản', 'Version'], 'Tags', ''],
    list.data.lobbies.map((l) => [el('code', { class: 'room-code' }, l.code), l.name || '—', `${fmtNum(l.players)} / ${l.max ? fmtNum(l.max) : '∞'}`, l.mode || '—', l.region || '—', l.version || '—',
      (l.tags || []).join(', ') || '—',
      el('button', { class: 'btn btn-sm btn-primary', type: 'button', on: { click: () => { lookup(l.code); } } }, ...bi('Kết nối', 'Connect'))]),
    { empty: tr('Chưa có dịch vụ công khai nào đang chạy.', 'No public services are live right now.') }));
}

if (app) {
  dir.replaceChildren(
    el('p', { class: 'center' }, el('span', { class: 'badge accent mono' }, app), ' ', el('b', { id: 'dir-stats' }, '…')),
    el('form', { class: 'filters', on: { submit: (e) => { e.preventDefault(); loadDir(); } } },
      el('div', {}, el('label', {}, ...bi('Tên', 'Name')), f.q), el('div', {}, el('label', {}, ...bi('Loại', 'Mode')), f.mode), el('div', {}, el('label', {}, ...bi('Khu vực', 'Region')), f.region),
      el('button', { class: 'btn', type: 'submit' }, ...bi('Lọc', 'Filter'))),
    el('div', { id: 'dir-body' }, el('div', { class: 'empty' }, '…')));
  loadDir();
  timer = setInterval(() => { if (!document.hidden) loadDir(); }, 10000);
} else {
  const appIn = el('input', { placeholder: 'prj_…', 'aria-label': 'App ID' });
  dir.replaceChildren(el('form', { class: 'code-form', on: { submit: (e) => { e.preventDefault(); const v = appIn.value.trim(); if (/^prj_[a-z0-9]{1,40}$/.test(v)) location.href = `/connect?app=${v}#directory`; } } },
    appIn, el('button', { class: 'btn', type: 'submit' }, ...bi('Xem danh sách', 'Browse'))));
}
void timer;
