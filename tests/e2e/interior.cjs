const { chromium, devices } = require('playwright'); const fs = require('fs');
const B = 'http://localhost:4180';
(async () => {
  const b = await chromium.launch(); const p = await (await b.newContext({ ...devices['iPhone 13'] })).newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(B + '/'); await p.waitForSelector('.rug-card');
  const id = await p.getAttribute('.rug-card', 'data-id');
  const img = 'data:image/jpeg;base64,' + fs.readFileSync(require('path').join(__dirname, '../../assets/gemini/photo-001.jpg')).toString('base64');
  const r = await fetch(B + '/api/catalog', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local-e2e-only' }, body: JSON.stringify({ action: 'photo-add', productId: id.replace(/-(oval|round|runner|square)$/, ''), label: 'Интерьер: гостиная', data: img }) });
  console.log('photo-add', r.status);
  await p.reload(); await p.waitForSelector('.rug-card'); await p.waitForTimeout(800);
  console.log('card badge:', await p.locator('.rug-card').first().locator('text=В интерьере').count());
  await p.locator('.rug-card').first().click(); await p.waitForSelector('#product-modal:not(.hidden)'); await p.waitForTimeout(500);
  console.log('modal button:', await p.isVisible('#pm-interior'));
  await p.click('#pm-interior'); await p.waitForTimeout(500);
  console.log('after click label:', await p.locator('#pm-swipe-area span', { hasText: 'визуализация' }).textContent());
  await p.screenshot({ path: process.argv[2] + '/interior-modal.png' });
  console.log('errors', errs.length ? errs : 'none'); await b.close();
})();
