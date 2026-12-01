'use strict';
// Memory of the ИИ-менеджер «Kilim» for one chat (site visitor, Telegram chat, Telegram Business chat).
//
// Short-term memory: the last turns of the conversation, sent to the model verbatim.
// Long-term memory: a structured profile (name, city, budget, size, room, style, chosen carpet, carpets shown,
//   agreements) and a compact summary of older turns. Both live in mirazh_ai_chats next to the history, so they
//   survive restarts and cold starts, and every chat_key is isolated from the others.
// The profile is filled from two sources: deterministic parsing of what the buyer wrote (free, instant) and the
// model's own `memory` field in its JSON answer (no extra request). Newer values replace older ones, so a buyer
// who changes their mind («давайте лучше серый») is not answered with the old wish.
//
// Also here: the per-chat inbox and lock that merge several short Telegram messages into one answer, the token
// budget (AI_MONTHLY_TOKENS, 50 M by default) and privacy-safe diagnostic logs.
const { createHash, randomUUID } = require('node:crypto');

const KEEP_TURNS = 16;        // turns kept verbatim in the database
const SEND_TURNS = 10;        // turns sent to the model verbatim (older ones reach it through summary + profile)
const SUMMARY_MAX = 1800;     // characters of compacted older conversation
const SHOWN_MAX = 8;          // carpets remembered as «shown», newest first
const NOTES_MAX = 12;         // agreements / important remarks

const hash = t => createHash('sha256').update(String(t)).digest('hex').slice(0, 12);
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const now = () => new Date().toISOString();

// ---------- profile ----------
function empty() { return { v: 1 }; }
function parse(raw) {
  if (!raw) return empty();
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { return empty(); } }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : empty();
}
// A field with its time: { value, at }. Newer wins; the same value only refreshes the time.
function put(p, field, value) {
  if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) return p;
  const prev = p[field];
  p[field] = { value, at: now(), ...(prev && JSON.stringify(prev.value) !== JSON.stringify(value) ? { was: prev.value } : {}) };
  return p;
}
const val = (p, field) => (p && p[field] && p[field].value !== undefined ? p[field].value : null);

const PHONE = /(?:\+\s*)?\d[\d\s().-]{8,18}\d/;
function phoneOf(raw) {
  const m = String(raw || '').match(PHONE); if (!m) return null;
  const d = m[0].replace(/\D/g, '');
  if (d.length === 10 && /^9/.test(d)) return '+7' + d;
  if (d.length === 11 && /^[78]/.test(d)) return '+7' + d.slice(1);
  return null;
}
const NAME_RE = /(?:меня зовут|мо[её] имя|зовите меня|это)\s+([А-ЯЁA-Z][а-яёa-z]{1,20})(?=[\s,.!)]|$)/;
const NOT_NAMES = /^(Москва|Россия|Ковер|Ковёр|Телефон|Заказ|Да|Нет|Он|Она|Для|Мне|Нам)$/;

// What the buyer's own words tell for sure (the search parser of lib/ai.cjs is passed in to avoid a require cycle).
function observe(profile, raw, parseQuery, norm, who = {}) {
  const p = { ...parse(profile) };
  const q = norm(raw);
  const pq = parseQuery(q);
  if (pq.sz) put(p, pq.roomSize ? 'roomDims' : 'size', pq.roomSize ? (q.match(/(\d+(?:[.,]\d+)?)\s*(?:x|х|×|\*|\/|на)\s*(\d+(?:[.,]\d+)?)/) || []).slice(1, 3).join('x') : pq.sz.join('x'));
  if (pq.budget) put(p, 'budget', pq.budget);
  if (pq.country) put(p, 'country', pq.country);
  if (pq.shape) put(p, 'shape', pq.shape);
  if (pq.colors.length) put(p, 'colors', pq.colors);
  if (pq.design) put(p, 'design', pq.design);
  if (pq.room) put(p, 'room', pq.room);
  if (/(реб[её]н|дет(и|ей|ям)|малыш)/.test(q)) put(p, 'kids', true);
  if (/(кошк|(^|\s)кот(ы|а|ик)?(\s|$)|собак|животн|питом)/.test(q)) put(p, 'pets', true);
  if (/аллерги/.test(q)) put(p, 'allergy', true);
  const phone = phoneOf(raw); if (phone) put(p, 'phone', phone);
  const nm = String(raw || '').match(NAME_RE); if (nm && !NOT_NAMES.test(nm[1])) put(p, 'name', nm[1]);
  else if (who.name && !val(p, 'name')) put(p, 'name', clean(who.name, 40).split(' ')[0]);
  if (who.telegramUser && !val(p, 'telegramUser')) put(p, 'telegramUser', clean(who.telegramUser, 40));
  return p;
}

// The model's `memory` field: only short, typed values; a carpet only if it exists in the catalogue.
function applyModel(profile, mem, list) {
  const p = { ...parse(profile) };
  if (!mem || typeof mem !== 'object') return p;
  const s = (k, max = 80) => { const v = clean(mem[k], max); if (v && !/^(null|undefined|нет|не указан\S*|неизвестн\S*|-)$/i.test(v)) put(p, k, v); };
  s('name', 40); s('city', 60); s('address', 160); s('room', 40); s('style', 60);
  if (['courier', 'cdek', 'pochta', 'tk'].includes(mem.delivery)) put(p, 'delivery', mem.delivery);
  const b = Math.round(Number(mem.budget)); if (b >= 1000 && b <= 5000000) put(p, 'budget', b);
  const sz = clean(mem.size, 20).replace(/[х×*]/g, 'x').replace(/\s/g, ''); if (/^\d+(?:[.,]\d+)?x\d+(?:[.,]\d+)?$/.test(sz)) put(p, 'size', sz.replace(/,/g, '.'));
  if (Array.isArray(mem.colors)) { const c = mem.colors.map(x => clean(x, 20)).filter(Boolean).slice(0, 4); if (c.length) put(p, 'colors', c); }
  const id = clean(mem.selectedProductId, 120);
  if (id && list && list.some(x => x.id === id)) put(p, 'selected', { id, size: clean(mem.selectedSize, 40) || null });
  if (Array.isArray(mem.notes)) {
    const have = (p.notes || []).map(n => n.t.toLowerCase());
    const add = mem.notes.map(n => clean(n, 160)).filter(n => n.length > 3 && !have.includes(n.toLowerCase())).slice(0, 3).map(t => ({ t, at: now() }));
    if (add.length) p.notes = [...(p.notes || []), ...add].slice(-NOTES_MAX);
  }
  return p;
}
function remember(profile, ids) {
  const p = { ...parse(profile) };
  const fresh = (ids || []).filter(Boolean);
  if (!fresh.length) return p;
  p.shown = [...fresh, ...(p.shown || []).filter(id => !fresh.includes(id))].slice(0, SHOWN_MAX);
  return p;
}
function touch(profile) {
  const p = { ...parse(profile) }, t = now();
  if (!p.firstAt) p.firstAt = t;
  const gapH = p.lastAt ? (Date.now() - Date.parse(p.lastAt)) / 3600000 : 0;
  if (!p.lastAt || gapH >= 6) p.visits = (p.visits || 0) + 1;
  p.prevAt = p.lastAt || null; p.lastAt = t;
  return p;
}
function addUsage(profile, usage) {
  const p = { ...parse(profile) };
  if (!usage) return p;
  const u = p.usage || { calls: 0, in: 0, out: 0 };
  p.usage = { calls: u.calls + 1, in: u.in + (usage.in || 0), out: u.out + (usage.out || 0) };
  return p;
}

// ---------- the block of the prompt ----------
const COLOR_WORD = { 'Бежевый': 'бежевый', 'Серый': 'серый', 'Синий': 'синий', 'Красный': 'красный', 'Зелёный': 'зеленый', 'Золотой': 'золотой', 'Чёрный': 'черный', 'Белый': 'белый', 'Коричневый': 'коричневый', 'Розовый': 'розовый', 'Терракотовый': 'терракотовый', 'Фиолетовый': 'фиолетовый', 'Разноцветный': 'разноцветный' };
// Search words that repeat the remembered wishes, for a follow-up like «а синий есть?» (size and budget stay).
function searchCarry(profile, pqNow) {
  const p = parse(profile), out = [];
  if (pqNow.words.length) return ''; // a named model or collection: search exactly that
  const shapeNow = pqNow.shape, shapeWas = val(p, 'shape');
  const topicChanged = shapeNow && shapeWas && shapeNow !== shapeWas;
  if (!pqNow.sz && !topicChanged && val(p, 'size') && !(shapeNow === 'дорожка')) out.push(String(val(p, 'size')).replace('.', ','));
  if (!pqNow.budget && val(p, 'budget')) out.push('до ' + val(p, 'budget'));
  if (!pqNow.country && val(p, 'country')) out.push({ 'Иран': 'иран', 'Турция': 'турция', 'Китай': 'китай' }[val(p, 'country')] || '');
  if (!shapeNow && shapeWas && shapeWas !== 'дорожка' && !pqNow.sz) out.push({ 'круглый': 'круглый', 'овальный': 'овальный', 'квадратный': 'квадратный' }[shapeWas] || '');
  if (!pqNow.colors.length && Array.isArray(val(p, 'colors'))) out.push(...val(p, 'colors').map(c => COLOR_WORD[c] || '').filter(Boolean));
  if (!pqNow.design && val(p, 'design')) out.push(val(p, 'design') === 'Классический' ? 'классика' : 'современный');
  return out.filter(Boolean).join(' ');
}

const ago = iso => { const h = (Date.now() - Date.parse(iso)) / 3600000; return h < 1 ? 'меньше часа назад' : h < 24 ? Math.round(h) + ' ч назад' : Math.round(h / 24) + ' дн. назад'; };
const DELIVERY = { courier: 'курьер по Москве и области', cdek: 'СДЭК', pochta: 'Почта России', tk: 'транспортная компания' };
// «ПАМЯТЬ О КЛИЕНТЕ»: what is known, so the model never asks again. Carpets are re-described from the live catalogue,
// so a remembered carpet always comes with today's prices and stock, not with the numbers of last week.
function block(chat, list, stock, productFacts) {
  const p = parse(chat.profile), lines = [];
  const add = (label, v) => { if (v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)) lines.push(`${label}: ${Array.isArray(v) ? v.join(', ') : v}`); };
  add('Имя', val(p, 'name'));
  add('Телефон', val(p, 'phone') ? 'есть (' + String(val(p, 'phone')).replace(/\d(?=\d{4})/g, '•') + ')' : null);
  add('Город', val(p, 'city')); add('Адрес', val(p, 'address')); add('Доставка', DELIVERY[val(p, 'delivery')] || null);
  add('Бюджет', val(p, 'budget') ? 'до ' + Number(val(p, 'budget')).toLocaleString('ru-RU') + ' ₽' + (p.budget.was ? ` (раньше называл ${Number(p.budget.was).toLocaleString('ru-RU')} ₽)` : '') : null);
  add('Размер ковра', val(p, 'size') ? String(val(p, 'size')).replace('.', ',') + ' м' + (p.size.was ? ` (раньше спрашивал ${String(p.size.was).replace('.', ',')})` : '') : null);
  add('Размер комнаты', val(p, 'roomDims') ? val(p, 'roomDims') + ' м' : null);
  add('Комната', val(p, 'room')); add('Страна', val(p, 'country')); add('Форма', val(p, 'shape'));
  add('Цвета', val(p, 'colors') ? [].concat(val(p, 'colors')).join(', ') + (p.colors.was ? ` (раньше хотел ${[].concat(p.colors.was).join(', ')})` : '') : null);
  add('Стиль', val(p, 'style') || val(p, 'design'));
  add('Важно', [val(p, 'kids') && 'есть дети', val(p, 'pets') && 'есть животные', val(p, 'allergy') && 'аллергия'].filter(Boolean));
  const byId = new Map(list.map(x => [x.id, x]));
  const sel = val(p, 'selected'), selP = sel && byId.get(sel.id);
  if (selP) lines.push(`ВЫБРАННЫЙ КОВЁР${sel.size ? ' (размер ' + String(sel.size).split(' · ')[0] + ')' : ''}: ${productFacts(selP, stock)}`);
  const shown = (p.shown || []).filter(id => byId.has(id) && (!selP || id !== selP.id)).slice(0, 4);
  if (shown.length) lines.push('РАНЕЕ ПОКАЗАННЫЕ КОВРЫ (самый свежий первым; «этот», «первый», «тот серый» — ищи здесь):\n' + shown.map((id, i) => `${i + 1}) ${productFacts(byId.get(id), stock)}`).join('\n'));
  if ((p.notes || []).length) lines.push('ДОГОВОРЁННОСТИ И ВАЖНОЕ: ' + p.notes.map(n => n.t).join('; '));
  if (chat.summary) lines.push('РАНЕЕ В ПЕРЕПИСКЕ (сжато):\n' + chat.summary);
  if (p.prevAt && (Date.now() - Date.parse(p.prevAt)) / 3600000 >= 6) lines.push(`Клиент вернулся: прошлое сообщение было ${ago(p.prevAt)}. Не здоровайся как с новым и не переспрашивай известное; если уместно, коротко напомни, на чём остановились.`);
  if (!lines.length) return '';
  return '\nПАМЯТЬ О КЛИЕНТЕ (уже известно — НЕ переспрашивай; если клиент сейчас говорит иначе, верно новое):\n' + lines.join('\n');
}

// ---------- history ----------
// Old turns leave the verbatim window and become one short line each in the summary; the profile keeps the facts.
function compact(history, summary) {
  let h = history, s = String(summary || '');
  if (h.length > KEEP_TURNS) {
    const old = h.slice(0, h.length - KEEP_TURNS); h = h.slice(-KEEP_TURNS);
    const lines = old.filter(t => !t.owner || t.text).map(t => `${t.role === 'user' ? 'Клиент' : t.owner ? 'Менеджер (человек)' : 'Мы'}: ${clean(t.text, t.role === 'user' ? 220 : 160)}`);
    s = (s ? s + '\n' : '') + lines.join('\n');
    if (s.length > SUMMARY_MAX) { const cut = s.split('\n'); while (cut.join('\n').length > SUMMARY_MAX && cut.length > 1) cut.shift(); s = cut.join('\n').slice(-SUMMARY_MAX); }
  }
  return { history: h, summary: s };
}
// What the model sees of the conversation: the last turns, the model's own turns with the carpets they showed.
function contents(history) {
  return history.slice(-SEND_TURNS).map(h => ({ role: h.role === 'user' ? 'user' : 'model', parts: [{ text: (h.owner ? '[ответ менеджера-человека] ' : '') + clean(h.text, h.role === 'user' ? 800 : 900).replace(/ {2,}/g, ' ') }] }));
}

// ---------- several short messages in a row (Telegram) ----------
// Every message is put into the chat's inbox. The invocation of the LAST message of a burst answers all of them at
// once; earlier invocations see a newer message after the pause and step aside. A per-chat lock makes the next
// answer wait for the one being written, so it sees that answer in the history.
const debounceMs = () => { const v = Number(process.env.AI_DEBOUNCE_MS); return Number.isFinite(v) && v >= 0 ? Math.min(v, 8000) : process.env.NODE_ENV === 'test' ? 0 : 2500; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function enqueue(p, chatKey, text) {
  const id = Date.now().toString(36).padStart(9, '0') + '-' + randomUUID().slice(0, 8);
  await p.query('INSERT INTO mirazh_ai_inbox(id,chat_key,text,taken) VALUES($1,$2,$3,false)', [id, chatKey, String(text).slice(0, 2000)]);
  return id;
}
async function newer(p, chatKey, id) {
  return (await p.query('SELECT id FROM mirazh_ai_inbox WHERE chat_key=$1 AND id>$2 AND taken=false LIMIT 1', [chatKey, id])).rows.length > 0;
}
async function take(p, chatKey) {
  const rows = (await p.query("SELECT id,text FROM mirazh_ai_inbox WHERE chat_key=$1 AND taken=false AND created_at > now() - interval '10 minutes' ORDER BY id", [chatKey])).rows;
  for (const r of rows) await p.query('UPDATE mirazh_ai_inbox SET taken=true WHERE id=$1', [r.id]);
  if (Math.random() < 0.05) await p.query("DELETE FROM mirazh_ai_inbox WHERE created_at < now() - interval '1 day'").catch(() => {});
  return rows.map(r => r.text);
}
async function lock(p, chatKey, waitMs = 25000) {
  const holder = randomUUID(), until = () => new Date(Date.now() + 55000), start = Date.now();
  for (;;) {
    const r = await p.query('INSERT INTO mirazh_ai_locks(chat_key,holder,expires_at) VALUES($1,$2,$3) ON CONFLICT (chat_key) DO UPDATE SET holder=EXCLUDED.holder,expires_at=EXCLUDED.expires_at WHERE mirazh_ai_locks.expires_at < now() RETURNING holder', [chatKey, holder, until()]);
    if (r.rows[0] && r.rows[0].holder === holder) return holder;
    if (Date.now() - start > waitMs) return null;
    await sleep(400);
  }
}
async function unlock(p, chatKey, holder) { if (holder) await p.query('DELETE FROM mirazh_ai_locks WHERE chat_key=$1 AND holder=$2', [chatKey, holder]).catch(() => {}); }

// ---------- tokens ----------
// Gemini and OpenAI-format answers report usage in different shapes; both become { in, out, cached }.
function usageOf(d) {
  const u = d && (d.usageMetadata || d.usage); if (!u) return null;
  const out = { in: Number(u.promptTokenCount ?? u.prompt_tokens ?? 0) || 0, out: (Number(u.candidatesTokenCount ?? u.completion_tokens ?? 0) || 0) + (Number(u.thoughtsTokenCount) || 0), cached: Number(u.cachedContentTokenCount ?? (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) ?? 0) || 0 };
  return out.in || out.out ? out : null;
}
// Rough count when the provider does not report usage (some resellers): ~3.2 characters per token for Russian text.
const estimate = (...texts) => Math.ceil(texts.reduce((n, t) => n + String(t || '').length, 0) / 3.2);
async function record(p, bucket, usage) {
  if (!usage) return;
  const day = new Date().toISOString().slice(0, 10);
  for (const b of ['all', bucket]) {
    await p.query('INSERT INTO mirazh_ai_usage(day,bucket,calls,tokens_in,tokens_out,tokens_cached) VALUES($1,$2,1,$3,$4,$5) ON CONFLICT (day,bucket) DO UPDATE SET calls=mirazh_ai_usage.calls+1,tokens_in=mirazh_ai_usage.tokens_in+EXCLUDED.tokens_in,tokens_out=mirazh_ai_usage.tokens_out+EXCLUDED.tokens_out,tokens_cached=mirazh_ai_usage.tokens_cached+EXCLUDED.tokens_cached',
      [day, b, usage.in || 0, usage.out || 0, usage.cached || 0]);
  }
  budgetCache = null;
}
// Monthly budget with pacing: a day may spend its fair share of what is left this month (×2 for busy days),
// so one busy week cannot burn the whole month. Over the budget the assistant answers without the model.
let budgetCache = null;
async function budget(p) {
  const total = Number(process.env.AI_MONTHLY_TOKENS) || 50000000;
  if (budgetCache && budgetCache.at > Date.now() - 60000) return budgetCache.v;
  const d = new Date(), month = d.toISOString().slice(0, 7) + '-01', today = d.toISOString().slice(0, 10);
  const rows = (await p.query("SELECT day,tokens_in,tokens_out FROM mirazh_ai_usage WHERE bucket='all' AND day >= $1", [month])).rows;
  const dayStr = r => (r.day instanceof Date ? r.day.toISOString() : String(r.day)).slice(0, 10);
  const spent = r => Number(r.tokens_in || 0) + Number(r.tokens_out || 0);
  const used = rows.reduce((n, r) => n + spent(r), 0), usedToday = rows.filter(r => dayStr(r) === today).reduce((n, r) => n + spent(r), 0);
  const daysInMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(), daysLeft = daysInMonth - d.getUTCDate() + 1;
  const todayAllowance = Math.max(0, (total - (used - usedToday)) / daysLeft) * 2;
  const v = { total, used, usedToday, todayAllowance: Math.round(todayAllowance), ok: used < total && usedToday < todayAllowance };
  budgetCache = { at: Date.now(), v };
  return v;
}
async function usageReport(p, days = 30) {
  const from = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const rows = (await p.query('SELECT day,bucket,calls,tokens_in,tokens_out,tokens_cached FROM mirazh_ai_usage WHERE day >= $1', [from])).rows;
  const by = {};
  for (const r of rows) { const b = by[r.bucket] = by[r.bucket] || { calls: 0, in: 0, out: 0, cached: 0 }; b.calls += Number(r.calls); b.in += Number(r.tokens_in); b.out += Number(r.tokens_out); b.cached += Number(r.tokens_cached || 0); }
  return by;
}

// ---------- diagnostics without personal data ----------
// One JSON line per answer: hashed chat id, channel, path (rules/cache/ai/offline), timings, tokens, handoff.
function log(event) {
  if (process.env.NODE_ENV === 'test' && !process.env.AI_LOG) return;
  const e = { ev: 'kilim', at: now(), ...event };
  if (e.chat) e.chat = hash(e.chat);
  try { console.log(JSON.stringify(e)); } catch {}
}

module.exports = { KEEP_TURNS, SEND_TURNS, parse, val, put, observe, applyModel, remember, touch, addUsage, block, searchCarry, compact, contents, phoneOf,
  debounceMs, sleep, enqueue, newer, take, lock, unlock, usageOf, estimate, record, budget, usageReport, log, hash };
