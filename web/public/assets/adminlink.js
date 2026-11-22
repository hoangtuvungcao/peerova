// Visibility rule for the "Quản trị / Admin" entry (pure; unit-tested in test/adminlink.test.mjs).
// 'open'  -> admin with 2FA enabled: show the link to /admin (header, mobile menu, dashboard).
// 'setup' -> admin without 2FA: show only the "enable 2FA" prompt on the dashboard.
// null    -> everyone else: show nothing.
export function adminEntry(user) {
  if (!user || user.is_admin !== true) return null;
  return user.twofa === true ? 'open' : 'setup';
}
