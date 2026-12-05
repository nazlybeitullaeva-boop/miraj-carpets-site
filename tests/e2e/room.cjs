// «Примерить в моей комнате»: button in the carpet card, photo upload, result and «До» switch (AI answer is stubbed).
const { chromium, devices } = require('playwright'); const path = require('path');
const B = 'http://localhost:4180';
(async () => {
  const out = process.argv[2]; const b = await chromium.launch(); const errs = [];
  for (const [name, opts] of [['phone', devices['iPhone 13']], ['desktop', { viewport: { width: 1440, height: 900 } }]]) {
    const p = await (await b.newContext(opts)).newPage(); p.on('pageerror', e => errs.push(e.message));
    let sent = null;
    await p.route('**/api/catalog', async route => {
      const req = route.request();
      if (req.method() === 'GET') { const r = await route.fetch(); return route.fulfill({ response: r, json: { ...(await r.json()), roomPreview: true } }); }
      const body = req.postDataJSON() || {};
      if (body.action !== 'room-preview') return route.continue();
      sent = body; await new Promise(r => setTimeout(r, 400));
      return route.fulfill({ json: { image: 'data:image/jpeg;base64,' + require('fs').readFileSync(path.join(__dirname, '../../assets/gemini/photo-002.jpg')).toString('base64') } });
    });
    await p.goto(B + '/'); await p.waitForSelector('.rug-card');
    await p.locator('.rug-card').first().click(); await p.waitForSelector('#product-modal:not(.hidden)');
    const btn = await p.isVisible('#pm-room-preview'); console.log(name, 'button in card:', btn ? 'OK' : 'FAIL');
    await p.click('#pm-room-preview'); await p.waitForSelector('#room-modal:not(.hidden)');
    console.log(name, 'generate disabled before photo:', await p.isDisabled('#room-generate') ? 'OK' : 'FAIL');
    await p.setInputFiles('#room-file', path.join(__dirname, '../../assets/hero-living-room.png')); await p.waitForSelector('#room-before:not(.hidden)');
    console.log(name, 'disabled without consent:', await p.isDisabled('#room-generate') ? 'OK' : 'FAIL');
    await p.check('#room-consent'); await p.click('#room-generate'); await p.waitForSelector('#room-after:not(.hidden)', { timeout: 10000 });
    console.log(name, 'request:', sent && /^data:image\/jpeg;base64,/.test(sent.image) && sent.productId && sent.size ? 'OK' : 'FAIL', sent && sent.productId, sent && sent.size, Math.round(((sent && sent.image.length) || 0) / 1024) + ' KB');
    console.log(name, 'download link:', await p.isVisible('#room-download') ? 'OK' : 'FAIL');
    await p.screenshot({ path: out + '/room-' + name + '.png' });
    await p.click('[data-room-view="before"]'); console.log(name, 'before view:', await p.isVisible('#room-before') ? 'OK' : 'FAIL');
    await p.keyboard.press('Escape'); console.log(name, 'escape closes only the try-on:', await p.isHidden('#room-modal') && await p.isVisible('#product-modal') ? 'OK' : 'FAIL');
    await p.unroute('**/api/catalog');
  }
  // The entry stays visible; an unconfigured service is explained inside the dialog.
  const p = await (await b.newContext()).newPage(); await p.goto(B + '/'); await p.waitForSelector('.rug-card');
  await p.locator('.rug-card').first().click(); await p.waitForSelector('#product-modal:not(.hidden)');
  await p.click('#pm-room-preview');
  console.log('unconfigured service explained:', await p.isVisible('#room-error') && await p.isDisabled('#room-generate') ? 'OK' : 'FAIL');
  console.log('errors', errs.length ? errs : 'none'); await b.close();
})();
