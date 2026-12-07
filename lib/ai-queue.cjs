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
  if (/сравни|чем отлич|разниц|доставк|оплат|уход|как чист|на авито|подумаю|скидк|второй|третий|последний/i.test(s) && !/подбер|покажите\s+нов/i.test(s)) {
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

module.exports = { isSelectionIntent, computeDelaySec, enqueueOrMerge, markAckSent, cancelForChat, claimDue, markDone, markCancelled, recoverStuck };
