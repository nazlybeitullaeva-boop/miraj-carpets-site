'use strict';
// AI consultant for the storefront chat and Telegram (Business and the bot itself).
// Cheap by design: greetings, contacts and exact article lookups are answered by rules (no tokens);
// repeated first questions come from a cache; only the rest go to the model with a short,
// relevant slice of the catalogue. The model answers only from these facts and hands everything
// else to the owner (Kemal) instead of guessing.
const { createHash } = require('node:crypto');
const G = require('./gemini.cjs');
const P = require('../assets/pricing.js');
const catalog = require('../data/catalog.json');
const specs = require('../data/collections.json');
// One manager for everything: identity, shop facts, expertise and sales rules live in lib/manager.cjs.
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
// Products the question is about: article/collection words, country, shape, size, colour, style and budget.
// «Комната 3 на 4» is a room, not a carpet: the carpet is picked ~90 cm smaller (floor stays visible along the walls).
const COLOR_WORDS = [['Бежевый', /беж|крем|молоч|песоч|капучин/], ['Серый', /сер(ый|ая|ое|ого|ые|ых|енький)|графит|антрацит/], ['Синий', /син|голуб|бирюз/],
  ['Красный', /красн|бордо|бордов|вишн/], ['Зелёный', /зелен|оливк|изумруд/], ['Чёрный', /черн/], ['Белый', /бел(ый|ая|ое|ого|ые|ых)|светл/],
  ['Коричневый', /коричн|шоколад/], ['Розовый', /розов|пудров/], ['Терракотовый', /терракот/], ['Фиолетовый', /фиолет|сирен|лилов/], ['Золотой', /золот/], ['Разноцветный', /разноцвет|ярк|цветн/]];
function wishes(q) {
  const colors = COLOR_WORDS.filter(([, re]) => re.test(q)).map(([c]) => c);
  const design = /классик|классич|восточн|узор|медальон|вензел/.test(q) ? 'Классический' : /современ|модерн|абстрак|геометр|однотон|минимал|лофт|скандинав/.test(q) ? 'Современный' : '';
  // «до 30 тыс», «бюджет 25», «не дороже 20000 ₽»; a bare «до 30» counts only after «бюджет» (not «доставка до 30 ноября»).
  const b = q.match(/(бюджет\S*|до|не дороже|не больше|в пределах|около|примерно)\s*(\d[\d ]*(?:[.,]\d+)?)\s*(к\b|тыс\S*|т\.?р|руб\S*|р\b)?/);
  let budget = 0;
  if (b) {
    const n = parseFloat(b[2].replace(/ /g, '').replace(',', '.'));
    budget = /тыс|^к|т\.?р/.test(b[3] || '') ? n * 1000 : n >= 1000 ? n : /бюджет/.test(b[1]) ? n * 1000 : 0;
  }
  const room = /спальн/.test(q) ? 'Спальня' : /гостин|\bзал/.test(q) ? 'Гостиная' : /детск/.test(q) ? 'Детская' : /прихож|коридор/.test(q) ? 'Прихожая' : '';
  return { colors, design, room, budget: budget >= 1000 && budget <= 2000000 ? budget : 0 };
}
function relevant(list, q, stock) {
  const words = (q.match(/[a-z0-9][a-z0-9_-]{2,}/g) || []).filter(w => !/^\d+(?:[.,]\d+)?[x×]\d/.test(w) && (/[a-z]/.test(w.replace(/x/g, '')) || /^\d{4,}$/.test(w)));
  const size = q.match(/(\d+(?:[.,]\d+)?)\s*(?:x|х|×|\*|на)\s*(\d+(?:[.,]\d+)?)/);
  let sz = size ? [size[1], size[2]].map(v => { const n = parseFloat(v.replace(',', '.')); return n > 20 ? n / 100 : n; }) : null;
  const room = !!(sz && /(комнат|помещени|площад\S* (комнат|зал|спальн)|зал\S* \d|спальн\S* \d|гостин\S* \d)/.test(q) && Math.min(...sz) >= 2.5);
  if (room) sz = sz.map(v => Math.max(1.2, Math.round((v - 0.9) * 10) / 10));
  const country = /иран/.test(q) ? 'Иран' : /турц|турец/.test(q) ? 'Турция' : /кита/.test(q) ? 'Китай' : '';
  const shape = /дорожк/.test(q) ? 'дорожка' : /кругл/.test(q) ? 'круглый' : /овал/.test(q) ? 'овальный' : /квадрат/.test(q) ? 'квадратный' : '';
  const w = wishes(q);
  if (!words.length && !sz && !country && !shape && !w.colors.length && !w.design && !w.budget && !w.room) return [];
  const fits = (s, t) => { const m = String(s.label).match(/^(\d+(?:,\d+)?)x(\d+(?:,\d+)?)/); if (!m) return false; const a = [m[1], m[2]].map(v => parseFloat(v.replace(',', '.'))); return (Math.abs(a[0] - sz[0]) < t && Math.abs(a[1] - sz[1]) < t) || (Math.abs(a[0] - sz[1]) < t && Math.abs(a[1] - sz[0]) < t); };
  const pass = tol => {
  const scored = [];
  for (const p of list) {
    const st = stock[p.id] || stock[p.baseId];
    if (st && st.status === 'hidden') continue;
    const hay = `${p.name} ${p.sku} ${p.collection}`.toLowerCase();
    let score = 0;
    for (const x of words) if (hay.includes(x)) score += 5;
    if (words.length && !score) continue; // named a model or collection: only those
    if (country) { if (p.country !== country) continue; score += 1; }
    if (shape) { if (!String(p.shape || '').includes(shape)) continue; score += 1; }
    const sizes = sz ? p.sizes.filter(s => fits(s, tol)) : p.sizes;
    if (sz) { if (!sizes.length) continue; score += 3; }
    if (w.colors.length) { if (!(p.colors || []).some(c => w.colors.includes(c))) continue; score += 2; }
    if (w.design) { if ((p.designs || []).length && !p.designs.includes(w.design)) continue; score += (p.designs || []).includes(w.design) ? 2 : 0; }
    if (w.room && (p.rooms || []).length) { if (!p.rooms.includes(w.room)) continue; score += 1; }
    // Budget: the best size that fits it (the biggest one up to the budget), not a 60x110 rug.
    const inBudget = w.budget ? sizes.filter(s => s.retailPrice && !s.perMeter && s.retailPrice <= w.budget) : sizes;
    if (w.budget) { if (!inBudget.length) continue; score += 1; }
    const best = Math.max(0, ...inBudget.map(s => s.retailPrice || 0));
    // The sizes the buyer asked about go first, so the model sees (and names) them.
    const first = sz || w.budget ? inBudget : [];
    scored.push([score, best, first.length ? { ...p, sizes: [...first.sort((a, b) => (b.retailPrice || 0) - (a.retailPrice || 0)), ...p.sizes.filter(s => !first.includes(s))] } : p]);
  }
  // Equal match: with a budget the most carpet for the money first, otherwise the catalogue order.
  return scored.sort((a, b) => b[0] - a[0] || (w.budget ? b[1] - a[1] : 0)).slice(0, 5).map(x => x[2]);
  };
  const exact = pass(room ? 0.41 : 0.11); // 2x3 also finds 2x2,9 and 2x2,95: buyers mean the same carpet
  if (room) { exact.room = true; return exact; }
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
    ? 'Уточню этот вопрос и отвечу вам прямо здесь, в этом чате — загляните чуть позже. Если удобнее, продолжим в Telegram: я там тоже на связи.'
    : 'Уточню этот вопрос и вернусь к вам с ответом здесь.';
  const model = configured();
  if (!model) return { reply: handoffReply, handoff: true, source: 'no-ai' };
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
  catch { return { reply: handoffReply, handoff: true, source: 'budget' }; }
  const facts = shopFacts(ctx.contacts) + (focus ? `\nКлиент СЕЙЧАС СМОТРИТ на сайте этот ковёр (выбран размер ${String(focus.size).split(' · ')[0]}); вопросы без названия модели — про него:\n${productFacts(focus.product, stock)}` : '') + (found.length ? (found.room ? '\nКлиент назвал размер КОМНАТЫ, а не ковра. Подобраны ковры примерно на 60–100 см меньше комнаты (так вдоль стен остаётся пол, и комната выглядит больше) — объясни это одной фразой и предложи их:\n' : found.nearest ? '\nТочно такого размера нет. Ковры с БЛИЖАЙШИМИ размерами (скажи об этом клиенту и предложи их):\n' : '\nПодходящие ковры:\n') + found.map(p => productFacts(p, stock)).join('\n') : '\nПодходящих ковров по вопросу не найдено — предложи уточнить артикул, размер или страну либо открыть каталог.');
  const contents = chat.history.slice(-6).map(h => ({ role: h.role === 'user' ? 'user' : 'model', parts: [{ text: h.text.slice(0, 400) }] }));
  contents.push({ role: 'user', parts: [{ text: `ФАКТЫ:\n${facts}\n\nВОПРОС КЛИЕНТА: ${raw}` }] });
  let out;
  try { out = await callModel(model, SYSTEM, contents, ctx.fetch); }
  catch { return { reply: handoffReply, handoff: true, source: 'ai-error' }; }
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
module.exports = { answer, loadChat, saveChat, ownerReply, pause, isPaused, configured, relevant, rules, norm, products, shopFacts, SYSTEM };
