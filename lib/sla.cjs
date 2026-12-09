'use strict';
// SLA «заявка без ответа»: если заявка с сайта/бота висит в статусе «new» дольше N минут,
// владелец получает напоминание в Telegram и в центр уведомлений.
//
// Правила:
// - напоминание одно на заявку (dedupe_key = sla:<id>), повторов и «спама» нет;
// - покупателю ничего не отправляется: это внутреннее уведомление;
// - контакты покупателя в текст не попадают — только номер заявки, тип и сколько ждёт;
// - всё работает без LLM и без внешних вызовов: читаем PostgreSQL, пишем шаблон.
const { notify } = require('./notify.cjs');

const DEFAULT_MINUTES = 15;
const KINDS = { order: 'Заказ', consult: 'Консультация', coop: 'Сотрудничество' };

function minutesBetween(from, to) {
  const ms = new Date(to).getTime() - new Date(from).getTime();
  return Math.max(0, Math.round(ms / 60000));
}
function textFor(lead, waited) {
  const kind = KINDS[lead.kind] || 'Заявка';
  return {
    title: `Заявка ${lead.number} без ответа ${waited} мин`,
    body: `${kind} ${lead.number} ждёт ответа ${waited} мин. Откройте «Заявки» в кабинете, возьмите в работу или отметьте выполненной — покупатель ждёт.`
  };
}

// Возвращает { checked, reminder: [{ id, number, waited }] } — сколько заявок проверено и по каким отправлено.
async function runSla(p, { minutes = DEFAULT_MINUTES, now = new Date(), limit = 50, notifyFn = notify } = {}) {
  const cutoff = new Date(new Date(now).getTime() - Math.max(1, minutes) * 60000);
  const rows = (await p.query(
    `SELECT l.id, l.number, l.kind, l.created_at
       FROM mirazh_leads l
       LEFT JOIN mirazh_notifications n ON n.dedupe_key = 'sla:' || l.id
      WHERE l.status = 'new' AND l.created_at <= $1 AND n.id IS NULL
      ORDER BY l.created_at ASC
      LIMIT $2`, [cutoff, limit])).rows;
  const reminder = [];
  for (const lead of rows) {
    const waited = minutesBetween(lead.created_at, now);
    const severity = waited >= minutes * 4 ? 'critical' : waited >= minutes * 2 ? 'warning' : 'info';
    const { title, body } = textFor(lead, waited);
    await notifyFn(p, { key: 'sla:' + lead.id, category: 'lead', severity, title, body });
    reminder.push({ id: lead.id, number: lead.number, waited });
  }
  return { checked: rows.length, reminder };
}

module.exports = { runSla, DEFAULT_MINUTES, minutesBetween };
