const { chromium, devices } = require('playwright');
const S = process.argv[2], B = 'http://localhost:4180';
const ok = (n, c, d = '') => console.log((c ? 'OK  ' : 'FAIL') + ' ' + n + (d ? ' — ' + String(d).slice(0, 150) : ''));
(async () => { const b = await chromium.launch(); const errs = [];
 for (const [tag, ctx] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 13']]]) {
  const p = await (await b.newContext(ctx)).newPage(); p.on('pageerror', e => errs.push(tag + ': ' + e.message));
  await p.goto(B + '/'); await p.waitForSelector('.rug-card'); await p.waitForTimeout(800);
  ok(tag + ': плитки комнат', await p.locator('.room-tile').count() >= 3, await p.locator('#room-tiles').textContent());
  await p.locator('#rooms').scrollIntoViewIfNeeded(); await p.screenshot({ path: `${S}/a8-${tag}-rooms.png` });
  const picks = await p.locator('#picks .pick').allTextContents(); ok(tag + ': подборки', picks.length >= 3, picks.join(' | '));
  await p.locator('#picks .pick', { hasText: 'Премиум' }).click(); await p.waitForTimeout(400);
  ok(tag + ': премиум фильтрует', /Найдено ковров: \d+/.test(await p.textContent('#catalog-count')), await p.textContent('#catalog-count'));
  ok(tag + ': метка Премиум на карточке', await p.locator('.rug-card .badge-prem').count() > 0);
  await p.locator('#picks .pick').first().click();
  await p.locator('.room-tile').first().click(); await p.waitForTimeout(600);
  ok(tag + ': клик по комнате ставит фильтр', (await p.inputValue('#filter-room')) === 'Гостиная', await p.textContent('#catalog-count'));
  await p.click('#filter-reset').catch(async () => { await p.click('#filters-toggle'); await p.click('#filter-reset'); }); await p.waitForTimeout(300);
  // product modal: similar + quick order
  await p.locator('.rug-card').first().click(); await p.waitForSelector('#product-modal:not(.hidden)'); await p.waitForTimeout(500);
  ok(tag + ': похожие ковры', await p.locator('#pm-body .sim-card').count() > 0, await p.locator('#pm-body .sim-card').count());
  // «Купить в 1 клик» removed from the card; the card's chat button replaces it and opens the chat about this carpet
  await p.click('#pm-ask-chat'); await p.waitForTimeout(600);
  ok(tag + ': «Спросить в чате» открывает чат про этот ковёр', await p.isVisible('#ai-chat-window') && await p.isVisible('#mc-focus'), await p.textContent('#mc-focus'));
  await p.locator('#mc-back:visible, #ai-chat-close:visible').first().click(); await p.waitForTimeout(300);
  await p.locator('#pm-body .sim-card').first().scrollIntoViewIfNeeded(); await p.screenshot({ path: `${S}/a8-${tag}-similar.png` });
  const name1 = await p.textContent('#pm-body h2'); await p.locator('#pm-body .sim-card').first().click(); await p.waitForTimeout(500);
  ok(tag + ': переход на похожий ковёр', (await p.textContent('#pm-body h2')) !== name1);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  // collections
  await p.evaluate(() => document.querySelector('[data-open-collections]').click()); await p.waitForTimeout(500);
  ok(tag + ': страница коллекций', await p.locator('#col-grid .col-card').count() > 20, await p.locator('#col-grid .col-card').count());
  await p.screenshot({ path: `${S}/a8-${tag}-collections.png` });
  await p.locator('#col-tabs button', { hasText: 'Иран' }).click(); await p.waitForTimeout(200);
  const first = await p.locator('#col-grid .col-card b').first().textContent(); await p.locator('#col-grid .col-card').first().click(); await p.waitForTimeout(500);
  ok(tag + ': клик по коллекции ставит фильтр', (await p.inputValue('#filter-collection')) === first, first);
  // callback
  await p.evaluate(() => document.querySelector('[data-open-callback]').click()); await p.waitForTimeout(300);
  await p.fill('#cb-phone', '+7 978 222-33-44'); await p.fill('#cb-comment', 'овальный 2х3 в гостиную'); await p.click('#cb-submit'); await p.waitForTimeout(1000);
  ok(tag + ': связаться с менеджером', /Спасибо/.test(await p.textContent('#cb-done')), await p.textContent('#cb-done'));
  await p.screenshot({ path: `${S}/a8-${tag}-callback.png` });
  await p.keyboard.press('Escape');
  // delivery FAQ
  await p.evaluate(() => document.querySelector('[data-open-page="delivery"]').click()); await p.waitForTimeout(300);
  ok(tag + ': частые вопросы о доставке', await p.locator('#page-delivery-modal .faq details').count() >= 6);
 }
 const o = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
 await o.goto(B + '/owner.html'); await o.click('.auth-key summary'); await o.fill('#key', 'local-e2e-only'); await o.click('#login-form button'); await o.waitForSelector('#workspace:not([hidden])'); await o.waitForTimeout(1200);
 const leads = await o.textContent('#leads-list'); ok('кабинет: заявка «Перезвонить»', /Перезвонить/.test(leads));
 console.log('errors', errs.length ? errs : 'none'); await b.close(); })().catch(e => { console.log('CRASH', e.message.split('\n')[0]); process.exit(1); });
