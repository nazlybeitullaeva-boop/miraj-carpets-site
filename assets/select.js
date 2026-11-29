'use strict';
// Dropdowns in the site's own style instead of the browser's grey system list.
// The real <select> stays in the page (hidden) and keeps the value: filters, forms and saved state work as before.
(() => {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  const idxDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
  let open = null;
  function close() { if (!open) return; open.list.hidden = true; open.btn.setAttribute('aria-expanded', 'false'); open.box.classList.remove('msel-open'); open = null; }
  function enhance(sel) {
    if (sel.dataset.msel || sel.hidden || sel.getAttribute('aria-hidden') === 'true' || sel.multiple) return;
    sel.dataset.msel = '1';
    const dark = !!sel.closest('.lux-filters, .bg-obsidian-900, #search-overlay');
    const box = document.createElement('div'); box.className = 'msel ' + (dark ? 'msel-dark' : 'msel-light');
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = sel.className + ' msel-btn'; btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', 'false');
    const lab = sel.id && document.querySelector(`label[for="${CSS.escape(sel.id)}"]`); if (lab) { lab.addEventListener('click', e => { e.preventDefault(); btn.focus(); }); }
    const list = document.createElement('div'); list.className = 'msel-list'; list.setAttribute('role', 'listbox'); list.hidden = true;
    sel.parentNode.insertBefore(box, sel); box.append(sel, btn, list);
    sel.classList.add('msel-native'); sel.tabIndex = -1;
    let active = -1;
    const refresh = () => {
      const o = sel.options[sel.selectedIndex]; btn.textContent = o ? o.textContent : '';
      btn.disabled = sel.disabled; if (sel.required) btn.setAttribute('aria-required', 'true');
      if (!list.hidden) build();
    };
    const build = () => {
      list.replaceChildren(...[...sel.options].map((o, i) => {
        const it = document.createElement('div'); it.className = 'msel-opt' + (i === sel.selectedIndex ? ' on' : '') + (i === active ? ' act' : '') + (o.disabled ? ' off' : '');
        it.setAttribute('role', 'option'); it.setAttribute('aria-selected', String(i === sel.selectedIndex)); it.textContent = o.textContent;
        it.addEventListener('mousedown', e => e.preventDefault());
        it.addEventListener('click', () => { if (!o.disabled) choose(i); });
        return it;
      }));
      const cur = list.children[active >= 0 ? active : sel.selectedIndex]; if (cur) cur.scrollIntoView({ block: 'nearest' });
    };
    const choose = i => {
      const changed = sel.selectedIndex !== i; sel.selectedIndex = i; close(); btn.focus();
      if (changed) { sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true })); }
    };
    const show = () => {
      if (sel.disabled) return; close(); active = sel.selectedIndex; build(); list.hidden = false; box.classList.add('msel-open'); btn.setAttribute('aria-expanded', 'true');
      const r = btn.getBoundingClientRect(); list.classList.toggle('msel-up', r.bottom + 300 > innerHeight && r.top > 320);
      open = { box, btn, list };
    };
    btn.addEventListener('click', () => (open && open.box === box) ? close() : show());
    let typed = '', typedAt = 0;
    btn.addEventListener('keydown', e => {
      const n = sel.options.length, isOpen = open && open.box === box;
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); if (!isOpen) return show(); active = Math.max(0, Math.min(n - 1, active + (e.key === 'ArrowDown' ? 1 : -1))); build(); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (isOpen && active >= 0) choose(active); else show(); }
      else if (e.key === 'Escape' || e.key === 'Tab') { close(); }
      else if (e.key.length === 1) { typed = (Date.now() - typedAt > 700 ? '' : typed) + e.key.toLowerCase(); typedAt = Date.now(); const i = [...sel.options].findIndex(o => o.textContent.toLowerCase().startsWith(typed)); if (i >= 0) { if (isOpen) { active = i; build(); } else choose(i); } }
    });
    // Code sets select.value / selectedIndex directly (reset, saved filters): keep the visible button in step.
    Object.defineProperty(sel, 'value', { configurable: true, get() { return desc.get.call(this); }, set(v) { desc.set.call(this, v); refresh(); } });
    Object.defineProperty(sel, 'selectedIndex', { configurable: true, get() { return idxDesc.get.call(this); }, set(v) { idxDesc.set.call(this, v); refresh(); } });
    sel.addEventListener('change', refresh);
    new MutationObserver(refresh).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    refresh();
  }
  document.addEventListener('click', e => { if (open && !open.box.contains(e.target)) close(); });
  addEventListener('resize', close);
  const scan = root => (root.querySelectorAll ? root.querySelectorAll('select') : []).forEach(enhance);
  const start = () => { scan(document); new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(nd => { if (nd.nodeType === 1) { if (nd.tagName === 'SELECT') enhance(nd); else scan(nd); } }))).observe(document.body, { childList: true, subtree: true }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
