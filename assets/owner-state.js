'use strict';
// Owner cabinet: after a reload everything comes back as it was — searches, the open tab of requests and
// finances, and the place on the page. Kept for this browser tab; data itself is always on the server.
(() => {
  const KEY = 'mirazh-owner-ui', SEARCHES = ['stock-q', 'cust-q', 'prices-q', 'orders-q', 'pay-q'];
  const read = () => { try { return JSON.parse(sessionStorage.getItem(KEY) || '{}'); } catch { return {}; } };
  const write = patch => { try { sessionStorage.setItem(KEY, JSON.stringify({ ...read(), ...patch })); } catch {} };
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  window.addEventListener('mirazh:open', () => {
    const saved = read();
    setTimeout(() => {
      for (const id of SEARCHES) {
        const f = document.getElementById(id); if (!f) continue;
        if (typeof saved[id] === 'string' && saved[id] && !f.value) { f.value = saved[id]; f.dispatchEvent(new Event('input')); }
        f.addEventListener('input', () => write({ [id]: f.value }));
      }
      const lead = saved.leads && document.querySelector(`[data-lstatus="${CSS.escape(saved.leads)}"]`);
      if (lead && lead.getAttribute('aria-selected') !== 'true') lead.click();
      document.querySelectorAll('[data-lstatus]').forEach(b => b.addEventListener('click', () => write({ leads: b.dataset.lstatus })));
      const fin = saved.finance && document.querySelector(`#finance [data-tab="${CSS.escape(saved.finance)}"]`);
      if (fin && !document.getElementById('finance').hidden) fin.click();
      document.querySelectorAll('#finance [data-tab]').forEach(b => b.addEventListener('click', () => write({ finance: b.dataset.tab })));
      // Sections load their data on their own; give them a moment, then return to the same place.
      if (saved.y > 0) setTimeout(() => window.scrollTo(0, saved.y), 700);
      let t = 0; addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(() => write({ y: Math.round(scrollY) }), 200); }, { passive: true });
    }, 300);
  }, { once: true });
})();
