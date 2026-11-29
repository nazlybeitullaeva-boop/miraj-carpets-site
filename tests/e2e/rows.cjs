const { chromium, devices } = require('playwright');
(async () => { const b = await chromium.launch();
 for (const [n, ctx] of [['1920', { viewport: { width: 1920, height: 1000 } }], ['1366', { viewport: { width: 1366, height: 900 } }], ['820', { viewport: { width: 820, height: 1100 } }], ['phone', devices['iPhone 13']]]) {
  const p = await (await b.newContext(ctx)).newPage(); await p.goto('http://localhost:4180/'); await p.waitForSelector('.rug-card'); await p.waitForTimeout(500);
  const r = await p.evaluate(() => { const g = document.getElementById('catalog-grid'); const cols = getComputedStyle(g).gridTemplateColumns.split(' ').length; const n = g.querySelectorAll('.rug-card').length; return { cols, n, full: n % cols === 0 }; });
  await p.click('#catalog-more'); await p.waitForTimeout(400);
  const r2 = await p.evaluate(() => { const g = document.getElementById('catalog-grid'); return g.querySelectorAll('.rug-card').length; });
  console.log(n, JSON.stringify(r), 'after more', r2, r2 % r.cols === 0);
 } await b.close(); })();
