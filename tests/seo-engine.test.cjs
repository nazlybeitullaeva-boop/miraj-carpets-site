'use strict';
// Комплексные тесты KILIM AI SEO ENGINE:
// • «Журнал KILIM»: SSR-хаб, рубрики, поиск, статьи, оглавление, Schema.org, RSS, /o-kilim/, sitemap.xml
// • Первые 5 статей: качество, отсутствие выдуманных цен и упоминаний конкурентов, живые товары из каталога
// • Версионирование статей и откат к предыдущей редакции
// • Автономный SEO-агент: 10-шаговая генерация, контроль качества, контроль бюджета токенов (изоляция от ИИ-менеджера)
// • Режим автопубликация on/off (черновики с предпросмотром)
// • Интеграции (Яндекс Вебмастер, GSC, Метрика, Wordstat, IndexNow) без выдуманной статистики
// • Анализ конкурентов и формирование плана улучшений
// • Регулярное улучшение контента (замена распроданных товаров, проверка битых ссылок)
// • Еженедельный Telegram-отчёт и команды владельца /seo
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://seo-engine-test';
const { newDb } = require('pg-mem');
const memory = newDb();
const { Pool } = memory.adapters.createPg();
global.__mirazhTestPool = new Pool();

const db = () => require('../lib/db.cjs').db();
const seo = require('../lib/seo.cjs');
const journal = require('../lib/journal.cjs');
const head = require('../lib/seo-head.cjs');
const integrations = require('../lib/seo-integrations.cjs');
const competitors = require('../lib/seo-competitors.cjs');
const seoAgent = require('../lib/seo-agent.cjs');
const basePricing = require('../data/pricing.json');

const effectivePricing = async () => basePricing;
const contacts = { telegram: 'Kemal_Mark_X', phone: '+7 978 798-13-05' };

test('1. Первые 5 статей журнала проходят проверку качества и подбирают реальные товары каталога', async () => {
  const p = await db();
  journal._reset();
  const seeds = journal.seeds();
  assert.equal(seeds.length, 5, 'должно быть ровно 5 стартовых статей');
  for (const a of seeds) {
    const qc = seoAgent.qualityCheck(a, seeds);
    assert.equal(qc.ok, true, `статья ${a.slug} не прошла контроль качества: ${qc.issues.join(', ')}`);
    const prods = await journal.productsFor(a, { effectivePricing, pool: p });
    assert.ok(prods.length >= 3, `к статье ${a.slug} должно подбираться не менее 3 реальных ковров`);
  }
});

test('2. Журнал KILIM: хаб, рубрика, поиск, статья (TOC, Schema.org, товары), RSS, /o-kilim/ и sitemap.xml', async () => {
  const p = await db();
  const ctx = { effectivePricing, pool: p, contacts };

  const hub = await journal.route(ctx, { journal: 'index' });
  assert.equal(hub.status, 200);
  assert.match(hub.body, /Журнал о коврах и доме/);
  assert.match(hub.body, /"@type":"Blog"/);
  assert.match(hub.body, /assets\/journal\.css/);

  const cat = await journal.route(ctx, { journal: 'vybor' });
  assert.equal(cat.status, 200);
  assert.match(cat.body, /Как выбрать ковёр/);

  const searchRes = await journal.route(ctx, { journal: 'index', q: 'вискоза' });
  assert.equal(searchRes.status, 200);
  assert.match(searchRes.body, /noindex, follow/);
  assert.match(searchRes.body, /Найдено статей:/);

  const first = journal.seeds()[0];
  const art = await journal.route(ctx, { journal: first.slug });
  assert.equal(art.status, 200);
  assert.match(art.body, /"@type":"BlogPosting"/);
  assert.match(art.body, /"@type":"BreadcrumbList"/);
  assert.match(art.body, /"@type":"FAQPage"/);
  assert.match(art.body, /Содержание/);
  assert.match(art.body, /мин чтения/);
  assert.match(art.body, /Ковры из каталога KILIM к этой статье/);

  const about = await journal.route(ctx, { journal: 'about' });
  assert.equal(about.status, 200);
  assert.match(about.body, /kilim\.site/);
  assert.match(about.body, /"@type":"Organization"/);
  assert.match(about.body, /"@type":"AboutPage"/);

  const rss = await journal.route(ctx, { journal: 'feed.xml' });
  assert.equal(rss.status, 200);
  assert.match(rss.type, /rss\+xml/);
  assert.match(rss.body, /<rss version="2.0">/);

  const sm = await seo.sitemap(effectivePricing, p);
  assert.match(sm, /https:\/\/kilim\.site\/journal\//);
  assert.match(sm, /https:\/\/kilim\.site\/o-kilim\//);
  assert.match(sm, new RegExp(`https://kilim\\.site/journal/${first.slug}/`));
});

test('3. Версионирование статей, история редакций и откат', async () => {
  const p = await db();
  const slug = journal.seeds()[0].slug;
  const orig = await journal.get(p, slug);
  const updated = await journal.save(p, { ...orig, h1: orig.h1 + ' (обновлено)' }, { reason: 'тест правки', actor: 'test' });
  assert.equal(updated.version, orig.version + 1);
  assert.match(updated.h1, /\(обновлено\)$/);

  const revs = await journal.revisions(p, slug);
  assert.ok(revs.length >= 1);
  assert.equal(revs[0].reason, 'тест правки');

  const rolled = await journal.rollback(p, slug, revs[0].version, 'owner');
  assert.equal(rolled.h1, orig.h1);
});

test('4. 10-шаговая генерация статьи через GPT, контроль качества и режим автопубликация on/off', async () => {
  const p = await db();
  const mockArticle = {
    slug: 'kak-vybrat-kover-v-detskuyu-komnatu',
    category: 'komnaty',
    title: 'Как выбрать ковёр в детскую комнату: материалы и уход | Журнал KILIM',
    description: 'Практическое руководство для родителей: какой ковёр выбрать в детскую комнату, какая высота ворса удобна для игр и как поддерживать чистоту без лишних усилий.',
    h1: 'Как выбрать ковёр в детскую комнату: безопасность и комфорт',
    lead: 'В детской комнате ковёр становится главной игровой площадкой. Рассказываем, какие материалы мягкие, тёплые и легко переносят частую уборку.',
    keywords: ['ковёр в детскую', 'как выбрать ковёр', 'безопасный ковёр'],
    body: [
      {
        h2: 'Какой материал безопасен и практичен для детской',
        paras: [
          'Для детской комнаты важны гипоаллергенность, мягкость и отсутствие жёсткого колючего ворса. Современный полиэстер и полипропилен (хит-сет) не вызывают раздражения, не привлекают моль и спокойно переносят регулярную уборку пылесосом. В каталоге [KILIM](/#catalog) можно подобрать [ковры в детскую](/kovry/kovry-v-detskuyu/) с мягким разрезным ворсом.',
          'Хлопковые и смесовые модели также хороши для детских комнат: они лёгкие, приятные на ощупь и не электризуются. Перед покупкой полезно уточнить состав и высоту ворса в карточке выбранной коллекции.'
        ],
        list: ['Полиэстер и микрополиэстер — мягкие и устойчивые к бытовым пятнам.', 'Полипропилен (хит-сет) — не боится влаги и активных игр.', 'Хлопок — натуральное дышащее волокно для спокойного микроклимата.'],
        tip: 'Избегайте чистой вискозы в детской: она чувствительна к пролитым напиткам и частой влажной чистке.'
      },
      {
        h2: 'Оптимальная высота ворса и защита от скольжения',
        paras: [
          'Идеальная высота ворса для игр на полу — от 6 до 12 мм. На таком ковре тепло сидеть и собирать конструктор, при этом мелкие детали не теряются в глубине, как в длинноворсовых моделях. Плотная основа помогает полотну лежать ровно и не сбиваться в складки во время бега.',
          'Если в комнате гладкий ламинат или кварцвинил, дополнительно используйте тонкую противоскользящую подложку — она фиксирует края и делает комнату безопаснее.'
        ],
        list: ['Короткий и средний ворс легко чистится обычным пылесосом.', 'Под низкий ворс свободно проходит дверь детской комнаты.']
      },
      {
        h2: 'Выбор размера и цвета для детской',
        paras: [
          'Размер ковра зависит от планировки: полотно может занимать центральную игровую зону (например, [160×230 см](/kovry/kovry-160x230/)) или объединять зону игр и пространство у кровати ([200×300 см](/kovry/kovry-200x300/)). Оставляйте 30–40 см свободного пола до стен, чтобы было удобно убирать вдоль плинтусов.',
          'По цвету лучше работают спокойные тёплые оттенки или мягкий рисунок с меланжем: они не перегружают нервную систему ребёнка и остаются аккуратными между уборками. Проверить, как ковёр впишется в комнату, помогает бесплатная виртуальная примерка по фото на сайте KILIM.'
        ],
        list: ['Спокойная палитра сочетается с яркими игрушками и текстилем.', 'Примерка по фото комнаты позволяет сравнить несколько оттенков до заказа.']
      },
      {
        h2: 'Практичные правила ухода за детским ковром',
        paras: [
          'Чтобы ковёр в детской оставался чистым и свежим, достаточно пылесосить его 1–2 раза в неделю по направлению ворса и сразу промакивать пролитые напитки чистой салфеткой от краёв к центру. Не используйте жёсткие отбеливатели с хлором и не заливайте основу большим количеством воды.',
          'Раз в полгода поворачивайте ковёр на 180 градусов — так нагрузка от игр и дневной свет распределяются равномерно, а цвет и мягкость сохраняются дольше.'
        ],
        list: ['Регулярная сухая уборка сохраняет упругость ворса.', 'Свежие пятна убираются мягким средством для ковров после проверки на незаметном участке.']
      }
    ],
    faq: [
      ['Какой ворс лучше для детской комнаты?', 'Оптимален мягкий разрезной ворс высотой 6–12 мм: на нём тепло играть и его легко пылесосить.'],
      ['Как ухаживать за детским ковром?', 'Пылесосьте 1–2 раза в неделю, а свежие пятна сразу промакивайте чистой салфеткой без агрессивных отбеливателей.']
    ]
  };

  const mockFetch = async () => ({
    ok: true, status: 200,
    json: async () => ({
      usage: { prompt_tokens: 900, completion_tokens: 1100, total_tokens: 2000 },
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(mockArticle) } }]
    })
  });
  const env = { TEXT_API_KEY: 'sk-test-key', TEXT_API_BASE_URL: 'https://ai.starimg.ru/v1', TEXT_API_MODEL: 'gpt-6.2-sol', NODE_ENV: 'test' };

  // Сначала проверяем режим autoPublish = false -> статья уходит в черновик.
  await seoAgent.saveSettings(p, { autoPublish: false });
  const r1 = await seoAgent.generateArticle(p, { effectivePricing, env, fetchImpl: mockFetch });
  assert.equal(r1.ok, true, `ожидалась успешная генерация: ${r1.reason}`);
  assert.equal(r1.article.status, 'draft');
  assert.equal(r1.model, 'gpt-6.2-sol');

  // Черновик недоступен публично, но доступен по preview-токену.
  const pubRes = await journal.route({ effectivePricing, pool: p, contacts }, { journal: r1.article.slug });
  assert.equal(pubRes, null);
  const tok = journal.previewToken(r1.article.slug, 'sec-123');
  const prevRes = await journal.route({ effectivePricing, pool: p, contacts, secret: 'sec-123' }, { journal: r1.article.slug, preview: tok });
  assert.equal(prevRes.status, 200);
  assert.match(prevRes.body, /Черновик/);

  // Публикуем через команду владельца /seo publish.
  const pubMsg = await seoAgent.handleOwnerCommand(p, `/seo publish ${r1.article.slug}`, { effectivePricing, env, fetchImpl: mockFetch });
  assert.match(pubMsg, /Опубликовано:/);
  const liveRes = await journal.route({ effectivePricing, pool: p, contacts }, { journal: r1.article.slug });
  assert.equal(liveRes.status, 200);
});

test('5. Контроль качества блокирует выдуманные цены и упоминания конкурентов', () => {
  const base = journal.seeds()[0];
  const withPrice = { ...base, slug: 'test-bad-price', body: [{ h2: 'Цены', paras: ['Этот ковёр стоит 19 990 ₽ и всегда в наличии. '.repeat(25)], list: [] }, ...base.body] };
  const qc1 = seoAgent.qualityCheck(withPrice, []);
  assert.equal(qc1.ok, false);
  assert.ok(qc1.issues.includes('invented-price-in-body'));

  const withComp = { ...base, slug: 'test-bad-comp', body: [{ h2: 'Сравнение', paras: ['В отличие от магазина ALTON и Kover.ru мы лучше. '.repeat(20)], list: [] }, ...base.body] };
  const qc2 = seoAgent.qualityCheck(withComp, []);
  assert.equal(qc2.ok, false);
  assert.ok(qc2.issues.includes('competitor-mention'));
});

test('6. Изоляция бюджета токенов: SEO-агент останавливается при исчерпании своего лимита', async () => {
  const p = await db();
  await seoAgent.saveSettings(p, { dailyTokenLimit: 1000, monthlyTokenLimit: 500000 });
  const env = { TEXT_API_KEY: 'sk-test-key', TEXT_API_BASE_URL: 'https://ai.starimg.ru/v1', TEXT_API_MODEL: 'gpt-6.2-sol', NODE_ENV: 'test' };
  const res = await seoAgent.callGptJson(p, { user: 'test' }, { env, fetchImpl: async () => { throw new Error('must not call'); } });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'daily-seo-limit');
  await seoAgent.saveSettings(p, { dailyTokenLimit: 40000 });
});

test('7. Интеграции не выдумывают статистику без токенов и корректно разбирают ответы API', async () => {
  const p = await db();
  const empty = await integrations.collectAll(p, { env: {}, fetchImpl: async () => { throw new Error('no network'); } });
  assert.equal(empty.webmaster.connected, false);
  assert.equal(empty.gsc.connected, false);
  assert.equal(empty.metrika.connected, false);
  assert.equal(empty.wordstat.connected, false);
  assert.equal(empty.internal.connected, true);

  const mockFetch = async url => {
    const u = String(url);
    if (u.includes('webmaster.yandex.net/v4/user/123/hosts/h1/summary')) return { ok: true, status: 200, json: async () => ({ sqi: 40, searchable_pages_count: 1120, excluded_pages_count: 12 }) };
    if (u.includes('webmaster.yandex.net/v4/user/123/hosts/h1/search-queries')) return { ok: true, status: 200, json: async () => ({ queries: [{ query_text: 'kilim ковры', indicators: { TOTAL_SHOWS: 320, TOTAL_CLICKS: 45, AVG_SHOW_POSITION: 4.2 } }] }) };
    if (u.includes('webmaster.yandex.net/v4/user/123/hosts/h1/sitemaps')) return { ok: true, status: 200, json: async () => ({ sitemaps: [{ sitemap_id: 's1' }] }) };
    if (u.includes('webmaster.yandex.net/v4/user/123/hosts')) return { ok: true, status: 200, json: async () => ({ hosts: [{ host_id: 'h1', ascii_host_url: 'https://kilim.site/' }] }) };
    if (u.includes('webmaster.yandex.net/v4/user')) return { ok: true, status: 200, json: async () => ({ user_id: 123 }) };
    if (u.includes('searchconsole.googleapis.com')) return { ok: true, status: 200, json: async () => ({ rows: [{ keys: ['килим москва'], clicks: 18, impressions: 240, ctr: 0.075, position: 6.1 }] }) };
    if (u.includes('api-metrika.yandex.net')) return { ok: true, status: 200, json: async () => ({ totals: [150, 120, 410, 18.5] }) };
    if (u.includes('wordstat.yandex.net')) return { ok: true, status: 200, json: async () => ({ totalCount: 18500, topRequests: [{ phrase: 'купить ковёр в москве', count: 18500 }] }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const live = await integrations.collectAll(p, {
    env: { YANDEX_WEBMASTER_TOKEN: 'wm', GSC_ACCESS_TOKEN: 'gsc', YANDEX_METRIKA_TOKEN: 'ym', YANDEX_METRIKA_ID: '99999', YANDEX_WORDSTAT_TOKEN: 'ws' },
    fetchImpl: mockFetch
  });
  assert.equal(live.webmaster.connected, true);
  assert.equal(live.webmaster.sqi, 40);
  assert.equal(live.webmaster.brandQueries.length, 1);
  assert.equal(live.gsc.connected, true);
  assert.equal(live.gsc.clicks, 18);
  assert.equal(live.metrika.connected, true);
  assert.equal(live.metrika.organicVisits, 150);
  assert.equal(live.wordstat.connected, true);
});

test('8. Анализ конкурентов, аудит контента, команды /seo и еженедельный Telegram-отчёт', async () => {
  const p = await db();
  const compHtml = '<html><head><title>Ковры в Москве</title><meta name="description" content="Большой выбор ковров"><script type="application/ld+json">{"@type":"Organization"}</script></head><body><h1>Интернет-магазин ковров</h1><a href="/blog/">Блог</a><a href="/catalog/turkey">Турция</a></body></html>';
  const compRes = await competitors.analyze({
    settings: { competitors: [{ name: 'TestComp', url: 'https://example.test/' }] },
    kilimStats: { publishedArticles: 5 },
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => compHtml })
  });
  assert.equal(compRes.reachable, 1);
  assert.equal(compRes.competitors[0].hasBlog, true);
  assert.ok(compRes.plan.length >= 2);

  // Проверка /seo set yandex + metrika -> сразу попадает в <head>.
  const setMsg = await seoAgent.handleOwnerCommand(p, '/seo set yandex abc123456', { effectivePricing, env: {} });
  assert.match(setMsg, /Сохранено yandex/);
  assert.match(head.html(), /yandex-verification" content="abc123456"/);

  // Аудит контента и замена несуществующего товара.
  const first = await journal.get(p, journal.seeds()[0].slug);
  await journal.save(p, { ...first, products: ['non-existent-id-999'] }, { reason: 'имитация пропавшего товара', actor: 'test' });
  const audit = await seoAgent.auditAndImprove(p, { effectivePricing, env: {} });
  assert.ok(audit.improvements.some(x => x.includes(first.slug)));

  // Еженедельный Telegram-отчёт владельцу.
  const sent = [];
  const prevTok = process.env.TELEGRAM_BOT_TOKEN, prevChat = process.env.TELEGRAM_CHAT_ID;
  process.env.TELEGRAM_BOT_TOKEN = 'bot-tok';
  process.env.TELEGRAM_CHAT_ID = '7770001';
  try {
    const rep = await seoAgent.sendWeeklyReport(p, {
      env: process.env,
      fetchImpl: async (u, opts) => { sent.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 1 } }) }; }
    });
    assert.equal(rep.ok, true);
    assert.match(rep.text, /Еженедельный SEO-отчёт KILIM/);
    assert.match(rep.text, /https:\/\/kilim\.site\/journal\//);
    assert.equal(sent.length, 1);
  } finally {
    if (prevTok === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = prevTok;
    if (prevChat === undefined) delete process.env.TELEGRAM_CHAT_ID; else process.env.TELEGRAM_CHAT_ID = prevChat;
  }
});
