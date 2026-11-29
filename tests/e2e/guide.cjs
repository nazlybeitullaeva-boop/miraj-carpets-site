const { chromium, devices } = require('playwright');
(async () => { const b = await chromium.launch(); const S = process.argv[2];
 const p = await (await b.newContext(devices['iPhone 13'])).newPage(); const errs=[]; p.on('pageerror', e => errs.push(e.message));
 await p.goto('http://localhost:4180/kovry/kollekciya-viere/'); await p.waitForTimeout(1500); await p.screenshot({ path: S + '/guide-phone.png' });
 await p.click('a.cta'); await p.waitForSelector('.rug-card'); await p.waitForTimeout(1200);
 console.log('filter:', await p.inputValue('#filter-collection'), await p.textContent('#catalog-count'), 'url:', p.url(), 'errs', errs);
 await b.close(); })();
