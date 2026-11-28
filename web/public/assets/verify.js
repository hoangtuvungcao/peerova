import { $, initChrome, api, tr, brandMark, brandWord } from './common.js';

initChrome({ checkSession: false });
$('.brand-slot').append(brandMark(40), brandWord(26));
const token = new URLSearchParams(location.search).get('token') || '';
// Drop the token from the address bar / history once read.
history.replaceState(null, '', '/verify');
const msg = $('#form-msg');
(async () => {
  const r = token ? await api('POST', '/api/v1/auth/verify', { token }) : { ok: false };
  if (!r.ok) {
    msg.className = 'form-msg err';
    msg.textContent = tr('Link xác nhận không hợp lệ hoặc đã hết hạn. Đăng nhập và bấm "Gửi lại email xác nhận" trên bảng điều khiển.', 'This verification link is invalid or expired. Log in and click "Resend verification email" on the dashboard.');
    $('#go').classList.remove('hidden');
    return;
  }
  if (r.data.license) {
    // The plaintext key is shown exactly once, on the dashboard; kept only in this tab's sessionStorage.
    try { sessionStorage.setItem('peerova_new_key', JSON.stringify({ license_id: r.data.license.license_id || r.data.license.id, key: r.data.license.key })); } catch { /* ignore */ }
  }
  msg.className = 'form-msg ok';
  msg.textContent = r.data.license
    ? tr('Email đã được xác nhận. License miễn phí đã sẵn sàng — đang mở bảng điều khiển…', 'Email verified. Your free license is ready — opening the dashboard…')
    : tr('Email đã được xác nhận. Đang mở bảng điều khiển…', 'Email verified. Opening the dashboard…');
  $('#go').classList.remove('hidden');
  setTimeout(() => { location.href = '/dashboard'; }, 1500);
})();
