import { $, initChrome, api, errText, tr, brandMark, brandWord } from './common.js';

initChrome({ checkSession: false });
$('.brand-slot').append(brandMark(40), brandWord(26));
const token = new URLSearchParams(location.search).get('token') || '';
// Drop the token from the address bar / history once read.
history.replaceState(null, '', '/reset');
const msg = $('#form-msg');
$('#reset-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = $('#password').value;
  if (password.length < 8) { msg.className = 'form-msg err'; msg.textContent = errText('weak_password'); return; }
  const r = await api('POST', '/api/v1/auth/reset', { token, password });
  if (!r.ok) { msg.className = 'form-msg err'; msg.textContent = r.data && r.data.error === 'invalid_token' ? tr('Link không hợp lệ hoặc đã hết hạn.', 'Link invalid or expired.') : errText(r.data && r.data.error); return; }
  msg.className = 'form-msg ok';
  msg.textContent = tr('Đã đặt mật khẩu mới. Đang chuyển tới trang đăng nhập…', 'Password set. Redirecting to log in…');
  setTimeout(() => { location.href = '/login'; }, 1500);
});
