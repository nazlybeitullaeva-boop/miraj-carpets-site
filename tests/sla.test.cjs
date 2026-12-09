'use strict';
// SLA «заявка без ответа»: владелец получает напоминание, если заявка висит в статусе «new»
// дольше 15 минут. Проверяем: одно напоминание на заявку, отсутствие повторов, уважение статуса,
// рост важности по времени и то, что контакты покупателя в текст не попадают.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://sla-test';
const { newDb } = require('pg-mem');
const memory = newDb();
const { Pool } = memory.adapters.createPg();
global.__mirazhTestPool = new Pool();

const SLA = require('../lib/sla.cjs');
const db = () => require('../lib/db.cjs').db();
const ago = min => new Date(Date.now() - min * 60000).toISOString();

async function makeLead(p, { id, number, kind = 'order', status = 'new', minutes = 30, phone = '+7 911 000-00-00' }) {
  await p.query(
    'INSERT INTO mirazh_leads(id,number,kind,status,phone,details,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,now())',
    [id, number, kind, status, phone, JSON.stringify({ items: [] }), ago(minutes)]);
}
const notes = async p => (await p.query('SELECT dedupe_key,category,severity,title,body FROM mirazh_notifications ORDER BY created_at')).rows;

test('заявка старше 15 минут даёт одно напоминание, свежая — нет', async () => {
  const p = await db();
  await makeLead(p, { id: 'l-sla-1', number: 'З-1001', minutes: 30 });
  await makeLead(p, { id: 'l-sla-2', number: 'З-1002', minutes: 2 });
  const res = await SLA.runSla(p, { minutes: 15 });
  assert.equal(res.checked, 1);
  assert.deepEqual(res.reminder.map(x => x.number), ['З-1001']);
  const list = await notes(p);
  assert.equal(list.length, 1);
  assert.equal(list[0].dedupe_key, 'sla:l-sla-1');
  assert.equal(list[0].category, 'lead');
  assert.match(list[0].title, /З-1001/);
});

test('повторный запуск не дублирует напоминание', async () => {
  const p = await db();
  await makeLead(p, { id: 'l-sla-3', number: 'З-1003', minutes: 40 });
  const first = await SLA.runSla(p, { minutes: 15 });
  const second = await SLA.runSla(p, { minutes: 15 });
  assert.equal(first.checked, 1);
  assert.equal(second.checked, 0, 'вторая проверка ничего не находит');
  const list = (await notes(p)).filter(n => n.dedupe_key === 'sla:l-sla-3');
  assert.equal(list.length, 1, 'ровно одно уведомление на заявку');
});

test('взятая в работу и выполненная заявка не напоминают о себе', async () => {
  const p = await db();
  await makeLead(p, { id: 'l-sla-4', number: 'З-1004', status: 'in_work', minutes: 90 });
  await makeLead(p, { id: 'l-sla-5', number: 'З-1005', status: 'done', minutes: 90 });
  await makeLead(p, { id: 'l-sla-6', number: 'З-1006', status: 'canceled', minutes: 90 });
  const res = await SLA.runSla(p, { minutes: 15 });
  assert.equal(res.checked, 0);
});

test('важность растёт по времени ожидания, контакты покупателя в текст не попадают', async () => {
  const p = await db();
  await makeLead(p, { id: 'l-sla-7', number: 'З-1007', minutes: 20 });
  await makeLead(p, { id: 'l-sla-8', number: 'З-1008', minutes: 40 });
  await makeLead(p, { id: 'l-sla-9', number: 'З-1009', minutes: 120 });
  await SLA.runSla(p, { minutes: 15 });
  const byKey = Object.fromEntries((await notes(p)).map(n => [n.dedupe_key, n]));
  assert.equal(byKey['sla:l-sla-7'].severity, 'info');
  assert.equal(byKey['sla:l-sla-8'].severity, 'warning');
  assert.equal(byKey['sla:l-sla-9'].severity, 'critical');
  for (const n of Object.values(byKey)) {
    assert.doesNotMatch(n.body, /\+7|\d{3}-\d{2}-\d{2}|911/, 'контактов покупателя в уведомлении нет');
    assert.match(n.body, /Заявка|Заказ|Консультация/);
  }
});

test('лимит за один прогон соблюдается', async () => {
  const p = await db();
  for (let i = 0; i < 5; i++) await makeLead(p, { id: 'l-sla-l' + i, number: 'З-20' + i, minutes: 30 });
  const res = await SLA.runSla(p, { minutes: 15, limit: 2 });
  assert.equal(res.checked, 2);
  const rest = await SLA.runSla(p, { minutes: 15, limit: 10 });
  assert.equal(rest.checked, 3, 'остальные заявки обрабатываются следующим прогоном');
});
