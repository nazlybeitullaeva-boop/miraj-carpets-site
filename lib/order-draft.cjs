'use strict';
// Реальная заявка из ИИ-ассистента: инструмент create_order_draft создаёт запись в CRM,
// а не только строку в trace.
//
// Гарантии:
// - без контакта (телефон покупателя) заказ не создаётся: ассистент просит телефон,
//   фиктивные заказы и «заказы без покупателя» не появляются;
// - повторный вызов в том же чате не плодит дубли: возвращается уже открытый заказ;
// - заявка создаётся через общий lib/leads.cjs — значит есть номер, сумма по прайсу владельца,
//   связь с клиентом и уведомление Кемалу (без LLM-токенов).
const { randomUUID } = require('node:crypto');

const OPEN_DAYS = 2;
const since = () => new Date(Date.now() - OPEN_DAYS * 86400e3);
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const phoneOf = v => {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 11 && (d[0] === '8' || d[0] === '7')) return '+7' + d.slice(1);
  if (d.length === 10) return '+7' + d;
  return '';
};

async function findOpen(p, { chatKey, visitorId, phone }) {
  const key = chatKey && /^tg(-b)?:-?\d{1,20}$/.test(chatKey) ? chatKey : '';
  const row = key
    ? (await p.query("SELECT number,total FROM mirazh_leads WHERE kind='order' AND status IN ('new','in_work') AND details->>'chatKey'=$1 AND created_at > $2 ORDER BY created_at DESC LIMIT 1", [key, since()])).rows[0]
    : visitorId ? (await p.query("SELECT number,total FROM mirazh_leads WHERE kind='order' AND status IN ('new','in_work') AND details->>'visitorId'=$1 AND created_at > $2 ORDER BY created_at DESC LIMIT 1", [visitorId, since()])).rows[0]
      : phone ? (await p.query("SELECT number,total FROM mirazh_leads WHERE kind='order' AND status IN ('new','in_work') AND phone=$1 AND created_at > $2 ORDER BY created_at DESC LIMIT 1", [phone, since()])).rows[0] : null;
  return row || null;
}

// draft: {productId, size, qty, name, phone, city, address, delivery}
async function create(p, draft, { createLead, chatKey, visitorId, channel = 'site', pricing, transcript } = {}) {
  const productId = clean(draft && draft.productId, 120);
  if (!productId) return { ok: false, error: 'Не выбран ковёр' };
  const phone = phoneOf(draft.phone);
  const name = clean(draft.name, 80);
  if (!phone) {
    // Заказ без телефона не создаём: покупатель должен получить номер, а Кемал — возможность позвонить.
    return { ok: false, needsContact: true, ask: 'Укажите, пожалуйста, имя и телефон — оформлю заказ и назову номер.' };
  }
  const existing = await findOpen(p, { chatKey, visitorId, phone });
  if (existing) return { ok: true, reused: true, number: existing.number, total: existing.total === null ? null : Number(existing.total) };
  if (!createLead) return { ok: false, error: 'Заявки сейчас недоступны' };
  const items = [{ id: productId, size: clean(draft.size, 60) || undefined, qty: Math.max(1, Math.min(20, Math.round(Number(draft.qty) || 1))) }];
  const lead = await createLead({
    kind: 'order', name, phone, region: clean(draft.city, 60), delivery: clean(draft.delivery, 40),
    address: clean(draft.address, 300), items, channel,
    chatKey: chatKey && /^tg(-b)?:-?\d{1,20}$/.test(chatKey) ? chatKey : '',
    visitorId: visitorId && /^[a-z0-9-]{8,40}$/.test(visitorId) ? visitorId : '',
    comment: 'Заказ из ИИ-менеджера' + (transcript ? ':\n' + transcript : '')
  });
  try {
    await require('./events.cjs').emit(p, 'order.created', { productId, leadId: lead.id, number: lead.number, total: lead.total || null, channel, via: 'ai-tool' });
  } catch { /* журнал событий не должен мешать заказу */ }
  return { ok: true, number: lead.number, total: lead.total === undefined ? null : lead.total, id: lead.id, itemCount: items.length };
}

module.exports = { create, findOpen, phoneOf, OPEN_DAYS };
