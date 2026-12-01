'use strict';
// ИИ-менеджер «Kilim» in the storefront chat and Telegram (Business and the bot itself).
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
const MEM = require('./memory.cjs');
const { SITE, shopFacts, contactLine } = M;

const STOCK = { in: 'В наличии', order: 'Под заказ', out: 'Нет в наличии' };
const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';
const norm = t => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}x×,.\/\s-]/gu, ' ').replace(/\s+/g, ' ').trim();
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
// The whole range in a few lines (countries, collections, shapes, sizes, prices, materials) — so «что у вас вообще есть»,
// «самый дешёвый», «есть овальные?» are answered without a search. Rebuilt with the 10-minute product cache.
let overview = { at: 0, text: '' };
function rangeOverview(list) {
  if (overview.at > Date.now() - 600000 && overview.text) return overview.text;
  const dims = s => { const m = String(s.label).match(/^(\d+(?:,\d+)?)x(\d+(?:,\d+)?)/); return m ? [parseFloat(m[1].replace(',', '.')), parseFloat(m[2].replace(',', '.'))] : null; };
  const by = {};
  for (const p of list) {
    const c = by[p.country] = by[p.country] || { models: 0, collections: new Set(), shapes: new Set(), materials: new Set(), min: Infinity, max: 0, area: [Infinity, 0] };
    c.models++; c.collections.add(p.collection); c.shapes.add(String(p.shape || '').replace('ковровая ', '')); const m = (p.specs && p.specs.material) || p.material; if (m && m !== 'Уточняется') c.materials.add(m);
    for (const s of p.sizes) { if (!s.retailPrice || s.perMeter) continue; c.min = Math.min(c.min, s.retailPrice); c.max = Math.max(c.max, s.retailPrice); const d = dims(s); if (d) { const a = d[0] * d[1]; if (a < c.area[0]) { c.area[0] = a; c.small = String(s.label).split(' · ')[0]; } if (a > c.area[1]) { c.area[1] = a; c.big = String(s.label).split(' · ')[0]; } } }
  }
  const lines = Object.entries(by).sort((a, b) => b[1].models - a[1].models).map(([k, c]) => `${k}: ${c.models} моделей, коллекции ${[...c.collections].slice(0, 25).join(', ')}${c.collections.size > 25 ? ' и др.' : ''}; формы: ${[...c.shapes].filter(Boolean).join(', ')}; материалы: ${[...c.materials].slice(0, 6).join(', ')}; размеры от ${c.small} до ${c.big}; цены от ${rub(c.min)} до ${rub(c.max)}`);
  overview = { at: Date.now(), text: '\nАССОРТИМЕНТ ЦЕЛИКОМ (для общих вопросов; конкретные ковры — в списке ниже):\n' + lines.join('\n') };
  return overview.text;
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
const SPELLED = { 'один': '1', 'одна': '1', 'полтора': '1,5', 'два': '2', 'две': '2', 'три': '3', 'четыре': '4', 'пять': '5', 'шесть': '6' };
function parseQuery(raw) {
  raw = String(raw).replace(/(^|\s)(один|одна|полтора|два|две|три|четыре|пять|шесть)(?=\s+на\s+(?:один|одна|полтора|два|две|три|четыре|пять|шесть|\d))/g, (m, sp, w) => sp + SPELLED[w])
    .replace(/(\d(?:[.,]\d+)?\s+на\s+)(один|одна|полтора|два|две|три|четыре|пять|шесть)(?=\s|$)/g, (m, a, w) => a + SPELLED[w]);
  const budget = budgetOf(raw), q = budget ? raw.replace(budget.text, ' ') : raw;
  const words = (q.match(/[a-z0-9][a-z0-9_-]{2,}/g) || []).filter(w => !/^\d+(?:[.,]\d+)?[x×]\d/.test(w) && (/[a-z]/.test(w.replace(/x/g, '')) || /^\d{4,}$/.test(w)));
  const size = q.match(/(\d+(?:[.,]\d+)?)\s*(?:x|х|×|\*|\/|на)\s*(\d+(?:[.,]\d+)?)/); // 2x3, 2х3, 2*3, 2/3, 2 на 3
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
function relevant(list, q, stock, limit = 4, skipSize = false) {
  const { words, country, shape, colors, budget, design, room, roomSize } = parseQuery(q), sz = skipSize ? null : parseQuery(q).sz;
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
  const near = pass(0.41); near.nearest = true;
  if (!near.length && !words.length) { const far = closest(list, q, stock, limit); far.nearest = true; far.far = true; return far; }
  if (near.length || !words.length) return near;
  // «Paris 4140 PIGEON 2 на 2»: the model exists, the size does not — show the model with the sizes it has.
  const named = relevant(list, q, stock, limit, true);
  named.sizeMissing = sz; return named;
}
// Asked for a size larger than anything in the catalogue (e.g. 6x10): name the largest real sizes instead of a bare «нет».
function biggerThanAll(list, q, stock) {
  const { sz } = parseQuery(q); if (!sz) return '';
  const area = s => { const m = String(s.label).match(/^(\d+(?:,\d+)?)x(\d+(?:,\d+)?)/); return m ? parseFloat(m[1].replace(',', '.')) * parseFloat(m[2].replace(',', '.')) : 0; };
  const rows = [];
  for (const p of list) { const st = stock[p.id] || stock[p.baseId]; if (st && st.status === 'hidden') continue; for (const s of p.sizes) if (s.retailPrice && !s.perMeter) rows.push([area(s), p, s]); }
  rows.sort((a, b) => b[0] - a[0]);
  if (!rows.length || rows[0][0] >= sz[0] * sz[1] * 0.8) return '';
  const seen = new Set(), top = rows.filter(([, p]) => !seen.has(p.baseId || p.id) && seen.add(p.baseId || p.id)).slice(0, 3);
  return `\nТакого большого размера (${sz[0]}x${sz[1]} м) в каталоге нет. Самые большие ковры сейчас:\n` + top.map(([, p, s]) => `${p.name} — ${String(s.label).split(' · ')[0]} — ${rub(s.retailPrice)} (${status(p, s, stock)}) | ${SITE}/?product=${encodeURIComponent(p.id)}`).join('\n') +
    '\nСкажи клиенту, что такого размера нет, предложи эти варианты, а нестандартный размер или изготовление под заказ — handoff.';
}
// No size within ±40 cm: carpets (same country, shape, colour, budget) whose sizes are closest to the asked one.
function closest(list, q, stock, limit) {
  const { sz, country, shape, colors, budget } = parseQuery(q); if (!sz) return [];
  const dims = s => { const m = String(s.label).match(/^(\d+(?:,\d+)?)x(\d+(?:,\d+)?)/); return m ? [parseFloat(m[1].replace(',', '.')), parseFloat(m[2].replace(',', '.'))] : null; };
  const gap = d => Math.min(Math.abs(d[0] - sz[0]) + Math.abs(d[1] - sz[1]), Math.abs(d[0] - sz[1]) + Math.abs(d[1] - sz[0]));
  const rows = [];
  for (const p of list) {
    const st = stock[p.id] || stock[p.baseId]; if (st && (st.status === 'hidden' || st.status === 'out')) continue;
    if (country && p.country !== country) continue; if (shape && !String(p.shape || '').includes(shape)) continue;
    if (colors.length && !colors.some(c => (p.colors || []).includes(c))) continue;
    let best = Infinity; for (const s of p.sizes) { const d = dims(s); if (d && s.retailPrice && !s.perMeter && (!budget || s.retailPrice <= budget)) best = Math.min(best, gap(d)); }
    if (best < Infinity) rows.push([best, p]);
  }
  rows.sort((a, b) => a[0] - b[0]);
  const seen = new Set(), out = [];
  for (const [, p] of rows) { if (seen.has(p.baseId || p.id)) continue; seen.add(p.baseId || p.id); out.push(p); if (out.length >= limit) break; }
  return out;
}
function status(p, s, stock) {
  const st = stock[p.id] || stock[p.baseId] || {};
  return STOCK[(st.sizes || {})[s.label]] || STOCK[st.status] || s.stockStatus || 'уточняется';
}
function productFacts(p, stock) {
  const sizes = p.sizes.slice(0, 8).map(s => `${String(s.label).split(' · ')[0]}${/круглый|овальный|квадратный|дорожка/.test(String(s.label).split(' · ')[1] || '') ? ' ' + String(s.label).split(' · ')[1].replace('ковровая ', '') : ''} — ${s.retailPrice ? rub(s.retailPrice) + (s.perMeter ? ' за пог. м' : '') : 'цена по запросу'} (${status(p, s, stock)})`).join('; ');
  const sp = p.specs || {};
  const spec = [sp.material || (p.material && p.material !== 'Уточняется' ? p.material : 'материал уточняется'), sp.pile && 'ворс ' + sp.pile, sp.pileType, sp.density && 'плотность ' + sp.density,
    sp.base && 'основа ' + sp.base, sp.production, sp.design || (p.designs || [])[0], sp.fringe, sp.purpose && 'для: ' + sp.purpose, (p.colors || []).length && 'цвет ' + p.colors.join('/')].filter(Boolean).join(', ');
  return `${p.name} | ${p.country}, коллекция ${p.collection} | ${spec} | ${p.pricePerM2 ? rub(p.pricePerM2) + ' за м²' : ''} | размеры: ${sizes}${p.sizes.length > 8 ? '; и другие' : ''} | ${SITE}/?product=${encodeURIComponent(p.id)}`;
}
// Answers that need no model at all.
// Scripted answers only where the script cannot be wrong: a bare greeting at the very start of a conversation,
// a bare «спасибо», a request for contacts. Anything with content («здравствуйте, 2 на 3 есть?», «хорошо, оформляем»)
// or a greeting from a returning buyer goes on to the catalogue and the model, which know the conversation.
const GREETING = /^(здравствуйте|здраствуйте|здрасте|здравствуй|привет|приветствую|добрый (день|вечер)|доброе утро|доброго (дня|времени суток)|салам|салам алейкум|ассалам\S* алейкум|hello|hi)( (всем|вам))?$/;
const THANKS = /^(спасибо|спс|благодарю|спасибо (большое|огромное|вам)|большое спасибо)( (вам|за (помощь|консультацию|ответ)))?$/;
function rules(q, c, list, stock, opts = {}) {
  const fresh = opts.fresh !== false;
  if (fresh && GREETING.test(q)) return 'Здравствуйте! Спасибо, что обратились к нам)) Я менеджер-консультант магазина «Kilim». Подскажите, какой размер вас интересует? Сразу скажу цену и что есть в наличии 🤝';
  if (THANKS.test(q)) return 'Пожалуйста)) Если появятся вопросы — пишите, всегда рады помочь 🙏';
  if (q.length <= 60 && /(ваш (номер|телефон)|номер (телефона|ватсап|whatsapp|для связи|менеджера)|^(какой )?(у вас )?(номер )?телефон\S*$|контакт|как (с вами )?связаться|ватсап|whatsapp|позвонить вам|куда позвонить)/.test(q) && !/(мой|мою|запиш|перезвон)/.test(q)) return `Связаться с менеджером: ${contactLine(c) || 'через форму на сайте'}.`;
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
// Room size in m² → usual carpet sizes (living room / bedroom rule of thumb from ЗНАНИЯ).
function roomSizes(m2) {
  if (m2 < 9) return '1,2x1,8 или 1,4x2';
  if (m2 < 12) return '1,6x2,3';
  if (m2 < 16) return '1,6x2,3 или 2x2,9';
  if (m2 < 21) return '2x3 или 2,4x3,4';
  if (m2 < 28) return '2,5x3,5 или 3x4';
  return '3x4, 3x5 или 4x5';
}
function expertAnswer(q) {
  const m2 = (q.match(/(\d{1,3}(?:[.,]\d)?)\s*(?:м2|м²|кв\.?\s*м|квадрат|метр(?:а|ов)?\s*(?:комнат|площад))/) || [])[1];
  if (m2 && /(комнат|гостин|зал|спальн|детск|какой размер|какого размера|подойд|площад)/.test(q)) {
    const n = parseFloat(m2.replace(',', '.'));
    return `Для комнаты около ${n} м² обычно берут ${roomSizes(n)} м: ковёр заходит под передние ножки дивана и кресел, от стен остаётся 20–40 см. Если сомневаетесь между двумя размерами — лучше больший.`;
  }
  if (/(спальн|кроват)/.test(q) && /(размер|какой|подойд|выбрать)/.test(q)) return 'Под двуспальную кровать обычно берут 2x3 или 2,4x3,4 м: ковёр выступает по бокам и в ногах на 50–70 см. Ещё вариант — два небольших ковра 0,8x1,5 м по бокам кровати.';
  if (/(под стол|обеденн|кухн)/.test(q) && /(размер|какой|подойд|выбрать|ковер)/.test(q)) return 'Под обеденный стол ковёр берут больше стола на 60–70 см с каждой стороны, чтобы стулья не съезжали с края. Для кухни практичнее короткий ворс и синтетика — полипропилен или полиэстер, их легко чистить.';
  if (/(коридор|прихож|дорожк)/.test(q) && /(ширин|размер|какой|подойд|выбрать)/.test(q)) return 'Дорожку берут уже коридора на 10–20 см с каждой стороны, длину — по коридору с отступом от дверей. Дорожки продаются за погонный метр и режутся на нужную длину. Для прихожей практичнее короткий ворс.';
  if (/(ухаж|ухода|почист|чистит|чистк|стират|постират|пятн|пылесос)/.test(q)) return 'Уход простой: пылесосить 1–2 раза в неделю по направлению ворса, пятно сразу промокнуть салфеткой (не тереть), чистить слегка влажной тканью и мягким средством, ковёр не замачивать. Раз в 1–2 года — химчистка ковров. Вискозу чистят только сухим способом.';
  if (/(кот|кошк|собак|животн|питом|реб[её]н|дет(и|ей|ям)|малыш|аллерг)/.test(q) && !/(детск\S* размер)/.test(q)) return 'Если дома дети или животные, практичнее короткий ворс и синтетика — полипропилен или полиэстер: не впитывают влагу и легко чистятся. Рисунок или восточный орнамент меньше показывает пятна и шерсть, чем светлый однотон. При аллергии на шерсть берите синтетику.';
  if (/(теплый пол|тёплый пол|подогрев пол)/.test(q)) return 'На тёплый пол подходят тонкие синтетические ковры — они хорошо пропускают тепло. Толстые шерстяные ковры с высоким ворсом тепло пропускают хуже.';
  if (/(вискоз|шерст|акрил|полипропилен|полиэстер|хит.?сет|материал|из чего)/.test(q) && !/(артикул|[a-z]{3,}\s*\d)/.test(q)) return 'Коротко о материалах: полипропилен — практичный и недорогой, легко чистится; полиэстер и хит-сет — мягкие и яркие, долго держат цвет; акрил — мягкий и тёплый, похож на шерсть; вискоза — с шелковистым блеском, но боится воды, не для прихожей и кухни; шерсть — натуральная, тёплая и износостойкая, дороже. Материал каждой модели указан в её карточке на сайте.';
  if (/(высок\S* ворс|низк\S* ворс|коротк\S* ворс|длинн\S* ворс|шегги|какой ворс)/.test(q)) return 'Короткий ворс практичнее: детская, кухня, прихожая, под стулья, проще чистить. Высокий ворс (шегги) — уютно в спальне и у дивана в гостиной, но больше собирает пыль. Чем выше плотность, тем дольше ковёр служит и держит форму.';
  if (/(запах|пахнет)/.test(q)) return 'Небольшой запах нового ковра — нормально, обычно он проходит за несколько дней проветривания.';
  if (/(сгиб|залом|не расправ|скрутк|волн)/.test(q)) return 'Ковёр, который везли сложенным, полностью расправляется за несколько дней: положите его рисунком вниз или поставьте на края тяжёлые предметы.';
  if (/(скольз|ездит по полу|подложк)/.test(q)) return 'Чтобы ковёр не скользил, под него кладут противоскользящую подложку.';
  return null;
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
  // Expert answers without the model: same know-how as ЗНАНИЯ in the prompt, so the shop stays useful when the AI is down.
  const pq0 = parseQuery(q), know = !(pq0.sz || pq0.budget || pq0.colors.length) && expertAnswer(q); // a concrete search goes to the catalogue
  if (know) return know + (site ? '\n\nПодобрать конкретный ковёр? Напишите размер или бюджет 🤝' : '\n\nНапишите размер комнаты или бюджет — подберу варианты с ценами 🤝');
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
// «[текст](https://…)» → «https://…»; the model sometimes nests them, so repeat, then drop leftovers.
function plainLinks(t) {
  let s = String(t), prev;
  do { prev = s; s = s.replace(/\[([^\[\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (m, txt, url) => /^https?:/.test(txt) || !txt.trim() ? url : `${txt} ${url}`); } while (s !== prev);
  return s.replace(/\]\((https?:\/\/[^)\s]+)\)/g, '').replace(/__(.+?)__/g, '**$1**').replace(/^#{1,6}\s+/gm, '').replace(/^\s*[*-]\s+/gm, '• ');
}
// Telegram/WhatsApp get plain text: no **, «> » quotes become plain lines, «• » lists stay.
function plainText(t) {
  return String(t).replace(/\*\*(.+?)\*\*/g, '$1').replace(/^\s*>\s?/gm, '');
}
// The chat shows «\n» as a line break. A model answer written as one long block is split into
// paragraphs of two sentences; inline «1. … 2. …» lists go one item per line.
function paragraphs(t) {
  let s = String(t).replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if ((s.match(/(^|\s)\d{1,2}[.)]\s/g) || []).length >= 2) s = s.replace(/[ \t]+(?=\d{1,2}[.)]\s+\S)/g, '\n');
  return s.split('\n\n').map(block => {
    if (block.includes('\n') || block.length <= 100 || /^\s*(>|•|\d{1,2}[.)]\s)/.test(block)) return block; // quotes and list items stay whole
    const parts = block.split(/(?<=[.!?…])\s+(?=[А-ЯЁA-Z«"])/u), out = [];
    if (parts.length < 3) return block;
    for (let i = 0; i < parts.length; i += 2) out.push(parts.slice(i, i + 2).join(' '));
    return out.join('\n\n');
  }).join('\n\n');
}
// The model answers in JSON: the reply, handoff, order/payment intent, what it learnt about the buyer (memory)
// and which carpets the reply is about (productIds — their photos are sent and they are remembered as «shown»).
const RESPONSE_SCHEMA = { type: 'OBJECT', properties: { answer: { type: 'STRING' }, handoff: { type: 'BOOLEAN' }, handoffReason: { type: 'STRING' }, intent: { type: 'STRING', enum: ['none', 'order', 'paid'] },
  order: { type: 'OBJECT', properties: { productId: { type: 'STRING' }, size: { type: 'STRING' }, qty: { type: 'NUMBER' }, name: { type: 'STRING' }, phone: { type: 'STRING' }, city: { type: 'STRING' }, address: { type: 'STRING' }, delivery: { type: 'STRING', enum: ['courier', 'cdek', 'pochta', 'tk', ''] } } },
  paidAmount: { type: 'NUMBER' }, productIds: { type: 'ARRAY', items: { type: 'STRING' } },
  memory: { type: 'OBJECT', properties: { name: { type: 'STRING' }, city: { type: 'STRING' }, address: { type: 'STRING' }, delivery: { type: 'STRING' }, budget: { type: 'NUMBER' }, size: { type: 'STRING' }, room: { type: 'STRING' }, style: { type: 'STRING' }, colors: { type: 'ARRAY', items: { type: 'STRING' } }, selectedProductId: { type: 'STRING' }, selectedSize: { type: 'STRING' }, notes: { type: 'ARRAY', items: { type: 'STRING' } } } } },
  required: ['answer', 'handoff'] };
// A JSON answer, or the JSON inside extra text, or — if the model ignored the format — its plain text as the answer.
function parseOut(text) {
  const t = String(text || '').trim();
  try { return JSON.parse(t); } catch {}
  const m = t.match(/\{[\s\S]*\}/); if (m) { try { return JSON.parse(m[0]); } catch {} }
  if (t && !/^[{\[]/.test(t)) return { answer: t, handoff: false };
  throw new Error('bad json');
}
const RETRY = new Set([429, 500, 502, 503, 504]);
// One retry on overload, server errors and timeouts, inside the time the webhook has (deadlineMs from now).
async function callModel(model, system, contents, fetchImpl = fetch, deadlineMs = 48000) {
  const generationConfig = G.config(model, { temperature: 0.3, maxOutputTokens: 900, responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA });
  const start = Date.now(); let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const left = deadlineMs - (Date.now() - start);
    if (attempt && left < 8000) break;
    try {
      const r = await G.post(model, { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig }, fetchImpl, Math.min(attempt ? 18000 : 30000, left)); // the reseller's model answers in 5–15 s
      if (!r.ok) { lastErr = new Error('model ' + r.status); lastErr.status = r.status; if (RETRY.has(r.status)) { await MEM.sleep(attempt ? 0 : 700); continue; } throw lastErr; }
      const d = await r.json(), cand = d.candidates && d.candidates[0];
      const text = (cand && cand.content && cand.content.parts || []).map(x => x.text || '').join('');
      const out = parseOut(text);
      if (typeof out.answer !== 'string' || !out.answer.trim()) throw new Error('empty');
      const usage = MEM.usageOf(d) || { in: MEM.estimate(system, JSON.stringify(contents)), out: MEM.estimate(text), cached: 0, estimated: true };
      return { answer: paragraphs(plainLinks(out.answer)).replace(/\/\?{2,}product=/g, '/?product=').trim().slice(0, 3000), handoff: out.handoff === true, handoffReason: typeof out.handoffReason === 'string' ? out.handoffReason.slice(0, 200) : '',
        intent: ['order', 'paid'].includes(out.intent) ? out.intent : 'none', order: out.order && typeof out.order.productId === 'string' ? out.order : null,
        paidAmount: Number(out.paidAmount) > 0 ? Math.round(Number(out.paidAmount)) : null, productIds: Array.isArray(out.productIds) ? out.productIds.filter(x => typeof x === 'string').slice(0, 6) : [],
        memory: out.memory && typeof out.memory === 'object' ? out.memory : null, usage, attempts: attempt + 1 };
    } catch (e) {
      lastErr = e;
      if (e.status && !RETRY.has(e.status)) throw e;
      if (e.message === 'empty' || e.message === 'bad json') { if (attempt) throw e; continue; }
      if (e.name !== 'TimeoutError' && e.name !== 'AbortError' && !/fetch|network|socket/i.test(e.message || '')) throw e;
    }
  }
  throw lastErr || new Error('model failed');
}
// The sales manager's instructions live in lib/manager.cjs (the same manager writes product texts and the owner's analysis).
const SYSTEM = M.chatSystem();
// Stable part of every request first (instructions + shop facts + the whole range): Gemini caches a repeated prefix itself.
const systemFor = (contacts, list) => SYSTEM + '\n\nФАКТЫ МАГАЗИНА:\n' + shopFacts(contacts || {}) + rangeOverview(list);

// Orders and requests of this chat from the CRM: the assistant tells their status itself instead of «уточню».
const BUYER_STATUS = { new: 'принят, ждёт подтверждения менеджера', in_work: 'подтверждён, готовим заказ', done: 'выполнен', canceled: 'отменён' };
async function crmBlock(pool, chatKey) {
  if (!pool || !chatKey) return '';
  const visitor = chatKey.startsWith('web:') ? chatKey.slice(4) : '-';
  let rows = [];
  try { rows = (await pool.query("SELECT number,kind,status,details,total,created_at FROM mirazh_leads WHERE details->>'chatKey'=$1 OR details->>'visitorId'=$2 ORDER BY created_at DESC LIMIT 6", [chatKey, visitor])).rows || []; } catch { return ''; }
  const lines = [];
  for (const l of rows) {
    const d = l.details || {}, sub = d.sub || l.kind, date = new Date(l.created_at).toLocaleDateString('ru-RU');
    if (sub === 'order') {
      const items = (d.items || []).map(i => `${i.name || i.id}${i.size ? ' ' + String(i.size).split(' · ')[0] : ''} × ${i.qty || 1}`).join(', ');
      const pay = d.payment ? (d.payment.status === 'confirmed' ? 'оплата подтверждена' : 'клиент сообщил об оплате, менеджер проверяет') : 'оплаты ещё нет';
      lines.push(`${l.number} от ${date}: заказ — ${BUYER_STATUS[l.status] || l.status}; ${items}${l.total ? '; сумма ' + rub(l.total) : ''}; ${pay}${d.region ? '; город ' + d.region : ''}`);
    } else if (sub === 'ask') {
      const ans = (d.replies || []).length ? 'менеджер ответил (ответ в переписке)' : 'ждёт ответа менеджера';
      lines.push(`${l.number} от ${date}: вопрос передан менеджеру «${String(d.comment || '').replace(/\s+/g, ' ').slice(0, 120)}» — ${ans}`);
    } else if (sub === 'waitlist') lines.push(`${l.number}: ждёт поступления ковра ${(d.items || []).map(i => i.name || i.id).join(', ')}`);
    else if (sub === 'callback') lines.push(`${l.number} от ${date}: оставил телефон для звонка менеджера`);
  }
  return lines.length ? '\nЗАКАЗЫ И ЗАЯВКИ КЛИЕНТА (CRM, актуально):\n' + lines.join('\n') : '';
}
const SEARCHY = /(ищу|нуж(ен|на|но|ны)|есть ли|есть\s|е?сть\?|подбер|покаж|цен[аыу]|стоит|стоимост|сколько|скок|почем|хочу|вариант|друг(ой|ие)|ещ[её]|размер|дешевл|дороже|больше|меньше)/;
const REFERS = /(этот|этого|эту|этом|его|ее|её|такой|такого|такую|он|она|перв|втор|трет|последн|тот|того|та же|тоже)/;

// chat: { key, history[], pausedUntil, profile, summary } — the caller loads/saves it; ctx: { contacts, pool, effectivePricing, stock, limit(bucket,max,min) }
// The result carries `patch`: a function that updates the profile; pass it to saveChat with the turns.
async function answer(text, chat, ctx) {
  const t0 = Date.now();
  chat.history = chat.history || [];
  const raw = String(text || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 2000);
  const q = norm(raw), images = (ctx.images || []).slice(0, 4);
  if (q.length < 2 && !images.length) return null;
  const profile = MEM.parse(chat.profile);
  const lastUser = [...chat.history].reverse().find(h => h.role === 'user');
  // The same message sent twice (double tap, resend): no second answer. After two minutes it is a real repeat.
  if (!images.length && lastUser && norm(lastUser.text) === q && (!lastUser.at || Date.now() - Date.parse(lastUser.at) < 120000)) return null;
  const links = raw.match(/https?:\/\/\S+|t\.me\/\S+|www\.\S+/gi) || [];
  if (links.some(l => !l.includes(SITE.replace(/^https?:\/\//, '')))) return { reply: 'Ссылки я не открываю. Напишите, пожалуйста, вопрос текстом — артикул, размер или что ищете.', handoff: false, source: 'spam' };
  const list = await products(ctx.effectivePricing, ctx.pool), stock = ctx.stock || {};
  const observed = MEM.observe(profile, raw, parseQuery, norm, ctx.who || {});
  const fresh = !chat.history.length && !MEM.val(profile, 'size') && !(profile.shown || []).length;
  const basePatch = ids => prof => MEM.remember(MEM.touch(MEM.observe(prof, raw, parseQuery, norm, ctx.who || {})), ids);
  const done = (res, extra = {}) => { MEM.log({ chat: chat.key, ch: ctx.channel, src: res.source, ms: Date.now() - t0, handoff: !!res.handoff, ...extra }); return res; };
  const quick = images.length ? null : rules(q, ctx.contacts, list, stock, { fresh });
  if (quick) return done({ reply: quick, handoff: false, source: 'rules', patch: basePatch([]) });

  // What to search: this message; a follow-up without a model name searches with the model named before
  // (or the chosen one) and with the remembered size, budget, colour and country.
  const pqNow = parseQuery(q);
  const searchLike = !!(pqNow.sz || pqNow.budget || pqNow.colors.length || pqNow.words.length || pqNow.country || pqNow.shape || pqNow.design || SEARCHY.test(q));
  let qs = q;
  if (!pqNow.words.length && (pqNow.sz || pqNow.budget || REFERS.test(q) || /(сколько|посчита|цен|выйдет|стоит|есть ли|размер)/.test(q))) {
    const prev = chat.history.filter(h => h.role === 'user').slice(-3).reverse().map(h => parseQuery(norm(h.text)).words).find(w => w.length);
    const sel = MEM.val(observed, 'selected'), selP = sel && list.find(x => x.id === sel.id);
    if (prev) qs = prev.join(' ') + ' ' + q;
    else if (selP && REFERS.test(q)) qs = norm(selP.name) + ' ' + q;
  }
  const carry = searchLike ? MEM.searchCarry(observed, parseQuery(qs)) : '';
  const handoffReply = ctx.channel === 'site'
    ? 'Уточню этот вопрос и отвечу вам здесь же. Чтобы ответ не потерялся, напишите номер телефона — свяжемся с вами, или продолжим в Telegram: я там тоже на связи.'
    : 'Уточню этот вопрос и вернусь к вам с ответом здесь.';
  // A handed-over question keeps what the model could answer from the facts and adds the «уточню» note;
  // a bare «не знаю»-type answer is replaced by the standard note.
  const withHandoff = text => {
    const t = String(text || '').trim();
    if (t.length < 40 || /не знаю|не могу ответить|нет информации/i.test(t)) return handoffReply;
    if (ctx.channel === 'site') return /номер телефона/.test(t) ? t : t + '\n\nЧтобы ответ не потерялся, напишите номер телефона — свяжемся с вами.';
    return /уточн|менеджер|вернусь|свяж/i.test(t) ? t : t + '\n\n' + handoffReply;
  };
  // No model, no budget or a model error: answer from facts and the catalogue first, hand over only what is left.
  const fallback = source => {
    const r = offline(carry ? qs + ' ' + carry : qs, ctx.contacts || {}, list, stock, ctx.channel) || (carry ? offline(qs, ctx.contacts || {}, list, stock, ctx.channel) : null);
    return done(r ? { reply: r.reply, handoff: false, source: 'offline', products: r.products, patch: basePatch(r.products) } : { reply: handoffReply, handoff: true, source, patch: basePatch([]) }, { why: source });
  };
  const model = configured();
  if (!model) return images.length ? done({ reply: handoffReply, handoff: true, source: 'no-ai', patch: basePatch([]) }) : fallback('no-ai');
  let found = carry ? relevant(list, qs + ' ' + carry, stock) : [];
  if (!found.length) found = relevant(list, qs, stock);
  // «Иранский 2 на 2»: the size exists only round/square, the buyer did not ask for that shape — say so and add the nearest rectangular ones.
  let shapeNote = '';
  const pqs = parseQuery(qs);
  if (pqs.sz && !pqs.shape && found.length && !found.nearest && !found.sizeMissing) {
    const fits = found.flatMap(p => p.sizes.filter(s => sizeHit(s, pqs.sz, 0.11)));
    if (fits.length && fits.every(s => /круглый|квадратный|овальный/.test(String(s.label)))) {
      const rect = closest(list.filter(p => /прямоуг/.test(p.shape || '')), qs, stock, 3);
      shapeNote = `\nВНИМАНИЕ: размер ${pqs.sz.join('x')} м есть только ${[...new Set(fits.map(s => String(s.label).split(' · ')[1]))].join('/')} (ковры ниже). Прямоугольного ${pqs.sz.join('x')} м нет — скажи об этом и предложи и эти, и ближайшие прямоугольные:\n` + rect.map(p => productFacts(p, stock)).join('\n');
    }
  }
  const focus = ctx.focus && ctx.focus.product ? ctx.focus : null;
  // A photo without a model name: a short, varied slice of what is in stock to suggest similar carpets from.
  if (images.length && !found.length) { const seen = new Set(); found = list.filter(p => { const st = stock[p.id] || stock[p.baseId]; if ((st && st.status === 'hidden') || seen.has(p.collection)) return false; seen.add(p.collection); return true; }).slice(0, 6); }
  const cacheKey = !fresh || chat.history.length || focus || images.length ? null : digest('fmt3|' + q + '|' + found.map(p => p.id).join(',')); // fmt3: memory-aware replies
  const shown = [...(focus ? [focus.product.id] : []), ...found.map(p => p.id).filter(id => !focus || id !== focus.product.id)].slice(0, 4);
  if (cacheKey) {
    const hit = (await ctx.pool.query("SELECT reply,handoff FROM mirazh_ai_cache WHERE key=$1 AND created_at > now() - interval '3 days'", [cacheKey])).rows[0];
    if (hit) { if (ctx.channel !== 'site') hit.reply = plainText(hit.reply); return done({ reply: hit.handoff ? withHandoff(hit.reply) : hit.reply, handoff: hit.handoff, source: 'cache', products: hit.handoff ? [] : shown, patch: basePatch(hit.handoff ? [] : shown) }); }
  }
  try { await ctx.limit('ai-day:' + new Date().toISOString().slice(0, 10), Number(process.env.AI_DAILY_LIMIT) || 400, 24 * 60); }
  catch { return fallback('budget'); }
  let bud = { ok: true };
  try { bud = await MEM.budget(ctx.pool); } catch {}
  if (!bud.ok) return fallback('tokens');
  // The assistant promised «уточню и вернусь»: until the manager answers, it remembers the question.
  const lastHand = chat.history.map((h, i) => h.handoff ? i : -1).reduce((a, b) => Math.max(a, b), -1), lastOwner = chat.history.map((h, i) => h.owner ? i : -1).reduce((a, b) => Math.max(a, b), -1);
  const promised = lastHand > lastOwner && lastHand > 0 ? chat.history[lastHand - 1] : null;
  const pendingNote = promised && promised.role === 'user' ? `\nТЫ ОБЕЩАЛ ВЕРНУТЬСЯ С ОТВЕТОМ: вопрос клиента «${String(promised.text).slice(0, 200)}» передан менеджеру, ответа пока нет. Если клиент спрашивает о нём или торопит — скажи, что менеджер уже уточняет и ответит здесь, сроков не обещай; на другие вопросы отвечай как обычно.` : '';
  const memoryNote = MEM.block({ profile: observed, summary: chat.summary }, list, stock, productFacts);
  const crm = await crmBlock(ctx.pool, chat.key);
  const noFound = searchLike ? (biggerThanAll(list, q, stock) || '\nПо этому сообщению в каталоге ничего не нашлось — если вопрос про ковры из ПАМЯТИ, отвечай по ним; иначе предложи ближайшее из АССОРТИМЕНТА или уточни один параметр.') : '';
  const foundNote = found.length ? (found.room ? '\nКлиент назвал размер КОМНАТЫ, а не ковра. Подобраны ковры примерно на 60–100 см меньше комнаты (так вдоль стен остаётся пол, и комната выглядит больше) — объясни это одной фразой и предложи их:\n' : found.far ? `\nКовров размера ${pqs.sz.join('x')} м${pqs.country ? ' (' + pqs.country + ')' : ''} в ассортименте НЕТ — прямо скажи, что такого сейчас нет в наличии, и предложи ближайшие по размеру:\n` : found.sizeMissing ? `\nУ названной модели НЕТ размера ${found.sizeMissing.join('x')} м. Скажи об этом и назови её ближайшие размеры с ценами (резать ковёр под размер — handoff):\n` : found.nearest ? '\nТочно такого размера нет. Ковры с БЛИЖАЙШИМИ размерами (скажи об этом клиенту и предложи их):\n' : '\nНАЙДЕНО В КАТАЛОГЕ по этому сообщению' + (carry ? ' (с учётом пожеланий из памяти: ' + carry + ')' : '') + ':\n') + found.map(p => productFacts(p, stock)).join('\n') + shapeNote : noFound;
  const facts = memoryNote + crm + pendingNote + (focus ? `\nКлиент СЕЙЧАС СМОТРИТ на сайте этот ковёр (выбран размер ${String(focus.size).split(' · ')[0]}); вопросы без названия модели — про него:\n${productFacts(focus.product, stock)}` : '') + foundNote;
  const contents = MEM.contents(chat.history);
  const photoNote = images.length ? `\n\nКлиент прислал фото (${images.length} шт.). Коротко скажи, что на нём видишь (ковёр, интерьер, размер помещения), и предложи похожие варианты из ФАКТОВ по стране, стилю и размеру; не утверждай, что это точно такой же ковёр. Если на фото брак, повреждение, чек, документ или посылка — handoff.` : '';
  contents.push({ role: 'user', parts: [...images.map(x => ({ inline_data: { mime_type: x.mime, data: x.data } })), { text: `ФАКТЫ:${facts || ' (нет данных по этому сообщению — используй ФАКТЫ МАГАЗИНА и переписку)'}\n\nСООБЩЕНИЕ КЛИЕНТА: ${raw || '(без текста, только фото)'}${photoNote}` }] });
  const system = systemFor(ctx.contacts, list);
  let out;
  try { out = await callModel(model, system, contents, ctx.fetch, ctx.deadlineMs || 48000); }
  catch (e) { return fallback('ai-error:' + String(e && (e.status || e.name || e.message) || 'x').slice(0, 30)); }
  try { await MEM.record(ctx.pool, ctx.channel || 'chat', out.usage); } catch {}
  if (ctx.channel !== 'site') out.answer = plainText(out.answer);
  if (cacheKey && out.intent === 'none' && !out.memory) await ctx.pool.query('INSERT INTO mirazh_ai_cache(key,reply,handoff) VALUES($1,$2,$3) ON CONFLICT (key) DO UPDATE SET reply=EXCLUDED.reply,handoff=EXCLUDED.handoff,created_at=now()', [cacheKey, out.answer, out.handoff]);
  // Carpets the reply is about: the model's own list when it names known carpets, otherwise what was found.
  const known = new Set([...shown, ...(observed.shown || []), ...(MEM.val(observed, 'selected') ? [MEM.val(observed, 'selected').id] : [])]);
  const named = out.productIds.filter(id => known.has(id) || list.some(x => x.id === id));
  const about = named.length ? named.slice(0, 4) : shown;
  // An order keeps what the buyer said earlier (phone, name, city, address) even if the model left it out.
  if (out.order) for (const [k, f] of [['phone', 'phone'], ['name', 'name'], ['city', 'city'], ['address', 'address'], ['delivery', 'delivery']]) if (!out.order[k] && MEM.val(observed, f)) out.order[k] = MEM.val(observed, f);
  const patch = prof => MEM.addUsage(MEM.remember(MEM.applyModel(basePatch([])(prof), out.memory, list), out.handoff ? [] : about), out.usage);
  return done({ reply: out.handoff ? withHandoff(out.answer) : out.answer, handoff: out.handoff, handoffReason: out.handoffReason, source: 'ai', intent: out.intent, order: out.order, paidAmount: out.paidAmount, products: about, patch },
    { tin: out.usage.in, tout: out.usage.out, tcached: out.usage.cached, est: !!out.usage.estimated, tries: out.attempts, found: found.length, carry: !!carry, intent: out.intent });
}
// Conversation memory per chat: recent turns verbatim, older ones compacted into the summary, the buyer's profile,
// and the owner's "I'm answering myself" pause. One row per chat_key: chats never see each other's data.
async function loadChat(p, key) {
  const r = (await p.query('SELECT history,paused_until,profile,summary,version FROM mirazh_ai_chats WHERE chat_key=$1', [key])).rows[0];
  return { key, history: (r && r.history) || [], pausedUntil: r && r.paused_until ? new Date(r.paused_until) : null, profile: MEM.parse(r && r.profile), summary: (r && r.summary) || '', version: r ? Number(r.version) || 0 : null };
}
const turn = h => ({ role: h.role, text: String(h.text).slice(0, 1500), at: h.at || new Date().toISOString(), ...(h.owner ? { owner: true } : {}), ...(h.handoff ? { handoff: true } : {}), ...(Array.isArray(h.shown) && h.shown.length ? { shown: h.shown.slice(0, 4) } : {}) });
// Appends turns to what is stored NOW (not to the copy loaded before the model call), with a version check:
// two answers finishing at the same time both keep their turns. patch(profile) → profile updates the memory.
async function saveChat(p, chat, turns, pauseHours, patch) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const cur = await loadChat(p, chat.key);
    const merged = MEM.compact([...cur.history, ...turns.map(turn)], cur.summary);
    let profile = cur.profile; if (typeof patch === 'function') { try { profile = patch(profile); } catch {} }
    const paused = pauseHours ? new Date(Date.now() + pauseHours * 3600000) : cur.pausedUntil;
    const args = [chat.key, JSON.stringify(merged.history), paused, JSON.stringify(profile), merged.summary];
    if (cur.version === null) {
      const r = await p.query('INSERT INTO mirazh_ai_chats(chat_key,history,paused_until,profile,summary,version,updated_at) VALUES($1,$2,$3,$4,$5,1,now()) ON CONFLICT (chat_key) DO NOTHING RETURNING chat_key', args);
      if (r.rows.length) { Object.assign(chat, { history: merged.history, profile, summary: merged.summary, version: 1 }); return; }
    } else {
      const r = await p.query('UPDATE mirazh_ai_chats SET history=$2,paused_until=$3,profile=$4,summary=$5,version=$6,updated_at=now() WHERE chat_key=$1 AND COALESCE(version,0)=$7 RETURNING chat_key', [...args, cur.version + 1, cur.version]);
      if (r.rows.length) { Object.assign(chat, { history: merged.history, profile, summary: merged.summary, version: cur.version + 1 }); return; }
    }
    await MEM.sleep(30 + Math.random() * 120);
  }
  throw new Error('chat save conflict');
}
async function pause(p, key, hours) {
  await p.query("INSERT INTO mirazh_ai_chats(chat_key,history,paused_until,updated_at) VALUES($1,'[]',$2,now()) ON CONFLICT (chat_key) DO UPDATE SET paused_until=EXCLUDED.paused_until,updated_at=now()", [key, new Date(Date.now() + hours * 3600000)]);
}
 // An answer typed in the cabinet goes into the same conversation (site chat shows it on its next check).
async function ownerReply(p, key, text) {
  const chat = await loadChat(p, key);
  await saveChat(p, chat, [{ role: 'model', text, owner: true, at: new Date().toISOString() }]);
}
// Pauses that end before 01.12.2026 00:00 UTC were set by the removed «3 h after уточню» rule: ignored.
const OLD_PAUSES_END = Date.parse('2026-12-01T00:00:00Z');
const isPaused = chat => !!(chat.pausedUntil && chat.pausedUntil > new Date() && chat.pausedUntil.getTime() > OLD_PAUSES_END);
module.exports = { crmBlock, systemFor, parseOut, answer, offline, parseQuery, loadChat, saveChat, ownerReply, pause, isPaused, configured, relevant, rules, norm, products, shopFacts, SYSTEM, callModel, biggerThanAll, expertAnswer, productFacts, plainLinks, plainText, paragraphs, rangeOverview };
