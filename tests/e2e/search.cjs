// Catalog search understands how buyers type: colour + «2 на 3» + «до 20 тысяч», filler words ignored.
const { chromium, devices } = require('playwright');
(async () => { const b = await chromium.launch(); let fail = 0; const ok = (name, cond, info = '') => { console.log((cond ? 'OK   ' : 'FAIL ') + name, info); if (!cond) fail++; };
  const p = await (await b.newContext(devices['iPhone 13'])).newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://localhost:4180/'); await p.waitForFunction(() => document.querySelectorAll('#catalog-grid article').length > 0);
  const r = await p.evaluate(() => { const q = 'Нужен бежевый ковёр 2 на 3 до 20 тысяч'; const f = PRODUCTS.filter(x => matchesQuery(x, q));
    return { n: f.length, bad: f.filter(x => !(x.colors || []).includes('Бежевый') || !x.sizes.some(s => /^2x(2[,.]9|3)/.test(s.label) && s.retailPrice <= 20000)).length,
      blue: PRODUCTS.filter(x => matchesQuery(x, 'синий до 15000')).length, art: PRODUCTS.filter(x => matchesQuery(x, 'ALVITA')).length }; });
  ok('natural phrase finds carpets', r.n > 10, r.n); ok('every result is beige with 2x3 within the budget', r.bad === 0, r.bad);
  ok('colour + budget', r.blue > 10, r.blue); ok('collection name still works', r.art > 0, r.art);
  await p.evaluate(() => { const i = document.getElementById('mobile-search'); i.value = 'бежевый 2 на 3 до 20 тысяч'; i.dispatchEvent(new Event('input')); }); await p.waitForTimeout(600);
  const prices = await p.$$eval('#catalog-grid article', a => a.slice(0, 6).map(x => (x.innerText.match(/([\d\s ]+) ₽ за ([^\n]+)/) || []).slice(1, 3)));
  ok('cards show the price of the searched size', prices.length > 0 && prices.every(([pr, sz]) => /200×(290|295|300)|290×200|300×200/.test(sz || '') && Number(String(pr).replace(/\D/g, '')) <= 20000), JSON.stringify(prices.slice(0, 2)));
  console.log('JS errors:', errs.length ? errs : 'none'); await b.close(); process.exit(fail ? 1 : 0); })();
