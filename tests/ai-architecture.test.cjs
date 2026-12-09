'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
process.env.NODE_ENV = 'test';
const mem = newDb();
const { Pool } = mem.adapters.createPg();
global.__mirazhTestPool = new Pool();

const P = require('../assets/pricing.js');
const catalog = require('../data/catalog.json');
const specs = require('../data/collections.json');
const pricing = require('../data/pricing.json');
const ai = require('../lib/ai.cjs');
const tools = require('../lib/ai-tools.cjs');

const list = P.prepare(catalog, pricing, specs);
const effectivePricing = async () => pricing;

test('mandatory 9-turn buyer dialogue including stale tg-b state regression', async () => {
  const pool = await require('../lib/db.cjs').db();
  const chatKey = 'tg-b:regression-2106345410';
  const chat = await ai.loadChat(pool, chatKey);
  // Inject the exact stale preferences that broke 20:07 Telegram Business!
  chat.state.at = new Date(Date.now() - 3 * 86400000).toISOString();
  chat.state.prefs = { room: 'Гостиная', size: [2, 2.9], shape: 'прямоугольный', budget: 30000, colors: ['Бежевый'], design: 'Современный', country: 'Турция', segment: 'premium', material: 'шерст' };

  const ctx = { pool, channel: 'business', effectivePricing, stock: {}, contacts: { telegram: 'Kemal_Mark_X', phone: '+7 978 798-13-05' } };

  // Turn 1: Original failing prompt
  const t1 = await ai.answer('Здравствуйте! У меня гостиная 18 м², светло-бежевый диван, деревянный пол и кошка. Хочу современный ковёр, за которым легко ухаживать. Бюджет до 30 000 рублей. Что можете предложить?', chat, ctx);
  assert.ok(t1 && (t1.products || []).length >= 3, 'Turn 1 must return >=3 real carpets');
  assert.doesNotMatch(t1.reply, /ничего не нашлось/i);

  // Turn 2: Show 2nd closer
  const t2 = await ai.answer('Покажи второй поближе', chat, ctx);
  assert.ok(t2 && t2.reply.length > 30);

  // Turn 3: Cheaper
  const t3 = await ai.answer('А есть дешевле?', chat, ctx);
  assert.ok(t3 && t3.reply.length > 20);

  // Turn 4: Negation ("Только не бежевый")
  const t4 = await ai.answer('Только не бежевый', chat, ctx);
  assert.ok(t4 && t4.reply.length > 20);

  // Turn 5: Explicit size 2x3
  const t5 = await ai.answer('Мне нужен размер 2×3', chat, ctx);
  assert.ok(t5 && t5.reply.length > 20);

  // Turn 6: Compare 1st and 3rd
  const t6 = await ai.answer('Сравни первый и третий', chat, ctx);
  assert.ok(t6 && t6.reply.length > 20);

  // Turn 7: Allergy expert question
  const t7 = await ai.answer('А если у меня аллергия?', chat, ctx);
  assert.ok(t7 && t7.reply.length > 30);
  assert.equal(t7.handoff, false, 'Allergy is an expert question, not an owner escalation');

  // Turn 8: Delivery cost
  const t8 = await ai.answer('Сколько будет стоить доставка?', chat, ctx);
  assert.ok(t8 && /МКАД|СДЭК|доставк/i.test(t8.reply));

  // Turn 9: Order intent
  const t9 = await ai.answer('Хочу заказать', chat, ctx);
  assert.ok(t9 && t9.reply.length > 20);
});

test('server-validated agent tools: search, details, compare, delivery, knowledge, escalate', async () => {
  const env = { list, stock: {}, api: ai, siteUrl: 'https://kilim.site' };

  const s1 = await tools.executeTool('search_catalog', { query: 'Гостиная 18 м², светло-бежевый диван, кошка, современный, короткий ворс, бюджет до 30000', limit: 6 }, env);
  assert.ok(s1.count >= 3);
  assert.ok(s1.items.every(x => x.url.startsWith('https://kilim.site/catalog/')));

  const s2 = await tools.executeTool('search_catalog', { query: 'Ковёр 2x3 до 30000', avoidColors: ['Бежевый'], limit: 4 }, env);
  assert.ok(s2.count >= 1);

  const det = await tools.executeTool('get_product_details', { productId: s1.items[0].id }, env);
  assert.equal(det.id, s1.items[0].id);
  assert.ok(det.sizes.length >= 1);

  const cmp = await tools.executeTool('compare_products', { productIds: [s1.items[0].id, s1.items[1].id] }, env);
  assert.equal(cmp.comparison.length, 2);

  const deliv = await tools.executeTool('calculate_delivery', { city: 'Москва', orderTotal: 25000 }, env);
  assert.match(deliv.delivery, /бесплатно/i);

  const kn = await tools.executeTool('search_knowledge', { query: 'аллергия и кошка, какой ворс выбрать' }, env);
  assert.ok(kn.answers.length >= 1);

  const esc = await tools.executeTool('escalate_owner', { reason: 'discount', summary: 'Просит 20% скидку' }, env);
  assert.equal(esc.accepted, true);
});

test('100 diverse commercial queries never return empty on valid catalog searches', () => {
  const rooms = ['в гостиную', 'в спальню', 'в детскую', 'в прихожую', 'в зал'];
  const sizes = ['2×3 м', '1,6×2,3 м', '2,4×3,4 м', '3×4 м', ''];
  const budgets = ['до 15000', 'до 25000', 'до 30000', 'до 50000'];
  const styles = ['современный', 'классический', 'короткий ворс', 'дома кошка'];
  let checked = 0;
  for (const r of rooms) {
    for (const s of sizes) {
      for (const b of budgets) {
        const st = styles[checked % styles.length];
        const q = `Нужен ковёр ${r} ${s} ${st} ${b} ₽, бежевый диван`.trim();
        const found = ai.relevant(list, ai.norm(q), {}, 4);
        assert.ok(found.length >= 1, `Expected >=1 match for: ${q}`);
        checked++;
      }
    }
  }
  assert.equal(checked, 100);
});

test('full 16-defect Section-1 dialogue sequentially without memory reset: 0 budget/exclusion/handoff violations', async () => {
  const pool = await require('../lib/db.cjs').db();
  const byId = new Map(list.map(p => [p.id, p]));
  const chat = await ai.loadChat(pool, 'tg-b:sec1-16-defects');
  const ctx = { pool, channel: 'business', effectivePricing, stock: {}, contacts: { telegram: 'Kemal_Mark_X', phone: '+7 978 798-13-05' } };

  // 1. Ask for 3 carpets (not 6!)
  const r1 = await ai.answer('Подбери три современных ковра в гостиную 18 м² до 25 000 рублей, дома кошка', chat, ctx);
  assert.equal((r1.products || []).length, 3, 'Defect 1: requested 3 carpets must return 3');
  assert.equal(r1.handoff, false);

  // 2. Ask for second option darker & cheaper -> NO owner escalation!
  const r2 = await ai.answer('Хочу второй вариант темнее и дешевле', chat, ctx);
  assert.equal(r2.handoff, false, 'Defect 3: cheaper is selection refinement, not discount escalation');

  // 3. Compare materials, density and pile of 1st and 2nd
  const r3 = await ai.answer('Сравни материалы, плотность и ворс первого и второго', chat, ctx);
  assert.match(r3.reply, /Сравнение выбранных моделей/, 'Defect 4: real comparison of shown models');
  assert.equal(r3.handoff, false);

  // 4. Exclude beige, grey, and wool -> 0 beige/grey/wool carpets, 0 over budget 25000!
  const r4 = await ai.answer('Без бежевого и серого, шерсть не рассматриваю, бюджет 25 000 ₽', chat, ctx);
  for (const id of (r4.products || [])) {
    const p = byId.get(id);
    assert.ok(p);
    assert.doesNotMatch(`${p.name} ${(p.colors || []).join(' ')}`, /beige|cream|grey|gray|бежев|серый/i, `Defect 5: forbidden colour leaked: ${p.name}`);
    assert.doesNotMatch(String((p.specs && p.specs.material) || p.material || ''), /шерст/i, `Defect 5: forbidden wool leaked: ${p.name}`);
    assert.ok(p.sizes.some(s => s.retailPrice && s.retailPrice <= 25000), `Defect 6: over budget leaked: ${p.name}`);
  }

  // 5. Ask about 5 materials -> compares all 5 materials, not countries!
  const r5 = await ai.answer('Чем отличаются шерсть, акрил, вискоза, полиэстер и полипропилен?', chat, ctx);
  assert.match(r5.reply, /Шерсть/);
  assert.match(r5.reply, /Акрил/);
  assert.match(r5.reply, /Вискоза/);
  assert.match(r5.reply, /Полиэстер/);
  assert.match(r5.reply, /Полипропилен/);

  // 6. Sofa 280 cm & table 110x60 cm -> recommends 2,4x3,4 / 2x3, NOT 0,8x1,5!
  const r6 = await ai.answer('У меня диван 280 см и журнальный столик 110×60 см, какой размер ковра подойдёт?', chat, ctx);
  assert.match(r6.reply, /2,4×3,4|2×3/, 'Defect 9: must calculate proper sofa carpet size');
  assert.doesNotMatch(r6.reply, /0,8x1,5/);

  // 7. Ask pros/cons of shown carpets
  const r7 = await ai.answer('Назови недостатки этих ковров', chat, ctx);
  assert.match(r7.reply, /нюансы|плюсы/i, 'Defect 10: real pros/cons');

  // 8. Switch to Bedroom with budget 15 000 ₽ -> independent context, all <= 15000!
  const r8 = await ai.answer('Теперь отдельно подбери ковёр в спальню, бюджет до 15 000 рублей', chat, ctx);
  assert.ok((r8.products || []).length >= 1, 'Defect 12: bedroom selection must find items');
  for (const id of (r8.products || [])) {
    const p = byId.get(id);
    assert.ok(p.sizes.some(s => s.retailPrice && s.retailPrice <= 15000), `Defect 12: bedroom over 15000: ${p.name}`);
  }

  // 9. Return to Living Room -> restores Living Room context!
  const r9 = await ai.answer('Вернёмся к гостиной — посчитай стоимость квадратного метра', chat, ctx);
  assert.match(r9.reply, /₽\/м²|квадратн/i, 'Defect 13 & 14: price per m2 on restored living room');

  // 10. Packaging & hypothetical damage -> NO complaint escalation!
  const r10 = await ai.answer('Как упаковываете при доставке и что делать, если ковёр повредится в пути?', chat, ctx);
  assert.equal(r10.handoff, false, 'Defect 15: hypothetical shipping damage must not escalate as complaint');
  assert.match(r10.reply, /упаков|плёнк/i);

  // 11. Pick one optimal carpet
  const r11 = await ai.answer('Выбери один оптимальный ковёр в гостиную до 25 000 ₽', chat, ctx);
  assert.equal((r11.products || []).length, 1, 'Defect 16: pick 1 optimal carpet');
});


test('14 typed Function Calling tools + strict shown-card reference resolution', async () => {
  const TOOLS = require('../lib/ai-tools.cjs');
  const S = require('../lib/sales.cjs');
  const ENG = require('../lib/ai-engine.cjs');
  const expectedTools = [
    'search_catalog', 'get_product_details', 'get_variant_price', 'check_stock',
    'get_product_photos', 'compare_products', 'calculate_price', 'calculate_dimensions',
    'get_delivery_rules', 'get_payment_rules', 'get_customer_context',
    'update_customer_context', 'create_order_draft', 'request_owner_confirmation'
  ];
  const actualNames = TOOLS.TOOL_DEFS.map(t => t.function.name);
  assert.deepEqual(actualNames, expectedTools);

  const P = require('../assets/pricing.js');
  const list = P.prepare(require('../data/catalog.json'), require('../data/pricing.json'), require('../data/collections.json'));
  const byId = new Map(list.map(p => [p.id, p]));
  const sample3 = list.slice(0, 3);
  const bedroom2 = list.slice(3, 5);
  const state = {
    prefs: { room: 'Гостиная', budget: 35000 },
    batch: sample3.map(p => p.id),
    shown: [...sample3.map(p => p.id), ...bedroom2.map(p => p.id)],
    likedId: sample3[1].id,
    focus: { id: sample3[1].id, size: '' },
    contexts: { 'Спальня': { prefs: { room: 'Спальня' }, batch: bedroom2.map(p => p.id) } }
  };

  assert.equal(S.pickRef('покажи второй вариант подробнее', state, byId, {}).id, sample3[1].id);
  assert.equal(S.pickRef('а последний сколько стоит?', state, byId, {}).id, sample3[2].id);
  assert.equal(S.pickRef('вернёмся к тому, что понравился', state, byId, {}).id, sample3[1].id);
  assert.equal(S.pickRef('первый для спальни покажи', state, byId, { room: 'Спальня' }).id, bedroom2[0].id);
  assert.deepEqual(ENG.extractReferences('сравни первый и последний', 3), [1, 3]);

  const trace = { calls: [] };
  const env = { list, stock: {}, api: { relevant: ai.relevant, norm: ai.norm }, siteUrl: 'https://kilim.site', state, byId, trace };
  assert.equal((await TOOLS.executeTool('get_variant_price', { productId: sample3[0].id }, env)).id, sample3[0].id);
  assert.equal((await TOOLS.executeTool('check_stock', { productId: sample3[0].id }, env)).id, sample3[0].id);
  assert.equal((await TOOLS.executeTool('get_product_photos', { productId: sample3[0].id }, env)).id, sample3[0].id);
  assert.equal((await TOOLS.executeTool('calculate_price', { widthM: 2, lengthM: 3, pricePerM2: 3500 }, env)).areaM2, 6);
  assert.ok((await TOOLS.executeTool('calculate_dimensions', { sofaWidthM: 2.4 }, env)).recommendations.length >= 1);
  assert.equal((await TOOLS.executeTool('get_payment_rules', { city: 'Казань' }, env)).onlinePaymentOnSite, false);
  assert.equal((await TOOLS.executeTool('get_customer_context', {}, env)).likedProduct.id, sample3[1].id);
  assert.equal((await TOOLS.executeTool('update_customer_context', { budget: 28000 }, env)).updated, true);
  assert.equal((await TOOLS.executeTool('create_order_draft', { productId: sample3[0].id, qty: 1 }, env)).created, true);
  assert.equal((await TOOLS.executeTool('request_owner_confirmation', { reason: 'discount', summary: 'Просит скидку 10%' }, env)).accepted, true);
  const cmp = await TOOLS.executeTool('compare_products', { productIds: [sample3[0].id, sample3[2].id] }, env);
  assert.equal(cmp.doNotReplaceBatch, true);
  assert.equal(cmp.comparison.length, 2);
  assert.deepEqual(trace.comparedIds, [sample3[0].id, sample3[2].id]);
});
