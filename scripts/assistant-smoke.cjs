#!/usr/bin/env node
'use strict';
// Нагрузочная проверка ИИ-ассистента: много реальных обращений покупателей через тот же API,
// что и на сайте, с заглушкой модели и заглушкой Telegram. Ищем не «красивые ответы», а ошибки:
// 5xx, исключения, пустые ответы, выдуманные цены/наличие, неверный handoff, потерю контекста.
//
// Запуск: node scripts/assistant-smoke.cjs [--with-model] [--verbose]
const verbose = process.argv.includes('--verbose');
const withModel = process.argv.includes('--with-model');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://smoke-test';
process.env.SITE_URL = 'https://kilim.site';
process.env.CUSTOMER_ASSISTANT = '1';
process.env.TELEGRAM_BOT_TOKEN = '123456:' + 'S'.repeat(35);
process.env.TELEGRAM_CHAT_ID = '999';
if (!withModel) { delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_MODEL; delete process.env.GEMINI_CHAT_MODEL; }
else { process.env.GEMINI_API_KEY = 'smoke-key'; process.env.GEMINI_CHAT_MODEL = 'gemini-2.5-flash'; }

const { newDb } = require('pg-mem');
const memory = newDb();
const { Pool } = memory.adapters.createPg();
global.__mirazhTestPool = new Pool();

const problems = [];
const origError = console.error;
console.error = (...a) => {
  const line = a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  if (/kilim\.ai\.routing|ai-error|order_error|notify\.telegram_failed/.test(line)) problems.push('log: ' + line.slice(0, 200));
  origError(...a);
};

const origin = 'https://kilim.site';
async function request(api, body, ip = '10.9.0.1') {
  let status = 200, data;
  const res = { setHeader() {}, status(c) { status = c; return this; }, json(v) { data = v; return this; }, end() { return this; } };
  await api({ method: 'POST', body, query: undefined, headers: { origin, 'x-requested-with': 'Mirazh', 'x-forwarded-for': ip } }, res);
  return { status, data };
}

// Заглушка модели: отвечает по смыслу вопроса, чтобы проверить обработку ответа, а не ум модели.
function modelReply(prompt) {
  const p = String(prompt);
  if (/СЕЙЧАС СМОТРИТ|ВЫБРАЛ этот ковёр/.test(p)) return { answer: 'Да, этот размер в наличии. Цена и доставка — как в карточке.', handoff: false };
  if (/ЭТАП ВОРОНКИ: 6|ПРАВИЛА СКИДОК/.test(p)) return { answer: 'Могу предложить условия по правилам магазина — скидка 10% при заказе в течение суток.', handoff: false };
  if (/ОТВЕТСТВЕННОСТЬ|возврат|гаранти/i.test(p)) return { answer: 'Условия возврата подтвердит владелец магазина.', handoff: true, handoffReason: 'returns' };
  return { answer: 'Подобрал варианты — посмотрите номера и скажите, какой ближе.', handoff: false, selectedIds: [] };
}

const realFetch = global.fetch;
let modelCalls = 0;
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (/api\.telegram\.org/.test(u)) return { ok: true, json: async () => ({ ok: true, result: {} }) };
  if (/googleapis|generativelanguage|seller\.ru|openai/.test(u)) {
    modelCalls++;
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch {}
    const prompt = body.contents && body.contents.at(-1) && body.contents.at(-1).parts && body.contents.at(-1).parts.at(-1).text || '';
    const out = modelReply(prompt);
    if (/responseMimeType|json/i.test(JSON.stringify(body.generationConfig || {}))) return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(out) }] } }] }) };
    return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(out) }] } }], usageMetadata: { totalTokenCount: 900 } }) };
  }
  return { ok: true, json: async () => ({}) };
};

const { inventedPrices } = require('../lib/price-guard.cjs');   // суммы в ответах берутся только из каталога

// Диалоги: то, что реально пишут покупатели ковров.
const DIALOGUES = [
  ['Привет', 'Какой размер нужен для гостиной 18 метров?', '2 на 3', 'А есть подешевле?', 'Беру второй'],
  ['Здравствуйте! Ищу ковёр в детскую, ребёнок аллергик', '2х3', 'Сколько стоит доставка в Казань?', 'Спасибо!'],
  ['Ковёр 2х3 турция серый', 'А можно фото крупнее?', 'Скидку сделаете, если возьму два?', 'Хорошо, оформляйте'],
  ['Есть иранский ковёр 2 на 2?', 'А прямоугольный такого размера?', 'Какие есть варианты до 30000?'],
  ['Сколько стоит Paris 4140 PIGEON?', 'А в наличии 1,5 на 2,25?', 'Посчитайте два на два'],
  ['У меня кошка, ковёр нужен немаркий', 'Гостиная 20 м²', '1,6 на 2,3', 'Что посоветуете по уходу?'],
  ['Можно вернуть ковёр, если не подойдёт?', 'А гарантия сколько?'],
  ['Добрый день, нужен ковёр в спальню', 'бежевый', '2х3', 'А есть в наличии сегодня?'],
  ['Доставка в Крым возможна?', 'Симферополь'],
  ['Ковёр под заказ 6 на 10 бывает?', 'А сроки какие?'],
  ['привет сколько стоит ковер 3 на 4', 'а доставка по москве бесплатная?'],
  ['Есть ли рассрочка?', 'А оплата при получении?'],
  ['Ковёр 2х3 иран классика', 'Не нравится ничего', 'Хочется посветлее, без коричневого'],
  ['Пришлите видео ковра AMIRAL 23408', 'Спасибо, подумаю'],
  ['Ковёр в прихожую, дорожка', 'длина 3 метра', 'Сколько будет?'],
  ['Здравствуйте, подберите ковёр', 'не знаю какой', 'в гостиную'],
  ['А что лучше: полипропилен или шерсть?', 'Спасибо, понятно'],
  ['Ковёр 2 на 3 за 40000', 'а есть скидка?', 'ладно, беру'],
  ['Скажите артикул 3444A', 'А какой размер есть?'],
  ['Мне нужен ковёр как на фото у вас на сайте https://kilim.site/?product=kovry-opt-38941', 'а размер 1,5 на 2,25 есть?'],
  // Форма против размера: ассистент должен честно сказать, чего нет, и не терять контекст размера.
  ['Есть ковёр 2 на 2?', 'А квадратный?', 'А прямоугольный такого размера?', 'Тогда что есть до 25000?'],
  // Скидка уже после показа вариантов: правила магазина, а не «давайте сначала подберём».
  ['Ковёр 2х3 бежевый', 'Скидку сделаете, если возьму два?'],
  // Возврат → доставка в Крым → доплата: три разных повода передать владельцу в одном диалоге.
  ['Есть ковёр 2х3?', 'Доставка в Крым возможна?', 'А если не подойдёт, вернуть можно?']
];

(async () => {
  const api = require('../api/catalog.js');
  await require('../lib/db.cjs').db(); // схема создаётся один раз внутри db()
  let turns = 0, bad = 0;
  const started = Date.now();

  for (const [di, lines] of DIALOGUES.entries()) {
    const visitor = 'smoke-' + String(di).padStart(4, '0');
    const ip = '10.9.' + Math.floor(di / 200) + '.' + (di % 200 + 1);
    for (const [ti, text] of lines.entries()) {
      turns++;
      let r;
      try { r = await request(api, { action: 'chat', text, visitorId: visitor }, ip); }
      catch (e) { bad++; problems.push(`исключение в API: «${text}» → ${String(e && e.message).slice(0, 160)}`); continue; }
      const d = r.data || {};
      if (r.status >= 500) { bad++; problems.push(`HTTP ${r.status} на «${text}» → ${String(d.error || '').slice(0, 120)}`); }
      else if (r.status === 429) { problems.push(`лимит на «${text}» (диалог ${di}, шаг ${ti + 1}) — проверьте, не блокирует ли лимит нормального покупателя`); }
      else if (r.status === 200 && d.reply === undefined && !d.askContact && !d.selection) {
        bad++; problems.push(`пустой ответ на «${text}» → ${JSON.stringify(d).slice(0, 120)}`);
      }
      const reply = String(d.reply == null ? '' : d.reply);
      if (/undefined|NaN|\[object Object\]|null ₽|₽ 0/.test(reply)) { bad++; problems.push(`мусор в ответе на «${text}»: ${reply.slice(0, 140)}`); }
      if (/себестоимост|закупочн|поставщик(а|у) .*закупк|марж[аи] .*склад/i.test(reply)) { bad++; problems.push(`внутренние данные покупателю на «${text}»: ${reply.slice(0, 140)}`); }
      if (d.handoff === true && !/Обращение|передал|менеджер|владел|перезвон|свяж/i.test(reply) && !withModel) problems.push(`handoff без объяснения покупателю на «${text}»`);
      const invented = inventedPrices(reply);
      if (invented.length) { bad++; problems.push(`выдуманная цена в ответе на «${text}»: ${invented.join(', ')} ₽ — ${reply.slice(0, 120)}`); }
      // Качество текста: покупатель не должен получить техническую заглушку или служебные слова.
      if (/Обновите страницу|Сервис временно недоступен|повторите (попытку )?позже|попробуйте (ещё|еще) раз|что-то пошло не так|внутренняя ошибка/i.test(reply)) {
        bad++; problems.push(`техническая отписка вместо ответа на «${text}»: ${reply.slice(0, 160)}`);
      }
      if (/\bhandoff\b|промпт|prompt|api[- ]?key|stack|TypeError|undefined is not|schema/i.test(reply)) {
        bad++; problems.push(`служебное слово в ответе на «${text}»: ${reply.slice(0, 160)}`);
      }
      // Вопрос по каталогу (размер, цвет, бюджет) без цены, без уточняющего вопроса и без объяснения — пустой ответ по сути.
      const catalogueQ = /(\d\s*(?:на|х|x|\*)\s*\d|до\s*\d{4,}|подешевле|дешевле|в наличии)/i.test(text);
      const useful = /₽|\?|нет |не наш|не бывает|подбер|посмотрите|есть только|владел|передал|обсужда|уточня/i.test(reply);
      if (catalogueQ && !useful) { bad++; problems.push(`ответ без пользы на вопрос по каталогу «${text}»: ${reply.slice(0, 160)}`); }
      if (reply.replace(/\s+/g, ' ').trim().length < 20) { bad++; problems.push(`слишком короткий ответ на «${text}»: ${JSON.stringify(reply)}`); }
      if (verbose) console.log(`${di}.${ti + 1} [${d.source || '-'}${d.handoff ? '/handoff' : ''}] «${text}» → ${r.status} ${reply.slice(0, 90).replace(/\n/g, ' ')}`);
    }
  }
  global.fetch = realFetch;
  console.error = origError;

  const ms = Date.now() - started;
  const report = {
    event: 'assistant.smoke',
    mode: withModel ? 'model' : 'offline',
    dialogues: DIALOGUES.length,
    turns,
    modelCalls,
    ms,
    avgMs: Math.round(ms / Math.max(1, turns)),
    problems: [...new Set(problems)],
    ok: problems.length === 0
  };
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
})();
