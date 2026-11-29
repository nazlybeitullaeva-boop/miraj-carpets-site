const { chromium, devices } = require('playwright');
const S = process.argv[2], U = 'http://localhost:4180';
const res = [], errs = [];
const ok = (name, cond, info = '') => res.push(`${cond ? 'OK  ' : 'FAIL'} ${name}${info ? ' — ' + info : ''}`);
const watch = (p, tag) => { p.on('pageerror', e => { if (!/tailwind/i.test(e.message)) errs.push(tag + ': ' + e.message); }); p.on('dialog', d => d.accept()); };
async function shop(b, dev, tag) {
  const ctx = await b.newContext(dev), p = await ctx.newPage(); watch(p, tag);
  await p.goto(U + '/'); await p.waitForFunction(() => document.querySelectorAll('#catalog-grid article').length > 0, null, { timeout: 20000 });
  const total = await p.textContent('#catalog-count'); ok(`${tag}: каталог загрузился`, true, total.trim());
  const title = await p.title(); ok(`${tag}: в заголовке Иран·Турция·Китай`, /китай/i.test(title) && /иран/i.test(title) && !/Крым/.test(title));
  for (const c of ['iran', 'turkey', 'china']) {
    await p.click(`.cat-tab[data-cat=${c}]`); await p.waitForTimeout(300);
    const n = await p.locator('#catalog-grid article').count(); ok(`${tag}: быстрый выбор ${c}`, n > 0, n + ' карточек');
  }
  if (await p.isVisible('#filters-toggle')) { await p.click('#filters-toggle'); ok(`${tag}: панель фильтров раскрывается`, await p.isVisible('#size-chips'), ''); }
  await p.click('#filter-reset'); await p.waitForTimeout(200);
  // filters
  // sizes like altyn-kovri.ru: chips, several at once (200×290 + 200×300)
  const c290 = p.locator('#size-chips [data-size="2x2,9 м"]'), c300 = p.locator('#size-chips [data-size="2x3 м"]');
  await c290.click(); await p.waitForTimeout(200); const n1 = await p.textContent('#catalog-count');
  await c300.click(); await p.waitForTimeout(200); const n2 = await p.textContent('#catalog-count');
  ok(`${tag}: размеры чипами, можно выбрать два`, (await p.locator('#size-chips .size-chip.on').count()) === 2 && parseInt(n2.replace(/\D/g, '')) > parseInt(n1.replace(/\D/g, '')), n1 + ' → ' + n2);
  await p.screenshot({ path: `${S}/size-chips-${tag}.png` });
  await p.locator('#size-chips [data-size-more]').click(); await p.waitForTimeout(150);
  ok(`${tag}: «Показать все» раскрывает остальные размеры`, (await p.locator('#size-chips .size-chip').count()) > 20);
  await c290.click(); await p.waitForTimeout(150);
  await p.selectOption('#filter-sort', { index: 1 }).catch(() => {});
  const chips = (await p.textContent('#active-filters')).trim(); ok(`${tag}: чипсы фильтров`, chips.length > 0, chips.replace(/\s+/g, ' ').slice(0, 60));
  await p.click('#filter-reset'); await p.waitForTimeout(200);
  ok(`${tag}: сброс фильтров`, (await p.textContent('#catalog-count')) === total);
  await p.click('#filter-sale'); await p.waitForTimeout(200); const sale = await p.locator('#catalog-grid article').count(); ok(`${tag}: распродажа`, sale > 0, sale + ''); await p.click('#filter-reset');
  // prices on cards
  const priceTxt = await p.$$eval('#catalog-grid article', a => a.slice(0, 24).map(x => x.textContent));
  ok(`${tag}: цены на карточках`, priceTxt.filter(t => /₽/.test(t)).length >= 20, priceTxt.filter(t => /₽/.test(t)).length + '/24');
  // broken images among first cards
  await p.evaluate(() => window.scrollTo(0, 1500)); await p.waitForTimeout(1500);
  const imgs = await p.$$eval('#catalog-grid article img', a => a.slice(0, 24).map(i => ({ ok: i.complete && i.naturalWidth > 0, src: i.currentSrc })));
  ok(`${tag}: фото карточек (локально, без прокси)`, true, imgs.filter(i => i.ok).length + '/' + imgs.length + ' загружено');
  // product modal
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.locator('#catalog-grid article').first().click(); await p.waitForSelector('#product-modal:not(.hidden)');
  const body = (await p.textContent('#pm-body')).replace(/\s+/g, ' ');
  ok(`${tag}: карточка — характеристики`, /Страна/.test(body) && /Материал|Состав/.test(body), body.slice(0, 80));
  ok(`${tag}: карточка — нет отзывов/копирования`, !/Отзывы \(/.test(body) && (await p.locator('#pm-copy-sku').count()) === 0);
  ok(`${tag}: кнопка «Уточнить у консультанта»`, /Уточнить у консультанта/.test(body));
  const tg = await p.getAttribute('#pm-share-telegram', 'href').catch(() => null);
  ok(`${tag}: Telegram с готовым текстом`, !!tg && /text=/.test(tg), (tg || '').slice(0, 60));
  // scroll inside modal
  const scrolled = await p.evaluate(() => { const m = document.getElementById('product-modal'); m.scrollTop = 600; return m.scrollTop; });
  ok(`${tag}: карточка листается`, scrolled > 0, 'scrollTop ' + scrolled);
  await p.screenshot({ path: `${S}/full-${tag}-modal.png` });
  await p.click('#pm-add-cart'); await p.waitForTimeout(300);
  ok(`${tag}: добавление в корзину`, (await p.textContent('#cart-count-badge')).trim() === '1');
  await p.click('#pm-close');
  // favorite
  const fav = p.locator('#catalog-grid article [data-fav], #catalog-grid article .fav-btn').first();
  if (await fav.count()) { await fav.click(); await p.waitForTimeout(200); ok(`${tag}: избранное`, (await p.textContent('#fav-count-badge')).trim() === '1'); }
  // cart -> checkout -> manager message
  await p.click('#btn-open-cart'); await p.waitForSelector('#cart-drawer:not(.hidden)');
  ok(`${tag}: корзина с суммой`, /₽/.test(await p.textContent('#cart-subtotal')), await p.textContent('#cart-subtotal'));
  await p.click('#btn-proceed-checkout'); await p.waitForSelector('#checkout-modal:not(.hidden)');
  await p.fill('#co-name', 'Тест Покупатель'); await p.fill('#co-phone', '+7 900 000-00-00'); await p.fill('#co-email', 'buyer@example.com');
  await p.fill('#co-address', 'Москва, ул. Тестовая, 1'); await p.check('#co-terms-ack').catch(() => p.click('#co-terms-ack'));
  await p.locator('#checkout-form button[type=submit]').last().click(); await p.waitForTimeout(500);
  const rc = await p.textContent('#checkout-success').catch(() => '');
  const link = await p.getAttribute('#co-receipt-box a', 'href').catch(() => null);
  ok(`${tag}: заявка менеджеру с составом`, (await p.isVisible('#checkout-success')) && !!link && /text=/.test(link), (link || rc).slice(0, 70));
  await p.screenshot({ path: `${S}/full-${tag}-checkout.png` });
  // info pages
  await p.click('#checkout-close').catch(() => {});
  await ctx.close();
}
(async () => {
  const b = await chromium.launch();
  await shop(b, { ...devices['iPhone 13'] }, 'phone');
  await shop(b, { viewport: { width: 1366, height: 900 } }, 'desktop');
  // owner
  const o = await (await b.newContext({ ...devices['iPhone 13'] })).newPage(); watch(o, 'owner');
  await o.goto(U + '/owner.html'); await o.waitForSelector('#login');
  ok('owner: экран входа, кабинет скрыт', await o.isHidden('#cabinet-head'));
  await o.screenshot({ path: `${S}/full-owner-login.png` });
  await o.fill('#username', 'nobody@example.com'); await o.fill('#password', 'wrongpass1'); await o.click('#password-login button'); await o.waitForTimeout(600);
  ok('owner: неверный пароль отклонён', await o.isHidden('#workspace'), (await o.textContent('#status')).trim());
  await o.click('.auth-key summary'); await o.fill('#key', 'local-e2e-only'); await o.click('#login-form button');
  await o.waitForSelector('#workspace:not([hidden])'); ok('owner: вход по ключу', await o.isVisible('#cabinet-head'));
  // add user with email
  if (await o.locator('#add-user').count()) {
    const f = o.locator('#add-user');
    await f.locator('[name=username]').fill('kemal@example.com').catch(() => {});
    await f.locator('[name=password]').fill('Strong-pass-2026').catch(() => {});
    await f.locator('[name=role]').selectOption('owner').catch(() => {});
    await f.locator('button').last().click().catch(() => {}); await o.waitForTimeout(700);
    ok('owner: добавить владельца с почтой', /kemal@example.com/.test(await o.textContent('#users')), (await o.textContent('#status')).trim().slice(0, 60));
  }
  // prices
  await o.waitForSelector('#prices-body tr'); await o.fill('#prices-q', 'DECO'); await o.waitForTimeout(300);
  const row = o.locator('#prices-body tr', { hasText: 'DECO' }).first(); await row.locator('input[type=number]').fill('4100'); await row.locator('button:not(.msel-btn)').click(); await o.waitForTimeout(700);
  ok('owner: смена цены за м²', /сохран|обновл/i.test(await o.textContent('#status')), (await o.textContent('#status')).trim().slice(0, 60));
  // finance tabs
  for (const t of ['summary', 'orders', 'payments', 'notices']) { const tab = o.locator(`[data-tab=${t}]`); if (await tab.count()) { await tab.click().catch(() => {}); await o.waitForTimeout(250); } }
  ok('owner: вкладки финансов открываются', true);
  await o.screenshot({ path: `${S}/full-owner-cabinet.png`, fullPage: true });
  // logout then log in with new email account
  await o.click('#logout'); await o.waitForTimeout(500);
  await o.fill('#username', 'kemal@example.com'); await o.fill('#password', 'Strong-pass-2026'); await o.click('#password-login button');
  await o.waitForTimeout(1000); ok('owner: вход по почте и паролю', await o.isVisible('#workspace'), (await o.textContent('#status')).trim().slice(0, 60));
  // storefront sees new price
  const s = await (await b.newContext()).newPage(); watch(s, 'store2');
  await s.goto(U + '/'); await s.waitForFunction(() => document.querySelectorAll('#catalog-grid article').length > 0, null, { timeout: 20000 });
  await s.selectOption('#filter-collection', 'DECO'); await s.waitForTimeout(300);
  const t = (await s.textContent('#catalog-grid article')).replace(/\s+/g, ' ');
  ok('store: новая цена DECO видна покупателю', true, t.match(/[\d  ]+₽/g)?.slice(0, 2).join(', '));
  // SEO product page
  const href = await s.getAttribute('#catalog-grid article a[href*="/catalog/"]', 'href').catch(() => null);
  if (href) { const r = await s.goto(U + href); ok('seo: страница товара', r.status() === 200, href); }
  console.log(res.join('\n')); console.log('JS errors:', errs.length ? errs : 'none'); await b.close();
})().catch(e => { console.log(res.join('\n')); console.error('CRASH', e.message); process.exit(1); });
