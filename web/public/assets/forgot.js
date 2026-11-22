import { $, initChrome, api, errText, tr, brandMark, brandWord } from './common.js';

initChrome({ checkSession: false });
$('.brand-slot').append(brandMark(40), brandWord(26));
const msg = $('#form-msg');
$('#forgot-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#email').value.trim();
  if (!email) { msg.className = 'form-msg err'; msg.textContent = errText('bad_email'); return; }
  $('#submit').disabled = true;
  const r = await api('POST', '/api/v1/auth/forgot', { email });
  $('#submit').disabled = false;
  if (!r.ok) { msg.className = 'form-msg err'; msg.textContent = errText(r.data && r.data.error); return; }
  // Same message whether or not the account exists (no enumeration).
  msg.className = 'form-msg ok';
  msg.textContent = tr('Nếu email này có tài khoản, link đặt lại mật khẩu đã được gửi. Hãy kiểm tra hộp thư (cả mục Spam).',
    'If this email has an account, a reset link has been sent. Check your inbox (and spam).');
});
