// Phone comfort for the storefront (index.html):
// - the system Back button / back swipe closes the open window instead of leaving the site;
// - the consultant button hides behind open windows and shrinks to an icon while the buyer scrolls;
// - the open filter panel gets a "show N carpets" button that closes it and jumps to the results.
(function () {
  const root = document.documentElement;
  const OVERLAYS = ['product-modal', 'room-modal', 'lightbox-modal', 'cart-drawer', 'checkout-modal', 'callback-modal',
    'page-delivery-modal', 'page-terms-modal', 'page-cooperation-modal', 'search-overlay', 'collections-overlay',
    'admin-modal', 'info-modal', 'ai-chat-window'];
  const CLOSERS = { 'product-modal': 'pm-close', 'room-modal': 'room-close', 'lightbox-modal': 'lb-close', 'cart-drawer': 'cart-close',
    'checkout-modal': 'checkout-close', 'search-overlay': 'search-close', 'admin-modal': 'admin-close', 'info-modal': 'info-modal-close',
    'ai-chat-window': 'ai-chat-close' };
  const els = OVERLAYS.map(id => document.getElementById(id)).filter(Boolean);
  const isOpen = el => !el.classList.contains('hidden');
  // Windows in the order they were opened: the last one is on top.
  let stack = els.filter(isOpen);
  let skipPops = 0; // popstate events caused by our own history.back()

  function closeEl(el) {
    const btn = document.getElementById(CLOSERS[el.id] || '') || el.querySelector('[aria-label^="Закрыть"],[data-close]');
    if (btn) btn.click();
    if (isOpen(el)) { // no close button worked: hide it the plain way
      el.classList.add('hidden');
      if (!stack.some(o => o !== el && isOpen(o))) document.body.style.overflow = '';
    }
  }

  function sync() {
    const before = stack.length;
    stack = stack.filter(isOpen).concat(els.filter(el => isOpen(el) && !stack.includes(el)));
    root.classList.toggle('ux-overlay', stack.length > 0);
    const diff = stack.length - before;
    if (diff > 0) for (let i = 0; i < diff; i++) history.pushState({ uxOverlay: true }, '');
    else if (diff < 0 && history.state && history.state.uxOverlay) {
      // Closed with a button: drop the history entries of the closed windows,
      // keeping the address the page set meanwhile (e.g. ?product= removed).
      pendingUrl = location.href;
      skipPops++;
      history.go(diff);
    }
  }
  let pendingUrl = null;

  addEventListener('popstate', () => {
    if (skipPops > 0) {
      skipPops--;
      if (pendingUrl) { try { history.replaceState(history.state, '', pendingUrl); } catch {} pendingUrl = null; }
      return;
    }
    const top = stack[stack.length - 1];
    if (!top) return;
    stack.pop(); // the history entry for this window is already gone
    closeEl(top);
    root.classList.toggle('ux-overlay', stack.length > 0);
  });

  const mo = new MutationObserver(sync);
  els.forEach(el => mo.observe(el, { attributes: true, attributeFilter: ['class'] }));
  root.classList.toggle('ux-overlay', stack.length > 0);
  // A product opened straight from a link (?product=…): Back closes it and stays on the catalog.
  if (stack.length) for (let i = 0; i < stack.length; i++) history.pushState({ uxOverlay: true }, '');

  // Consultant button: an icon only while the buyer scrolls down the page, full label near the top.
  let ticking = false;
  addEventListener('scroll', () => {
    if (ticking) return; ticking = true;
    requestAnimationFrame(() => { root.classList.toggle('ux-compact-fab', scrollY > 500); ticking = false; });
  }, { passive: true });

  // Filters: the sticky "show" button repeats the count and closes the panel.
  const done = document.getElementById('filters-done');
  const count = document.getElementById('catalog-count');
  if (done && count) {
    const label = () => {
      const n = (count.textContent.match(/\d[\d\s]*/) || [''])[0].replace(/\s/g, '');
      done.textContent = n ? 'Показать ковры · ' + n : 'Показать ковры';
    };
    new MutationObserver(label).observe(count, { childList: true, characterData: true, subtree: true });
    label();
    done.addEventListener('click', () => {
      const box = document.getElementById('lux-filters');
      box.classList.remove('open');
      document.getElementById('filters-toggle')?.setAttribute('aria-expanded', 'false');
      (document.getElementById('active-filters') && box).scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
})();
