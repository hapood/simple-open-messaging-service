// Pre-paint bootstrap, loaded synchronously from <head> BEFORE the stylesheet and Angular boot, so the
// system theme and browser language paint seamlessly with native launch surfaces.
// 'self' script (not inline) so the somsapp:// CSP `script-src 'self'` admits it without a nonce or
// 'unsafe-inline' — an inline <script> here is blocked by that policy. Classic (no defer/type=module) so
// it executes during head parsing, before <body> paints. Angular's ThemeService / LanguageService
// restore stored preferences from the database after boot.
(function () {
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

// Start before deferred bundles download. A stalled module can block DOMContentLoaded.
window.setTimeout(function showSlowLaunch() {
  var slow = document.querySelector('.app-splash__slow');
  if (!slow) {
    if (document.readyState === 'loading') {
      document.addEventListener('readystatechange', showSlowLaunch, { once: true });
    }
    return;
  }
  var reload = slow.querySelector('button');
  if (document.documentElement.lang.indexOf('zh') === 0) {
    slow.querySelector('[role="status"]').textContent = '启动耗时较长，请稍候或重新加载。';
    reload.textContent = '重新加载';
  } else {
    slow.querySelector('[role="status"]').textContent = 'Taking longer than usual to start.';
    reload.textContent = 'Reload';
  }
  reload.addEventListener('click', function () {
    window.location.reload();
  });
  slow.hidden = false;
}, 8000);
