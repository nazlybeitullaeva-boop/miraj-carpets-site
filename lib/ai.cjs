'use strict';
// ИИ-менеджер «Мираж» in the storefront chat and Telegram (Business and the bot itself).
// Who he is, the shop facts, voice, sales rules and expertise: lib/manager.cjs (one manager for chat, product texts and analysis).
// Cheap by design: greetings, contacts and exact article lookups are answered by rules (no tokens);
// repeated first questions come from a cache; only the rest go to the model with a short,
// relevant slice of the catalogue. The model answers only from these facts and hands everything
// else to the owner (Kemal) instead of guessing.
const { createHash } = require('node:crypto');
const G = require('./gemini.cjs');
const P = require('../assets/pricing.js');
const catalog = require('../data/catalog.json');
const specs = require('../data/collections.json');
const M = require('./manager.cjs');
const { SITE, shopFacts, contactLine } = M;

const STOCK = { in: 'В наличии', order: 'Под заказ', out: 'Нет в наличии' };
const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';
const norm = t => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}x×,.\s-]/gu, ' ').replace(/\s+/g, ' ').trim();
const digest = t => createHash('sha256').update(t).digest('hex');

let prepared = null;
async function products(effectivePricing, p) {
  if (prepared && prepared.at > Date.now() - 600000) return prepared.list;
  const list = P.prepare(catalog, await effectivePricing(p), specs).filter(x => x.minPrice);
  prepared = { at: Date.now(), list };
  return list;
}
// Only GEMINI_API_KEY is needed; the model defaults to Google's fast «latest» flash (see lib/gemini.cjs).
function configured(env = process.env) {
  return G.chatModel(env) || false;
}
// What the buyer asks for: article/collection words, country, shape, size, colour and budget.
const COLORS = [[/бежев|кремов|молочн|айвори|слонов/, 'Бежевый'], [/(^|\s)сер(ый|ая|ое|ые|ого|ую|ых|ом|о-)/, 'Серый'], [/(^|\s)син(ий|яя|ее|ие|его|юю|их)|голуб|(^|\s)нави/, 'Синий'],
  [/красн|бордо/, 'Красный'], [/зелен/, 'Зелёный'], [/золот|желт/, 'Золотой'], [/(^|\s)черн/, 'Чёрный'], [/(^|\s)бел(ый|ая|ое|ые|ого|ую|ых|ом|о-)/, 'Белый'],
  [/коричн|шоколад|кофейн/, 'Коричневый'], [/розов|пудров/, 'Розовый'], [/терракот/, 'Терракотовый'], [/фиолет|сирен|лилов/, 'Фиолетовый'], [/разноцвет|ярк/, 'Разноцветный']];
function budgetOf(q) {
  // «до 20 тысяч», «до 20000», «не дороже 15 000 ₽», «бюджет 30к»
  const m = q.match(/(?:до|не дороже|не больше|в пределах|бюджет(?:ом)?|за)\s*(\d+(?:[ .]\d{3})*)\s*(тыс\S*|т\.?\s?р\S*|к(?=\s|$)|руб\S*|р(?=\s|$))?/);
  if (!m) return null;
  // «до 30 ноября», «до 5 дней», «до 3 метров» are a date, a term or a length, not a budget.
  if (!m[2] && /^\s*(январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр|числ|-?го\b|час|минут|дн|недел|месяц|лет|год|см\b|м\b|метр|шт)/.test(q.slice(m.index + m[0].length))) return null;
  let n = Number(m[1].replace(/[ .]/g, ''));
  if (/^(тыс|т|к)/.test(m[2] || '') || n < 1000) n *= 1000;
  return n >= 1000 && n <= 5000000 && (/^(до|не|в|бюд)/.test(m[0]) || m[2]) ? { value: n, text: m[0] } : null;
}
function parseQuery(raw) {
  const budget = budgetOf(raw), q = budget ? raw.replace(budget.text, ' ') : raw;
  const words = (q.match(/[a-z0-9][a-z0-9_-]{2,}/g) || []).filter(w => !/^\d+(?:[.,]\d+)?[x×]\d/.test(w) && (/[a-z]/.test(w.replace(/x/g, '')) || /^\d{4,}$/.test(w)));
  const size = q.match(/(\d+(?:[.,]\d+)?)\s*(?:x|х|×|\*|на)\s*(\d+(?:[.,]\d+)?)/);
  let sz = size ? [size[1], size[2]].map(v => { const n = parseFloat(v.replace(',', '.')); return n > 20 ? n / 100 : n; }) : null;
  // «Комната 3 на 4» is a room, not a carpet: the carpet is picked ~90 cm smaller (floor stays visible along the walls).
  const roomSize = !!(sz && /(комнат|помещени|площад\S* (комнат|зал|спальн)|зал\S* \d|спальн\S* \d|гостин\S* \d)/.test(q) && Math.min(...sz) >= 2.5);
  if (roomSize) sz = sz.map(v => Math.max(1.2, Math.round((v - 0.9) * 10) / 10));
  const country = /иран/.test(q) ? 'Иран' : /турц|турец/.test(q) ? 'Турция' : /кита/.test(q) ? 'Китай' : '';
  const shape = /дорожк/.test(q) ? 'дорожка' : /кругл/.test(q) ? 'круглый' : /овал/.test(q) ? 'овальный' : /квадрат/.test(q) ? 'квадратный' : '';
  const colors = COLORS.filter(([re]) => re.test(q)).map(([, name]) => name);
  const design = /классик|классич|восточн|узор|медальон|вензел/.test(q) ? 'Классический' : /современ|модерн|абстрак|геометр|однотон|минимал|лофт|скандинав/.test(q) ? 'Современный' : '';
  const room = /спальн/.test(q) ? 'Спальня' : /гостин|(^|\s)зал/.test(q) ? 'Гостиная' : /детск/.test(q) ? 'Детская' : /прихож|коридор/.test(q) ? 'Прихожая' : '';
  return { words, sz, country, shape, colors, budget: budget && budget.value, design, room, roomSize };
}
function sizeHit(s, sz, tol) {
  const m = String(s.label).match(/^(\d+(?:,\d+)?)x(\d+(?:,\d+)?)/); if (!m) return false;
  const a = [m[1], m[2]].map(v => parseFloat(v.replace(',', '.')));
  return (Math.abs(a[0] - sz[0]) < tol && Math.abs(a[1] - sz[1]) < tol) || (Math.abs(a[0] - sz[1]) < tol && Math.abs(a[1] - sz[0]) < tol);
}
function relevant(list, q, stock, limit = 4) {
  const { words, sz, country, shape, colors, budget, design, room, roomSize } = parseQuery(q);
  if (!words.length && !sz && !country && !shape && !colors.length && !budget && !design && !room) return [];
  const pass = tol => {
  const scored = [];
  for (const p of list) {
    const st = stock[p.id] || stock[p.baseId];
    if (st && st.status === 'hidden') continue;
    const hay = `${p.name} ${p.sku} ${p.collection}`.toLowerCase();
    let score = 0;
    for (const w of words) if (hay.includes(w)) score += 5;
    if (words.length && !score) continue; // named a model or collection: only those
    if (country) { if (p.country !== country) continue; score += 1; }
    if (shape) { if (!String(p.shape || '').includes(shape)) continue; score += 1; }
    if (colors.length) { if (!colors.some(c => (p.colors || []).includes(c))) continue; score += 2; }
    if (sz) { if (!p.sizes.some(s => sizeHit(s, sz, tol))) continue; score += 3; }
    if (budget && !p.sizes.some(s => s.retailPrice && !s.perMeter && s.retailPrice <= budget && (!sz || sizeHit(s, sz, tol)))) continue;
    if (design) { if ((p.designs || []).length && !p.designs.includes(design)) continue; if ((p.designs || []).includes(design)) score += 2; }
    if (room && (p.rooms || []).length) { if (!p.rooms.includes(room)) continue; score += 1; }
    // The sizes the buyer asked about (and, with a budget, the biggest one that fits it) go first, so the model sees and names them.
    const first = sz || budget ? p.sizes.filter(s => (!sz || sizeHit(s, sz, tol)) && (!budget || (s.retailPrice && !s.perMeter && s.retailPrice <= budget))).sort((x, y) => (y.retailPrice || 0) - (x.retailPrice || 0)) : [];
    const best = budget && first.length ? first[0].retailPrice || 0 : 0;
    scored.push([score, first.length ? { ...p, sizes: [...first, ...p.sizes.filter(s => !first.includes(s))] } : p, best]);
  }
  // Best score first; among equals show different collections and one shape per design, not 4 shapes of one carpet.
  scored.sort((a, b) => b[0] - a[0] || (budget ? b[2] - a[2] : 0)); // with a budget: the most carpet for the money first
  const out = [], seen = new Set(), perCollection = {};
  for (const round of [1, 2, Infinity]) for (const [score, p] of scored) {
    if (out.length >= limit) break;
    if (out.includes(p) || score < (scored[0] || [0])[0] - (round === Infinity ? 99 : 0)) continue;
    if (round < Infinity && (seen.has(p.baseId || p.id) || (perCollection[p.collection] || 0) >= round)) continue;
    out.push(p); seen.add(p.baseId || p.id); perCollection[p.collection] = (perCollection[p.collection] || 0) + 1;
  }
  return out;
  };
  const exact = pass(roomSize ? 0.41 : 0.11); // 2x3 also finds 2x2,9 and 2x2,95: buyers mean the same carpet
  if (roomSize) { exact.room = true; return exact; }
  // Avito chats: buyers left when the answer was just «нету». No exact size → the nearest sizes (±40 cm) instead.
  if (exact.length || !sz) return exact;
  const near = pass(0.41); near.nearest = true; return near;
}
function status(p, s, stock) {
  const st = stock[p.id] || stock[p.baseId] || {};
  return STOCK[(st.sizes || {})[s.label]] || STOCK[st.status] || s.stockStatus || 'уточняется';
}
function productFacts(p, stock) {
  const sizes = p.sizes.slice(0, 8).map(s => `${String(s.label).split(' · ')[0]} — ${s.retailPrice ? rub(s.retailPrice) + (s.perMeter ? ' за 1 м длины' : '') : 'цена по запросу'} (${status(p, s, stock)})`).join('; ');
  const sp = p.specs || {};
  const traits = [sp.material || p.material, sp.pile && 'ворс ' + sp.pile, sp.density && 'плотность ' + sp.density, sp.base && 'основа ' + sp.base, sp.production,
    (p.designs || [])[0] || sp.design, (p.colors || []).length && 'цвет: ' + p.colors.join('/').toLowerCase(), sp.purpose && 'для: ' + sp.purpose.toLowerCase(), sp.fringe].filter(Boolean).join(', ');
  return `${p.name} | ${p.country}, коллекция ${p.collection}, ${traits || 'характеристики уточняются'} | ${p.pricePerM2 ? rub(p.pricePerM2) + ' за м²' : ''} | размеры: ${sizes}${p.sizes.length > 8 ? '; и другие' : ''} | ${SITE}/?product=${encodeURIComponent(p.id)}`;
}
// Answers that need no model at all.
function rules(q, c, list, stock) {
  if (q.length <= 30 && /^(здравств|привет|добр(ый|ое|ого)|салам|ассалям|hello|hi\b)/.test(q)) return 'Здравствуйте! Спасибо, что обратились к нам)) Я менеджер-консультант магазина «Мираж». Подскажите, какой размер вас интересует? Сразу скажу цену и что есть в наличии 🤝';
  if (q.length <= 40 && /^(спасибо|благодар|понятно|ок\b|хорошо)/.test(q)) return 'Пожалуйста)) Если появятся вопросы — пишите, всегда рады помочь 🙏';
  if (q.length <= 60 && /(номер|телефон|контакт|как связаться|ватсап|whatsapp|позвонить)/.test(q)) return `Связаться с менеджером: ${contactLine(c) || 'через форму на сайте'}.`;
  // The two most frequent Avito questions after the price: answered the same way every time, no tokens.
  if (q.length <= 80 && /(авито\s*доставк|доставк\S*\s+(через\s+)?авито|через авито|сделк\S* (через|на) авито)/.test(q)) return 'По Москве у нас своя доставка с оплатой при получении, в другие регионы отправляем через СДЭК. Авито Доставки, к сожалению, нет. Перед отправкой снимем видео вашего ковра, проверим на брак, упакуем компактно и пришлём фото квитанции СДЭК для отслеживания 🤝';
  if (q.length <= 70 && !/крым|севастопол|симфероп/.test(q) && /(где (можно )?(посмотреть|глянуть)|посмотреть вживую|вживую|шоурум|шоу рум|адрес склад|где (ваш )?склад|где вы находитесь|где находитесь|можно приехать|самовывоз|забрать сам)/.test(q)) return 'Самовывоза и шоурума у нас нет — ковры доставляем: по Москве курьером с оплатой при получении, в другие регионы через СДЭК. Могу прислать видео и дополнительные фото ковра, который вам понравился, — какой смотрите?';
  const art = q.match(/^(?:арт(?:икул)?\.?\s*)?([a-z0-9][a-z0-9_-]{3,})$/);
  if (art) {
    const hits = list.filter(p => p.sku.toLowerCase() === art[1] || p.sku.toLowerCase().replace(/_/g, ' ').startsWith(art[1]));
    if (hits.length >= 1 && hits.length <= 3) return hits.map(p => productFacts(p, stock).split(' | ').join('\n')).join('\n\n') + '\n\nНаличие окончательно подтверждает менеджер. Оформить заказ можно на сайте или здесь.';
  }
  return null;
}
// Answers from the shop facts and the catalogue when the model is not connected, out of budget or failing.
// Only confirmed facts and real catalogue rows: nothing here is invented, so the buyer is never left with «загляните позже».
function offline(q, c, list, stock, channel) {
  const r = offlineText(q, list, stock, channel === 'site');
  return r === null ? null : typeof r === 'string' ? { reply: r, products: [] } : r;
}
function offlineText(q, list, stock, site) {
  if (/(оплатил|перевел|перевела|отправил[аи]? (деньги|оплату)|скинул[аи]? (деньги|оплату)|чек)/.test(q)) return null; // payment reports go to chatpay / the manager
  if (/(возврат|вернуть|обмен|гаранти|брак|жалоб|претензи|опт(ом|овый|овая)?(\s|$)|обрез|нестандарт)/.test(q)) return null;
  const crimea = /(крым|севастопол|симфероп|ялт|керч|евпатор|феодос|алушт|судак|джанко)/.test(q);
  const moscow = /(москв|мкад|подмосков|мытищ|область|королев|химк|балаших|подольск|люберц|красногорск|одинцов)/.test(q);
  if (/(доставк|доставит|доставля|сдэк|cdek|отправ(ит|ля|ка)|привез|курьер|посылк|почт)/.test(q) && !/(когда|срок|сколько дней|сколько идет|успеет)/.test(q)) {
    if (crimea) return null; // price for Crimea is the manager's answer
    const msk = 'По Москве в пределах МКАД доставка бесплатная при заказе от 10 000 ₽, за МКАД и по области курьер 1300–2000 ₽ (точно — по адресу). Оплата при получении, наличными или переводом.';
    const rus = 'В другие города отправляем СДЭК: обычно 1500–3000 ₽, зависит от размера ковра и города. Ковёр складываем компактно, чтобы доставка вышла дешевле. Перед отправкой снимаем видео именно вашего ковра, проверяем на брак и присылаем квитанцию СДЭК для отслеживания. Оплата для регионов — переводом перед отправкой.';
    return (moscow ? msk : /(город|регион|сдэк|cdek|почт|посылк|в [а-я]+(ь|у|е|и)$|в [а-я]+ (сколько|можно|есть))/.test(q) && !moscow ? rus : msk + '\n\n' + rus) +
      (site ? '\n\nНапишите город — подскажу точнее, или оформляйте заказ на сайте: стоимость доставки менеджер назовёт при подтверждении 🤝' : '\n\nНапишите город и размер ковра — подскажу точнее 🤝');
  }
  if (/(оплат|предоплат|наличн|картой|переводом|рассрочк|терминал|как платить)/.test(q)) return 'На сайте платить не нужно. По Москве — оплата при получении, наличными или переводом. В регионы — переводом перед отправкой: заранее присылаем видео именно вашего ковра, проверяем на брак и даём квитанцию СДЭК. Реквизиты менеджер присылает после подтверждения заказа. Терминала и рассрочки нет.';
  if (/скидк|дешевле|уступ|торг/.test(q)) {
    if ((q.match(/\d+/g) || []).some(n => Number(n) > 10 && Number(n) <= 100) || /(больше|еще|торг|уступ|процент)/.test(q)) return null; // more than 10% is the manager's call
    return 'Скидка 10% — при оформлении заказа в течение суток после консультации или при покупке двух ковров (скидки не суммируются). Итоговую сумму со скидкой подтвердит менеджер 🤝';
  }
  const pq = parseQuery(q);
  const searching = pq.sz || pq.budget || pq.colors.length || pq.words.length || /(ищу|нуж(ен|на|но)|есть ли|есть\s|подбер|покаж|цен[аы]|стоит|стоимост|сколько|хочу)/.test(q);
  const found = searching ? relevant(list, q, stock, 5) : [];
  if (found.length) {
    const tol = found.nearest ? 0.41 : 0.11;
    const lines = found.map((p, i) => {
      let sizes = p.sizes.filter(s => s.retailPrice);
      if (pq.sz) { const m = sizes.filter(s => sizeHit(s, pq.sz, tol)); if (m.length) sizes = m; }
      if (pq.budget) { const m = sizes.filter(s => !s.perMeter && s.retailPrice <= pq.budget); if (m.length) sizes = m.sort((a, b) => b.retailPrice - a.retailPrice); }
      else sizes = sizes.sort((a, b) => a.retailPrice - b.retailPrice);
      const s = sizes[0];
      const st = status(p, s, stock);
      return `${i + 1}) ${p.name} — ${rub(s.retailPrice)}${s.perMeter ? ' за 1 м длины' : ''} за ${String(s.label).split(' · ')[0]}${st && st !== 'уточняется' ? ', ' + st.toLowerCase() : ''}\n${SITE}/?product=${encodeURIComponent(p.id)}`;
    });
    const head = found.nearest ? 'Точно такого размера сейчас нет, вот ближайшие по размеру:' : 'Подобрал варианты:';
    const tail = site ? 'Понравился какой-то? Нажмите «Оформить заказ» в карточке ковра или просто напишите номер телефона здесь — менеджер свяжется и всё оформит 🤝'
      : 'Какой понравился? Пришлю видео ковра и посчитаю доставку — напишите город 🤝';
    return { reply: `${head}\n\n${lines.join('\n\n')}\n\nЕщё больше вариантов — в каталоге с фильтрами по размеру, цвету и цене: ${SITE}/#catalog\n\n${tail}`, products: found.map(p => p.id).slice(0, 4) };
  }
  if (/(заказ|купить|куплю|беру|возьму|оформ)/.test(q)) return site
    ? 'С радостью оформим)) Самый быстрый способ — напишите здесь номер телефона и какой ковёр понравился: менеджер свяжется и всё оформит 🤝 Или нажмите «Оформить заказ» в карточке ковра.'
    : 'С радостью оформим)) Напишите, пожалуйста, артикул или ссылку на ковёр, размер, город доставки и телефон получателя 🤝';
  if (searching && (pq.sz || pq.colors.length || pq.budget)) return `По такому запросу в каталоге сейчас ничего не нашлось. Попробуйте соседний размер или другой цвет — или посмотрите весь каталог с фильтрами: ${SITE}/#catalog. ${site ? 'Можете оставить номер телефона здесь — менеджер подберёт вручную и свяжется с вами.' : 'Могу подобрать вручную — напишите, для какой комнаты ковёр.'}`;
  return null;
}
async function callModel(model, system, contents, fetchImpl = fetch) {
  const generationConfig = G.config(model, { temperature: 0.3, maxOutputTokens: 600, responseMimeType: 'application/json',
    responseSchema: { type: 'OBJECT', properties: { answer: { type: 'STRING' }, handoff: { type: 'BOOLEAN' }, intent: { type: 'STRING', enum: ['none', 'order', 'paid'] },
      order: { type: 'OBJECT', properties: { productId: { type: 'STRING' }, size: { type: 'STRING' }, qty: { type: 'NUMBER' }, name: { type: 'STRING' }, phone: { type: 'STRING' }, city: { type: 'STRING' }, address: { type: 'STRING' }, delivery: { type: 'STRING', enum: ['courier', 'cdek', 'pochta', 'tk', ''] } } },
      paidAmount: { type: 'NUMBER' } }, required: ['answer', 'handoff'] } });
  const r = await fetchImpl(G.url(model), { method: 'POST', signal: AbortSignal.timeout(20000),
    headers: G.headers(),
    body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig }) });
  if (!r.ok) throw new Error('model ' + r.status);
  const d = await r.json(), cand = d.candidates && d.candidates[0];
  const out = JSON.parse((cand && cand.content && cand.content.parts || []).map(x => x.text || '').join(''));
  if (typeof out.answer !== 'string' || !out.answer.trim()) throw new Error('empty');
  return { answer: out.answer.trim().slice(0, 1500), handoff: out.handoff === true, intent: ['order', 'paid'].includes(out.intent) ? out.intent : 'none',
    order: out.order && typeof out.order.productId === 'string' ? out.order : null, paidAmount: Number(out.paidAmount) > 0 ? Math.round(Number(out.paidAmount)) : null };
}
// The sales manager's instructions live in lib/manager.cjs (the same manager writes product texts and the owner's analysis).
const SYSTEM = M.chatSystem();

// chat: { key, history[], pausedUntil } — the caller loads/saves it; ctx: { contacts, pool, effectivePricing, stock, limit(bucket,max,min) }
async function answer(text, chat, ctx) {
  const raw = String(text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 600);
  const q = norm(raw);
  if (q.length < 2) return null;
  const lastUser = [...chat.history].reverse().find(h => h.role === 'user');
  if (lastUser && norm(lastUser.text) === q) return null; // the same message again: no answer, no tokens
  const links = raw.match(/https?:\/\/\S+|t\.me\/\S+|www\.\S+/gi) || [];
  if (links.some(l => !l.includes(SITE.replace(/^https?:\/\//, '')))) return { reply: 'Ссылки я не открываю. Напишите, пожалуйста, вопрос текстом — артикул, размер или что ищете.', handoff: false, source: 'spam' };
  const list = await products(ctx.effectivePricing, ctx.pool), stock = ctx.stock || {};
  const quick = rules(q, ctx.contacts, list, stock);
  if (quick) return { reply: quick, handoff: false, source: 'rules' };
  const handoffReply = ctx.channel === 'site'
    ? 'Уточню этот вопрос и отвечу вам здесь же. Чтобы ответ не потерялся, напишите номер телефона — свяжемся с вами, или продолжим в Telegram: я там тоже на связи.'
    : 'Уточню этот вопрос и вернусь к вам с ответом здесь.';
  // No model, no budget or a model error: answer from facts and the catalogue first, hand over only what is left.
  const fallback = source => { const r = offline(q, ctx.contacts || {}, list, stock, ctx.channel); return r ? { reply: r.reply, handoff: false, source: 'offline', products: r.products } : { reply: handoffReply, handoff: true, source }; };
  const model = configured();
  if (!model) return fallback('no-ai');
  // «а в сером?», «а иранский есть?» after «2х3 есть?»: search together with the previous question, so the context is kept.
  let found = relevant(list, q, stock);
  if (lastUser && (!found.length || !/[a-z0-9]{3,}|\d\s*(x|х|на)\s*\d/.test(q))) { const both = relevant(list, norm(lastUser.text) + ' ' + q, stock); if (both.length) found = both; }
  const focus = ctx.focus && ctx.focus.product ? ctx.focus : null;
  const cacheKey = chat.history.length || focus ? null : digest(q + '|' + found.map(p => p.id).join(','));
  const shown = [...(focus ? [focus.product.id] : []), ...found.map(p => p.id).filter(id => !focus || id !== focus.product.id)].slice(0, 4);
  if (cacheKey) {
    const hit = (await ctx.pool.query("SELECT reply,handoff FROM mirazh_ai_cache WHERE key=$1 AND created_at > now() - interval '3 days'", [cacheKey])).rows[0];
    if (hit) return { reply: hit.handoff ? handoffReply : hit.reply, handoff: hit.handoff, source: 'cache', products: hit.handoff ? [] : shown };
  }
  try { await ctx.limit('ai-day:' + new Date().toISOString().slice(0, 10), Number(process.env.AI_DAILY_LIMIT) || 400, 24 * 60); }
  catch { return fallback('budget'); }
  const facts = shopFacts(ctx.contacts) + (focus ? `\nКлиент СЕЙЧАС СМОТРИТ на сайте этот ковёр (выбран размер ${String(focus.size).split(' · ')[0]}); вопросы без названия модели — про него:\n${productFacts(focus.product, stock)}` : '') + (found.length ? (found.room ? '\nКлиент назвал размер КОМНАТЫ, а не ковра. Подобраны ковры примерно на 60–100 см меньше комнаты (так вдоль стен остаётся пол, и комната выглядит больше) — объясни это одной фразой и предложи их:\n' : found.nearest ? '\nТочно такого размера нет. Ковры с БЛИЖАЙШИМИ размерами (скажи об этом клиенту и предложи их):\n' : '\nПодходящие ковры:\n') + found.map(p => productFacts(p, stock)).join('\n') : '\nПодходящих ковров по вопросу не найдено — предложи уточнить артикул, размер или страну либо открыть каталог.');
  const contents = chat.history.slice(-6).map(h => ({ role: h.role === 'user' ? 'user' : 'model', parts: [{ text: h.text.slice(0, 400) }] }));
  contents.push({ role: 'user', parts: [{ text: `ФАКТЫ:\n${facts}\n\nВОПРОС КЛИЕНТА: ${raw}` }] });
  let out;
  try { out = await callModel(model, SYSTEM, contents, ctx.fetch); }
  catch { return fallback('ai-error'); }
  if (cacheKey && out.intent === 'none') await ctx.pool.query('INSERT INTO mirazh_ai_cache(key,reply,handoff) VALUES($1,$2,$3) ON CONFLICT (key) DO UPDATE SET reply=EXCLUDED.reply,handoff=EXCLUDED.handoff,created_at=now()', [cacheKey, out.answer, out.handoff]);
  return { reply: out.handoff ? handoffReply : out.answer, handoff: out.handoff, source: 'ai', intent: out.intent, order: out.order, paidAmount: out.paidAmount, products: out.handoff ? [] : shown };
}
// Conversation memory per chat (last turns only) and the owner's "I'm answering myself" pause.
async function loadChat(p, key) {
  const r = (await p.query('SELECT history,paused_until FROM mirazh_ai_chats WHERE chat_key=$1', [key])).rows[0];
  return { key, history: (r && r.history) || [], pausedUntil: r && r.paused_until ? new Date(r.paused_until) : null };
}
async function saveChat(p, chat, turns, pauseHours) {
  const history = [...chat.history, ...turns].slice(-12).map(h => ({ role: h.role, text: String(h.text).slice(0, 1000), ...(h.owner ? { owner: true, at: h.at } : {}) }));
  const paused = pauseHours ? new Date(Date.now() + pauseHours * 3600000) : chat.pausedUntil;
  await p.query('INSERT INTO mirazh_ai_chats(chat_key,history,paused_until,updated_at) VALUES($1,$2,$3,now()) ON CONFLICT (chat_key) DO UPDATE SET history=EXCLUDED.history,paused_until=EXCLUDED.paused_until,updated_at=now()', [chat.key, JSON.stringify(history), paused]);
}
async function pause(p, key, hours) {
  await p.query("INSERT INTO mirazh_ai_chats(chat_key,history,paused_until,updated_at) VALUES($1,'[]',$2,now()) ON CONFLICT (chat_key) DO UPDATE SET paused_until=EXCLUDED.paused_until,updated_at=now()", [key, new Date(Date.now() + hours * 3600000)]);
}
 // An answer typed in the cabinet goes into the same conversation (site chat shows it on its next check).
async function ownerReply(p, key, text) {
  const chat = await loadChat(p, key);
  await saveChat(p, chat, [{ role: 'model', text, owner: true, at: new Date().toISOString() }]);
}
const isPaused = chat => !!(chat.pausedUntil && chat.pausedUntil > new Date());
module.exports = { answer, offline, parseQuery, loadChat, saveChat, ownerReply, pause, isPaused, configured, relevant, rules, norm, products, shopFacts, SYSTEM };
