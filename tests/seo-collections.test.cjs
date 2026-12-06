'use strict';
const test = require('node:test');
const assert = require('node:assert');
const seo = require('../lib/seo.cjs');
const { effectivePricing } = require('../api/catalog.js');

test('collection guides: hub, one page per priced collection, sitemap, 404 for unknown', async () => {
  const hub = await seo.landing('kollekcii', effectivePricing, null, { phone: null });
  assert.match(hub, /<h1>Коллекции ковров<\/h1>/);
  assert.match(hub, /href="\/kovry\/kollekciya-viere\/"/);
  const viere = await seo.landing('kollekciya-viere', effectivePricing, null, { phone: '+7 978 000-00-00' });
  assert.match(viere, /<h1>Ковры VIERE<\/h1>/);
  assert.match(viere, /Высота ворса<\/td><td>11 мм/);
  assert.match(viere, /href="\/\?collection=VIERE#catalog"/);
  assert.match(viere, /rel="canonical" href="https:\/\/[^"]+\/kovry\/kollekciya-viere\/"/);
  assert.doesNotMatch(viere, /возврат|гарант/i);
  assert.equal(await seo.landing('kollekciya-nope', effectivePricing, null, {}), null);
  const map = await seo.sitemap(effectivePricing, null);
  assert.match(map, /\/kovry\/kollekcii\//);
  assert.match(map, /xmlns:image="http:\/\/www\.google\.com\/schemas\/sitemap-image\/1\.1"/);
  assert.ok((map.match(/kollekciya-/g) || []).length > 40);
  for (const slug of Object.keys(seo.LANDINGS)) {
    const html = await seo.landing(slug, effectivePricing, null, { phone: '+7 978 798-13-05', telegram: 'Kemal_Mark_X' });
    assert.ok(html, `landing ${slug} must render non-empty`);
    assert.match(html, /<h1>/);
    assert.match(html, new RegExp(`rel="canonical" href="https://[^"]+/kovry/${slug}/"`));
    assert.match(html, /href="\/catalog\//, `landing ${slug} should link to canonical /catalog/ product pages`);
    assert.match(html, /"@type":"FAQPage"/);
    assert.doesNotMatch(html, /возврат|гарант/i);
  }
  const llms = await seo.llmsTxt(effectivePricing, null, false);
  assert.match(llms, /# Kilim/);
  assert.match(llms, /https:\/\/kilim\.site\/kovry\/iranskie-kovry\//);
  const llmsFull = await seo.llmsTxt(effectivePricing, null, true);
  assert.ok(llmsFull.length > llms.length);
});
