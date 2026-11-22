// Runs synchronously in <head> before paint: language (default vi) + theme.
(function () {
  var d = document.documentElement, lang = 'vi', theme = '';
  try {
    var q = new URLSearchParams(location.search).get('lang');
    lang = q === 'en' || q === 'vi' ? q : (localStorage.getItem('peerova_lang') || 'vi');
    if (q) localStorage.setItem('peerova_lang', lang);
    theme = localStorage.getItem('peerova_theme') || '';
  } catch (e) { /* storage blocked */ }
  if (lang !== 'en') lang = 'vi';
  d.setAttribute('data-lang', lang);
  d.setAttribute('lang', lang);
  if (theme === 'light' || theme === 'dark') d.setAttribute('data-theme', theme);
})();
