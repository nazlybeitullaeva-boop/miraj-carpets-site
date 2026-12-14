'use strict';
// KILIM AI SEO ENGINE — автономный SEO-агент (отдельный системный промпт, расписание, очередь в PostgreSQL,
// журнал действий, контроль бюджета токенов и изоляция от ИИ-менеджера покупателей).
// Использует уже подключённого текстового GPT-провайдера через lib/gemini.cjs (TEXT_API_MODEL / GEMINI_MODEL).
// Никогда не меняет цены, наличие, условия доставки, платёжные данные и бизнес-логику каталога.
const crypto = require('node:crypto');
const gemini = require('./gemini.cjs');
const aiUsage = require('./ai-usage.cjs');
const notify = require('./notify.cjs');
const seo = require('./seo.cjs');
const journal = require('./journal.cjs');
const head = require('./seo-head.cjs');
const integrations = require('./seo-integrations.cjs');
const competitors = require('./seo-competitors.cjs');

const SITE = seo.SITE;
const SETTINGS_KEY = 'seo-agent';
const DEFAULT_SETTINGS = {
  enabled: true,
  autoPublish: process.env.SEO_AUTO_PUBLISH !== 'false',
  articlesPerWeek: 5,
  dailyTokenLimit: Number(process.env.SEO_DAILY_TOKEN_LIMIT) || 40000,
  monthlyTokenLimit: Number(process.env.SEO_MONTHLY_TOKEN_LIMIT) || 500000,
  minStoreTokenReserveRatio: 0.2,
  yandexVerification: '',
  googleVerification: '',
  metrikaId: '',
  indexNowKey: ''
};

// Редакционный план направлений (покрывает все целевые кластеры: бренд, коммерция, информация).
const TOPIC_BACKLOG = [
  { slug: 'kak-vybrat-kover-v-detskuyu-komnatu', category: 'komnaty', topic: 'Как выбрать ковёр в детскую комнату: безопасность, мягкость и лёгкая уборка', intent: 'informational', keywords: ['ковёр в детскую', 'как выбрать ковёр в детскую', 'безопасный ковёр для ребёнка'], productQuery: { rooms: ['Детская'] }, cover: '/assets/gemini/room-kids.jpg' },
  { slug: 'bezhevyy-i-seryy-kover-v-interere-kak-vybrat-ottenok', category: 'interer', topic: 'Бежевый и серый ковёр в интерьере: как выбрать оттенок, чтобы комната не выглядела скучно', intent: 'informational', keywords: ['бежевый ковёр в интерьере', 'серый ковёр в гостиную', 'как подобрать ковёр под интерьер'], productQuery: { colors: ['Бежевый', 'Серый'] }, cover: '/assets/gemini/photo-004.jpg' },
  { slug: 'kovrovye-dorozhki-v-prihozhuyu-i-koridor-vybor-razmera', category: 'komnaty', topic: 'Ковровые дорожки в прихожую и коридор: как рассчитать длину и выбрать износостойкий ворс', intent: 'commercial', keywords: ['ковровые дорожки', 'ковёр в прихожую', 'дорожка в коридор'], productQuery: { shape: 'дорожка' }, cover: '/assets/gemini/photo-008.jpg' },
  { slug: 'viskoza-ili-bambukovyy-shelk-chto-vybrat-dlya-kvartiry', category: 'materialy', topic: 'Вискоза или бамбуковый шёлк: отличия блеска, мягкости и ухода в реальной квартире', intent: 'informational', keywords: ['ковры из вискозы', 'бамбуковый шёлк ковёр', 'какие ковры лучше'], productQuery: { material: 'вискоз|бамбук|шёлк|шелк' }, cover: '/assets/gemini/photo-013.jpg' },
  { slug: 'kruglyy-i-ovalnyy-kover-v-interere-gde-oni-rabotayut-luchshe', category: 'interer', topic: 'Круглый и овальный ковёр в интерьере: где нестандартная форма выигрывает у прямоугольника', intent: 'informational', keywords: ['круглый ковёр в интерьере', 'овальный ковёр', 'как подобрать форму ковра'], productQuery: { shape: 'круглый' }, cover: '/assets/gemini/photo-005.jpg' },
  { slug: 'kover-v-stile-neoklassika-i-sovremennyy-minimalizm', category: 'trendy', topic: 'Ковёр в стиле неоклассика и минимализм: как выбрать узор под современную квартиру', intent: 'informational', keywords: ['ковры неоклассика', 'современные ковры', 'интерьерные тенденции ковры'], productQuery: { design: 'Современный' }, cover: '/assets/gemini/photo-006.jpg' },
  { slug: 'kak-vybrat-kover-na-kuhnyu-i-v-stolovuyu', category: 'komnaty', topic: 'Ковёр на кухню и в столовую: какие материалы не боятся крошек и легко чистятся', intent: 'informational', keywords: ['ковёр на кухню', 'ковёр под обеденный стол', 'безворсовый ковёр'], productQuery: { pile: 'Короткий', material: 'полипроп|полиэст|хлоп' }, cover: '/assets/gemini/photo-007.jpg' },
  { slug: 'iranskie-kovry-osobennosti-plotnosti-i-ornamenta', category: 'materialy', topic: 'Иранские ковры: почему важна плотность узлов и как вписать восточный орнамент в современный дом', intent: 'commercial', keywords: ['иранские ковры', 'восточные ковры в интерьере', 'купить иранский ковёр'], productQuery: { country: 'Иран' }, cover: '/assets/gemini/photo-014.jpg' },
  { slug: 'kak-chistit-kover-doma-bez-povrezhdeniya-vorsa', category: 'uhod', topic: 'Как почистить ковёр дома: что можно делать с разными материалами, а чего лучше избегать', intent: 'informational', keywords: ['как почистить ковёр дома', 'уход за ковром', 'чистка ковра из вискозы и полиэстера'], productQuery: { material: 'полиэст|акрил' }, cover: '/assets/gemini/photo-010.jpg' },
  { slug: 'kover-200x300-ili-240x340-sravnenie-populyarnyh-razmerov', category: 'vybor', topic: 'Ковёр 200×300 или 240×340: как понять, какой размер лучше подойдёт для вашей гостиной', intent: 'commercial', keywords: ['ковёр 200x300', 'ковёр 240x340', 'как выбрать размер ковра'], productQuery: { size: '2x3' }, cover: '/assets/gemini/photo-002.jpg' }
];

const SYSTEM_PROMPT = `Ты — главный редактор и SEO-эксперт «Журнала KILIM» (официальный интернет-магазин ковров KILIM, сайт https://kilim.site, Москва и доставка по всей России).
Твоя задача — создавать глубокие, честные, практичные статьи о коврах и интерьере, которые реально помогают покупателю и естественно усиливают поисковую видимость KILIM.

СТРОГИЕ ПРАВИЛА (нарушение недопустимо):
1. НЕ выдумывай цены, скидки, наличие конкретных товаров, отзывы, имена или регалии авторов, лабораторные проценты и несуществующие свойства материалов.
2. НЕ упоминай названия конкурентов и не используй чужие бренды.
3. Соблюдай реальные условия KILIM: прозрачная цена = площадь × цена за м² коллекции; бесплатная виртуальная примерка по фото комнаты; доставка курьером по Москве и МО, в регионы — СДЭК, ПЭК, Деловые Линии, Почта России; онлайн-оплаты, самовывоза и выездной примерки на дому нет.
4. Пиши живым, ясным, премиальным русским языком — без воды, штампов «в современном мире», «не секрет что» и переспама ключами.
5. Внутренние ссылки — только на реальные разделы KILIM в формате [текст](/путь), например [каталог KILIM](/#catalog), [турецкие ковры](/kovry/tureckie-kovry/), [иранские ковры](/kovry/iranskie-kovry/), [ковры в гостиную](/kovry/kovry-v-gostinuyu/), [ковры в спальню](/kovry/kovry-v-spalnyu/), [ковры 200×300](/kovry/kovry-200x300/), [о магазине KILIM](/o-kilim/).
6. Верни СТРОГО JSON-объект без пояснений и без markdown-ограждений:
{
  "slug": "latin-slug-cherez-defis",
  "category": "vybor|interer|materialy|uhod|komnaty|trendy",
  "title": "SEO Title до 95 символов | Журнал KILIM",
  "description": "Meta Description 120-210 символов с пользой для читателя",
  "h1": "Чёткий заголовок статьи",
  "lead": "Лид-абзац 2-3 предложения, раскрывающий суть статьи",
  "keywords": ["ключ 1", "ключ 2", "ключ 3", "ключ 4"],
  "body": [
    { "h2": "Подзаголовок раздела", "paras": ["Абзац 1...", "Абзац 2..."], "list": ["Пункт 1", "Пункт 2"], "tip": "Опциональный практический совет" }
  ],
  "faq": [
    ["Вопрос покупателя?", "Чёткий, честный ответ."]
  ]
}
Сделай 4–5 содержательных разделов в body (итого 550–950 слов) и 3 вопроса в faq.`;

// ---------- настройки, логи, снимки ----------
async function getSettings(p, env = process.env) {
  let stored = {};
  if (p) {
    try { stored = (await p.query("SELECT value FROM mirazh_settings WHERE key=$1", [SETTINGS_KEY])).rows[0]?.value || {}; } catch {}
  }
  const merged = { ...DEFAULT_SETTINGS, ...stored };
  if (env.SEO_AUTO_PUBLISH === 'false') merged.autoPublish = false;
  if (env.SEO_AGENT === 'off') merged.enabled = false;
  return merged;
}

async function saveSettings(p, patch, actor = 'owner') {
  const prev = await getSettings(p);
  const next = { ...prev, ...patch };
  await p.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES($1,$2,$3) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()",
    [SETTINGS_KEY, JSON.stringify(next), actor]);
  head.apply(next);
  return next;
}

async function logAction(p, kind, message, data = null, level = 'info') {
  if (!p) return;
  try {
    await p.query('INSERT INTO mirazh_seo_log(id,kind,level,message,data) VALUES($1,$2,$3,$4,$5)',
      [crypto.randomUUID(), String(kind).slice(0, 60), level, String(message).slice(0, 500), data ? JSON.stringify(data) : null]);
  } catch {}
}

async function saveSnapshot(p, source, day, data) {
  if (!p) return;
  await p.query(`INSERT INTO mirazh_seo_snapshots(id,source,day,data) VALUES($1,$2,$3,$4)
    ON CONFLICT (source, day) DO UPDATE SET data=EXCLUDED.data, created_at=now()`,
  [crypto.randomUUID(), source, day, JSON.stringify(data)]);
}

async function latestSnapshot(p, source) {
  if (!p) return null;
  try {
    const r = (await p.query('SELECT day,data,created_at FROM mirazh_seo_snapshots WHERE source=$1 ORDER BY day DESC LIMIT 1', [source])).rows[0];
    return r ? { day: r.day, data: r.data, createdAt: r.created_at } : null;
  } catch { return null; }
}

// ---------- контроль бюджета токенов и изоляция от ИИ-менеджера ----------
async function checkTokenBudget(p, settings, env = process.env) {
  const today = new Date().toISOString().slice(0, 10) + 'T00:00:00Z';
  const monthStart = new Date().toISOString().slice(0, 7) + '-01T00:00:00Z';
  const safe = async (sql, params) => { try { return (await p.query(sql, params)).rows; } catch { return []; } };
  const [seoDay, seoMonth, allMonth] = await Promise.all([
    safe("SELECT total_tokens FROM mirazh_ai_usage WHERE created_at >= $1 AND status LIKE 'seo:%'", [today]),
    safe("SELECT total_tokens FROM mirazh_ai_usage WHERE created_at >= $1 AND status LIKE 'seo:%'", [monthStart]),
    safe('SELECT total_tokens FROM mirazh_ai_usage WHERE created_at >= $1', [monthStart])
  ]);
  const usedToday = seoDay.reduce((n, r) => n + Number(r.total_tokens || 0), 0);
  const usedMonth = seoMonth.reduce((n, r) => n + Number(r.total_tokens || 0), 0);
  const totalStoreMonth = allMonth.reduce((n, r) => n + Number(r.total_tokens || 0), 0);
  const storeLimit = Number(env.AI_MONTHLY_TOKENS) || 10000000;
  const storeRemainingRatio = Math.max(0, (storeLimit - totalStoreMonth) / storeLimit);
  if (usedToday >= settings.dailyTokenLimit) return { ok: false, reason: 'daily-seo-limit', usedToday, usedMonth, storeRemainingRatio };
  if (usedMonth >= settings.monthlyTokenLimit) return { ok: false, reason: 'monthly-seo-limit', usedToday, usedMonth, storeRemainingRatio };
  if (storeRemainingRatio < settings.minStoreTokenReserveRatio) return { ok: false, reason: 'store-reserve-protected', usedToday, usedMonth, storeRemainingRatio };
  return { ok: true, usedToday, usedMonth, storeRemainingRatio };
}

// Безопасный вызов существующей текстовой GPT-модели с ретраями и учётом токенов.
async function callGptJson(p, { system = SYSTEM_PROMPT, user, maxTokens = 3200, temperature = 0.55, taskTag = 'article' }, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const model = gemini.textModel(env);
  if (!model) return { ok: false, error: 'text-model-not-configured' };
  const settings = await getSettings(p, env);
  const budget = await checkTokenBudget(p, settings, env);
  if (!budget.ok) {
    await logAction(p, 'budget', `Вызов GPT остановлен: ${budget.reason}`, budget, 'warning');
    return { ok: false, error: budget.reason, budget };
  }
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: user }] }],
    generationConfig: gemini.config(model, { responseMimeType: 'application/json', maxOutputTokens: maxTokens, temperature })
  };
  const started = Date.now();
  let lastErr = 'unknown';
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await gemini.post(model, body, fetchImpl, 45000, env);
    if (r.ok) {
      const data = await r.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      try { await aiUsage.record(p, 'seo-agent', r.model || model, `seo:${taskTag}:ok`, data, Date.now() - started); } catch {}
      try {
        const parsed = JSON.parse(text);
        return { ok: true, model: r.model || model, data: parsed, usage: aiUsage.usage(data) };
      } catch {
        lastErr = 'invalid-json';
      }
    } else {
      lastErr = 'http-' + r.status;
      try { await aiUsage.record(p, 'seo-agent', r.model || model, `seo:${taskTag}:err-${r.status}`, {}, Date.now() - started); } catch {}
      if (r.status === 401 || r.status === 402 || r.status === 403) break;
    }
    if (attempt < 2 && env.NODE_ENV !== 'test') await new Promise(res => setTimeout(res, 1500 * (attempt + 1)));
  }
  return { ok: false, error: lastErr };
}

// ---------- контроль качества статьи (факты, ссылки, SEO, анти-спам) ----------
const ALLOWED_ROUTES = new Set(['/', '/#catalog', '/journal/', '/o-kilim/', '/reviews', '/kovry/kollekcii/']);
function validInternalHref(href) {
  if (ALLOWED_ROUTES.has(href)) return true;
  if (/^\/\?(q|collection)=/i.test(href)) return true;
  const m = href.match(/^\/kovry\/([a-z0-9-]+)\/?$/);
  if (m && (seo.LANDINGS[m[1]] || m[1].startsWith('kollekciya-'))) return true;
  const j = href.match(/^\/journal\/([a-z0-9-]+)\/?$/);
  if (j) return true;
  if (/^\/catalog\/[\w-]+\/?$/.test(href)) return true;
  return false;
}

function qualityCheck(article, existingArticles = []) {
  const issues = [];
  const a = journal.normalize(article);
  const val = journal.validate(a);
  if (val.length) issues.push('validation:' + val.join(','));
  const words = journal.wordCount(a);
  if (words < 300) issues.push(`too-short:${words}`);
  if (a.title.length > 105) issues.push('title-long');
  if (a.description.length < 70 || a.description.length > 230) issues.push('description-length');
  const fullText = journal.plainText(a);
  // Запрещено выдумывать цены в тексте статей (цены показываются динамически в карточках товаров).
  if (/(?:^|[\s(])\d[\d\s]{2,7}\s*(?:₽|руб(?:\.|лей|ля)?)(?=$|[\s.,!?;:)])/i.test(fullText)) issues.push('invented-price-in-body');
  // Запрещено упоминать чужие бренды конкурентов.
  if (/(?:^|[^\p{L}\p{N}])(alton|алтын|kover\.ru|mirkovrow|carpets-gallery|eco-kilim|леруа|wildberries|ozon)(?=$|[^\p{L}\p{N}])/iu.test(fullText)) issues.push('competitor-mention');
  // Проверка внутренних ссылок.
  const rawJson = JSON.stringify(a.body) + JSON.stringify(a.faq);
  for (const m of rawJson.matchAll(/\]\((\/[^)\s]+)\)/g)) {
    if (!validInternalHref(m[1])) issues.push('broken-link:' + m[1]);
  }
  // Проверка на дубль существующей статьи.
  const tokens = s => new Set(String(s || '').toLowerCase().replace(/ё/g, 'е').split(/[^a-zа-я0-9]+/i).filter(w => w.length > 3));
  const curTok = tokens(a.h1 + ' ' + a.slug.replace(/-/g, ' '));
  for (const ex of existingArticles) {
    if (ex.slug === a.slug) continue;
    const exTok = tokens(ex.h1 + ' ' + ex.slug.replace(/-/g, ' '));
    const inter = [...curTok].filter(w => exTok.has(w)).length;
    const sim = inter / Math.max(1, Math.min(curTok.size, exTok.size));
    if (sim >= 0.72) issues.push('duplicate-topic:' + ex.slug);
  }
  return { ok: issues.length === 0, score: Math.max(0, 100 - issues.length * 20), words, issues };
}

// ---------- 10-шаговая генерация новой экспертной статьи ----------
async function pickNextTopic(p, existing) {
  const existingSlugs = new Set(existing.map(a => a.slug));
  const existingTitles = existing.map(a => a.h1.toLowerCase()).join(' ');
  // 1. Сначала берём непокрытые темы из приоритетного редакционного плана.
  for (const t of TOPIC_BACKLOG) {
    if (existingSlugs.has(t.slug)) continue;
    const words = t.topic.toLowerCase().split(/[^a-zа-я0-9]+/i).filter(w => w.length > 4);
    const overlap = words.filter(w => existingTitles.includes(w)).length / Math.max(1, words.length);
    if (overlap < 0.65) return t;
  }
  // 2. Если базовый план исчерпан — выбираем реальный информационный запрос из Webmaster/GSC/Wordstat.
  const snap = await latestSnapshot(p, 'analytics');
  const queries = [
    ...(snap?.data?.wordstat?.items || []).flatMap(x => x.top || []).map(x => x.phrase),
    ...(snap?.data?.gsc?.queries || []).filter(q => !q.brand).map(q => q.query),
    ...(snap?.data?.webmaster?.queries || []).filter(q => !q.brand).map(q => q.query)
  ].filter(Boolean);
  for (const q of queries) {
    if (/купить|цена|недорого|москва/i.test(q) && !/как|какой|размер|уход|выбр/i.test(q)) continue;
    if (!existingTitles.includes(q.toLowerCase().slice(0, 20))) {
      return {
        slug: 'gid-' + crypto.createHash('md5').update(q).digest('hex').slice(0, 8),
        category: 'vybor',
        topic: `Экспертный разбор: ${q}`,
        intent: 'informational',
        keywords: [q, 'как выбрать ковёр', 'KILIM ковры'],
        productQuery: { rooms: ['Гостиная'] },
        cover: '/assets/gemini/photo-003.jpg'
      };
    }
  }
  return null;
}

async function generateArticle(p, { effectivePricing, topicOverride = null, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const settings = await getSettings(p, env);
  const existing = await journal.all(p, { includeDrafts: true });
  const topic = topicOverride || await pickNextTopic(p, existing);
  if (!topic) {
    await logAction(p, 'article', 'Нет новых непокрытых тем для генерации');
    return { ok: false, reason: 'no-topics' };
  }
  // Шаги 1–6: спрос, интент, пробелы конкурентов, дедупликация, живой каталог.
  const [analyticsSnap, compSnap, catalogList, outSet] = await Promise.all([
    latestSnapshot(p, 'analytics'),
    latestSnapshot(p, 'competitors'),
    seo.products(effectivePricing, p),
    journal.outOfStock(p)
  ]);
  const matchedProducts = journal.pick({ slug: topic.slug, products: [], productQuery: topic.productQuery }, catalogList, outSet, 6);
  const compPlan = (compSnap?.data?.plan || []).map(x => x.finding).slice(0, 3).join('; ');
  const demandHints = (analyticsSnap?.data?.wordstat?.items || []).slice(0, 5).map(x => `${x.phrase} (${x.totalCount})`).join(', ');
  const prompt = [
    `Подготовь экспертную статью для «Журнала KILIM».`,
    `Тема: ${topic.topic}`,
    `Категория: ${topic.category}`,
    `Предпочтительный slug: ${topic.slug}`,
    `Интент покупателя: ${topic.intent || 'informational'}`,
    `Целевые ключевые фразы: ${(topic.keywords || []).join(', ')}`,
    demandHints ? `Реальный спрос (Wordstat): ${demandHints}` : '',
    compPlan ? `Контекст конкурентной среды: ${compPlan}` : '',
    `Уже опубликованные статьи на KILIM (не повторяй их): ${existing.map(a => a.h1).slice(0, 15).join(' | ')}`,
    `Реальные коллекции каталога по этой теме (можно упоминать аккуратно, БЕЗ цен): ${[...new Set(matchedProducts.map(x => `${x.collection} (${x.country}, ${x.specs?.material || x.material})`))].join(', ') || 'турецкие и иранские коллекции KILIM'}`
  ].filter(Boolean).join('\n');

  // Шаг 7: генерация GPT.
  const res = await callGptJson(p, { user: prompt, taskTag: 'article' }, { env, fetchImpl });
  if (!res.ok) {
    await logAction(p, 'article', `Не удалось сгенерировать статью «${topic.topic}»: ${res.error}`, { topic: topic.slug, error: res.error }, 'warning');
    return { ok: false, reason: res.error };
  }
  const draft = {
    ...res.data,
    slug: journal.SLUG_RE.test(res.data.slug || '') && !journal.RESERVED.has(res.data.slug) ? res.data.slug : topic.slug,
    category: journal.CATEGORIES[res.data.category] ? res.data.category : topic.category,
    products: matchedProducts.map(x => x.baseId),
    productQuery: topic.productQuery || null,
    cover: { src: topic.cover || '/assets/gemini/photo-003.jpg', alt: res.data.h1 || topic.topic, caption: '' },
    source: 'agent'
  };
  // Шаги 8–9: проверка фактов, ссылок и SEO-качества.
  const qc = qualityCheck(draft, existing);
  if (!qc.ok) {
    await logAction(p, 'article', `Статья «${draft.slug}» не прошла контроль качества: ${qc.issues.join(', ')}`, qc, 'warning');
    // Сохраняем как черновик, чтобы не публиковать некачественный материал.
    if (journal.validate(journal.normalize(draft)).length === 0) {
      await journal.save(p, { ...draft, status: 'draft', quality: qc }, { reason: 'черновик (не прошёл контроль качества)', actor: 'seo-agent' });
    }
    return { ok: false, reason: 'quality-failed', quality: qc, slug: draft.slug };
  }
  // Шаг 10: публикация (если разрешена автопубликация) или черновик на согласование.
  const status = settings.autoPublish ? 'published' : 'draft';
  const saved = await journal.save(p, { ...draft, status, quality: qc }, { reason: status === 'published' ? 'автопубликация SEO-агента' : 'черновик SEO-агента', actor: 'seo-agent' });
  if (status === 'published') {
    await integrations.pingIndexNow([`${SITE}/journal/${saved.slug}/`, `${SITE}/journal/`], env, fetchImpl).catch(() => {});
  }
  await logAction(p, 'article', `Статья «${saved.h1}» (${status})`, { slug: saved.slug, status, score: qc.score, words: qc.words, model: res.model });
  return { ok: true, article: saved, quality: qc, model: res.model };
}

// ---------- регулярное улучшение контента и технический аудит ----------
async function auditAndImprove(p, { effectivePricing, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const articles = await journal.published(p);
  const [catalogList, outSet, analyticsSnap] = await Promise.all([
    seo.products(effectivePricing, p),
    journal.outOfStock(p),
    latestSnapshot(p, 'analytics')
  ]);
  const validIds = new Set(catalogList.filter(x => !outSet.has(x.baseId) && !outSet.has(x.id)).map(x => x.baseId));
  const findings = [];
  const improvements = [];
  const seenTitles = new Map();

  for (const a of articles) {
    const tKey = a.title.toLowerCase();
    if (seenTitles.has(tKey)) findings.push(`Дубль Title: ${a.slug} и ${seenTitles.get(tKey)}`);
    seenTitles.set(tKey, a.slug);

    // 1. Проверка товаров в статье: если привязанные товары исчезли/распроданы — обновляем подборку.
    const missing = (a.products || []).filter(id => !validIds.has(id));
    if (missing.length > 0 && a.productQuery) {
      const fresh = journal.pick({ ...a, products: (a.products || []).filter(id => validIds.has(id)) }, catalogList, outSet, 6).map(x => x.baseId);
      await journal.save(p, { ...a, products: fresh }, { reason: `замена отсутствующих товаров (${missing.length})`, actor: 'seo-agent' });
      improvements.push(`Обновлены товары в статье /journal/${a.slug}/ (заменено: ${missing.length})`);
    }
    // 2. Проверка битых внутренних ссылок.
    const raw = JSON.stringify(a.body) + JSON.stringify(a.faq);
    for (const m of raw.matchAll(/\]\((\/[^)\s]+)\)/g)) {
      if (!validInternalHref(m[1])) findings.push(`Битая ссылка ${m[1]} в /journal/${a.slug}/`);
    }
    // 3. Проверка низкого CTR из Google Search Console.
    const lowCtr = (analyticsSnap?.data?.gsc?.lowCtrPages || []).find(x => x.page.includes('/journal/' + a.slug));
    if (lowCtr) {
      findings.push(`Низкий CTR (${(lowCtr.ctr * 100).toFixed(1)}%, показов ${lowCtr.impressions}) на /journal/${a.slug}/`);
    }
  }
  const result = { checkedAt: new Date().toISOString(), articlesChecked: articles.length, catalogCount: catalogList.length, findings, improvements };
  await saveSnapshot(p, 'audit', new Date().toISOString().slice(0, 10), result);
  await logAction(p, 'improve', `Аудит ${articles.length} статей: проблем ${findings.length}, улучшений ${improvements.length}`, result);
  return result;
}

// ---------- еженедельный компактный отчёт владельцу в Telegram ----------
async function buildWeeklyReport(p, env = process.env) {
  const [settings, articles, analyticsSnap, compSnap, auditSnap] = await Promise.all([
    getSettings(p, env),
    journal.all(p, { includeDrafts: true }),
    latestSnapshot(p, 'analytics'),
    latestSnapshot(p, 'competitors'),
    latestSnapshot(p, 'audit')
  ]);
  const weekAgo = Date.now() - 7 * 86400000;
  const recent = articles.filter(a => a.status === 'published' && a.publishedAt && new Date(a.publishedAt).getTime() >= weekAgo);
  const drafts = articles.filter(a => a.status === 'draft');
  const an = analyticsSnap?.data || {};
  const lines = ['📊 Еженедельный SEO-отчёт KILIM'];

  // 1. Опубликованные статьи
  lines.push(`\n📝 Журнал KILIM (всего: ${articles.filter(a => a.status === 'published').length}, за неделю: ${recent.length}):`);
  if (recent.length) {
    for (const a of recent.slice(0, 5)) lines.push(`• ${a.h1} — ${SITE}/journal/${a.slug}/`);
  } else {
    lines.push('• Новых публикаций за последние 7 дней нет.');
  }
  if (drafts.length) lines.push(`• Черновиков на проверке: ${drafts.length}`);

  // 2. Видимость и позиции (только реальные данные)
  lines.push('\n🔎 Поисковая видимость и трафик:');
  if (an.webmaster?.connected) {
    lines.push(`• Яндекс Вебмастер: ИКС ${an.webmaster.sqi ?? '—'}, в поиске ${an.webmaster.searchablePages ?? '—'} стр., бренд-запросов: ${an.webmaster.brandQueries?.length || 0}`);
  } else {
    lines.push('• Яндекс Вебмастер: не подключён (нужен YANDEX_WEBMASTER_TOKEN)');
  }
  if (an.gsc?.connected) {
    lines.push(`• Google Search Console (28д): ${an.gsc.clicks} кликов, ${an.gsc.impressions} показов, CTR ${(an.gsc.ctr * 100).toFixed(1)}%`);
  } else {
    lines.push('• Google Search Console: не подключён');
  }
  if (an.metrika?.connected) {
    lines.push(`• Яндекс Метрика (7д, органика): ${an.metrika.organicVisits} визитов (${an.metrika.organicUsers} чел.), журнал: ${an.metrika.journalVisits}`);
  } else {
    lines.push('• Яндекс Метрика: не подключена');
  }
  if (an.internal?.connected) {
    lines.push(`• Заявки на сайте (7д): ${an.internal.leads7d} (заказов: ${an.internal.orders7d}) · Токены SEO (30д): ${an.internal.seoTokens30d.toLocaleString('ru-RU')} / ${settings.monthlyTokenLimit.toLocaleString('ru-RU')}`);
  }

  // 3. Проблемы и улучшения
  const findings = auditSnap?.data?.findings || [];
  const improvements = auditSnap?.data?.improvements || [];
  if (findings.length || improvements.length) {
    lines.push('\n🛠 Аудит и улучшения:');
    for (const imp of improvements.slice(0, 3)) lines.push(`• Исправлено: ${imp}`);
    for (const f of findings.slice(0, 3)) lines.push(`• Проблема: ${f}`);
  }

  // 4. Рекомендации и план на следующую неделю
  const plan = (compSnap?.data?.plan || []).slice(0, 2);
  if (plan.length) {
    lines.push('\n🎯 Приоритеты:');
    for (const item of plan) lines.push(`• ${item.action}`);
  }
  const nextTopics = TOPIC_BACKLOG.filter(t => !articles.some(a => a.slug === t.slug)).slice(0, 3);
  if (nextTopics.length) {
    lines.push('\n📅 План публикаций:');
    for (const t of nextTopics) lines.push(`• ${t.topic}`);
  }
  lines.push('\nУправление: /seo status · /seo pause · /seo autopublish off');
  return lines.join('\n').slice(0, 3800);
}

async function sendWeeklyReport(p, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const text = await buildWeeklyReport(p, env);
  const weekKey = 'seo-weekly-' + new Date().toISOString().slice(0, 10);
  await notify.notify(p, { key: weekKey, category: 'report', severity: 'info', title: 'SEO-отчёт KILIM', body: text });
  const targets = await notify.ownerTargets(p, env);
  const res = await notify.sendOwnerTelegram(text, { fetchImpl, targets });
  await logAction(p, 'weekly-report', res.ok ? 'Еженедельный SEO-отчёт отправлен в Telegram' : 'Отчёт сохранён в центр уведомлений (' + res.reason + ')');
  return { ok: true, telegram: res, text };
}

async function alertCritical(p, key, title, body, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  await notify.notify(p, { key: 'seo-crit-' + key, category: 'system', severity: 'critical', title, body });
  const targets = await notify.ownerTargets(p, env);
  return notify.sendOwnerTelegram(`🚨 SEO KILIM: ${title}\n${body}`, { fetchImpl, targets });
}

// ---------- очередь задач в PostgreSQL ----------
async function enqueue(p, kind, dedupeKey, payload = {}, runAt = new Date()) {
  const r = await p.query(`INSERT INTO mirazh_seo_tasks(id,kind,dedupe_key,payload,run_at) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
  [crypto.randomUUID(), kind, String(dedupeKey).slice(0, 180), JSON.stringify(payload), runAt.toISOString()]);
  return r.rows.length > 0;
}

async function executeTask(p, kind, payload, ctx) {
  const day = new Date().toISOString().slice(0, 10);
  if (kind === 'analytics') {
    const data = await integrations.collectAll(p, ctx);
    await saveSnapshot(p, 'analytics', day, data);
    await logAction(p, 'analytics', 'Собран срез аналитики', { wm: data.webmaster.connected, gsc: data.gsc.connected, ym: data.metrika.connected, ws: data.wordstat.connected });
    return data;
  }
  if (kind === 'competitors') {
    const settings = await getSettings(p, ctx.env);
    const articles = await journal.published(p);
    const data = await competitors.analyze({ env: ctx.env, settings, kilimStats: { publishedArticles: articles.length }, fetchImpl: ctx.fetchImpl });
    await saveSnapshot(p, 'competitors', day, data);
    await logAction(p, 'competitors', `Проанализировано конкурентов: ${data.reachable}/${data.total}`, { planCount: data.plan.length });
    return data;
  }
  if (kind === 'article') return generateArticle(p, { ...ctx, topicOverride: payload?.topic || null });
  if (kind === 'improve') return auditAndImprove(p, ctx);
  if (kind === 'weekly-report') return sendWeeklyReport(p, ctx);
  throw new Error('Неизвестная задача SEO: ' + kind);
}

async function runNextTask(p, ctx) {
  const row = (await p.query("SELECT * FROM mirazh_seo_tasks WHERE status='pending' AND run_at <= now() ORDER BY run_at LIMIT 1")).rows[0];
  if (!row) return null;
  const claimed = (await p.query("UPDATE mirazh_seo_tasks SET status='running', attempts=attempts+1, started_at=now() WHERE id=$1 AND status='pending' RETURNING id", [row.id])).rows[0];
  if (!claimed) return null;
  try {
    const result = await executeTask(p, row.kind, row.payload || {}, ctx);
    await p.query("UPDATE mirazh_seo_tasks SET status='done', result=$2, finished_at=now() WHERE id=$1", [row.id, JSON.stringify(result || {})]);
    return { id: row.id, kind: row.kind, status: 'done', result };
  } catch (e) {
    const retry = row.attempts < 3;
    await p.query("UPDATE mirazh_seo_tasks SET status=$2, last_error=$3, run_at=$4, finished_at=now() WHERE id=$1",
      [row.id, retry ? 'pending' : 'failed', String(e.message || e).slice(0, 400), new Date(Date.now() + 15 * 60000).toISOString()]);
    await logAction(p, row.kind, `Ошибка задачи: ${e.message}`, { attempt: row.attempts }, 'error');
    if (!retry) await alertCritical(p, row.dedupe_key, `Сбой задачи «${row.kind}»`, String(e.message || e), ctx).catch(() => {});
    return { id: row.id, kind: row.kind, status: retry ? 'retry' : 'failed', error: e.message };
  }
}

// ---------- расписание (МСК) и восстановление после рестарта ----------
function mskParts(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false });
  const m = Object.fromEntries(fmt.formatToParts(now).map(x => [x.type, x.value]));
  return { day: `${m.year}-${m.month}-${m.day}`, hour: Number(m.hour), minute: Number(m.minute), weekday: m.weekday };
}

async function scheduleDue(p, now = new Date()) {
  const { day, hour, minute, weekday } = mskParts(now);
  const mins = hour * 60 + minute;
  const queued = [];
  if (mins >= 7 * 60 + 15) if (await enqueue(p, 'analytics', `analytics:${day}`)) queued.push('analytics');
  if (mins >= 8 * 60 + 30) if (await enqueue(p, 'competitors', `competitors:${day}`)) queued.push('competitors');
  if (['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(weekday) && mins >= 10 * 60) {
    if (await enqueue(p, 'article', `article:${day}`)) queued.push('article');
  }
  if (['Wed', 'Sun'].includes(weekday) && mins >= 14 * 60) {
    if (await enqueue(p, 'improve', `improve:${day}`)) queued.push('improve');
  }
  if (weekday === 'Mon' && mins >= 9 * 60 + 30) {
    if (await enqueue(p, 'weekly-report', `weekly-report:${day}`)) queued.push('weekly-report');
  }
  return queued;
}

async function recoverStale(p) {
  const cutoff = new Date(Date.now() - 15 * 60000).toISOString();
  try { await p.query("UPDATE mirazh_seo_tasks SET status='pending' WHERE status='running' AND started_at < $1", [cutoff]); } catch {}
}

// ---------- команды владельца в Telegram (/seo ...) ----------
async function handleOwnerCommand(p, text, ctx) {
  const parts = String(text || '').trim().split(/\s+/);
  const sub = (parts[1] || 'status').toLowerCase();
  const arg = parts[2] || '';
  const val = parts.slice(3).join(' ').trim();
  const settings = await getSettings(p, ctx.env);

  if (sub === 'status') {
    const articles = await journal.all(p, { includeDrafts: true });
    const budget = await checkTokenBudget(p, settings, ctx.env);
    const model = gemini.textModel(ctx.env) || 'не настроена';
    const h = head.current();
    return [
      `🤖 KILIM AI SEO ENGINE`,
      `Статус: ${settings.enabled ? 'активен' : 'на паузе'} · Автопубликация: ${settings.autoPublish ? 'вкл' : 'выкл (черновики)'}`,
      `Модель GPT: ${model}`,
      `Журнал: ${articles.filter(a => a.status === 'published').length} опубл., ${articles.filter(a => a.status === 'draft').length} черновиков`,
      `Токены SEO: сегодня ${budget.usedToday.toLocaleString('ru-RU')}/${settings.dailyTokenLimit.toLocaleString('ru-RU')}, месяц ${budget.usedMonth.toLocaleString('ru-RU')}/${settings.monthlyTokenLimit.toLocaleString('ru-RU')}`,
      `Коды <head>: Вебмастер=${h.yandex ? 'да' : 'нет'}, GSC=${h.google ? 'да' : 'нет'}, Метрика=${h.metrika || 'нет'}, IndexNow=${h.indexnow ? 'да' : 'нет'}`,
      `Команды: /seo pause | /seo resume | /seo autopublish on|off | /seo report | /seo run <analytics|competitors|article|improve> | /seo publish <slug> | /seo rollback <slug> | /seo set <yandex|google|metrika|indexnow> <код>`
    ].join('\n');
  }
  if (sub === 'pause') { await saveSettings(p, { enabled: false }); return '⏸ SEO-агент поставлен на паузу. Автозадачи остановлены.'; }
  if (sub === 'resume') { await saveSettings(p, { enabled: true }); return '▶️ SEO-агент возобновлён.'; }
  if (sub === 'autopublish' && (arg === 'on' || arg === 'off')) {
    await saveSettings(p, { autoPublish: arg === 'on' });
    return arg === 'on' ? '✅ Автопубликация статей включена.' : '📝 Автопубликация выключена: новые статьи будут сохраняться в черновики.';
  }
  if (sub === 'report') { return (await buildWeeklyReport(p, ctx.env)); }
  if (sub === 'run' && ['analytics', 'competitors', 'article', 'improve', 'weekly-report'].includes(arg)) {
    const res = await executeTask(p, arg, {}, ctx);
    if (arg === 'article') return res.ok ? `✅ Статья готова (${res.article.status}): ${SITE}/journal/${res.article.slug}/` : `⚠️ Генерация не завершена: ${res.reason}`;
    return `✅ Задача «${arg}» выполнена.`;
  }
  if (sub === 'publish' && arg) {
    const a = await journal.setStatus(p, arg, 'published', 'owner-tg');
    if (!a) return `Не найдена статья «${arg}».`;
    await integrations.pingIndexNow([`${SITE}/journal/${a.slug}/`, `${SITE}/journal/`], ctx.env, ctx.fetchImpl).catch(() => {});
    return `✅ Опубликовано: ${SITE}/journal/${a.slug}/`;
  }
  if (sub === 'rollback' && arg) {
    const a = await journal.rollback(p, arg, val || null, 'owner-tg');
    return a ? `↩️ Статья «${arg}» откачена (версия ${a.version}).` : `Нет сохранённых версий для «${arg}».`;
  }
  if (sub === 'set' && ['yandex', 'google', 'metrika', 'indexnow'].includes(arg) && val) {
    const map = { yandex: 'yandexVerification', google: 'googleVerification', metrika: 'metrikaId', indexnow: 'indexNowKey' };
    await saveSettings(p, { [map[arg]]: val });
    return `✅ Сохранено ${arg}. Теги в <head> уже активны на сайте.`;
  }
  return 'Неизвестная команда. Напишите «/seo status» для списка команд.';
}

// ---------- запуск планировщика на VPS ----------
function start({ getPool, effectivePricing, log = console.log, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const getPricing = effectivePricing || (pool => require('../api/catalog.js').effectivePricing(pool));
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const p = await getPool();
      await head.refresh(p);
      await journal.ensureSeeded(p);
      await journal.publishDue(p);
      const settings = await getSettings(p, env);
      if (!settings.enabled) return;
      await scheduleDue(p);
      await runNextTask(p, { effectivePricing: getPricing, env, fetchImpl });
    } catch (e) {
      log('[seo-agent] ошибка цикла: ' + (e.message || e));
    } finally {
      busy = false;
    }
  };
  (async () => {
    try {
      const p = await getPool();
      await recoverStale(p);
      await head.refresh(p);
      await journal.ensureSeeded(p);
      log('[seo-agent] планировщик запущен (модель: ' + (gemini.textModel(env) || 'не задана') + ')');
    } catch (e) { log('[seo-agent] старт отложен: ' + (e.message || e)); }
  })();
  const timer = setInterval(tick, 5 * 60000);
  timer.unref();
  setTimeout(tick, 20000).unref();
  return { stop: () => clearInterval(timer), tick };
}

module.exports = {
  SYSTEM_PROMPT, TOPIC_BACKLOG, DEFAULT_SETTINGS,
  getSettings, saveSettings, logAction, saveSnapshot, latestSnapshot,
  checkTokenBudget, callGptJson, qualityCheck, pickNextTopic, generateArticle,
  auditAndImprove, buildWeeklyReport, sendWeeklyReport, alertCritical,
  enqueue, executeTask, runNextTask, scheduleDue, recoverStale, handleOwnerCommand, start
};
