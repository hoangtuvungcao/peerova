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
  if (r.data.trial) {
    // The plaintext key is shown exactly once, on the dashboard; kept only in this tab's sessionStorage.
    try { sessionStorage.setItem('peerova_new_key', JSON.stringify({ license_id: r.data.trial.license_id, key: r.data.trial.key })); } catch { /* ignore */ }
  }
  msg.className = 'form-msg ok';
  const days = r.data.trial ? Math.max(1, Math.round((r.data.trial.expires_at - Date.now() / 1000) / 86400)) : 0;
  msg.textContent = r.data.trial
    ? tr(`Email đã được xác nhận. Bản dùng thử ${days} ngày đã sẵn sàng — đang mở bảng điều khiển…`, `Email verified. Your ${days}-day trial is ready — opening the dashboard…`)
    : tr('Email đã được xác nhận. Đang mở bảng điều khiển…', 'Email verified. Opening the dashboard…');
  $('#go').classList.remove('hidden');
  setTimeout(() => { location.href = '/dashboard'; }, 1500);
})();
