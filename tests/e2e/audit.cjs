// Broad audit: every page on desktop and phone (JS errors, console errors, CSP, failed requests, horizontal
// overflow), internal links, every filter and sort, cart and checkout, forms, owner cabinet, API abuse.
const { chromium, devices } = require('playwright');
// Usage: node audit.cjs <screenshots dir> [base url]. Against a live site (not localhost) it is read-only:
// no POSTs reach the server (no leads, no stats), the cabinet and API-abuse parts are skipped.
const S = process.argv[2], B = (process.argv[3] || 'http://localhost:4180').replace(/\/$/, ''), LIVE = !/localhost/.test(B);
let fails = 0; const ok = (n, c, d = '') => { if (!c) fails++; console.log((c ? 'OK  ' : 'FAIL') + ' ' + n + (d ? ' — ' + String(d).slice(0, 220) : '')); };
const watch = (p, bag) => {
  p.on('pageerror', e => bag.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource.*(kovry-opt|carpet\.msk|api\/product\?img)|net::ERR_|status of 50[234]/.test(m.text())) bag.push('console: ' + m.text()); });
  p.on('requestfailed', r => { const u = r.url(); if (u.startsWith(B) && !/api\/product\?img=/.test(u)) bag.push('failed: ' + u + ' ' + (r.failure() || {}).errorText); });
  p.on('response', r => { const u = r.url(); if (u.startsWith(B) && r.status() >= 500 && !/api\/product\?img=/.test(u)) bag.push('5xx: ' + r.status() + ' ' + u); });
};
(async () => {
  const b = await chromium.launch();
  const pages = ['/', '/owner.html', '/order.html', '/payment.html', '/owner-calculator.html', '/kovry/kollekcii/', '/kovry/kollekciya-viere/', '/kovry/kovry-krym/', '/kovry/kovrovye-dorozhki/', '/catalog/kovry-opt-48492/'];
  for (const [tag, ctx] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 13']], ['tablet', { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true }]]) {
    const c = await b.newContext(ctx);
    for (const path of pages) {
      const p = await c.newPage(); const bag = []; watch(p, bag);
      if (LIVE) await p.route('**/api/catalog', r => r.request().method() === 'POST' ? r.fulfill({ status: 200, body: '{}' }) : r.continue());
      const r = await p.goto(B + path, { waitUntil: 'networkidle' }).catch(e => ({ status: () => 0, e }));
      await p.waitForTimeout(400);
      const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      ok(`${tag} ${path}: статус, ошибки, ширина`, r.status() === 200 && !bag.length && over <= 1, `status ${r.status()} overflow ${over}px ${bag.join(' | ')}`);
      await p.close();
    }
    await c.close();
  }
  // internal links on the storefront and guide pages
  { const p = await b.newPage(); const links = new Set();
    for (const path of ['/', '/kovry/kollekcii/', '/kovry/kollekciya-viere/', '/kovry/kovry-moskva/']) { await p.goto(B + path); for (const h of await p.$$eval('a[href]', a => a.map(x => x.getAttribute('href')))) if (h && h.startsWith('/') && !h.startsWith('//')) links.add(h.split('#')[0] || '/'); }
    const bad = []; for (const h of links) { const r = await fetch(B + h, { redirect: 'follow' }); if (r.status >= 400) bad.push(h + ' ' + r.status); }
    ok(`внутренние ссылки (${links.size})`, !bad.length, bad.join(', ')); await p.close(); }
  // storefront functions
  for (const [tag, ctx] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 13']]]) {
    const p = await (await b.newContext(ctx)).newPage(); const bag = []; watch(p, bag);
    if (LIVE) await p.route('**/api/catalog', r => r.request().method() === 'POST' ? r.fulfill({ status: 200, body: '{}' }) : r.continue());
    await p.goto(B + '/'); await p.waitForSelector('.rug-card'); await p.waitForTimeout(500);
    if (await p.isVisible('#filters-toggle')) await p.click('#filters-toggle');
    const count = async () => parseInt((await p.textContent('#catalog-count')).replace(/\D/g, ''));
    const all = await count();
    // default: standard sizes shown first, counts present; card says which size its price is for
    const chips = await p.$$eval('#size-chips .size-chip', x => x.map(c => c.textContent));
    ok(`${tag}: стандартные размеры по умолчанию`, /^80×150/.test(chips[0]) && chips.some(c => /^200×290/.test(c)) && chips.length >= 15, chips.slice(0, 6).join(' '));
    const cardPrice = await p.textContent('.rug-card .font-semibold.text-ink-900');
    ok(`${tag}: в карточке подписан размер цены`, /за \d+×\d+ см|ширина \d+ см/.test(cardPrice), cardPrice);
    // counts follow other filters
    const before = await p.textContent('#size-chips [data-size="2x3 м"] i');
    await p.evaluate(() => { const s = document.getElementById('filter-country'); s.value = 'Иран'; s.dispatchEvent(new Event('change')); });
    await p.locator('.cat-tab[data-cat]', { hasText: 'Иран' }).first().click().catch(() => {}); await p.waitForTimeout(400);
    const after = await p.textContent('#size-chips [data-size="2x3 м"] i');
    ok(`${tag}: числа на размерах меняются от фильтров`, before !== after, before + ' → ' + after);
    await p.evaluate(() => document.getElementById('filter-reset').click()); await p.waitForTimeout(300);
    ok(`${tag}: сброс фильтров возвращает весь каталог`, (await count()) === all);
    // choose size: card price switches to that size
    await p.locator('#size-chips [data-size="2x3 м"]').click(); await p.waitForTimeout(400);
    const pr = await p.$$eval('.rug-card .font-semibold.text-ink-900', x => x.slice(0, 6).map(e => e.textContent));
    ok(`${tag}: после выбора размера цены за 200×300`, pr.every(t => /за 200×300 см/.test(t)), pr[0]);
    await p.locator('#size-chips [data-size="2x3 м"]').click(); await p.waitForTimeout(300);
    ok(`${tag}: снятие размера возвращает всё`, (await count()) === all);
    // every dropdown option of every filter
    const bad = [];
    for (const id of ['filter-collection', 'filter-shape', 'filter-color', 'filter-design', 'filter-pile', 'filter-room', 'filter-material', 'filter-price']) {
      const vals = await p.$$eval('#' + id + ' option', o => o.map(x => x.value).filter(v => v && v !== 'all'));
      for (const v of vals.slice(0, 40)) {
        await p.evaluate(([i, v]) => { const s = document.getElementById(i); s.value = v; s.dispatchEvent(new Event('change')); }, [id, v]);
        const n = await count(); if (!(n > 0)) bad.push(id + '=' + v + ' → ' + n);
        const prices = await p.$$eval('.rug-card .font-semibold.text-ink-900', x => x.slice(0, 3).map(e => e.textContent));
        if (prices.some(t => /NaN|undefined/.test(t))) bad.push(id + '=' + v + ' цена ' + prices[0]);
      }
      await p.evaluate(i => { const s = document.getElementById(i); s.value = 'all'; s.dispatchEvent(new Event('change')); }, id);
    }
    ok(`${tag}: каждое значение каждого фильтра даёт ковры`, !bad.length, bad.slice(0, 6).join('; '));
    // sorting
    for (const [v, cmp] of [['price-asc', (a, b) => a <= b], ['price-desc', (a, b) => a >= b]]) {
      await p.evaluate(v => { const s = document.getElementById('filter-sort'); s.value = v; s.dispatchEvent(new Event('change')); }, v); await p.waitForTimeout(200);
      const nums = await p.$$eval('.rug-card .font-semibold.text-ink-900', x => x.slice(0, 15).map(e => parseInt(e.textContent.replace(/за.*$/, '').replace(/\D/g, '')) || 0).filter(Boolean));
      ok(`${tag}: сортировка ${v}`, nums.every((n, i) => !i || cmp(nums[i - 1], n)), nums.slice(0, 6).join(' '));
    }
    await p.evaluate(() => { const s = document.getElementById('filter-sort'); s.value = 'default'; s.dispatchEvent(new Event('change')); });
    // search
    for (const q of ['VIERE', 'круглый', '200х300', 'бежевый', 'qwertyzzz']) {
      await p.evaluate(q => { const i = document.getElementById(innerWidth < 1024 ? 'mobile-search' : 'header-search') || document.getElementById('header-search'); i.value = q; i.dispatchEvent(new Event('input', { bubbles: true })); }, q); await p.waitForTimeout(400);
      const n = await count(); ok(`${tag}: поиск «${q}»`, q === 'qwertyzzz' ? n === 0 : n > 0, n);
    }
    await p.evaluate(() => document.getElementById('filter-reset').click()); await p.waitForTimeout(300);
    // show more keeps whole rows
    const n0 = await p.locator('.rug-card').count(); await p.locator('#catalog-more button, #catalog-more').first().click().catch(() => {}); await p.waitForTimeout(400);
    ok(`${tag}: «Показать ещё»`, (await p.locator('.rug-card').count()) > n0);
    // cart: add, qty, remove, checkout validation
    await p.locator('.rug-card').first().click(); await p.waitForSelector('#product-modal:not(.hidden)');
    const addBtn = p.locator('#pm-body button', { hasText: /в корзину/i }).first(); await addBtn.click(); await p.waitForTimeout(300);
    ok(`${tag}: товар в корзине`, (await p.textContent('#cart-count-badge')).trim() === '1');
    await p.keyboard.press('Escape'); await p.waitForTimeout(200);
    await p.evaluate(() => openCheckoutModal()); await p.waitForTimeout(300);
    await p.fill('#co-phone', '').catch(() => {}); await p.locator('#checkout-form button[type=submit], #checkout-form button:not([type=button]):not(.msel-btn)').last().click().catch(() => {}); await p.waitForTimeout(300);
    ok(`${tag}: пустая форма заказа не уходит`, !(await p.isVisible('#checkout-success')));
    for (const region of ['Республика Крым', 'Севастополь', 'Москва и область', 'Другой регион России']) {
      await p.selectOption('#co-region', region); await p.waitForTimeout(100);
      const opts = await p.$$eval('#co-delivery-method option', o => o.map(x => x.value));
      const notes = []; for (const o of opts) { await p.selectOption('#co-delivery-method', o); notes.push(await p.textContent('#co-pickup-note')); }
      ok(`${tag}: доставка для «${region}»`, opts.length >= 2 && notes.every(t => t && t.length > 10 && !/undefined/.test(t)), opts.join(','));
    }
    await p.keyboard.press('Escape');
    ok(`${tag}: ошибок на витрине нет`, !bag.length, bag.slice(0, 4).join(' | '));
    await p.context().close();
  }
  // owner cabinet: every section
  if (!LIVE) { const c = await b.newContext({ viewport: { width: 1280, height: 900 } }); const o = await c.newPage(); const bag = []; watch(o, bag);
    await o.goto(B + '/owner.html'); await o.click('.auth-key summary'); await o.fill('#key', 'local-e2e-only'); await o.click('#login-form button'); await o.waitForSelector('#workspace:not([hidden])', { timeout: 15000 }).catch(async () => console.log('LOGIN-1 failed:', (await o.textContent('body')).replace(/\s+/g,' ').slice(0, 300), bag.join(' | '))); await o.waitForTimeout(1500);
    const secs = await o.$$eval('section[id]', s => s.map(x => x.id).filter(id => id !== 'login'));
    for (const id of secs) { await o.evaluate(id => document.getElementById(id).scrollIntoView(), id); await o.waitForTimeout(150); }
    for (const t of await o.$$eval('[data-tab]', x => x.map(e => e.dataset.tab))) { await o.locator(`[data-tab="${t}"]`).first().click().catch(() => {}); await o.waitForTimeout(250); }
    const txt = await o.textContent('#workspace');
    ok('кабинет: все разделы без ошибок', !bag.length && !/undefined|NaN|\[object Object\]/.test(txt), bag.slice(0, 4).join(' | ') + (/undefined|NaN|\[object Object\]/.test(txt) ? ' text: ' + txt.match(/.{40}(undefined|NaN|\[object Object\]).{20}/)?.[0] : ''));
    // XSS: a lead with HTML in the name is shown as text
    await o.request.post(B + '/api/catalog', { headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Mirazh', Origin: B }, data: { action: 'lead', kind: 'callback', phone: '+7 978 000-11-22', name: '<img src=x onerror=window.__x=1>Тест' } });
    await o.reload(); await o.click('.auth-key summary'); await o.fill('#key', 'local-e2e-only'); await o.click('#login-form button'); await o.waitForSelector('#workspace:not([hidden])', { timeout: 15000 }).catch(async () => console.log('LOGIN-2 failed:', (await o.textContent('body')).replace(/\s+/g,' ').slice(0, 300), bag.join(' | '))); await o.waitForTimeout(1500);
    ok('кабинет: HTML из заявки не выполняется', !(await o.evaluate(() => window.__x)) && /<img src=x/.test(await o.textContent('#leads-list')));
    await c.close(); }
  // API abuse
  if (!LIVE) { const r = await b.newContext(); const q = r.request; const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'Mirazh', Origin: B };
    const t = async (n, req, want) => { const res = await req; ok('API: ' + n, want(res.status()), res.status()); };
    await t('неизвестное действие', q.post(B + '/api/catalog', { headers: H, data: { action: 'nope' } }), s => s >= 400 && s < 500);
    await t('битый JSON', q.post(B + '/api/catalog', { headers: H, data: '{bad' }), s => s >= 400 && s < 500);
    await t('без X-Requested-With', q.post(B + '/api/catalog', { headers: { 'Content-Type': 'application/json' }, data: { action: 'lead', kind: 'callback', phone: '+79780001122' } }), s => s >= 400 && s < 500);
    await t('кабинетное действие без входа', q.post(B + '/api/catalog', { headers: H, data: { action: 'leads' } }), s => s === 401 || s === 403);
    await t('огромное тело', q.post(B + '/api/catalog', { headers: H, data: { action: 'lead', kind: 'ask', comment: 'x'.repeat(2_000_000) } }), s => s >= 400 && s < 500);
    await t('заявка без телефона на звонок', q.post(B + '/api/catalog', { headers: H, data: { action: 'lead', kind: 'callback' } }), s => s === 400);
    await t('страница несуществующего товара', q.get(B + '/catalog/net-takogo/'), s => s === 404);
    await t('несуществующий раздел', q.get(B + '/kovry/net-takogo/'), s => s === 404);
    await t('прокси фото только с поставщиков', q.get(B + '/api/product?img=' + encodeURIComponent('https://evil.example/x.jpg')), s => s >= 400);
    await r.close(); }
  console.log(fails ? `ИТОГО: ${fails} проблем` : 'ИТОГО: проблем нет'); await b.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('CRASH', e.message.split('\n').slice(0, 3).join(' ')); process.exit(1); });
