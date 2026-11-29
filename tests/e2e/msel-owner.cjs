const { chromium } = require('playwright');
(async () => { const b = await chromium.launch(); const o = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage(); const errs = []; o.on('pageerror', e => errs.push(e.message)); o.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
 await o.goto('http://localhost:4180/owner.html'); await o.click('.auth-key summary'); await o.fill('#key', 'local-e2e-only'); await o.click('#login-form button'); await o.waitForSelector('#workspace:not([hidden])'); await o.waitForTimeout(1500);
 console.log('owner enhanced', await o.locator('.msel').count());
 await o.fill('#stock-q', 'ALVITA'); await o.waitForTimeout(600); await o.locator('#stock-results button').first().click(); await o.waitForTimeout(600);
 const btn = o.locator('#stock-editor .msel-btn').first(); await btn.scrollIntoViewIfNeeded(); await btn.click(); await o.waitForTimeout(300);
 await o.screenshot({ path: process.argv[2] + '/msel-owner.png' });
 console.log('errors', errs.length ? errs : 'none'); await b.close(); })();
