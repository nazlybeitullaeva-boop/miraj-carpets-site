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

test('server-validated agent tools: search, details, compare, delivery, knowledge, escalate', () => {
  const env = { list, stock: {}, api: ai, siteUrl: 'https://kilim.site' };

  const s1 = tools.executeTool('search_catalog', { query: 'Гостиная 18 м², светло-бежевый диван, кошка, современный, короткий ворс, бюджет до 30000', limit: 6 }, env);
  assert.ok(s1.count >= 3);
  assert.ok(s1.items.every(x => x.url.startsWith('https://kilim.site/catalog/')));

  const s2 = tools.executeTool('search_catalog', { query: 'Ковёр 2x3 до 30000', avoidColors: ['Бежевый'], limit: 4 }, env);
  assert.ok(s2.count >= 1);

  const det = tools.executeTool('get_product_details', { productId: s1.items[0].id }, env);
  assert.equal(det.id, s1.items[0].id);
  assert.ok(det.sizes.length >= 1);

  const cmp = tools.executeTool('compare_products', { productIds: [s1.items[0].id, s1.items[1].id] }, env);
  assert.equal(cmp.comparison.length, 2);

  const deliv = tools.executeTool('calculate_delivery', { city: 'Москва', orderTotal: 25000 }, env);
  assert.match(deliv.delivery, /бесплатно/i);

  const kn = tools.executeTool('search_knowledge', { query: 'аллергия и кошка, какой ворс выбрать' }, env);
  assert.ok(kn.answers.length >= 1);

  const esc = tools.executeTool('escalate_owner', { reason: 'discount', summary: 'Просит 20% скидку' }, env);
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
