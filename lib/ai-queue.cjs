'use strict';
// Persistent PostgreSQL async delay queue for natural sales pacing (8–12s normal, 120–180s personal selection).
// Non-blocking: never sleeps inside HTTP/webhook handlers, merges rapid follow-up messages,
// cancels outdated jobs or on Kemal's manual takeover, survives server restarts, prevents duplicates.
const { randomUUID } = require('node:crypto');

const SELECTION_RE = /(подбер|подобрать|покажите\s+\d|покажи\s+вариант|вариант\S*\s+(?:в|для)|нужен\s+ков[её]р|ищу\s+ков[её]р|хочу\s+ков[её]р|бюджет\s+до|\d+(?:[.,]\d+)?\s*[xх×]\s*\d+(?:[.,]\d+)?)/i;
const NOT_SELECTION_RE = /^(привет|здравствуй|добрый|спасибо|ок|хорошо|понятно|да|нет|ага)[!.,\s]*$/i;

function isSelectionIntent(text) {
  const s = String(text || '').trim();
  if (!s || NOT_SELECTION_RE.test(s)) return false;
  if (/(?:не знаю.{0,20}размер|какой размер|подскажите размер|диван\S*\s+(?:шириной\s+)?\d|подарок)/i.test(s) && !/покажи(?:те)?\s+(?:вариант|3|три|модел)/i.test(s)) {
    return false;
  }
  if (/сравни|чем отлич|разниц|доставк|оплат|уход|как чист|на авито|подумаю|скидк|второй|третий|последний|дороговат|почему.*стоит|недостат/i.test(s) && !/подбер|покажите\s+нов/i.test(s)) {
    return false;
  }
  return SELECTION_RE.test(s);
}

function computeDelaySec(kind, rules, opts = {}) {
  if (opts.forceTest !== true && process.env.NODE_ENV === 'test') return 0;
  const dl = rules && rules.delay;
  if (!dl || dl.enabled === false) return 0;
  const min = kind === 'selection' ? Number(dl.selectionMinSec ?? 120) : Number(dl.normalMinSec ?? 8);
  const max = kind === 'selection' ? Number(dl.selectionMaxSec ?? 180) : Number(dl.normalMaxSec ?? 12);
  if (max <= 0) return 0;
  const lo = Math.max(0, Math.round(min));
  const hi = Math.max(lo, Math.round(max));
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

async function enqueueOrMerge(pool, { chatKey, channel = 'telegram', kind = 'normal', messageObj, delaySec = 0, payload = {} }) {
  const runAt = new Date(Date.now() + Math.max(0, delaySec) * 1000);
  const existing = (await pool.query(
    "SELECT id, kind, messages, ack_sent, payload FROM mirazh_ai_delay_queue WHERE chat_key=$1 AND status='pending' ORDER BY created_at DESC LIMIT 1",
    [chatKey]
  )).rows[0];
  if (existing) {
    const msgs = Array.isArray(existing.messages) ? existing.messages : [];
    const mid = messageObj && messageObj.message_id;
    if (!mid || !msgs.some(m => m && m.message_id === mid)) msgs.push(messageObj);
    const nextKind = existing.kind === 'selection' || kind === 'selection' ? 'selection' : 'normal';
    await pool.query(
      "UPDATE mirazh_ai_delay_queue SET kind=$2, messages=$3, payload=$4, run_at=$5, updated_at=now() WHERE id=$1 AND status='pending'",
      [existing.id, nextKind, JSON.stringify(msgs), JSON.stringify({ ...(existing.payload || {}), ...payload }), runAt]
    );
    return { id: existing.id, merged: true, kind: nextKind, runAt, ackNeeded: nextKind === 'selection' && delaySec >= 30 && !existing.ack_sent };
  }
  const id = randomUUID();
  await pool.query(
    "INSERT INTO mirazh_ai_delay_queue(id, chat_key, channel, kind, payload, messages, status, run_at) VALUES($1,$2,$3,$4,$5,$6,'pending',$7)",
    [id, chatKey, channel, kind, JSON.stringify(payload), JSON.stringify([messageObj]), runAt]
  );
  return { id, merged: false, kind, runAt, ackNeeded: kind === 'selection' && delaySec >= 30 };
}

async function markAckSent(pool, id) {
  await pool.query('UPDATE mirazh_ai_delay_queue SET ack_sent=true, updated_at=now() WHERE id=$1', [id]);
}

async function cancelForChat(pool, chatKey, reason = 'owner_takeover') {
  if (!pool || !chatKey) return 0;
  try {
    const r = await pool.query(
      "UPDATE mirazh_ai_delay_queue SET status='cancelled', cancel_reason=$2, updated_at=now() WHERE chat_key=$1 AND status='pending'",
      [chatKey, reason]
    );
    return r.rowCount || 0;
  } catch { return 0; }
}

async function claimDue(pool, limit = 5) {
  const r = await pool.query(
    `WITH due AS (
       SELECT id FROM mirazh_ai_delay_queue
       WHERE status='pending' AND run_at <= now()
       ORDER BY run_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE mirazh_ai_delay_queue q
     SET status='processing', updated_at=now()
     FROM due WHERE q.id = due.id
     RETURNING q.*`,
    [limit]
  );
  return r.rows;
}

async function markDone(pool, id) {
  await pool.query("UPDATE mirazh_ai_delay_queue SET status='sent', updated_at=now() WHERE id=$1", [id]);
}

async function markCancelled(pool, id, reason) {
  await pool.query("UPDATE mirazh_ai_delay_queue SET status='cancelled', cancel_reason=$2, updated_at=now() WHERE id=$1", [id, reason]);
}

async function recoverStuck(pool) {
  try {
    const r = await pool.query(
      "UPDATE mirazh_ai_delay_queue SET status='pending', run_at=now() + interval '5 seconds', updated_at=now() WHERE status='processing' AND updated_at < now() - interval '90 seconds'"
    );
    return r.rowCount || 0;
  } catch { return 0; }
}

// Context-aware, zero-token natural pre-selection acknowledgements (24 variations, no repeats per chat).
const ROOM_DATIVE = {
  'Гостиная': 'гостиной',
  'Спальня': 'спальни',
  'Детская': 'детской',
  'Прихожая': 'прихожей',
  'Столовая': 'столовой',
  'Кабинет': 'кабинета'
};

function buildSelectionAck(text, state = null) {
  const q = String(text || '').toLowerCase().replace(/ё/g, 'е');
  const prefs = (state && state.prefs) || {};
  const room = /гостин/.test(q) ? 'Гостиная' : /спальн/.test(q) ? 'Спальня' : /детск/.test(q) ? 'Детская' : /прихож|коридор/.test(q) ? 'Прихожая' : /столов|кухн/.test(q) ? 'Столовая' : prefs.room || '';
  const roomGen = ROOM_DATIVE[room] || '';
  const hasPets = /кошк|собак|питомц|животн/.test(q) || Boolean(prefs.kids);
  const hasWarm = /тепл|благородн|нежн|бежев|крем|песоч/.test(q) || Boolean(prefs.warmPalette);
  const hasSoft = /мягк|уютн|пушист/.test(q);
  const hasCheaper = /дешевл|подешевл|бюджетн/.test(q);
  const hasExpressive = /выразительн|интересн|ярч|темн|не скучн|другие/.test(q);
  const hasSize = /\d+(?:[.,]\d+)?\s*[xх×]\s*\d+/.test(q) || Boolean(prefs.size);
  const hasBudget = /до\s*\d+|тысяч|бюджет/.test(q) || Boolean(prefs.budget);

  const pool = [];
  if (hasCheaper) {
    pool.push(
      'Посмотрю похожие варианты немного дешевле.',
      'Сейчас проверю более доступные модели в наличии.',
      'Подберу достойные альтернативы в более комфортном бюджете.'
    );
  }
  if (hasExpressive) {
    pool.push(
      'Давайте найдём что-нибудь более выразительное.',
      'Сейчас поищу более интересные модели с характером.',
      'Подберу свежие варианты с более глубоким рисунком.'
    );
  }
  if (hasPets) {
    pool.push(
      'Сейчас посмотрю практичные модели, которые удобно чистить от шерсти.',
      'Подберу варианты с плотным невысоким ворсом под дом с питомцем.',
      'Проверю износостойкие модели в наличии, с которыми будет минимум хлопот.'
    );
  }
  if (hasWarm) {
    pool.push(
      'Подберу несколько вариантов в тёплых благородных оттенках.',
      'Сейчас посмотрю спокойные тёплые модели в наличии.',
      'Поищу гармоничные светлые и тёплые варианты под ваш интерьер.'
    );
  }
  if (hasSoft) {
    pool.push(
      'Сейчас поищу модели с мягким уютным ворсом.',
      'Подберу несколько особенно приятных и тёплых на ощупь вариантов.',
      'Посмотрю уютные модели, которые добавят комнате тепла.'
    );
  }
  if (roomGen) {
    pool.push(
      `Сейчас посмотрю, какие модели лучше подойдут для ${roomGen}.`,
      `Подберу несколько гармоничных вариантов для вашей ${roomGen}.`,
      `Проверю актуальные модели в наличии именно для ${roomGen}.`
    );
  }
  if (hasSize && hasBudget) {
    pool.push(
      'Посмотрю, что есть в вашем размере и бюджете.',
      'Сейчас сверю наличие в нужном размере и в пределах бюджета.',
      'Подберу лучшие варианты строго в вашем размере и бюджете.'
    );
  }
  // Always keep general fallback pool (total > 24 unique natural variations)
  pool.push(
    'Подберу несколько моделей под ваш интерьер.',
    'Сейчас посмотрю лучшие варианты из актуального наличия.',
    'Сверю каталог и выберу для вас три самых удачных модели.',
    'Минуту, посмотрю подходящие варианты по вашим параметрам.'
  );

  const used = new Set(Array.isArray(state && state.usedAcks) ? state.usedAcks : []);
  const fresh = pool.filter(line => !used.has(line));
  const candidates = fresh.length ? fresh : pool;
  const chosen = candidates[Math.floor(Math.random() * candidates.length)];
  if (state) {
    state.usedAcks = [...(Array.isArray(state.usedAcks) ? state.usedAcks : []), chosen].slice(-20);
  }
  return chosen;
}

module.exports = { isSelectionIntent, computeDelaySec, buildSelectionAck, enqueueOrMerge, markAckSent, cancelForChat, claimDue, markDone, markCancelled, recoverStuck };
