'use strict';
// Аналитика работы ИИ-менеджера: каждое сообщение покупателя, на которое ответил менеджер, — одна строка.
// Из них кабинет считает долю самостоятельных ответов, передачи владельцу и их причины, повторяющиеся вопросы,
// пробелы в базе знаний и конверсию консультаций в заказы. Запись никогда не ломает ответ покупателю.
const { randomUUID } = require('node:crypto');
const K = require('./knowledge.cjs');
const E = require('./escalation.cjs');

const TOPICS = { selection: 'Подбор', price: 'Цена и наличие', product: 'Характеристики товара', materials: 'Материалы и качество', origin: 'Страны и производители', care: 'Уход',
  interior: 'Интерьер', delivery: 'Доставка', payment: 'Оплата', discount: 'Скидки', returns: 'Возврат и гарантия', order: 'Заказ', complaint: 'Претензия', greeting: 'Приветствие', other: 'Другое' };
// Topic of a buyer's message without the model (the model's own topic wins when it gives one).
function topicOf(q) {
  const t = K.clean(q);
  if (/^(здравств|привет|добр|салам|спасибо|благодар|ок\b|хорошо)/.test(t) && t.length < 40) return 'greeting';
  if (/(брак|претензи|жалоб|недовол)/.test(t)) return 'complaint';
  if (/(возврат|вернуть|обмен|гаранти)/.test(t)) return 'returns';
  if (/(скидк|дешевле|уступ|торг|акци)/.test(t)) return 'discount';
  if (/(доставк|сдэк|курьер|отправ|привез|самовывоз)/.test(t)) return 'delivery';
  if (/(оплат|перевод|наличн|реквизит|рассрочк)/.test(t)) return 'payment';
  if (/(ухаж|уход|чист|пятн|стир|пылесос)/.test(t)) return 'care';
  if (/(турец|иран|кита|производ|фабрик|страна)/.test(t)) return 'origin';
  if (/(материал|состав|шерст|вискоз|акрил|полипроп|полиэст|плотн|ворс|основ|износ|качеств)/.test(t)) return 'materials';
  if (/(интерьер|цвет|стиль|сочета)/.test(t)) return 'interior';
  if (/(заказ|купить|куплю|беру|оформ)/.test(t)) return 'order';
  if (/(цен|стоит|стоимост|сколько|налич|есть ли)/.test(t)) return 'price';
  if (/(\d\s*(x|х|на|\*)\s*\d|размер|комнат|подбер|ищу|нужен)/.test(t)) return 'selection';
  return 'other';
}

async function log(p, row) {
  if (!p) return;
  try {
    await p.query('INSERT INTO mirazh_ai_log(id,chat_key,channel,kind,source,handoff,reason,rejected,topic,question,gap,kb) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [
      randomUUID(), String(row.chatKey || '').slice(0, 80) || null, String(row.channel || '').slice(0, 20) || null, row.kind || 'answer', String(row.source || '').slice(0, 20) || null,
      !!row.handoff, row.reason || null, row.rejected || null, row.topic in TOPICS ? row.topic : topicOf(row.question), String(row.question || '').slice(0, 400), !!row.gap,
      (row.kb || []).join(',').slice(0, 300) || null]);
  } catch {}
}
// A short key that groups the same question asked in different words.
function groupKey(q) { return K.stems(q).filter(s => s.length >= 3).sort().slice(0, 4).join(' '); }

// Period stats for the cabinet. from/to: ISO dates (to inclusive); default the last 30 days.
async function stats(p, { from, to } = {}) {
  const end = to ? new Date(Date.parse(to) + 86400000) : new Date(Date.now() + 60000);
  const start = from ? new Date(Date.parse(from)) : new Date(end.getTime() - 30 * 86400000);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw Object.assign(new Error('Проверьте даты'), { status: 400 });
  const rows = (await p.query('SELECT chat_key,channel,kind,source,handoff,reason,rejected,topic,question,gap,kb,created_at FROM mirazh_ai_log WHERE created_at >= $1 AND created_at < $2 ORDER BY created_at DESC LIMIT 20000', [start, end])).rows;
  const answers = rows.filter(r => r.kind === 'answer');
  const total = answers.length, handoffs = answers.filter(r => r.handoff);
  const exceptional = handoffs.filter(r => E.EXCEPTIONAL.includes(r.reason)).length;
  const technical = handoffs.length - exceptional; // AI down / out of budget and nothing to answer from the base
  const standard = total - exceptional;
  const reasons = {};
  for (const r of handoffs) { const k = r.reason || 'unavailable'; reasons[k] = (reasons[k] || 0) + 1; }
  const rejected = {};
  for (const r of answers.filter(x => x.rejected)) rejected[r.rejected] = (rejected[r.rejected] || 0) + 1;
  const topics = {};
  for (const r of answers) { const k = r.topic || 'other'; topics[k] = (topics[k] || 0) + 1; }
  const sources = {};
  for (const r of answers) { const k = r.source || 'ai'; sources[k] = (sources[k] || 0) + 1; }
  // Repeated questions and knowledge gaps, grouped by the stems of the question.
  const group = list => {
    const g = new Map();
    for (const r of list) {
      if (!r.question || r.topic === 'greeting') continue;
      const k = groupKey(r.question); if (!k) continue;
      const e = g.get(k) || { key: k, count: 0, example: r.question, handoffs: 0, gaps: 0, last: r.created_at, topic: r.topic };
      e.count++; if (r.handoff) e.handoffs++; if (r.gap) e.gaps++; g.set(k, e);
    }
    return [...g.values()];
  };
  const repeated = group(answers).filter(e => e.count >= 2).sort((a, b) => b.count - a.count).slice(0, 15);
  const kbRows = await K.load(p);
  const gaps = group(answers.filter(r => r.gap || (r.handoff && ['product_data', 'returns', 'delivery', 'custom'].includes(r.reason)) || r.rejected))
    .map(e => ({ ...e, covered: K.match(e.example, kbRows).owner.some(x => x.score >= 0.5) }))
    .filter(e => !e.covered).sort((a, b) => b.count - a.count).slice(0, 15);
  // Conversion: conversations with the manager that ended with an order (in the chat or later from the same chat/visitor).
  const chats = new Set(answers.map(r => r.chat_key).filter(Boolean));
  const orderRows = (await p.query("SELECT details FROM mirazh_leads WHERE kind='order' AND created_at >= $1 AND created_at < $2", [start, new Date(end.getTime() + 7 * 86400000)])).rows;
  const ordered = new Set();
  for (const o of orderRows) { const d = o.details || {}; for (const k of [d.chatKey, d.visitorId && 'web:' + d.visitorId, d.telegramChat && 'tg:' + d.telegramChat]) if (k && chats.has(k)) ordered.add(k); }
  for (const r of rows.filter(x => x.kind === 'order' && x.chat_key && chats.has(x.chat_key))) ordered.add(r.chat_key);
  const kbUsed = answers.filter(r => r.kb && r.kb.split(',').some(id => !id.startsWith('b-'))).length;
  const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : null;
  return {
    from: start.toISOString().slice(0, 10), to: new Date(end.getTime() - 1).toISOString().slice(0, 10),
    total, autonomous: total - handoffs.length, handoffs: handoffs.length, exceptional, technical,
    autonomyRate: pct(total - handoffs.length, total), standardRate: pct(standard - technical, standard), target: 95,
    reasons, reasonLabels: E.REASONS, rejected, topics, topicLabels: TOPICS, sources,
    repeated, gaps, kbUsed,
    conversations: chats.size, converted: ordered.size, conversionRate: pct(ordered.size, chats.size)
  };
}
module.exports = { log, stats, topicOf, groupKey, TOPICS };
