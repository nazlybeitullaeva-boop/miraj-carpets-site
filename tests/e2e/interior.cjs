const { chromium, devices } = require('playwright');
const assert = require('node:assert/strict');
const sharp = require('sharp');

const base = 'http://localhost:4180';
(async () => {
  const browser = await chromium.launch();
  try {
    const probe = await browser.newPage();
    await probe.goto(base);
    const card = probe.locator('.rug-card').first();
    await card.waitFor();
    const id = await card.getAttribute('data-id');
    const productId = id.replace(/-(oval|round|runner|square)$/, '');
    await probe.close();

    const image = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#8a3b2a' } }).jpeg().toBuffer();
    const response = await fetch(base + '/api/catalog', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local-e2e-only' },
      body: JSON.stringify({ action: 'photo-add', productId, label: 'Интерьер: проверено', data: 'data:image/jpeg;base64,' + image.toString('base64') })
    });
    assert.equal(response.status, 200, await response.text());

    for (const options of [{ viewport: { width: 1440, height: 900 } }, devices['iPhone 13']]) {
      const context = await browser.newContext(options);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(base + '/');
      await page.locator('.rug-card[data-id=' + JSON.stringify(id) + ']').first().evaluate(card => card.click());
      const modal = page.locator('#product-modal:not(.hidden)');
      await modal.getByRole('heading', { name: 'Основные фотографии' }).waitFor();
      const interior = modal.getByRole('heading', { name: 'В интерьере', exact: true }).locator('..');
      await interior.waitFor();
      assert.equal(await interior.locator('img').count(), 1);
      const photo = interior.locator('img');
      await photo.scrollIntoViewIfNeeded();
      await photo.evaluate(img => img.decode());
      assert.equal(await photo.evaluate(img => img.naturalWidth), 400);
      await interior.locator('button').click();
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('OK: отдельная галерея и один интерьер на ПК и телефоне');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
