const { card, e } = require('../assets/review-view.js');

function page(rows, stats = {}, query = {}) {
  const sort = ['new', 'old', 'high', 'low'].includes(query.sort) ? query.sort : 'new';
  const filtered = rows.filter(r => query.photos !== '1' || (r.photos && r.photos.length));
  filtered.sort((a, b) => {
    if (sort === 'high' || sort === 'low') {
      if (a.rating === null && b.rating !== null) return 1;
      if (b.rating === null && a.rating !== null) return -1;
      const d = (a.rating || 0) - (b.rating || 0);
      if (d) return sort === 'high' ? -d : d;
    }
    return sort === 'old' ? (a.date || '9999').localeCompare(b.date || '9999') : (b.date || '').localeCompare(a.date || '');
  });

  const allPhotos = [];
  for (const r of rows) for (const p of (r.photos || [])) allPhotos.push({ src: p.src, alt: p.alt || `Ковёр Kilim — отзыв ${r.author || 'покупателя'}` });
  const rated = Number(stats.rated || 0);
  const avg = stats.average ? Number(stats.average).toFixed(1) : null;
  const dist = [5, 4, 3, 2, 1].map(n => ({ n, c: rows.filter(r => Number(r.rating) === n).length }));

  const summaryBlock = rated > 0 && avg
    ? `<div class="rv-score-card"><div><div class="rv-score-num">${e(avg)}</div><div class="review-stars" aria-label="Средняя оценка ${e(avg)} из 5">${'★'.repeat(Math.round(Number(avg)))}${'☆'.repeat(5 - Math.round(Number(avg)))}</div><small style="font-size:12px;color:var(--rv-muted)">${rated} оценок · ${rows.length} отзывов</small></div><div class="rv-bars">${dist.map(d => `<div class="rv-bar-row"><span>${d.n}★</span><div class="rv-bar-track"><div class="rv-bar-fill" style="width:${Math.round(d.c / rated * 100)}%"></div></div><span>${d.c}</span></div>`).join('')}</div></div>`
    : `<div class="rv-stat"><strong>${rows.length}</strong><span>отзывов покупателей</span></div><div class="rv-stat"><strong>${allPhotos.length}</strong><span>реальных фото</span></div>`;

  const ld = {
    '@context': 'https://schema.org',
    '@type': 'Store',
    name: 'Kilim — галерея ковров',
    url: 'https://kilim.site/reviews',
    ...(rated > 0 && avg ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: Number(avg), reviewCount: rated, bestRating: 5, worstRating: 1 } } : {})
  };
  const crumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Kilim', item: 'https://kilim.site/' },
      { '@type': 'ListItem', position: 2, name: 'Отзывы покупателей', item: 'https://kilim.site/reviews' }
    ]
  };
  const clientData = JSON.stringify(rows.map(r => ({
    id: r.id, author: r.author, text: r.text, rating: r.rating, date: r.date, dateLabel: r.dateLabel, photos: r.photos || [], reply: r.reply || ''
  }))).replace(/</g, '\\u003c');

  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Отзывы покупателей — галерея ковров Kilim</title>
<meta name="description" content="Подлинные отзывы покупателей ковров Kilim: ${rows.length} впечатлений и ${allPhotos.length} реальных фотографий в интерьерах.">
<link rel="canonical" href="https://kilim.site/reviews"><meta name="robots" content="index, follow, max-image-preview:large"><link rel="icon" href="/favicon.ico?v=2">
<link href="https://fonts.googleapis.com/css2?family=Forum&family=Inter:wght@400;500;600&family=Pattaya&display=swap" rel="stylesheet">
<script>(function(){try{var s=localStorage.getItem('kilim-theme');var t=(s==='dark'||s==='light')?s:(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');document.documentElement.dataset.theme=t;}catch(e){}})();</script>
<link rel="stylesheet" href="/assets/theme.css?v=20261206"><link rel="stylesheet" href="/assets/reviews.css?v=20261206">
<script src="/assets/theme.js?v=20261206" defer></script><script src="/assets/review-view.js?v=20261206" defer></script><script src="/assets/reviews.js?v=20261206" defer></script>
<script type="application/ld+json">${JSON.stringify([ld, crumbLd]).replace(/</g, '\\u003c')}</script><link rel="stylesheet" href="/assets/developer-credit.css"></head>
<body class="reviews-page">
<a class="review-skip" href="#review-list">К отзывам</a>
<header class="rv-header"><div class="rv-header-in">
  <a href="/" class="rv-brand"><img src="/assets/logo-48.webp" width="36" height="36" alt=""><span><span class="rv-brand-name">Kilim</span><span class="rv-brand-sub">Галерея ковров</span></span></a>
  <nav class="rv-nav-links" aria-label="Навигация"><a href="/#catalog">Каталог</a><a href="/kovry/kollekcii/">Коллекции</a><a href="/reviews" aria-current="page">Отзывы</a></nav>
  <button type="button" class="rv-theme-btn" data-theme-toggle aria-label="Переключить тему" aria-pressed="false">
    <svg class="ico-sun" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
    <svg class="ico-moon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
  </button>
</div></header>
<main class="reviews-shell">
  <section class="rv-hero">
    <div><h1>Отзывы покупателей</h1><p>Впечатления о коврах, качестве ворса и доставке — подлинные истории и фотографии наших клиентов.</p></div>
    <div class="rv-summary">${summaryBlock}</div>
  </section>
  ${allPhotos.length ? `<section class="rv-gallery-sec"><div class="rv-sec-head"><h2>Фотографии покупателей</h2><small>${allPhotos.length} фото · нажмите, чтобы увеличить</small></div><div class="rv-photo-strip">${allPhotos.slice(0, 40).map(p => `<a href="${e(p.src)}" data-review-photo aria-label="Увеличить: ${e(p.alt)}"><img src="${e(p.src)}" alt="${e(p.alt)}" loading="lazy" decoding="async" width="92" height="92"></a>`).join('')}</div></section>` : ''}
  <div class="rv-toolbar">
    <div class="rv-pills">
      <select id="rv-sort" class="rv-select" aria-label="Сортировка отзывов">${[['new', 'Сначала новые'], ['old', 'Сначала старые'], ...(rated ? [['high', 'Высокая оценка'], ['low', 'Низкая оценка']] : [])].map(([v, t]) => `<option value="${v}" ${v === sort ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <label id="rv-photos-chip" class="rv-chip${query.photos === '1' ? ' on' : ''}"><input id="rv-photos" type="checkbox" ${query.photos === '1' ? 'checked' : ''}> Только с фото</label>
    </div>
    <span id="rv-count" class="rv-count-label" role="status"></span>
  </div>
  <div id="review-list" class="review-grid">${filtered.slice(0, 12).map(card).join('') || '<p>Отзывов с такими условиями пока нет.</p>'}</div>
  <div class="rv-more-wrap"><button id="rv-more" type="button" class="rv-more-btn" ${filtered.length <= 12 ? 'hidden' : ''}>Показать ещё</button></div>
  <script id="reviews-data" type="application/json">${clientData}</script>
</main>
<footer class="review-footer"><a href="/">Kilim · Галерея ковров</a><p>Иран · Турция · Китай · Доставка по Москве и всей России</p><div class="developer-credit" lang="en">Designed &amp; developed by <a href="https://www.instagram.com/getbyteup.ai/" target="_blank" rel="noopener noreferrer">ByteUp <span aria-hidden="true">↗</span></a></div></footer>
</body></html>`;
}

module.exports = { page, card };
