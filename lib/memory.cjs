'use strict';
// Memory of the AI manager, per chat (chat_key: «web:<visitor>», «tg:<chat>», «tg-b:<chat>», «owner:<chat>»).
// Every query is filtered by chat_key: one buyer never sees another buyer's messages, photos or requests.
//
// Levels:
// 1. Short-term — the last turns of the conversation (mirazh_ai_messages, append-only: two messages that arrive at
//    the same moment never overwrite each other, and nothing is lost on a restart or the next day).
// 2. Long-term — the buyer's profile (name, city, room, budget, style, wishes) and a summary of older turns.
// 3. Media — every photo in the chat with a short id (M1, M2…): carpets the assistant sent (product id), the buyer's
//    photos (Telegram file id + what is on them), generated interiors. «эти ковры», «на втором фото» resolve here.
// 4. Shown products — which carpets were offered and when («а этот?», «покажи его»).
// 5. Open requests — questions handed to the manager (lead number, status) and unfinished tasks (images not yet made).
// 6. Search — lexical retrieval with Russian stems over the whole history of this chat (older than the window).
const { randomUUID } = require('node:crypto');

const WINDOW = 40; // turns loaded for every answer (the model gets the last ~16 of them, the rest feeds search)
let seqCounter = 0;
const nextSeq = () => Date.now() * 1000 + (seqCounter = (seqCounter + 1) % 1000);
const clip = (t, n) => String(t == null ? '' : t).slice(0, n);

function turnOf(row) {
  const d = row.data || {};
  return { role: row.role, text: clip(d.text, 2000), at: d.at || (row.created_at ? new Date(row.created_at).toISOString() : undefined), seq: Number(row.seq),
    ...(d.owner ? { owner: true } : {}), ...(d.handoff ? { handoff: true } : {}), ...(d.products && d.products.length ? { products: d.products } : {}),
    ...(d.media && d.media.length ? { media: d.media } : {}), ...(d.lead ? { lead: d.lead } : {}) };
}
async function loadTurns(p, key, limit = WINDOW) {
  const rows = (await p.query('SELECT * FROM (SELECT * FROM mirazh_ai_messages WHERE chat_key=$1 ORDER BY seq DESC LIMIT $2) t ORDER BY seq', [key, limit])).rows;
  return rows.map(turnOf);
}
async function append(p, key, turns) {
  for (const h of turns) {
    if (!h || !h.text) continue;
    const data = { text: clip(h.text, 2000), at: h.at || new Date().toISOString(), ...(h.owner ? { owner: true } : {}), ...(h.handoff ? { handoff: true } : {}),
      ...(h.products && h.products.length ? { products: h.products.slice(0, 8) } : {}), ...(h.media && h.media.length ? { media: h.media.slice(0, 8) } : {}), ...(h.lead ? { lead: h.lead } : {}) };
    await p.query('INSERT INTO mirazh_ai_messages(id,chat_key,seq,role,data) VALUES($1,$2,$3,$4,$5)', [randomUUID(), key, h.seq || nextSeq(), h.role === 'user' ? 'user' : 'model', JSON.stringify(data)]);
  }
}

const EMPTY = () => ({ profile: {}, summary: '', summarizedSeq: 0, media: [], shown: [], pending: [], tasks: [], nextMedia: 1 });
async function get(p, key) {
  const r = (await p.query('SELECT data FROM mirazh_ai_memory WHERE chat_key=$1', [key])).rows[0];
  return { ...EMPTY(), ...((r && r.data) || {}) };
}
async function put(p, key, mem) {
  // Bounded: the memory row stays small whatever the length of the conversation.
  mem.media = (mem.media || []).slice(-40); mem.shown = (mem.shown || []).slice(-30); mem.pending = (mem.pending || []).slice(-10); mem.tasks = (mem.tasks || []).slice(-6);
  mem.summary = clip(mem.summary, 2500);
  await p.query('INSERT INTO mirazh_ai_memory(chat_key,data,updated_at) VALUES($1,$2,now()) ON CONFLICT (chat_key) DO UPDATE SET data=EXCLUDED.data,updated_at=now()', [key, JSON.stringify(mem)]);
}
// Read-modify-write of one chat's memory. Errors are logged, never thrown: the answer to the buyer matters more.
async function update(p, key, fn) {
  try { const mem = await get(p, key); const out = (await fn(mem)) || mem; await put(p, key, out); return out; }
  catch (e) { console.error('memory', e && e.message); return null; }
}

function addMedia(mem, entry) {
  const id = 'M' + (mem.nextMedia || 1); mem.nextMedia = (mem.nextMedia || 1) + 1;
  const e = { id, kind: entry.kind, by: entry.by, at: entry.at || new Date().toISOString(), ...(entry.productId ? { productId: entry.productId } : {}),
    ...(entry.fileId ? { fileId: clip(entry.fileId, 200) } : {}), ...(entry.desc ? { desc: clip(entry.desc, 300) } : {}), ...(entry.room ? { room: clip(entry.room, 40) } : {}), ...(entry.style ? { style: clip(entry.style, 60) } : {}) };
  mem.media = [...(mem.media || []), e];
  return e;
}
function addShown(mem, ids, at = new Date().toISOString()) {
  const list = (mem.shown || []).filter(s => !ids.includes(s.id));
  mem.shown = [...list, ...ids.filter(Boolean).map(id => ({ id, at }))];
}
const PROFILE_KEYS = ['name', 'city', 'room', 'roomSize', 'budget', 'style', 'colors', 'family', 'wishes'];
function mergeProfile(mem, upd) {
  if (!upd || typeof upd !== 'object') return;
  const prof = { ...(mem.profile || {}) };
  for (const k of PROFILE_KEYS) { const v = upd[k]; if (typeof v === 'string' && v.trim() && v.trim().length <= 200) prof[k] = v.trim(); }
  mem.profile = prof;
}
function addPending(mem, item) {
  mem.pending = [...(mem.pending || []).filter(x => x.lead !== item.lead), { status: 'open', at: new Date().toISOString(), ...item, question: clip(item.question, 300) }];
}
function resolvePending(mem, lead, answer) {
  let hit = false;
  mem.pending = (mem.pending || []).map(x => {
    if (x.status !== 'open' || (lead && x.lead !== lead)) return x;
    hit = true; return { ...x, status: 'answered', answeredAt: new Date().toISOString(), answer: clip(answer, 300) };
  });
  return hit;
}
const ago = (at, now = Date.now()) => {
  const m = Math.round((now - Date.parse(at)) / 60000);
  if (!Number.isFinite(m)) return '';
  if (m < 2) return 'только что'; if (m < 60) return m + ' мин назад';
  const h = Math.round(m / 60); if (h < 24) return h + ' ч назад';
  const d = Math.round(h / 24); return d === 1 ? 'вчера' : d + ' дн назад';
};
const KIND = { product: 'фото ковра из каталога (отправил ты)', client: 'фото от клиента', generated: 'интерьерная визуализация (сгенерировал ты)', room: 'фото комнаты клиента' };
// The memory as text for the model's ФАКТЫ. `name` maps a product id to its name.
function contextBlock(mem, name = id => id, now = Date.now()) {
  const out = [];
  const prof = Object.entries(mem.profile || {}).filter(([, v]) => v).map(([k, v]) => `${({ name: 'имя', city: 'город', room: 'комната', roomSize: 'размер комнаты', budget: 'бюджет', style: 'стиль', colors: 'цвета', family: 'дети/животные', wishes: 'пожелания' })[k] || k}: ${v}`);
  if (prof.length) out.push('ПРОФИЛЬ КЛИЕНТА (запомнено из прошлых сообщений, не переспрашивай): ' + prof.join('; '));
  if (mem.summary) out.push('КРАТКО О ПРОШЛЫХ РАЗГОВОРАХ: ' + mem.summary);
  const media = (mem.media || []).slice(-12);
  if (media.length) out.push('ФОТО В ПЕРЕПИСКЕ (новые внизу; «эти/эту/на фото» — обычно последние; ссылайся на них по id):\n' + media.map(m =>
    `${m.id}: ${KIND[m.kind] || m.kind}${m.productId ? ' — ' + name(m.productId) + ' [productId ' + m.productId + ']' : ''}${m.room ? ', ' + m.room : ''}${m.style ? ', стиль ' + m.style : ''}${m.desc ? ' — ' + m.desc : ''} (${ago(m.at, now)})`).join('\n'));
  const shown = (mem.shown || []).slice(-8);
  if (shown.length) out.push('КОВРЫ, КОТОРЫЕ ТЫ УЖЕ ПОКАЗЫВАЛ (последний — внизу; «он/этот/его» — обычно последний обсуждаемый): ' + shown.map(s => `${name(s.id)} [${s.id}] (${ago(s.at, now)})`).join('; '));
  const open = (mem.pending || []).filter(x => x.status === 'open');
  if (open.length) out.push('ОТКРЫТЫЕ ОБРАЩЕНИЯ К МЕНЕДЖЕРУ (реально созданы): ' + open.map(x => `заявка ${x.lead} — «${x.question}» (${ago(x.at, now)}, ответа менеджера пока нет)`).join('; '));
  const answered = (mem.pending || []).filter(x => x.status === 'answered').slice(-2);
  if (answered.length) out.push('МЕНЕДЖЕР УЖЕ ОТВЕТИЛ: ' + answered.map(x => `заявка ${x.lead}: «${x.answer || ''}»`).join('; '));
  const tasks = (mem.tasks || []);
  if (tasks.length) out.push('НЕЗАВЕРШЁННЫЕ ЗАДАЧИ (клиент ждёт; «ещё», «продолжай», «а остальные?» — про них): ' + tasks.map(t => `визуализация ${name(t.productId)} [${t.productId}]${t.room ? ', ' + t.room : ''}${t.style ? ', ' + t.style : ''}`).join('; '));
  return out.length ? '\nПАМЯТЬ ПО ЭТОМУ КЛИЕНТУ:\n' + out.join('\n') : '';
}

// Search over the whole history of this chat: crude Russian stems (first 5 letters), scored by overlap.
const STOP = new Set('это эти этот как что где когда есть или для под над при про так там тут уже еще ещё вас вам нас нам мне меня вы мы они она оно его её ее их был была были будет можно нужно надо очень только просто'.split(' '));
const stems = t => [...new Set(String(t).toLowerCase().replace(/ё/g, 'е').split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 3 && !STOP.has(w)).map(w => w.slice(0, 5)))];
async function search(p, key, query, beforeSeq, limit = 3) {
  const q = stems(query); if (!q.length) return [];
  const rows = (await p.query('SELECT * FROM mirazh_ai_messages WHERE chat_key=$1 AND seq < $2 ORDER BY seq DESC LIMIT 400', [key, beforeSeq || Number.MAX_SAFE_INTEGER])).rows.map(turnOf);
  const scored = rows.map(t => { const s = new Set(stems(t.text)); const hit = q.filter(w => s.has(w)).length; return [hit / Math.sqrt(q.length * Math.max(1, s.size)), hit, t]; })
    .filter(([score, hit]) => hit >= Math.min(2, q.length) && score > 0.15).sort((a, b) => b[0] - a[0]).slice(0, limit);
  return scored.map(([, , t]) => t);
}
// Older turns that left the window are folded into the summary (by the model when it is available).
async function maybeSummarize(p, key, summarize) {
  try {
    const mem = await get(p, key);
    const n = Number((await p.query('SELECT count(*)::int AS n FROM mirazh_ai_messages WHERE chat_key=$1 AND seq > $2', [key, mem.summarizedSeq || 0])).rows[0].n);
    if (n <= WINDOW + 10) return false;
    const old = (await p.query('SELECT * FROM mirazh_ai_messages WHERE chat_key=$1 AND seq > $2 ORDER BY seq LIMIT $3', [key, mem.summarizedSeq || 0, n - WINDOW])).rows.map(turnOf);
    if (!old.length) return false;
    const text = old.map(t => (t.role === 'user' ? 'Клиент: ' : 'Менеджер: ') + t.text.replace(/\s+/g, ' ').slice(0, 300)).join('\n');
    const s = await summarize(mem.summary, text);
    if (!s) return false;
    await update(p, key, m => { m.summary = s; m.summarizedSeq = old[old.length - 1].seq; return m; });
    return true;
  } catch (e) { console.error('memory summary', e && e.message); return false; }
}
module.exports = { WINDOW, loadTurns, append, get, put, update, addMedia, addShown, mergeProfile, addPending, resolvePending, contextBlock, search, maybeSummarize, stems, ago, nextSeq };
