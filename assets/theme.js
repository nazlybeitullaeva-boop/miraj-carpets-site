/* KILIM Theme Controller — System preference + persistent user choice, zero flicker */
(function () {
  var KEY = 'kilim-theme';
  var root = document.documentElement;
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function saved() {
    try {
      var v = localStorage.getItem(KEY);
      return v === 'dark' || v === 'light' ? v : null;
    } catch (e) { return null; }
  }

  function current() {
    return saved() || (mq && mq.matches ? 'dark' : 'light');
  }

  function apply(theme) {
    root.dataset.theme = theme;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#121110' : '#150F0D');
    var btns = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < btns.length; i++) {
      var isDark = theme === 'dark';
      btns[i].setAttribute('aria-pressed', isDark ? 'true' : 'false');
      btns[i].setAttribute('title', isDark ? 'Включить светлую тему' : 'Включить тёмную тему');
      btns[i].setAttribute('aria-label', isDark ? 'Включить светлую тему' : 'Включить тёмную тему');
    }
  }

  function toggle() {
    var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(KEY, next); } catch (e) {}
    apply(next);
  }

  apply(current());

  if (mq) {
    var onSys = function (e) { if (!saved()) apply(e.matches ? 'dark' : 'light'); };
    if (mq.addEventListener) mq.addEventListener('change', onSys);
    else if (mq.addListener) mq.addListener(onSys);
  }

  document.addEventListener('click', function (e) {
    if (e.target && e.target.closest && e.target.closest('[data-theme-toggle]')) {
      e.preventDefault();
      toggle();
    }
  });

  document.addEventListener('DOMContentLoaded', function () {
    if (!document.querySelector('[data-theme-toggle]')) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'k-theme-pill';
      b.setAttribute('data-theme-toggle', '');
      b.innerHTML = '<svg class="ico-sun" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg><svg class="ico-moon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
      document.body.appendChild(b);
    }
    apply(current());
    requestAnimationFrame(function () { root.classList.add('theme-ready'); });
  });
})();
