'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const href = 'https://www.instagram.com/getbyteup.ai/';
const paths = ['/', '/reviews', '/kovry/kollekcii/', '/kovry/kollekciya-viere/', '/kovry/iranskie-kovry/', '/catalog/kovry-opt-48492/', '/order.html', '/payment.html'];
(async () => {
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  try {
    for (const width of [320,390,1440]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: width === 390 ? 'dark' : 'light' });
      await context.route(href, route => route.fulfill({ status: 200, body: 'External navigation verified' }));
      for (const path of paths) {
        const page = await context.newPage();
        const res = await page.goto('http://127.0.0.1:4180' + path, { waitUntil: 'domcontentloaded' });
        assert.equal(res.status(), 200, path);
        const credit = page.locator('footer .developer-credit');
        assert.equal(await credit.count(), 1, path);
        assert.equal((await credit.textContent()).trim(), 'Designed & developed by ByteUp \u2197');
        const link = credit.locator('a');
        assert.equal(await link.getAttribute('href'), href);
        assert.equal(await link.getAttribute('target'), '_blank');
        assert.match(await link.getAttribute('rel'), /noopener noreferrer/);
        await credit.scrollIntoViewIfNeeded();
        const layout = await credit.evaluate(el => {
          const box = el.getBoundingClientRect();const link = el.querySelector('a').getBoundingClientRect();
          return { size: getComputedStyle(el).fontSize, left: box.left, right: box.right, linkLeft: link.left, linkRight: link.right, viewport: innerWidth, height: box.height };
        });
        assert.equal(layout.size, '12px', path);
        assert.ok(layout.left >= 0 && layout.right <= layout.viewport + 1 && layout.linkLeft >= 0 && layout.linkRight <= layout.viewport + 1 && layout.height > 0, `${path} overflow at ${width}: ${JSON.stringify(layout)}`);
        if (path === '/' && width === 1440) {
          const popupPromise = context.waitForEvent('page');await link.click();const popup = await popupPromise;await popup.waitForURL(href);assert.equal(popup.url(), href);await popup.close();
        }
        await page.close();console.log(`PASS ${width}px ${path}`);
      }
      await context.close();
    }
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
