import { $, el, bi, initChrome, api, errText, tr, brandMark, brandWord } from './common.js';

initChrome({ checkSession: false });
const slot = $('.brand-slot');
if (slot) slot.append(brandMark(40), brandWord(26));
const form = $('#auth-form');
const msg = $('#form-msg');
const mode = form.dataset.mode;

function safeNext() {
  const n = new URLSearchParams(location.search).get('next') || '';
  return n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') ? n : '/dashboard';
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  msg.className = 'form-msg';
  msg.textContent = '';
  const email = $('#email').value.trim();
  const password = $('#password').value;
  if (!email || password.length < 8) { msg.className = 'form-msg err'; msg.textContent = errText(!email ? 'bad_email' : 'weak_password'); return; }
  const btn = $('#submit');
  btn.disabled = true;
  const body = { email, password };
  if (mode === 'signup') body.name = ($('#name') && $('#name').value.trim()) || '';
  const r = await api('POST', `/api/v1/auth/${mode}`, body);
  btn.disabled = false;
  if (!r.ok) { msg.className = 'form-msg err'; msg.textContent = errText(r.data && r.data.error); return; }
  if (r.data.twofa_required) { secondStep(r.data.challenge); return; }
  if (mode === 'signup' && r.data.license) {
    // The plaintext key is shown exactly once, on the dashboard; kept only in this tab's sessionStorage.
    try { sessionStorage.setItem('peerova_new_key', JSON.stringify({ license_id: r.data.license.license_id || r.data.license.id, key: r.data.license.key })); } catch { /* ignore */ }
  }
  msg.className = 'form-msg ok';
  if (mode === 'signup' && r.data.verify_required) {
    msg.textContent = tr('Đã tạo tài khoản. Xác nhận email để kích hoạt license miễn phí — đang mở bảng điều khiển…', 'Account created. Verify your email to activate your free license — opening the dashboard…');
    setTimeout(() => { location.href = safeNext(); }, 1800);
    return;
  }
  msg.textContent = tr('Thành công, đang chuyển…', 'Success, redirecting…');
  location.href = safeNext();
});

/** Second login step (2FA): authenticator code or a one-time recovery code. */
function secondStep(challenge) {
  const code = el('input', { id: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 12, required: true, 'aria-describedby': 'form-msg' });
  const msg2 = el('div', { class: 'form-msg', id: 'form-msg', role: 'alert' });
  const btn2 = el('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, ...bi('Xác nhận', 'Verify'));
  const f = el('form', { novalidate: true, on: { submit: async (e) => {
    e.preventDefault();
    btn2.disabled = true;
    const r = await api('POST', '/api/v1/auth/2fa', { challenge, code: code.value.trim() });
    btn2.disabled = false;
    if (r.ok) { msg2.className = 'form-msg ok'; msg2.textContent = tr('Thành công, đang chuyển…', 'Success, redirecting…'); location.href = safeNext(); return; }
    msg2.className = 'form-msg err';
    msg2.textContent = r.data && r.data.error === 'locked' ? tr('Nhập sai quá nhiều lần. Thử lại sau 15 phút.', 'Too many wrong codes. Try again in 15 minutes.')
      : r.data && r.data.error === 'challenge_expired' ? tr('Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.', 'The sign-in expired, please log in again.')
      : tr('Mã không đúng.', 'Wrong code.');
  } } },
    el('p', { class: 'text-2 small' }, ...bi('Nhập mã 6 số trong ứng dụng xác thực (Google Authenticator, Authy, 1Password…) hoặc một mã khôi phục.', 'Enter the 6-digit code from your authenticator app (Google Authenticator, Authy, 1Password…) or a recovery code.')),
    el('div', { class: 'field' }, el('label', { for: 'code' }, ...bi('Mã xác thực', 'Verification code')), code),
    msg2, btn2);
  form.replaceWith(f);
  code.focus();
}
