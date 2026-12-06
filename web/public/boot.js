// Pre-paint bootstrap, loaded synchronously from <head> BEFORE the stylesheet and Angular boot, so the
// system theme and browser language. The first screen does not wait for stored preferences.
// 'self' script (not inline) so the somsapp:// CSP `script-src 'self'` admits it without a nonce or
// 'unsafe-inline' — an inline <script> here is blocked by that policy. Classic (no defer/type=module) so
// it executes during head parsing, before <body> paints. Angular's ThemeService / LanguageService
// re-assert and own these attributes at runtime after boot.
(function () {
  document.documentElement.setAttribute('data-theme-pending', '');
  var dark = window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#11161b' : '#f3f3f1');
})();

(function () {
  var lang = navigator.language && navigator.language.toLowerCase().indexOf('zh') === 0
    ? 'zh-CN'
    : 'en';
  document.documentElement.setAttribute('lang', lang);
})();
