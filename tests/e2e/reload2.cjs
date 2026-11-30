const { chromium, devices } = require('playwright');
const B = process.argv[3] || 'http://localhost:4180';
const ok = (n, c, d = '') => console.log((c ? 'OK  ' : 'FAIL') + ' ' + n + (d ? ' — ' + String(d).slice(0, 140) : ''));
(async () => {
  const b = await chromium.launch(), errs = [];
  const ctx = await b.newContext({ ...devices['iPhone 13'] }); const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message));
  await p.goto(B + '/'); await p.waitForSelector('.rug-card');
  await p.locator('.add-btn').nth(0).click(); await p.locator('.fav-btn').nth(1).click();
  await p.click('.cat-tab[data-cat=iran]'); await p.click('#filters-toggle'); await p.selectOption('#filter-sort', { index: 2 }); await p.click('#filter-instock');
  const sortVal = await p.inputValue('#filter-sort'); const count1 = await p.textContent('#catalog-count');
  // reload with filters
  await p.reload(); await p.waitForSelector('.rug-card'); await p.waitForTimeout(800);
  ok('фильтры и вкладка страны после перезагрузки', await p.inputValue('#filter-sort') === sortVal && (await p.getAttribute('.cat-tab[data-cat=iran]', 'class')).includes('bg-obsidian-900') && (await p.textContent('#catalog-count')) === count1, await p.textContent('#catalog-count'));
  ok('корзина и избранное', (await p.textContent('#cart-count-badge')) === '1');
  // open carpet + size, reload
  await p.locator('.rug-card').first().click(); await p.waitForSelector('#product-modal:not(.hidden)');
  const btns = p.locator('.pm-sz-btn'), multi = await btns.count() > 1; if (multi) await btns.nth(1).click();
  const name = await p.textContent('#pm-body h2');
  await p.reload(); await p.waitForSelector('#product-modal:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(500);
  ok('открытый ковёр и размер после перезагрузки', (await p.textContent('#pm-body h2')) === name && (!multi || /size=1/.test(p.url())), p.url());
  await p.click('#pm-close').catch(async () => { await p.keyboard.press('Escape'); }); await p.waitForTimeout(300);
  ok('закрытие убирает ковёр из адреса', !/product=/.test(p.url()), p.url());
  // checkout form
  await p.click('#btn-open-cart'); await p.click('#btn-proceed-checkout'); await p.waitForSelector('#checkout-modal:not(.hidden)');
  await p.fill('#co-name', 'Анна Тест'); await p.fill('#co-phone', '+7 978 555-44-33'); await p.selectOption('#co-region', 'Москва и область'); await p.selectOption('#co-delivery-method', 'cdek'); await p.fill('#co-address', 'Москва, ПВЗ на Тверской'); await p.fill('#co-comment', 'звонить после 18');
  await p.reload(); await p.waitForSelector('#checkout-modal:not(.hidden)', { timeout: 15000 });
  const vals = await p.evaluate(() => ['co-name', 'co-phone', 'co-region', 'co-delivery-method', 'co-address', 'co-comment'].map(id => document.getElementById(id).value));
  ok('оформление заказа открыто и заполнено после перезагрузки', vals.join('|') === 'Анна Тест|+7 978 555-44-33|Москва и область|cdek|Москва, ПВЗ на Тверской|звонить после 18', vals.join('|'));
  await p.click('#checkout-close');
  // chat
  await p.click('#btn-toggle-ai-chat'); await p.fill('#ai-chat-input', 'Здравствуйте'); await p.press('#ai-chat-input', 'Enter'); await p.waitForTimeout(1200);
  await p.reload(); await p.waitForSelector('.rug-card'); await p.click('#btn-toggle-ai-chat');
  ok('переписка в чате сохранилась', /Здравствуйте![\s\S]*консультант магазина/.test(await p.textContent('#ai-chat-messages')));
  await p.locator('#mc-back:visible, #ai-chat-close:visible').first().click();
  // scroll
  await p.evaluate(() => window.scrollTo(0, 2600)); await p.waitForTimeout(500); const y1 = await p.evaluate(() => scrollY);
  await p.reload(); await p.waitForSelector('.rug-card'); await p.waitForTimeout(1200);
  const y2 = await p.evaluate(() => scrollY); ok('то же место на странице', Math.abs(y2 - y1) < 80, y1 + ' → ' + y2);
  // owner cabinet
  await fetch(B + '/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local-e2e-only' }, body: JSON.stringify({ action: 'create-user', username: 'kemal-reload', password: 'Reload test password 123', role: 'owner' }) });
  const oc = await b.newContext({ ...devices['iPhone 13'] }); const o = await oc.newPage(); o.on('pageerror', e => errs.push('owner: ' + e.message));
  await o.goto(B + '/owner.html'); await o.fill('#username', 'kemal-reload'); await o.fill('#password', 'Reload test password 123'); await o.click('#password-login button'); await o.waitForSelector('#workspace:not([hidden])');
  await o.fill('#search', 'ALVITA'); await o.waitForTimeout(300); await o.fill('#title', 'Мой несохранённый заголовок'); await o.click('[data-lstatus=all]'); await o.fill('#stock-q', 'VELVET'); await o.waitForTimeout(400);
  const prod = await o.inputValue('#product');
  await o.reload(); await o.waitForSelector('#workspace:not([hidden])', { timeout: 15000 }); await o.waitForTimeout(1500);
  ok('кабинет: вход сохранился после перезагрузки', await o.isVisible('#workspace'));
  ok('кабинет: тот же товар и несохранённый текст', (await o.inputValue('#product')) === prod && (await o.inputValue('#title')) === 'Мой несохранённый заголовок', await o.textContent('#status'));
  ok('кабинет: поиск и вкладка заявок', (await o.inputValue('#search')) === 'ALVITA' && (await o.inputValue('#stock-q')) === 'VELVET' && (await o.getAttribute('[data-lstatus=all]', 'aria-selected')) === 'true');
  // closing the app: new tab in the same browser
  const o2 = await oc.newPage(); await o2.goto(B + '/owner.html'); await o2.waitForSelector('#workspace:not([hidden])', { timeout: 15000 }).catch(() => {});
  ok('кабинет: новая вкладка / повторный запуск без повторного входа', await o2.isVisible('#workspace'));
  await o2.click('#logout'); await o2.waitForTimeout(1200);
  ok('кабинет: «Выйти» действительно выходит', await o2.isVisible('#login') && !(await o2.evaluate(() => localStorage.getItem('mirazh-session'))));
  console.log('JS errors:', errs.length ? errs : 'none'); await b.close();
})().catch(e => { console.log('CRASH', e.message.split('\n')[0]); process.exit(1); });
