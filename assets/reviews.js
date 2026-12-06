(() => {
  'use strict';
  let dialog, lastFocus;
  document.addEventListener('click', event => {
    const link = event.target.closest('[data-review-photo]');
    if (!link) return;
    event.preventDefault();
    lastFocus = link;
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'review-lightbox';
      dialog.innerHTML = '<button type="button" aria-label="Закрыть фотографию">Закрыть</button><img alt=""><p></p>';
      document.body.append(dialog);
      dialog.querySelector('button').onclick = () => dialog.close();
      dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
      dialog.addEventListener('close', () => lastFocus?.focus());
    }
    const img = link.querySelector('img');
    dialog.querySelector('img').src = link.href;
    dialog.querySelector('img').alt = img ? img.alt : 'Фото покупателя';
    dialog.querySelector('p').textContent = img ? img.alt : '';
    dialog.showModal();
  });

  // Homepage 3-card preview
  const home = document.getElementById('home-reviews');
  if (home) {
    fetch('/api/reviews').then(r => { if (!r.ok) throw Error(); return r.json(); }).then(data => {
      const rows = (data.reviews || []).sort((a, b) => (b.rating || 0) - (a.rating || 0) || Number(a.incomplete) - Number(b.incomplete) || (b.date || '').localeCompare(a.date || ''));
      home.querySelector('.review-grid').innerHTML = rows.slice(0, 3).map(ReviewView.card).join('');
      const cnt = home.querySelector('[data-review-count]');
      if (cnt) cnt.textContent = `${rows.length} отзывов покупателей`;
    }).catch(() => {
      const g = home.querySelector('.review-grid');
      if (g) g.innerHTML = '<p>Не удалось загрузить отзывы. <a href="/reviews">Открыть страницу отзывов</a></p>';
    });
  }

  // Reviews page: auto-filter (no Submit button) + progressive "Показать ещё"
  const listEl = document.getElementById('review-list');
  const dataEl = document.getElementById('reviews-data');
  if (listEl && dataEl && window.ReviewView) {
    let all = [];
    try { all = JSON.parse(dataEl.textContent || '[]'); } catch { all = []; }
    const sortSel = document.getElementById('rv-sort');
    const photoChk = document.getElementById('rv-photos');
    const photoChip = document.getElementById('rv-photos-chip');
    const moreBtn = document.getElementById('rv-more');
    const countEl = document.getElementById('rv-count');
    const PAGE = 12;
    let shown = PAGE;

    function filtered() {
      const sort = sortSel ? sortSel.value : 'new';
      const onlyPhotos = Boolean(photoChk && photoChk.checked);
      const out = all.filter(r => !onlyPhotos || (r.photos && r.photos.length));
      out.sort((a, b) => {
        if (sort === 'high' || sort === 'low') {
          if (a.rating === null && b.rating !== null) return 1;
          if (b.rating === null && a.rating !== null) return -1;
          const d = (a.rating || 0) - (b.rating || 0);
          if (d) return sort === 'high' ? -d : d;
        }
        return sort === 'old'
          ? (a.date || '9999').localeCompare(b.date || '9999')
          : (b.date || '').localeCompare(a.date || '');
      });
      return out;
    }

    function render(reset) {
      if (reset) shown = PAGE;
      const rows = filtered();
      if (photoChip) photoChip.classList.toggle('on', Boolean(photoChk && photoChk.checked));
      if (countEl) countEl.textContent = `Показано ${Math.min(shown, rows.length)} из ${rows.length}`;
      listEl.innerHTML = rows.length
        ? rows.slice(0, shown).map(ReviewView.card).join('')
        : '<p>Отзывов с выбранными условиями пока нет.</p>';
      if (moreBtn) {
        const left = rows.length - shown;
        moreBtn.hidden = left <= 0;
        if (left > 0) moreBtn.textContent = `Показать ещё (${Math.min(PAGE, left)})`;
      }
    }

    if (sortSel) sortSel.addEventListener('change', () => render(true));
    if (photoChk) photoChk.addEventListener('change', () => render(true));
    if (moreBtn) moreBtn.addEventListener('click', () => { shown += PAGE; render(false); });
    render(true);
  }
})();
