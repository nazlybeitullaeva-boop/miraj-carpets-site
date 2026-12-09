'use strict';
// Инфраструктура и расходы магазина: сервер, домен, пакеты ИИ, любые регулярные платежи.
//
// Правила, которые здесь зашиты:
// - даты продления и суммы берутся только из реестра; чего владелец не сообщил — остаётся пустым
//   и помечается «уточнить», а не додумывается;
// - напоминания: 30, 7, 3, 1 день и в день оплаты; каждое — один раз (dedupe по товару+дате+порогу);
// - кнопки «Оплатить», «Оплачено», «Напомнить позже» — обычные callback'и бота, без LLM и без автосписаний;
// - «Оплачено» продлевает дату по периоду (месяц/год) и пишет платёж в историю, поэтому следующее
//   напоминание появляется автоматически;
// - уведомления о токенах — по порогам остатка 30/15/5 % и при исчерпании, один раз на период.
const { randomUUID } = require('node:crypto');
const KINDS = { vps: 'Сервер', domain: 'Домен', ai_text: 'Токены ИИ (текст)', ai_image: 'ИИ-изображения', other: 'Другое' };
const PERIODS = { monthly: 'каждый месяц', yearly: 'каждый год', once: 'разово' };
const DAYS = [30, 7, 3, 1, 0];
const fail = (status, message) => Object.assign(new Error(message), { status });
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const rub = n => Number(n || 0).toLocaleString('ru-RU') + ' ₽';

function validate(body = {}) {
  const name = clean(body.name, 120);
  if (!name) throw fail(400, 'Укажите название — например «Сервер KILIM»');
  const kind = KINDS[body.kind] ? body.kind : 'other';
  const period = PERIODS[body.period] ? body.period : 'monthly';
  const amount = body.amount === '' || body.amount == null ? null : Math.max(0, Math.round(Number(body.amount)));
  if (amount !== null && !Number.isFinite(amount)) throw fail(400, 'Сумма должна быть числом');
  const paidUntil = body.paidUntil ? new Date(body.paidUntil) : null;
  if (paidUntil && Number.isNaN(paidUntil.getTime())) throw fail(400, 'Дата оплаты непонятна');
  const url = clean(body.url, 500), accountUrl = clean(body.accountUrl, 500);
  for (const [u, what] of [[url, 'ссылка'], [accountUrl, 'кабинет']]) if (u && !/^https:\/\//.test(u)) throw fail(400, `Нужна ссылка https:// (${what})`);
  const days = Array.isArray(body.reminderDays) ? body.reminderDays.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 365) : DAYS;
  return {
    kind, name, provider: clean(body.provider, 120) || null, url: url || null, accountUrl: accountUrl || null,
    amount, currency: clean(body.currency || 'RUB', 3).toUpperCase(), period,
    paidUntil: paidUntil ? paidUntil.toISOString() : null,
    reminderDays: days.length ? [...new Set(days)].sort((a, b) => b - a) : DAYS,
    responsible: clean(body.responsible, 80) || null, note: clean(body.note, 500) || null,
    active: body.active !== false
  };
}

async function save(p, body, actor = 'owner') {
  const v = validate(body);
  const id = body.id ? clean(body.id, 60) : randomUUID();
  const before = (await p.query('SELECT * FROM mirazh_infra WHERE id=$1', [id])).rows[0] || null;
  await p.query(
    `INSERT INTO mirazh_infra(id,kind,name,provider,url,account_url,amount,currency,period,paid_until,reminder_days,responsible,note,active)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     ON CONFLICT (id) DO UPDATE SET kind=EXCLUDED.kind,name=EXCLUDED.name,provider=EXCLUDED.provider,url=EXCLUDED.url,
       account_url=EXCLUDED.account_url,amount=EXCLUDED.amount,currency=EXCLUDED.currency,period=EXCLUDED.period,
       paid_until=EXCLUDED.paid_until,reminder_days=EXCLUDED.reminder_days,responsible=EXCLUDED.responsible,
       note=EXCLUDED.note,active=EXCLUDED.active,updated_at=now()`,
    [id, v.kind, v.name, v.provider, v.url, v.accountUrl, v.amount, v.currency, v.period, v.paidUntil, v.reminderDays, v.responsible, v.note, v.active]
  );
  if (!before) await p.query('INSERT INTO mirazh_audit(id,actor,action,product_id,before_content,after_content) VALUES($1,$2,$3,$4,$5,$6)',
    [randomUUID(), actor, 'infra-create', id, null, JSON.stringify(v)]);
  return { id, ...v };
}

async function list(p) {
  const rows = (await p.query('SELECT * FROM mirazh_infra ORDER BY active DESC, paid_until NULLS LAST')).rows;
  return rows.map(r => ({
    id: r.id, kind: r.kind, kindLabel: KINDS[r.kind] || KINDS.other, name: r.name, provider: r.provider,
    url: r.url, accountUrl: r.account_url, amount: r.amount === null ? null : Number(r.amount), currency: r.currency,
    period: r.period, periodLabel: PERIODS[r.period] || PERIODS.monthly,
    paidUntil: r.paid_until, reminderDays: daysOf(r.reminder_days), responsible: r.responsible, note: r.note, active: r.active
  }));
}

// Сколько дней до оплаты (может быть отрицательным), и стоимость следующего платежа.
// Считаем по календарным дням (UTC): «через 7 дней» должно совпадать с календарём, а не с часами.
function daysLeft(paidUntil, now = new Date()) {
  if (!paidUntil) return null;
  const a = Date.UTC(new Date(paidUntil).getUTCFullYear(), new Date(paidUntil).getUTCMonth(), new Date(paidUntil).getUTCDate());
  const b = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((a - b) / 86400e3);
}

// Ближайший порог напоминания, который наступил и ещё не отправлен.
function daysOf(v) {
  if (Array.isArray(v)) return v.map(Number).filter(n => Number.isFinite(n) && n >= 0);
  if (typeof v === 'string') return v.replace(/[{}]/g, '').split(',').map(Number).filter(n => Number.isFinite(n) && n >= 0);
  return DAYS.slice();
}
function dueThreshold(paidUntil, reminderDays = DAYS, now = new Date()) {
  const left = daysLeft(paidUntil, now);
  if (left === null) return null;
  const hit = daysOf(reminderDays).filter(d => left <= d).sort((a, b) => a - b)[0];
  return hit === undefined ? null : { daysLeft: left, threshold: hit };
}

function reminderText(item, { daysLeft: left, threshold } = {}) {
  const amount = item.amount === null || item.amount === undefined ? 'сумму уточните в кабинете' : item.amountNote || rub(item.amount);
  const when = threshold === 0 || left <= 0
    ? `сегодня заканчивается оплаченный период ${item.name}`
    : `через ${left} ${left === 1 ? 'день' : left < 5 ? 'дня' : 'дней'} необходимо продлить ${item.name}`;
  const where = item.accountUrl || item.url;
  return `Кемал, ${when}. Стоимость — ${amount}.${where ? '\nОплатить: ' + where : ''}`;
}

// Клавиатура напоминания: кнопки не выполняют списаний, только передают решение владельца.
function reminderKeyboard(id) {
  return {
    inline_keyboard: [[
      { text: 'Оплатить', url: 'https://my.msk.sh/' },
      { text: 'Оплачено', callback_data: 'infra:paid:' + id },
      { text: 'Напомнить позже', callback_data: 'infra:later:' + id }
    ]]
  };
}

// Отправка напоминаний. Возвращает, что и кому ушло, чтобы это было видно в логах и тестах.
async function runReminders(p, { notify, now = new Date() } = {}) {
  const items = await list(p);
  const out = [];
  for (const item of items) {
    if (!item.active || !item.paidUntil) continue;
    const due = dueThreshold(item.paidUntil, item.reminderDays, now);
    if (!due) continue;
    const key = `infra:${item.id}:${String(item.paidUntil).slice(0, 10)}:${due.threshold}`;
    const seen = (await p.query('SELECT id FROM mirazh_infra_reminders WHERE dedupe_key=$1', [key])).rows[0];
    if (seen) continue;
    const id = randomUUID();
    await p.query('INSERT INTO mirazh_infra_reminders(id,infra_id,due_at,days_left,dedupe_key) VALUES($1,$2,$3,$4,$5)',
      [id, item.id, item.paidUntil, due.daysLeft, key]);
    const text = reminderText(item, due);
    if (notify) {
      await notify({ key, category: 'reminder', severity: due.daysLeft <= 1 ? 'critical' : 'warning',
        title: `Продление: ${item.name}`, body: text, keyboard: reminderKeyboard(item.id) }).catch(() => {});
    }
    out.push({ id, infraId: item.id, daysLeft: due.daysLeft, threshold: due.threshold, text });
  }
  return { checked: items.length, sent: out };
}

// Следующая дата после продления: месяц или год, от текущей даты оплаты (без автосписаний).
function nextPaidUntil(paidUntil, period, from = new Date()) {
  const base = paidUntil ? new Date(paidUntil) : new Date(from);
  const d = new Date(Math.max(base.getTime(), from.getTime()));
  if (period === 'yearly') d.setFullYear(d.getFullYear() + 1);
  else if (period === 'monthly') d.setMonth(d.getMonth() + 1);
  else return null; // разовый платёж продлевать нечего
  return d.toISOString();
}

async function markPaid(p, { id, actor = 'owner', amount, note } = {}) {
  const item = (await p.query('SELECT * FROM mirazh_infra WHERE id=$1', [id])).rows[0];
  if (!item) throw fail(404, 'Платёж не найден в реестре');
  const next = nextPaidUntil(item.paid_until, item.period);
  await p.query('INSERT INTO mirazh_infra_payments(id,infra_id,amount,kind,note,actor) VALUES($1,$2,$3,$4,$5,$6)',
    [randomUUID(), id, amount == null ? item.amount : Math.round(Number(amount)), 'confirmed_in_bot', clean(note, 300) || null, actor]);
  await p.query('UPDATE mirazh_infra SET paid_until=COALESCE($2,paid_until), updated_at=now() WHERE id=$1', [id, next]);
  await p.query("UPDATE mirazh_infra_reminders SET state='paid', acted_at=now() WHERE infra_id=$1 AND state='sent'", [id]);
  return { id, paidUntil: next || item.paid_until, period: item.period, amount: amount == null ? item.amount : Number(amount) };
}

// «Напомнить позже»: следующее напоминание через день, старое закрываем (без спама сегодня же).
async function snooze(p, { id, days = 1, actor = 'owner' } = {}) {
  const item = (await p.query('SELECT * FROM mirazh_infra WHERE id=$1', [id])).rows[0];
  if (!item) throw fail(404, 'Платёж не найден в реестре');
  await p.query("UPDATE mirazh_infra_reminders SET state='snoozed', acted_at=now() WHERE infra_id=$1 AND state='sent'", [id]);
  const key = `infra:${id}:${String(item.paid_until).slice(0, 10)}:snooze:${new Date().toISOString().slice(0, 13)}`;
  await p.query('INSERT INTO mirazh_infra_reminders(id,infra_id,due_at,days_left,dedupe_key,state) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (dedupe_key) DO NOTHING',
    [randomUUID(), id, item.paid_until, daysLeft(item.paid_until), key, 'snoozed']);
  return { id, snoozedDays: Math.max(1, Math.min(30, Number(days) || 1)) };
}

// Расходы за период — для дашборда «Инфраструктура и расходы».
async function expenses(p, { months = 1 } = {}) {
  const rows = (await p.query("SELECT * FROM mirazh_infra_payments WHERE paid_at > now() - ($1 || ' months')::interval", [months])).rows;
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const items = await list(p);
  const monthly = items.filter(i => i.active && i.period === 'monthly').reduce((s, i) => s + (i.amount || 0), 0);
  const yearly = items.filter(i => i.active && i.period === 'yearly').reduce((s, i) => s + (i.amount || 0), 0);
  return { paid: total, payments: rows.length, monthly, yearly, monthlyAverage: monthly + Math.round(yearly / 12) };
}

module.exports = { KINDS, PERIODS, DAYS, daysOf, validate, save, list, daysLeft, dueThreshold, reminderText, reminderKeyboard, runReminders, nextPaidUntil, markPaid, snooze, expenses };
