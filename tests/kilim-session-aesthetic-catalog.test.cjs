'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../assets/pricing.js');
const catalog = require('../data/catalog.json');
const pricing = require('../data/pricing.json');
const specs = require('../data/collections.json');
const ENG = require('../lib/ai-engine.cjs');
const AI = require('../lib/ai.cjs');
const S = require('../lib/sales.cjs');

const FULL_LIST = P.prepare(catalog, pricing, specs).filter(x => x.minPrice);

const mockPool = () => ({
  async query(sql) {
    if (/mirazh_kb|mirazh_leads|mirazh_ai_cache|mirazh_settings/i.test(sql)) return { rows: [] };
    return { rows: [] };
  }
});

const baseCtx = () => ({
  pool: mockPool(),
  effectivePricing: async () => pricing,
  stock: {},
  rules: S.normalizeRules(null),
  channel: 'bot',
  siteUrl: 'https://kilim.site',
  limit: async () => {},
  contacts: {}
});

test('Task 1: Real failure 08.12.2026 11:36 MSK starts a fresh session without leaking old params', async () => {
  const threeHoursAgo = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
  const chat = {
    key: 'tg:regression-1136',
    history: [
      { role: 'user', text: 'Нужен терракотовый классический ковёр 2 на 3 до 35000 в гостиную', at: threeHoursAgo },
      { role: 'assistant', text: 'Вот варианты...', at: threeHoursAgo }
    ],
    state: {
      purchaseSessionId: 'ps-old-session',
      stage: 'selection',
      prefs: { budget: 35000, size: [2, 3], colors: ['Терракотовый'], design: 'Классический', room: 'Гостиная' },
      batch: ['kovry-opt-48493'],
      shown: ['kovry-opt-48493'],
      rejected: [],
      focus: null,
      at: threeHoursAgo
    }
  };
  const msg = 'Здравствуйте! Хочу купить красивый ковёр, но никак не могу определиться с выбором. Поможете?';
  const res = await AI.answer(msg, chat, baseCtx());

  assert.equal(res.handoff, false);
  assert.ok(!/35\s*000|2[x×]3|терракот|классич/i.test(res.reply), 'Must NOT leak old budget/size/color/design: ' + res.reply);
  assert.equal(chat.state.prefs.budget, undefined, 'Old budget must be cleared');
  assert.equal(chat.state.prefs.size, undefined, 'Old size must be cleared');
  assert.equal(chat.state.prefs.colors, undefined, 'Old colors must be cleared');
  assert.equal(chat.state.prefs.design, undefined, 'Old design must be cleared');
  assert.equal(chat.state.batch.length, 0, 'Old batch must be cleared');
  assert.ok(Array.isArray(chat.state.archivedSessions) && chat.state.archivedSessions.length === 1, 'Old session must be preserved in archivedSessions long-term memory');
  assert.equal(chat.state.archivedSessions[0].prefs.budget, 35000);
});

test('Task 1: Ambiguous greeting after long pause asks whether new or previous purchase', async () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const chat = {
    key: 'tg:regression-ambiguous',
    history: [{ role: 'user', text: 'Ищу синий ковёр 2 на 3 до 25000', at: twoHoursAgo }],
    state: {
      purchaseSessionId: 'ps-prev-2',
      stage: 'selection',
      prefs: { budget: 25000, size: [2, 3], colors: ['Синий'] },
      batch: ['kovry-opt-48496'],
      at: twoHoursAgo
    }
  };
  const res1 = await AI.answer('Здравствуйте, вы на связи?', chat, baseCtx());
  assert.match(res1.reply, /новый подбор|продолжим предыдущий/i);
  assert.equal(chat.state.pendingSessionConfirm, true);

  // User chooses new purchase -> archives old, starts fresh
  const res2 = await AI.answer('Новый подбор', chat, baseCtx());
  assert.equal(chat.state.pendingSessionConfirm, false);
  assert.equal(chat.state.prefs.budget, undefined);
  assert.equal(chat.state.archivedSessions.length, 1);
  assert.match(res2.reply, /комнат/i);
});

test('Task 1: Explicit continuation preserves prior session parameters', () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const res = ENG.classifySessionIntent('здравствуйте продолжим предыдущий подбор покажите еще варианты', {
    state: { stage: 'selection', prefs: { budget: 25000, size: [2, 3] }, batch: ['x'], at: twoHoursAgo },
    chat: { history: [{ role: 'user', text: '2x3', at: twoHoursAgo }] },
    pqNow: {},
    sig: k => k === 'more'
  });
  assert.equal(res.kind, 'continue');
  assert.equal(res.returning, true);
});

test('Task 2: Wine carpet with central medallion NEVER substitutes cream/beige and flags compromises honestly', () => {
  const neg = ENG.extractNegations('Хочу тёплый благородный винный ковёр с центральным медальоном 2 на 3 до 40000');
  assert.equal(neg.warmPalette, false, 'Specific wine shade must NOT be hijacked by generic warmPalette');

  const aes = ENG.extractAestheticPrefs('Хочу винный ковёр с центральным медальоном 2 на 3 до 40000');
  assert.ok(aes.specificShades.includes('wine_bordo'));
  assert.equal(aes.wantMedallion, true);
  assert.equal(aes.wantSaturation, 'rich');

  const { results, diagnostics } = ENG.rankCandidatesWithDiagnostics(FULL_LIST, {
    budget: 40000,
    size: [2, 3],
    wantColors: ['Красный'],
    wantShades: aes.specificShades,
    wantMedallion: aes.wantMedallion,
    ornamentType: aes.ornamentType,
    wantSaturation: aes.wantSaturation,
    warmPalette: false,
    limit: 6
  });

  assert.ok(results.length > 0, 'Must find red/marsala candidates in 2x3 up to 40000');
  for (const r of results) {
    assert.ok(r.product.colors.includes('Красный'), `Every candidate must be Красный, got ${r.product.name} (${r.product.colors})`);
    assert.equal(r.medallionUnverified, true, 'Must honestly flag that medallion metadata is not in catalog');
  }
  const deco = results.find(r => /DECO 29004A RED-RED/i.test(r.product.name));
  assert.ok(deco, 'DECO 29004A RED-RED must be found in 2x3 up to 40000');
  assert.equal(deco.shadeCompromise, true, 'Plain RED must be flagged as shade compromise vs wine_bordo');
  const marsela = results.find(r => /MARSELA/i.test(r.product.name));
  if (marsela) {
    assert.equal(marsela.shadeCompromise, false, 'MARSELA matches wine_bordo shade directly');
  }
  assert.ok(diagnostics.totalCatalog > 1000);
  assert.ok(diagnostics.afterColorFilter >= 20);
});

test('Task 3: Catalog search completeness finds DECO 29004A RED-RED, AMANA 4285A RED-RED, AMANA 5407A RED-CREAM', () => {
  // 1. Exact 2x3 red search finds DECO 29004A RED-RED
  const exact2x3 = ENG.rankCandidatesWithDiagnostics(FULL_LIST, {
    size: [2, 3],
    budget: 45000,
    wantColors: ['Красный'],
    limit: 20
  });
  assert.ok(exact2x3.results.some(r => /DECO 29004A RED-RED/i.test(r.product.name)), 'DECO 29004A RED-RED must be found for 2x3');
  // Diagnostics must explain why AMANA 4285A RED-RED (sizes: 3x4, 0.8x1.5 rect; 1.5x2.3 oval) was excluded under strict 2x3
  const amanaExcl = exact2x3.diagnostics.excludedSamples.find(e => /AMANA 4285A RED-RED/i.test(e.name));
  assert.ok(amanaExcl && /size_mismatch/.test(amanaExcl.reason), 'Diagnostics must record size_mismatch for AMANA 4285A RED-RED');

  // 2. When buyer allows changing size (allowSizeFlex + allowShapeFlex), AMANA 4285A RED-RED & AMANA 5407A RED-CREAM are found!
  const flex = ENG.rankCandidatesWithDiagnostics(FULL_LIST, {
    size: [2, 3],
    budget: 45000,
    wantColors: ['Красный'],
    allowSizeFlex: true,
    allowShapeFlex: true,
    limit: 30
  });
  const names = flex.results.map(r => r.product.name);
  assert.ok(names.some(n => /DECO 29004A RED-RED/i.test(n)), 'DECO 29004A RED-RED present with size flex');
  assert.ok(names.some(n => /AMANA 4285A RED-RED/i.test(n)), 'AMANA 4285A RED-RED present with size flex');
  assert.ok(names.some(n => /AMANA 5407A RED-CREAM/i.test(n)), 'AMANA 5407A RED-CREAM present with size flex');
});

test('Task 3: All 13 storefront color categories are synchronized and searchable', () => {
  const storefrontColors = ['Бежевый', 'Серый', 'Белый', 'Синий', 'Зелёный', 'Коричневый', 'Терракотовый', 'Золотой', 'Красный', 'Розовый', 'Фиолетовый', 'Чёрный', 'Разноцветный'];
  for (const color of storefrontColors) {
    const siteMatches = FULL_LIST.filter(p => (p.colors || []).includes(color) && (p.photos || []).some(ph => ph && ph.src && !ph.src.includes('photo-unavailable')));
    const aiMatches = ENG.rankCandidates(FULL_LIST, { wantColors: [color], allowShapeFlex: true, limit: 5 });
    assert.ok(siteMatches.length > 0, `Storefront should have items for ${color}`);
    assert.ok(aiMatches.length > 0, `AI engine must find items for ${color}`);
    for (const r of aiMatches) {
      assert.ok(r.product.colors.includes(color) || ENG.EN_COLOR_RE[color].test(r.product.name), `Result ${r.product.name} must match ${color}`);
    }
  }
});

test('Task 3: Delegated choice ("любой, максимально близкий к моим требованиям") selects products directly without re-asking', async () => {
  const chat = {
    key: 'tg:regression-delegated',
    history: [
      { role: 'user', text: 'Ищу винный ковёр 2 на 3 до 35000' }
    ],
    state: {
      purchaseSessionId: 'ps-del',
      stage: 'needs',
      prefs: { colors: ['Красный'], specificShades: ['wine_bordo'], size: [2, 3], budget: 35000 },
      batch: [],
      shown: [],
      rejected: []
    }
  };
  const res = await AI.answer('Подберите любой, максимально близкий к моим требованиям', chat, baseCtx());
  assert.ok(res.products && res.products.length > 0, 'Delegated choice must return products immediately, got: ' + res.reply);
  for (const id of res.products) {
    const p = FULL_LIST.find(x => x.id === id);
    assert.ok(p && p.colors.includes('Красный'), `Delegated choice must preserve red color, got ${p && p.name}`);
  }
});

test('Task 3: Impossible exact combo asks tradeoff (never claims no red exists, never offers cream), then size flex finds red SKUs', async () => {
  const chat = {
    key: 'tg:regression-red-flex',
    history: [],
    state: S.fresh()
  };
  // 2x3 up to 15000 has NO red 2x3 (cheapest red 2x3 is DECO 29004A at 19800), but red exists in smaller sizes!
  const r1 = await AI.answer('Покажите винный ковёр 2 на 3 до 15000', chat, baseCtx());
  assert.equal((r1.products || []).length, 0, 'Must NOT substitute cream/beige carpets just to fit 2x3/15000');
  assert.match(r1.reply, /других размерах|чем готовы поступиться/i, 'Must inform red exists in other sizes and ask tradeoff: ' + r1.reply);

  // Buyer allows changing size -> size filter genuinely relaxes and finds red carpets <= 15000!
  const r2 = await AI.answer('Размер можно изменить, покажите варианты', chat, baseCtx());
  assert.ok(r2.products && r2.products.length > 0, 'Must return red carpets once size flex is allowed, got: ' + r2.reply);
  for (const id of r2.products) {
    const p = FULL_LIST.find(x => x.id === id);
    assert.ok(p && p.colors.includes('Красный'), `Relaxed size result must remain red, got ${p && p.name}`);
    assert.ok(p.sizes.some(s => s.retailPrice && s.retailPrice <= 15000), `Budget 15000 must still be respected for ${p.name}`);
  }
});

test('Task 3: RU and EN red/wine color terms normalize consistently', () => {
  for (const term of ['красный', 'бордовый', 'винный', 'гранатовый', 'RED', 'BURGUNDY', 'WINE', 'MAROON']) {
    const aes = ENG.extractAestheticPrefs(`Нужен ${term} ковёр`);
    assert.ok(aes.specificShades.length > 0, `Shade should be extracted for ${term}`);
    if (/бордо|винн|гранат|burgundy|wine|maroon/i.test(term)) {
      assert.ok(aes.specificShades.includes('wine_bordo'), `${term} must map to wine_bordo`);
    } else {
      assert.ok(aes.specificShades.includes('red'), `${term} must map to red`);
    }
  }
});
