/* KILIM · Premium stock indicator (ТЗ §5)
 * Миниатюрный восточный фонарь в эстетике quiet luxury. Никаких emoji, свечей и крупных иллюстраций.
 *
 * Пять состояний, и статус передаётся не только цветом:
 *   in       — фонарь горит ровным золотистым светом, мягкое дыхание света;
 *   low      — приглушённый янтарный свет, одна дуга вместо трёх, рядом фактический остаток;
 *   out      — фонарь не горит, силуэт приглушён, штриховка «погашено»;
 *   order    — фонарь погашен, но абажур пунктирный: товар приходит под заказ;
 *   unknown  — нейтральный силуэт с точкой «?», без свечения: наличие уточняется.
 *
 * Доступность: role="img" + aria-label, видимая текстовая подпись, анимация отключается при
 * prefers-reduced-motion, поддерживаются светлая и тёмная темы.
 */
(function () {
  'use strict';
  var KEY = 'in|low|out|order|unknown'.split('|');
  var LABEL = { in: 'В наличии', low: 'Осталось мало', out: 'Нет в наличии', order: 'Под заказ', unknown: 'Наличие уточняется' };
  var A11Y = {
    in: 'В наличии',
    low: 'Осталось мало',
    out: 'Нет в наличии',
    order: 'Под заказ: привезём под заказ',
    unknown: 'Наличие уточняется'
  };

  // Строка поставщика/кабинета → состояние индикатора.
  function detect(status, qty) {
    var s = String(status == null ? '' : status).trim().toLowerCase();
    var n = qty === undefined || qty === null || qty === '' ? null : Number(qty);
    if (s === 'in' || s === 'low' || s === 'out' || s === 'order' || s === 'unknown') return s;
    if (/нет в наличии|распродан|отсутству|sold ?out|недоступ/.test(s)) return 'out';
    if (/уточня|проверя|запрос|подтвержда/.test(s)) return 'unknown';
    if (/под заказ|на заказ|предзаказ|ожида/.test(s)) return 'order';
    if (/мало|последн|заканчива/.test(s)) return 'low';
    if (n !== null && isFinite(n) && n > 0 && n <= 3) return 'low';
    if (n !== null && isFinite(n) && n <= 0) return 'out';
    if (/в наличии|есть в наличии|наличие|в продаже|in ?stock/.test(s)) return 'in';
    return 'unknown';
  }

  var CSS = [
    '.sl{display:inline-flex;align-items:center;gap:7px;line-height:1.2;vertical-align:middle}',
    '.sl-svg{display:block;flex:none;overflow:visible}',
    '.sl-lab{font-size:11.5px;letter-spacing:.01em;white-space:nowrap}',
    '.sl-qty{font-size:10.5px;opacity:.68;white-space:nowrap}',
    '.sl--compact .sl-lab{font-size:10.5px}',
    '.sl--full{gap:9px}.sl--full .sl-lab{font-size:13px}',
    /* светлая тема */
    '.sl{--sl-body:#7A6A57;--sl-shade:#EFE6D6;--sl-shade-2:#DCCBB0;--sl-stroke:#C7B79A;--sl-label:#6E645C}',
    '.sl--in{--sl-shade:#FFE6B4;--sl-shade-2:#E7BE72;--sl-stroke:#C79A4A;--sl-label:#7C5A16;--sl-core:#FFF3CF}',
    '.sl--low{--sl-shade:#F3D69B;--sl-shade-2:#CFA35B;--sl-stroke:#B98F45;--sl-label:#7A5C22;--sl-core:#FBEBBD}',
    '.sl--out{--sl-shade:#EBE6DE;--sl-shade-2:#DED7CB;--sl-stroke:#C3BAAE;--sl-label:#8A8078;--sl-body:#948A7E}',
    '.sl--order{--sl-shade:#F6F1E7;--sl-shade-2:#EAE2D3;--sl-stroke:#BCA98B;--sl-label:#7D6A4C}',
    '.sl--unknown{--sl-shade:#F2EFEA;--sl-shade-2:#E6E1D9;--sl-stroke:#C9C2B8;--sl-label:#847C73}',
    /* тёмная тема: сайт ставит data-theme, фолбэк — системная настройка */
    'html[data-theme="dark"] .sl{--sl-body:#B7A288;--sl-shade:#4A4034;--sl-shade-2:#3B332A;--sl-stroke:#6B5E4C;--sl-label:#B9AFA1}',
    'html[data-theme="dark"] .sl--in{--sl-shade:#F0CE8A;--sl-shade-2:#C79A4A;--sl-stroke:#D9B36A;--sl-label:#F0D49B;--sl-core:#FFF6DA}',
    'html[data-theme="dark"] .sl--low{--sl-shade:#D9B473;--sl-shade-2:#B08A48;--sl-stroke:#C69E58;--sl-label:#E0C48E;--sl-core:#F5E2B4}',
    'html[data-theme="dark"] .sl--out{--sl-shade:#3A342D;--sl-shade-2:#332E28;--sl-stroke:#5A5248;--sl-label:#9A9187;--sl-body:#8B8378}',
    'html[data-theme="dark"] .sl--order{--sl-shade:#3D372F;--sl-shade-2:#35302A;--sl-stroke:#77664D;--sl-label:#BBA986}',
    'html[data-theme="dark"] .sl--unknown{--sl-shade:#393530;--sl-shade-2:#332F2A;--sl-stroke:#5C564E;--sl-label:#A49B91}',
    /* мягкое дыхание света только у «в наличии» и «осталось мало» */
    '.sl-halo{opacity:0;transition:opacity .5s ease}',
    /* включённая лампа: тёплое золотистое свечение вокруг (деликатное, без «неона») */
    '.sl--in .sl-svg{filter:drop-shadow(0 0 4px rgba(255,196,92,.55)) drop-shadow(0 0 10px rgba(255,178,64,.28))}',
    '.sl--low .sl-svg{filter:drop-shadow(0 0 3px rgba(255,196,92,.32))}',
    '.sl--out .sl-svg,.sl--order .sl-svg,.sl--unknown .sl-svg{filter:none}',
    '.sl-core-glow{opacity:.9;animation:sl-shimmer 5.2s ease-in-out infinite}',
    '@keyframes sl-shimmer{0%,100%{opacity:.72}50%{opacity:1}}',
    '.sl--in .sl-halo{opacity:1;animation:sl-breathe 4.6s ease-in-out infinite}',
    '.sl--low .sl-halo{opacity:.55;animation:sl-breathe 6.4s ease-in-out infinite}',
    '@keyframes sl-breathe{0%,100%{opacity:.45}50%{opacity:1}}',
    '.sl--in .sl-ray,.sl--low .sl-ray{opacity:.5}',
    '.sl--low .sl-ray:nth-of-type(3){display:none}',
    '@media (prefers-reduced-motion: reduce){.sl-halo,.sl-core-glow{animation:none!important}.sl--in .sl-halo{opacity:.85}.sl--low .sl-halo{opacity:.45}.sl-core-glow{opacity:.9}}',
    '@media (max-width:420px){.sl-lab{font-size:10.5px}}',
    /* компактный вариант для сетки каталога */
    '.rug-card .sl{gap:6px}'
  ].join('\n');

  // Общие градиенты: один SVG-спрайт на документ, чтобы тысячи карточек не дублировали defs.
  var DEFS = '<svg id="sl-defs" width="0" height="0" aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden"><defs>' +
    '<radialGradient id="sl-glow" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#FFD98A" stop-opacity=".55"/><stop offset="55%" stop-color="#FFD98A" stop-opacity=".22"/><stop offset="100%" stop-color="#FFD98A" stop-opacity="0"/></radialGradient>' +
    // свет внутри плафона: горячий центр, мягкий к краям
    '<radialGradient id="sl-core" cx="50%" cy="58%" r="52%"><stop offset="0%" stop-color="#FFFCF0" stop-opacity="1"/><stop offset="45%" stop-color="#FFE9A8" stop-opacity=".95"/><stop offset="100%" stop-color="#F0C878" stop-opacity="0"/></radialGradient>' +
    // тёплый отсвет на полу под фонарём
    '<radialGradient id="sl-pool" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#FFCE7A" stop-opacity=".5"/><stop offset="100%" stop-color="#FFCE7A" stop-opacity="0"/></radialGradient>' +
    '<filter id="sl-bloom" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="1.5"/></filter>' +
    '</defs></svg>';

  var ensured = false;
  function ensure() {
    if (ensured || typeof document === 'undefined') return;
    ensured = true;
    if (!document.getElementById('sl-css')) {
      var st = document.createElement('style');
      st.id = 'sl-css'; st.textContent = CSS;
      (document.head || document.documentElement).appendChild(st);
    }
    if (!document.getElementById('sl-defs')) {
      var box = document.createElement('div');
      box.innerHTML = DEFS;
      (document.body || document.documentElement).appendChild(box.firstChild);
    }
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]); }); }

  // Сам фонарь. Геометрия одна, разница — в заливке, дугах света и штриховке абажура.
  // Заливки берутся из CSS-переменных на самом элементе (не из общего градиента: var() внутри
  // <defs> не наследуется от карточки и абажур получился бы чёрным).
  function lampSvg(key, size) {
    var w = size === 'full' ? 30 : 22, h = Math.round(w * 1.36);
    var lit = key === 'in' || key === 'low';
    var rays = key === 'in'
      ? '<path d="M3.6 6.4 1.7 5.1M20.4 6.4l1.9-1.3M12 2.4V.7" stroke="var(--sl-stroke)" stroke-width=".85" stroke-linecap="round" fill="none" opacity=".75"/>'
      : key === 'low'
        ? '<path d="M20.4 6.4l1.9-1.3" stroke="var(--sl-stroke)" stroke-width=".9" stroke-linecap="round" fill="none" opacity=".7"/>'
        : '';
    var shade = key === 'order'
      ? '<path d="M6.1 5.6h11.8l2.1 7.2c-2.5 1.1-4.6 1.5-8 1.5s-5.5-.4-8-1.5z" fill="var(--sl-shade)" stroke="var(--sl-stroke)" stroke-width=".95" stroke-dasharray="2 1.6" stroke-linejoin="round"/>'
      : '<path d="M6.1 5.6h11.8l2.1 7.2c-2.5 1.1-4.6 1.5-8 1.5s-5.5-.4-8-1.5z" fill="var(--sl-shade)" stroke="var(--sl-stroke)" stroke-width="1" stroke-linejoin="round"/>' +
        // мягкая тень у нижней кромки абажура — глубина без второго градиента
        '<path d="M4.1 12.8c2.5 1.1 4.6 1.5 7.9 1.5s5.5-.4 8-1.5" fill="none" stroke="var(--sl-shade-2)" stroke-width="1.6" stroke-linecap="round" opacity=".85"/>';
    var core = lit ? '<ellipse cx="12" cy="10.6" rx="' + (strong ? 3.6 : 3.2) + '" ry="' + (strong ? 2.3 : 2.1) + '" fill="var(--sl-core)" opacity="1"/>' : '';
    var offMark = key === 'out' ? '<path d="M9.3 11.3h5.4" stroke="var(--sl-body)" stroke-width="1.1" stroke-linecap="round" opacity=".6"/>' : '';
    var askMark = key === 'unknown' ? '<text x="12" y="12.3" text-anchor="middle" font-size="6.4" font-family="Georgia,serif" fill="var(--sl-body)" opacity=".8">?</text>' : '';
    var strong = key === 'in';
    var halo = lit
      // деликатный ореол вокруг плафона + расплывчатый блик (два слоя дают мягкий объём)
      ? '<circle cx="12" cy="10.2" r="' + (strong ? 12.8 : 9.4) + '" fill="url(#sl-glow)" class="sl-halo"/>'
        + '<circle cx="12" cy="10.2" r="' + (strong ? 8.6 : 6.4) + '" fill="url(#sl-glow)" class="sl-halo" filter="url(#sl-bloom)" opacity=".55"/>'
        // тёплый отсвет на полу
        + '<ellipse cx="12" cy="27.4" rx="' + (strong ? 7.4 : 5) + '" ry="' + (strong ? 2 : 1.6) + '" fill="url(#sl-pool)" class="sl-halo" opacity=".6"/>'
      : '';
    var coreGlow = strong ? '<ellipse cx="12" cy="10.4" rx="5.4" ry="3.4" fill="url(#sl-core)" class="sl-core-glow"/>' : '';
    return '<svg class="sl-svg" width="' + w + '" height="' + h + '" viewBox="0 0 24 30" aria-hidden="true" focusable="false">' +
      halo +
      rays +
      // основание
      '<ellipse cx="12" cy="27.3" rx="4.4" ry="1.2" fill="var(--sl-body)" opacity=".22"/>' +
      '<path d="M9.2 27.2c.4-1.4.5-2.3.5-3.3h4.6c0 1 .1 1.9.5 3.3" fill="none" stroke="var(--sl-stroke)" stroke-width=".95" stroke-linejoin="round"/>' +
      // стойка
      '<path d="M12 14.2v9.6" stroke="var(--sl-body)" stroke-width="1" stroke-linecap="round" fill="none" opacity=".85"/>' +
      coreGlow + shade + core + offMark + askMark +
      // верхушка
      '<path d="M9.7 5.6c.5-1.4 1.2-2 2.3-2s1.8.6 2.3 2" fill="none" stroke="var(--sl-stroke)" stroke-width=".95" stroke-linecap="round"/>' +
      '<circle cx="12" cy="2.2" r="1" fill="' + (lit ? 'var(--sl-shade)' : 'var(--sl-body)') + '" stroke="var(--sl-stroke)" stroke-width=".75"/>' +
      '</svg>';
  }

  function labelOf(key, qty) {
    if (key === 'low' && qty !== null && qty !== undefined && qty !== '' && isFinite(Number(qty))) {
      var n = Number(qty);
      return 'Осталось ' + n + ' ' + (n === 1 ? 'штука' : n >= 2 && n <= 4 ? 'штуки' : 'штук');
    }
    return LABEL[key] || LABEL.unknown;
  }

  function render(status, opts) {
    opts = opts || {};
    var key = KEY.indexOf(status) >= 0 ? status : detect(status, opts.qty);
    var compact = opts.compact ? ' sl--compact' : opts.full ? ' sl--full' : '';
    var size = opts.full ? 'full' : 'compact';
    var qty = opts.qty === undefined ? null : opts.qty;
    var text = labelOf(key, qty);
    var showQty = key === 'low' && qty !== null && qty !== undefined && qty !== '';
    var label = (A11Y[key] || A11Y.unknown) + (showQty ? ', ' + labelOf(key, qty) : '');
    var title = opts.title ? ' title="' + esc(opts.title) + '"' : '';
    return '<span class="sl sl--' + key + compact + '" data-stock-state="' + key + '" role="img" aria-label="' + esc(label) + '"' + title + '>' +
      lampSvg(key, size) +
      '<span class="sl-lab">' + esc(showQty ? text : LABEL[key]) + '</span>' +
      '</span>';
  }

  // Для статичной разметки: <span data-stock-lamp data-status="Нет в наличии" data-qty="2"></span>
  function mount(root) {
    ensure();
    var scope = root || document;
    var nodes = scope.querySelectorAll ? scope.querySelectorAll('[data-stock-lamp]') : [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i], st = el.getAttribute('data-status') || el.textContent || '';
      el.innerHTML = render(st, { qty: el.getAttribute('data-qty'), compact: el.getAttribute('data-size') !== 'full', full: el.getAttribute('data-size') === 'full' });
      el.removeAttribute('data-stock-lamp');
    }
    return nodes.length;
  }

  if (typeof document !== 'undefined') {
    ensure();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { mount(document); });
    else mount(document);
  }

  var api = { detect: detect, render: render, mount: mount, ensure: ensure, LABEL: LABEL, KEYS: KEY, css: CSS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.StockLamp = api;
})();
