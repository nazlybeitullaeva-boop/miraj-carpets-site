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
function rules(q, c, list, stock) {
  if (q.length <= 30 && /^(здравств|привет|добр(ый|ое|ого)|салам|ассалям|hello|hi\b)/.test(q)) return 'Здравствуйте! Спасибо, что обратились к нам)) Я менеджер-консультант магазина «Kilim». Подскажите, какой размер вас интересует? Сразу скажу цену и что есть в наличии 🤝';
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
// ---------------------------------------------------------------------------------------------------------------
// The agent: the model reasons over the facts, the memory and the photos, picks tools (catalogue search, looking at
// photos from the memory, interior visualisation) and answers. The server runs the tools, checks the answer for
// repeats and empty promises, and changes the strategy when the previous answer did not solve the buyer's task.
// ---------------------------------------------------------------------------------------------------------------
const memory = require('./memory.cjs');
const metrics = require('./metrics.cjs');
const visualize = require('./visualize.cjs');

const HANDOFF_REASONS = ['discount', 'returns', 'defect', 'order_status', 'crimea', 'custom_size', 'wholesale', 'human', 'payment', 'deadline', 'other'];
const STR = { type: 'STRING' };
const RESPONSE_SCHEMA = { type: 'OBJECT', properties: {
  answer: STR, handoff: { type: 'BOOLEAN' }, handoffReason: { type: 'STRING', enum: HANDOFF_REASONS }, intent: { type: 'STRING', enum: ['none', 'order', 'paid'] },
  order: { type: 'OBJECT', properties: { productId: STR, size: STR, qty: { type: 'NUMBER' }, name: STR, phone: STR, city: STR, address: STR, delivery: { type: 'STRING', enum: ['courier', 'cdek', 'pochta', 'tk', ''] } } },
  paidAmount: { type: 'NUMBER' },
  actions: { type: 'ARRAY', items: { type: 'OBJECT', properties: { tool: { type: 'STRING', enum: ['interior', 'search', 'view_media'] }, productId: STR, room: STR, style: STR, count: { type: 'NUMBER' }, roomMedia: STR, query: STR, refs: { type: 'ARRAY', items: STR } }, required: ['tool'] } },
  mediaNotes: { type: 'ARRAY', items: STR },
  profile: { type: 'OBJECT', properties: { name: STR, city: STR, room: STR, roomSize: STR, budget: STR, style: STR, colors: STR, family: STR, wishes: STR } }
}, required: ['answer', 'handoff'] };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const retryDelay = () => process.env.NODE_ENV === 'test' ? 0 : 1200;
const modelError = (kind, status) => Object.assign(new Error('model ' + kind), { kind, status });
const unfence = t => String(t || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
// One model step. Retries once on 429 / 5xx / timeout; every failure is a typed error (logged and counted by the caller).
async function callModel(model, system, contents, fetchImpl = fetch, opts = {}) {
  const generationConfig = G.config(model, { temperature: opts.temperature ?? 0.3, maxOutputTokens: 1000, responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA });
  let r;
  for (let attempt = 0; ; attempt++) {
    try { r = await G.post(model, { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig }, fetchImpl, 35000); } // the reseller's model answers in 5–15 s
    catch (e) { r = { ok: false, status: e && e.name === 'TimeoutError' ? 'timeout' : 'network' }; }
    if (r.ok || attempt >= 1 || ![429, 500, 502, 503, 504, 'timeout', 'network'].includes(r.status)) break;
    await sleep(retryDelay());
  }
  if (!r.ok) throw modelError(r.status === 429 ? 'quota' : typeof r.status === 'string' ? r.status : 'http-' + r.status, r.status);
  const d = await r.json(), cand = d.candidates && d.candidates[0];
  const usage = metrics.usageOf(d);
  if (opts.onUsage) opts.onUsage(usage);
  if (!cand) throw modelError(d.promptFeedback && d.promptFeedback.blockReason ? 'blocked' : 'empty');
  const text = (cand.content && cand.content.parts || []).filter(x => !x.thought).map(x => x.text || '').join('');
  let out;
  try { out = JSON.parse(unfence(text)); }
  catch { if (cand.finishReason === 'MAX_TOKENS') throw modelError('max-tokens'); if (text.trim().length > 10 && !/^\s*[{[]/.test(text)) out = { answer: text.trim(), handoff: false }; else throw modelError('bad-json'); }
  if (typeof out.answer !== 'string' || !out.answer.trim()) throw modelError(cand.finishReason === 'SAFETY' ? 'safety' : 'empty');
  const actions = (Array.isArray(out.actions) ? out.actions : []).filter(a => a && ['interior', 'search', 'view_media'].includes(a.tool)).slice(0, 6).map(a => ({
    tool: a.tool, productId: typeof a.productId === 'string' ? a.productId.slice(0, 120) : '', room: String(a.room || '').slice(0, 40), style: String(a.style || '').slice(0, 60),
    count: Math.max(1, Math.min(3, Math.round(Number(a.count) || 1))), roomMedia: String(a.roomMedia || '').slice(0, 10), query: String(a.query || '').slice(0, 200),
    refs: (Array.isArray(a.refs) ? a.refs : []).map(x => String(x).slice(0, 10)).slice(0, 4) }));
  return { answer: paragraphs(plainLinks(out.answer)).replace(/\/\?{2,}product=/g, '/?product=').trim().slice(0, 2500), handoff: out.handoff === true,
    handoffReason: HANDOFF_REASONS.includes(out.handoffReason) ? out.handoffReason : (out.handoff === true ? 'other' : ''), intent: ['order', 'paid'].includes(out.intent) ? out.intent : 'none',
    order: out.order && typeof out.order.productId === 'string' ? out.order : null, paidAmount: Number(out.paidAmount) > 0 ? Math.round(Number(out.paidAmount)) : null,
    actions, mediaNotes: (Array.isArray(out.mediaNotes) ? out.mediaNotes : []).map(x => String(x).slice(0, 300)).slice(0, 4), profile: out.profile && typeof out.profile === 'object' ? out.profile : null, usage };
}
// The sales manager's instructions live in lib/manager.cjs (the same manager writes product texts and the owner's analysis).
// The system prompt is the same for every request: Gemini caches such a prefix implicitly (cheaper input tokens).
const SYSTEM = M.chatSystem();

// --- signals in the buyer's message ---------------------------------------------------------------------------
// Typos and colloquial spelling are part of the patterns: «интерер», «визуализацыя», «сгенери», «покаж».
const VISUAL = /(интер[ье]?е?р|визуал|сгенер|генер[иа]|нарису|отрисуй|в (комнат|гостин|спальн|зал|детск|прихож|столов|кухн|кабинет)|на полу|как (он|она|они|оно|это|будет|будут|смотр)\S* смотр|как (будет|будут) (смотреться|выглядеть)|смотреться|выглядел|пример(ь|ить|ка)|в (другом|ином|разных|разном) (стил|интер)|в стиле|ещ[её] вариант|другой вариант|ещ[её] (один|раз|фото|картинк)|покажи .*(в |на )(интер|комнат|полу|гостин|спальн))/;
const FRUSTRATED = /(не (отвеча|понима|то\b|работ|помог)|опять|снова|одно и то же|одно и тоже|одинаков|сколько можно|издева|бесполез|ужас|кошмар|достал|задолбал|бот\b|робот|тупо|тупой|глуп|\?{2,}|где (результат|ответ|картинк|фото)|вы меня слышите|игнор|никакого ответа|хватит|бред|зачем (вы|ты) (пишешь|повторя))/;
const STALL = /(уточн\S*[^.!?]{0,40}(верн|отвеч|напиш)|вернусь с ответом|вернусь к вам|отвечу (вам )?(позже|здесь же)|менеджер уже уточняет|уточняю информацию|скоро (вернусь|отвечу))/i;
const WANTS_HUMAN = /(позов|соедини|переключи|дайте|нужен|хочу)\S*\s+(\S+\s+)?(менеджер|человек|оператор|живо|владел|хозя|руководител)|живой человек|с человеком/;
const LOOK = /(сравн|орнамент|рисун|узор|отлича|чем луч|какой луч|что лучше|похож|на фото|на фотк|на картинк|что на|под (мой|мою|наш|этот) (интерьер|комнат)|подойд\S* .*(комнат|интерьер|диван|мебел|обо|стен))/;
const PLURAL = /(эти|этих|их\b|все\b|оба|обои|обоих|каждый|несколько|ковры|варианты|те\b|тех\b)/;
const tokens = t => new Set(norm(t).split(' ').filter(w => w.length > 2));
function similarity(a, b) {
  const x = tokens(a), y = tokens(b); if (!x.size || !y.size) return 0;
  let n = 0; for (const w of x) if (y.has(w)) n++;
  return n / Math.min(x.size, y.size) * (Math.min(x.size, y.size) / Math.max(x.size, y.size)) ** 0.25;
}

// Carpets the conversation is about, newest first: the last photos sent, the last carpets shown, the open card.
function referenced(history, mem, byId, focus) {
  const out = [];
  const push = id => { const p = byId.get(id); if (p && !out.includes(p)) out.push(p); };
  if (focus && focus.product) push(focus.product.id);
  const batches = [];
  for (const h of [...history].reverse()) if (h.role !== 'user' && h.products && h.products.length) batches.push(h.products);
  const media = [...(mem.media || [])].reverse().filter(m => m.productId);
  const shown = [...(mem.shown || [])].reverse();
  // The last batch first (what «эти» points to), then everything else that was shown.
  const lastAt = shown[0] && shown[0].at, lastBatch = shown.filter(s => s.at === lastAt).map(s => s.id);
  for (const id of [...(batches[0] || []), ...lastBatch]) push(id);
  for (const m of media) push(m.productId);
  for (const b of batches.slice(1)) for (const id of b) push(id);
  for (const s of shown) push(s.id);
  const batch = (batches[0] && batches[0].length ? batches[0] : lastBatch).map(id => byId.get(id)).filter(Boolean);
  return { all: out, batch };
}
// When the model fails or ignores a clear «покажи в интерьере», the server plans the images itself.
function planVisual(q, refs, found, mem) {
  const named = found.filter(p => q.includes(String(p.collection || '').toLowerCase()) || q.includes(String(p.sku || '').toLowerCase().split('_')[0]));
  let products = named.length ? named : PLURAL.test(q) && refs.batch.length ? refs.batch : refs.all.slice(0, 1);
  if (!products.length && found.length === 1) products = found;
  products = products.slice(0, 3);
  if (!products.length) return [];
  const room = visualize.roomKey(q), style = (q.match(/(скандинав\S*|лофт\S*|классик\S*|классическ\S*|минимал\S*|современ\S*|модерн\S*|восточн\S*|бохо|прованс\S*|неоклассик\S*|светл\S*|т[её]мн\S*|уютн\S*)(\s+стил\S*)?/) || [])[0] || '';
  const many = /(несколько|разн\S* (интерьер|комнат|вариант|стил)|вариант(а|ов)|2|3|два|три|пару)/.test(q) && products.length === 1 ? 2 : 1;
  const roomPhoto = /(мо[её]\S*|наш\S*|этой|эту) (комнат|интерьер|гостин|спальн|фото|квартир|зал)|у меня/.test(q) ? [...(mem.media || [])].reverse().find(m => m.by === 'client' && m.kind === 'client') : null;
  return products.map(p => ({ tool: 'interior', productId: p.id, room, style, count: many, roomMedia: roomPhoto ? roomPhoto.id : '' }));
}
// interior actions → concrete images to make (at most `cap`), each with its product object.
function visualTasks(actions, byId, mem, cap) {
  const out = [];
  for (const a of actions) {
    if (a.tool !== 'interior') continue;
    const p = byId.get(a.productId); if (!p) continue;
    const roomMedia = a.roomMedia && (mem.media || []).find(m => m.id === a.roomMedia && m.by === 'client');
    for (let v = 0; v < a.count && out.length < cap; v++) out.push({ productId: p.id, product: p, room: a.room, style: a.style, roomMedia: roomMedia || null, variant: v });
  }
  return out;
}

const HANDOFF_TEXT = 'Этот вопрос решает менеджер — передаю ему вместе с перепиской, его ответ придёт сюда же.';
const HANDOFF_SITE = HANDOFF_TEXT + ' Если удобнее, оставьте номер телефона — он перезвонит.';

// chat: { key, history[], pausedUntil } — the caller loads/saves it; ctx: { pool, contacts, effectivePricing, stock, limit(bucket,max,min),
// channel, images[{mime,data,id?}], focus, fetch, notify, oidc, loadMedia(entry)→{mime,data}, userSaved, canSendImages }
async function answer(text, chat, ctx) {
  const pool = ctx.pool, channel = ctx.channel || 'site', site = channel === 'site';
  let history = chat.history || [];
  let raw = String(text || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1200);
  // Telegram saves the buyer's messages first: several in a row are answered together, as one question.
  if (ctx.userSaved) {
    let i = history.length; while (i > 0 && history[i - 1].role === 'user') i--;
    const burst = history.slice(i).map(h => String(h.text || '').replace(/^\[фото[^\]]*\]\s*/, '').trim()).filter(Boolean);
    history = history.slice(0, i);
    if (burst.length > 1) raw = burst.join('\n').slice(0, 1200);
    else if (!raw && burst.length) raw = burst[0];
  }
  raw = raw.replace(/^\[фото[^\]]*\]\s*/, '').trim();
  const q = norm(raw), images = (ctx.images || []).slice(0, 4);
  if (q.length < 2 && !images.length) return null;
  const lastUser = [...history].reverse().find(h => h.role === 'user');
  // The same message again within a minute and a half is a double send: no answer, no tokens.
  // A repeat later is a signal that the previous answer did not help — answered with another strategy (below).
  if (!ctx.userSaved && !images.length && lastUser && norm(lastUser.text) === q && (!lastUser.at || Date.now() - Date.parse(lastUser.at) < 90000)) return null;
  const links = raw.match(/https?:\/\/\S+|t\.me\/\S+|www\.\S+/gi) || [];
  if (links.some(l => !l.includes(SITE.replace(/^https?:\/\//, '')))) return { reply: 'Ссылки я не открываю. Напишите, пожалуйста, вопрос текстом — артикул, размер или что ищете.', handoff: false, source: 'spam' };
  const list = await products(ctx.effectivePricing, ctx.pool), stock = ctx.stock || {}, byId = new Map(list.map(p => [p.id, p]));
  let mem;
  try { mem = chat.key && pool ? await memory.get(pool, chat.key) : null; } catch { mem = null; }
  mem = mem || { profile: {}, summary: '', media: [], shown: [], pending: [], tasks: [], nextMedia: 1 };
  const frustrated = FRUSTRATED.test(q) || /[!?]{3,}/.test(raw);
  const lastReplies = history.filter(h => h.role !== 'user' && !h.owner).slice(-3).map(h => h.text);
  const repeated = !!(lastUser && similarity(lastUser.text, raw) >= 0.6);
  const stalled = lastReplies.length && STALL.test(lastReplies[lastReplies.length - 1]);
  const recentTalk = history.some(h => h.at && Date.now() - Date.parse(h.at) < 6 * 3600000);
  const visualAsk = VISUAL.test(q) || (/(ещ[её]|другой|друг\S* стил|продолж|остальн)/.test(q) && (mem.tasks || []).length > 0);
  let quick = images.length || frustrated || visualAsk ? null : rules(q, ctx.contacts, list, stock);
  if (quick && recentTalk && /^Здравствуйте!/.test(quick)) quick = null; // no second greeting in the middle of a conversation
  // «Посчитай 2 на 2» / «а этот сколько?» right after naming a model: search with that model too.
  const pqNow = parseQuery(q);
  let qs = q;
  if (!pqNow.words.length && (pqNow.sz || pqNow.budget || /(этот|этого|его|такой|такого|сколько|посчита|цен|выйдет|стоит|есть ли|размер)/.test(q))) {
    const prev = history.filter(h => h.role === 'user').slice(-3).reverse().map(h => parseQuery(norm(h.text)).words).find(w => w.length);
    if (prev) qs = prev.join(' ') + ' ' + q;
  }
  if (quick) return { reply: quick, handoff: false, source: 'rules' };
  const focus = ctx.focus && ctx.focus.product ? ctx.focus : null;
  const refs = referenced(history, mem, byId, focus);
  const vizOk = ctx.canSendImages !== false && visualize.available(ctx.oidc || '') && (!pool || await metrics.allowImage(pool));
  const vizCap = site ? 1 : 3;
  const count = (k, v = 1) => metrics.add(pool, k, v);
  const done = out => { if (out.handoff) count('handoff'); count('answers:' + out.source); return out; };
  // No model, no budget or a model error: answer from facts and the catalogue first; a clear request for an interior
  // still goes to the image model (it is separate from the text model); only what is left goes to the manager.
  const fallback = (source, why) => {
    if (visualAsk && vizOk) {
      const plan = visualTasks(planVisual(q, refs, relevant(list, qs, stock), mem), byId, mem, vizCap);
      if (plan.length) return done({ reply: `Делаю ${plan.length > 1 ? 'визуализации' : 'визуализацию'}: ${[...new Set(plan.map(t => t.product.name))].join(', ')} в интерьере. Это изображение, созданное ИИ, а не фото товара — пришлю через полминуты.`, handoff: false, source, visuals: plan, products: [] });
    }
    const r = offline(qs, ctx.contacts || {}, list, stock, channel);
    if (r) return done({ reply: r.reply, handoff: false, source: 'offline', products: r.products, degraded: why || source });
    if (visualAsk && !vizOk) return done({ reply: 'Сделать визуализацию в интерьере сейчас не получится: генерация изображений временно недоступна. ' + (refs.all.length ? `Могу прислать реальные фото и видео ковра ${refs.all[0].name} и подсказать, с какими стенами и мебелью он сочетается.` : 'Могу прислать реальные фото и видео ковра и подсказать, с чем он сочетается.') + (site ? ' На сайте в карточке ковра есть кнопка «Примерить в моей комнате».' : ''), handoff: false, source, products: refs.all.slice(0, 1).map(p => p.id) });
    return done({ reply: images.length ? 'Фото получил, но разобрать его автоматически сейчас не получается. ' + HANDOFF_TEXT : site ? HANDOFF_SITE : HANDOFF_TEXT, handoff: true, handoffReason: images.length ? 'other' : 'other', source });
  };
  const model = configured();
  if (!model) return fallback('no-ai');
  // Technical problems are counted and reported to the owner (once an hour), never hidden behind a polite template.
  const report = async (kind, detail) => {
    await count('error:' + kind);
    console.error('ai', kind, detail || '');
    if (ctx.notify) { try { await ctx.notify({ key: 'ai-error:' + kind + ':' + new Date().toISOString().slice(0, 13), category: 'system', severity: 'warning', title: 'ИИ-менеджер: техническая ошибка', body: `Ошибка: ${kind}${detail ? ' (' + String(detail).slice(0, 200) + ')' : ''}. Покупатели получают ответы из каталога, но без ИИ. Проверьте ключ, модель и лимиты в кабинете → «Проверить ИИ».` }); } catch {} }
  };
  let found = relevant(list, qs, stock);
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
  // A photo without a model name: a short, varied slice of what is in stock to suggest similar carpets from.
  if (images.length && !found.length) { const seen = new Set(); found = list.filter(p => { const st = stock[p.id] || stock[p.baseId]; if ((st && st.status === 'hidden') || seen.has(p.collection)) return false; seen.add(p.collection); return true; }).slice(0, 6); }
  const memEmpty = !(mem.media || []).length && !(mem.shown || []).length && !mem.summary;
  const cacheKey = history.length || focus || images.length || !memEmpty ? null : digest('fmt3|' + q + '|' + found.map(p => p.id).join(',')); // fmt3: the agent's replies; older ones are not reused
  const shown = [...(focus ? [focus.product.id] : []), ...found.map(p => p.id).filter(id => !focus || id !== focus.product.id)].slice(0, 4);
  if (cacheKey && pool) {
    const hit = (await pool.query("SELECT reply,handoff FROM mirazh_ai_cache WHERE key=$1 AND created_at > now() - interval '3 days'", [cacheKey])).rows[0];
    if (hit && !hit.handoff) { if (!site) hit.reply = plainText(hit.reply); return done({ reply: hit.reply, handoff: false, source: 'cache', products: shown }); }
  }
  try { await ctx.limit('ai-day:' + new Date().toISOString().slice(0, 10), Number(process.env.AI_DAILY_LIMIT) || 1500, 24 * 60); }
  catch { await report('budget-calls'); return fallback('budget', 'calls'); }
  const budget = pool ? await metrics.allowText(pool) : { ok: true };
  if (!budget.ok) { await report('budget-' + budget.why); return fallback('budget', budget.why); }

  // --- what the model gets: facts, memory, the photos, the conversation -------------------------------------
  const name = id => (byId.get(id) || {}).name || id;
  // Ids for the buyer's new photos (Telegram already stored them in the memory; the site's are added below).
  const newMedia = images.map((img, i) => ({ ...img, id: img.id || 'M' + ((mem.nextMedia || 1) + i) }));
  const refFacts = refs.all.filter(p => !found.includes(p) && (!focus || p.id !== focus.product.id)).slice(0, 5);
  const legacyPending = (() => { // conversations from before the memory: the «уточню» promise is in the history
    if ((mem.pending || []).length) return '';
    const lastHand = history.map((h, i) => h.handoff ? i : -1).reduce((a, b) => Math.max(a, b), -1), lastOwner = history.map((h, i) => h.owner ? i : -1).reduce((a, b) => Math.max(a, b), -1);
    const promised = lastHand > lastOwner && lastHand > 0 ? history[lastHand - 1] : null;
    return promised && promised.role === 'user' ? `\nРАНЕЕ ВОПРОС ПЕРЕДАН МЕНЕДЖЕРУ: «${String(promised.text).slice(0, 200)}», ответа пока нет. Если клиент спрашивает о нём — честно скажи, что ответа менеджера пока нет, и сделай сам всё, что можешь по этому вопросу.` : '';
  })();
  const firstSeq = history.length && history[0].seq ? history[0].seq : null;
  let recalled = [];
  if (chat.key && pool && firstSeq) { try { recalled = await memory.search(pool, chat.key, raw, firstSeq, 3); } catch {} }
  const signals = [
    frustrated || (repeated && stalled) ? 'ВНИМАНИЕ: клиент недоволен или повторяет просьбу — твой прошлый ответ не решил его задачу. Найди причину в переписке, одной фразой признай конкретную ошибку и прямо сейчас реши исходную задачу (инструментами, если нужно). Не повторяй прошлые формулировки. Не передавай менеджеру из-за недовольства.' : '',
    repeated && !frustrated ? 'Клиент повторил свою просьбу: прошлый ответ ему не помог — ответь по существу иначе.' : '',
    WANTS_HUMAN.test(q) ? 'Клиент просит живого менеджера: handoff=true, handoffReason=human, но в этом же ответе сделай всё, что можешь сам.' : '',
    visualAsk ? `Клиент просит визуализацию/интерьер. ${vizOk ? 'Используй actions interior прямо сейчас.' : 'Визуализация НЕДОСТУПНА — не обещай её.'}` : ''
  ].filter(Boolean).join('\n');
  const facts = shopFacts(ctx.contacts) + rangeOverview(list) +
    `\nИНСТРУМЕНТЫ СЕЙЧАС: interior (визуализация) — ${vizOk ? `ДОСТУПНА, до ${vizCap} изобр. за ответ` : 'НЕДОСТУПНА (не обещай её)'}; search, view_media — доступны.` +
    memory.contextBlock(mem, name) + legacyPending +
    (refFacts.length ? '\nКОВРЫ ИЗ ЭТОЙ ПЕРЕПИСКИ (о них говорят «этот/эти/его»):\n' + refFacts.map(p => productFacts(p, stock)).join('\n') : '') +
    (recalled.length ? '\nИЗ СТАРОЙ ПЕРЕПИСКИ (найдено по смыслу):\n' + recalled.map(t => `${t.at ? t.at.slice(0, 10) : ''} ${t.role === 'user' ? 'Клиент' : 'Ты'}: ${t.text.replace(/\s+/g, ' ').slice(0, 250)}`).join('\n') : '') +
    (focus ? `\nКлиент СЕЙЧАС СМОТРИТ на сайте этот ковёр (выбран размер ${String(focus.size).split(' · ')[0]}); вопросы без названия модели — про него:\n${productFacts(focus.product, stock)}` : '') +
    (found.length ? (found.room ? '\nКлиент назвал размер КОМНАТЫ, а не ковра. Подобраны ковры примерно на 60–100 см меньше комнаты (так вдоль стен остаётся пол, и комната выглядит больше) — объясни это одной фразой и предложи их:\n' : found.far ? `\nКовров размера ${parseQuery(qs).sz.join('x')} м${parseQuery(qs).country ? ' (' + parseQuery(qs).country + ')' : ''} в ассортименте НЕТ — прямо скажи, что такого сейчас нет в наличии, и предложи ближайшие по размеру:\n` : found.sizeMissing ? `\nУ названной модели НЕТ размера ${found.sizeMissing.join('x')} м. Скажи об этом и назови её ближайшие размеры с ценами (резать ковёр под размер — handoff):\n` : found.nearest ? '\nТочно такого размера нет. Ковры с БЛИЖАЙШИМИ размерами (скажи об этом клиенту и предложи их):\n' : '\nПодходящие ковры:\n') + found.map(p => productFacts(p, stock)).join('\n') + shapeNote
      : refFacts.length || focus ? '' : biggerThanAll(list, q, stock) || '\nПодходящих ковров по вопросу не найдено — используй search, если клиент что-то ищет, или уточни размер, комнату или стиль.') +
    (signals ? '\n' + signals : '');
  const turnText = h => {
    const t = String(h.text || '').slice(0, 800);
    if (h.role === 'user') return t;
    return (h.owner ? '(ответил менеджер-человек) ' : '') + t + (h.products && h.products.length ? `\n[к сообщению приложены фото ковров: ${h.products.map(id => name(id) + ' [' + id + ']').join(', ')}]` : '') + (h.media && h.media.length ? `\n[фото: ${h.media.join(', ')}]` : '');
  };
  const contents = history.slice(-16).map(h => ({ role: h.role === 'user' ? 'user' : 'model', parts: [{ text: turnText(h) }] }));
  // Photos the buyer refers to («сравни эти», «подойдёт к моей комнате?»), taken from the memory when none are attached.
  const attached = [];
  for (const img of newMedia) attached.push({ id: img.id, mime: img.mime, data: img.data, what: 'новое фото клиента' });
  const loadEntry = async e => {
    try {
      if (e.productId && byId.get(e.productId)) return await require('./interiors.cjs').sourcePhoto(byId.get(e.productId), ctx.fetch || fetch);
      if (e.fileId && ctx.loadMedia) return await ctx.loadMedia(e);
    } catch {}
    return null;
  };
  if (!images.length && LOOK.test(q) && (mem.media || []).length) {
    for (const e of [...mem.media].reverse().filter(e => e.kind !== 'generated').slice(0, 3).reverse()) { const img = await loadEntry(e); if (img) attached.push({ id: e.id, ...img, what: 'из памяти' }); }
  }
  const imageParts = list2 => list2.flatMap(x => [{ text: `Изображение ${x.id} (${x.what}):` }, { inline_data: { mime_type: x.mime, data: x.data } }]);
  const photoNote = images.length ? `\n\nКлиент прислал фото (${images.length} шт.: ${newMedia.map(x => x.id).join(', ')}). Разбери, что на нём (ковёр, комната, скриншот, чек), и действуй по ФОТО И МУЛЬТИМОДАЛЬНОСТЬ; опиши каждое в mediaNotes.` : '';
  contents.push({ role: 'user', parts: [...imageParts(attached), { text: `ФАКТЫ:\n${facts}\n\nВОПРОС КЛИЕНТА: ${raw || '(без текста, только фото)'}${photoNote}` }] });

  const usageTotal = { in: 0, out: 0, thinking: 0, cached: 0 };
  const step = async (extra, temperature) => {
    if (extra) contents.push(...extra);
    const out = await callModel(model, SYSTEM, contents, ctx.fetch, { temperature, onUsage: u => { for (const k in usageTotal) usageTotal[k] += u[k]; if (pool) metrics.recordCall(pool, 'chat', u); } });
    return out;
  };
  let out;
  try { out = await step(); }
  catch (e) { await report(e.kind || 'unknown', e.message); return fallback('ai-error', e.kind); }
  // --- tools the model asked for before answering: catalogue search, looking at photos from the memory ---------
  const extraShown = [];
  for (let round = 0; round < 2; round++) {
    const research = out.actions.filter(a => a.tool === 'search' || a.tool === 'view_media');
    if (!research.length) break;
    const results = [], pics = [];
    for (const a of research) {
      count('tool:' + a.tool);
      if (a.tool === 'search') {
        const hits = relevant(list, norm(a.query || raw), stock, 5);
        hits.forEach(p => extraShown.push(p.id));
        results.push(`search «${a.query}»: ` + (hits.length ? '\n' + hits.map(p => productFacts(p, stock)).join('\n') : 'ничего не найдено — предложи соседние размеры, цвета или страну'));
      } else {
        for (const ref of a.refs) { const e = (mem.media || []).find(m => m.id === ref); const img = e && await loadEntry(e); if (img) pics.push({ id: ref, ...img, what: 'из памяти' }); else results.push(`view_media ${ref}: изображение недоступно${e && e.desc ? ', описание: ' + e.desc : ''}`); }
      }
    }
    try {
      out = await step([{ role: 'model', parts: [{ text: JSON.stringify({ answer: out.answer, actions: research }) }] },
        { role: 'user', parts: [...imageParts(pics), { text: 'РЕЗУЛЬТАТ ИНСТРУМЕНТОВ:\n' + (results.join('\n') || 'изображения выше') + '\n\nТеперь дай окончательный ответ клиенту (в actions — только interior, если нужна визуализация).' }] }]);
    } catch (e) { await report(e.kind || 'unknown', e.message); return fallback('ai-error', e.kind); }
  }
  // --- check the answer: repeats, empty promises, a clear request left undone -----------------------------
  const interiorAsked = () => out.actions.some(a => a.tool === 'interior');
  const problemOf = o => {
    const sim = Math.max(0, ...lastReplies.map(r => similarity(r, o.answer)));
    if (sim >= 0.72) return 'Твой ответ почти дословно повторяет предыдущий. Клиенту это не помогло.';
    if (STALL.test(o.answer) && (stalled || (mem.pending || []).some(x => x.status === 'open'))) return 'Ты снова обещаешь «уточнить и вернуться», хотя уже обещал это раньше. Так нельзя.';
    if (STALL.test(o.answer) && !o.handoff) return 'Ты обещаешь «уточнить и вернуться», но не передаёшь вопрос (handoff=false) — это пустое обещание.';
    if (visualAsk && vizOk && !o.actions.some(a => a.tool === 'interior') && refs.all.length && !/\?\s*$/.test(o.answer.trim())) return 'Клиент просит показать ковёр в интерьере, инструмент interior доступен, а ты его не использовал.';
    if (!vizOk && o.actions.some(a => a.tool === 'interior')) return 'Визуализация сейчас НЕДОСТУПНА — не обещай её и не ставь interior.';
    return '';
  };
  let problem = problemOf(out);
  if (problem) {
    count('loop:caught');
    try {
      const again = await step([{ role: 'model', parts: [{ text: JSON.stringify({ answer: out.answer }) }] },
        { role: 'user', parts: [{ text: `ПРОВЕРКА ОТВЕТА: ${problem}\nИзмени стратегию: перечитай просьбу клиента, проверь ПАМЯТЬ и ИНСТРУМЕНТЫ и дай содержательный результат другим способом. Ответь заново полностью.` }] }], 0.6);
      if (!problemOf(again)) { out = again; problem = ''; } else out = again;
    } catch (e) { await report(e.kind || 'unknown', e.message); }
  }
  if (problem) {
    // Still stuck: the server takes over — a clear interior request gets images, a promise becomes a real handoff,
    // a repeat becomes a concrete answer from the catalogue.
    const plan = visualAsk && vizOk ? planVisual(q, refs, found, mem) : [];
    if (plan.length) { out.actions = plan; if (problemOf({ ...out, actions: plan }) || STALL.test(out.answer)) out.answer = `Делаю визуализации: ${[...new Set(plan.map(a => name(a.productId)))].join(', ')}. Это изображения, созданные ИИ, а не фото товара — пришлю через полминуты.`; }
    else if (STALL.test(out.answer) && !out.handoff && !(mem.pending || []).some(x => x.status === 'open')) { out.handoff = true; out.handoffReason = 'other'; }
    else if (Math.max(0, ...lastReplies.map(r => similarity(r, out.answer))) >= 0.72 || STALL.test(out.answer)) {
      const r = offline(qs, ctx.contacts || {}, list, stock, channel);
      const open = (mem.pending || []).find(x => x.status === 'open');
      out.answer = r ? r.reply : (open ? `По заявке ${open.lead} менеджер ещё не ответил — напомнил ему. ` : '') + 'Чтобы не терять время, вот что могу сделать прямо сейчас:\n1. Подобрать ковры по размеру, цвету и бюджету с ценами и наличием.\n2. ' + (vizOk ? 'Показать любой ковёр в интерьере — гостиной, спальне или вашей комнате по фото.' : 'Прислать реальные фото и видео ковра.') + '\n3. Посчитать доставку в ваш город.\nНапишите, что из этого нужно, — сделаю сразу.';
      if (r && r.products) extraShown.push(...r.products);
      out.actions = [];
    }
  }
  if (!vizOk) out.actions = out.actions.filter(a => a.tool !== 'interior');
  if (!site) out.answer = plainText(out.answer);
  const visuals = visualTasks(out.actions, byId, mem, vizCap);
  if (visuals.length) count('tool:interior', visuals.length);
  if (cacheKey && pool && out.intent === 'none' && !out.handoff && !visuals.length && !out.actions.length) await pool.query('INSERT INTO mirazh_ai_cache(key,reply,handoff) VALUES($1,$2,$3) ON CONFLICT (key) DO UPDATE SET reply=EXCLUDED.reply,handoff=EXCLUDED.handoff,created_at=now()', [cacheKey, out.answer, false]);
  const productsOut = [...new Set([...shown, ...extraShown])].slice(0, 4);
  // --- memory: the buyer's photos (with what is on them), the profile, the carpets shown ------------------
  if (chat.key && pool) {
    await memory.update(pool, chat.key, m => {
      newMedia.forEach((img, i) => {
        const known = (m.media || []).find(x => x.id === img.id);
        if (known) { if (out.mediaNotes[i]) known.desc = out.mediaNotes[i].slice(0, 300); }
        else memory.addMedia(m, { kind: 'client', by: 'client', desc: out.mediaNotes[i] || 'фото клиента', fileId: img.fileId });
      });
      memory.mergeProfile(m, out.profile);
      if (productsOut.length && !out.handoff) memory.addShown(m, productsOut);
      return m;
    });
    if (history.length >= memory.WINDOW - 2) await memory.maybeSummarize(pool, chat.key, (prev, text) => summarize(model, prev, text, ctx.fetch, pool));
  }
  const reply = out.handoff ? withHandoff(out.answer, site) : out.answer;
  return done({ reply, handoff: out.handoff, handoffReason: out.handoffReason, source: 'ai', intent: out.intent, order: out.order, paidAmount: out.paidAmount,
    products: out.handoff ? [] : productsOut, visuals, usage: usageTotal, problem: problem || undefined });
}
// A handed-over answer keeps what the model could answer and says plainly that the question goes to the manager
// (the caller adds the request number once the request really exists).
function withHandoff(text, site) {
  const t = String(text || '').trim();
  if (t.length < 20 || /^(не знаю|не могу ответить|нет информации)/i.test(t)) return site ? HANDOFF_SITE : HANDOFF_TEXT;
  if (/(передаю|передал|передам)[^.]{0,40}менеджер/i.test(t)) return t;
  return t + '\n\n' + (site ? HANDOFF_SITE : HANDOFF_TEXT);
}
// The number of the request the manager got, or the honest truth when it could not be created.
function handoffNote(lead, existing) {
  if (lead && lead.number) return `Заявка ${lead.number} у менеджера.`;
  if (existing) return `Ваш вопрос уже у менеджера (заявка ${existing}).`;
  return '';
}
// Older turns folded into a short summary (long-term memory). Small, cheap call to the same model.
async function summarize(model, prev, text, fetchImpl, pool) {
  try {
    const r = await G.post(model, { contents: [{ role: 'user', parts: [{ text: `Сожми переписку магазина ковров с клиентом в заметку для менеджера (до 900 знаков, по-русски): что клиент ищет (комната, размер, стиль, цвета, бюджет, город), какие ковры обсуждали (названия), что решили, что обещано и не сделано. Без вступлений.\n${prev ? 'ПРЕЖНЯЯ ЗАМЕТКА: ' + prev + '\n' : ''}ПЕРЕПИСКА:\n${text.slice(0, 12000)}` }] }],
      generationConfig: G.config(model, { temperature: 0, maxOutputTokens: 500 }) }, fetchImpl, 25000);
    if (!r.ok) return null;
    const d = await r.json(), c = d.candidates && d.candidates[0];
    if (pool) await metrics.recordCall(pool, 'summary', metrics.usageOf(d));
    const s = c && (c.content.parts || []).map(x => x.text || '').join('').trim();
    return s ? s.slice(0, 1200) : null;
  } catch { return null; }
}

// --- conversation storage -------------------------------------------------------------------------------------
// Turns live in mirazh_ai_messages (append-only, see lib/memory.cjs); mirazh_ai_chats keeps the owner's pause and the
// history of chats from before the memory (moved into the messages on the first new turn).
async function loadChat(p, key) {
  const r = (await p.query('SELECT history,paused_until FROM mirazh_ai_chats WHERE chat_key=$1', [key])).rows[0];
  let history = await memory.loadTurns(p, key), legacy = false;
  if (!history.length && r && Array.isArray(r.history) && r.history.length) { history = r.history; legacy = true; }
  return { key, history, legacy, pausedUntil: r && r.paused_until ? new Date(r.paused_until) : null };
}
async function saveChat(p, chat, turns, pauseHours) {
  if (chat.legacy) { await memory.append(p, chat.key, chat.history.map(h => ({ ...h, at: h.at || undefined }))); chat.legacy = false; }
  await memory.append(p, chat.key, turns);
  chat.history = [...chat.history, ...turns];
  if (pauseHours) await pause(p, chat.key, pauseHours);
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
module.exports = { answer, offline, parseQuery, loadChat, saveChat, ownerReply, pause, isPaused, configured, relevant, rules, norm, products, shopFacts, SYSTEM, callModel, biggerThanAll, expertAnswer, productFacts, plainLinks, plainText, paragraphs, rangeOverview,
  similarity, planVisual, referenced, withHandoff, handoffNote, HANDOFF_TEXT, HANDOFF_SITE, VISUAL, FRUSTRATED, STALL, RESPONSE_SCHEMA };
