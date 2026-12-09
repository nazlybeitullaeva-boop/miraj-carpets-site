#!/usr/bin/env node
'use strict';
// Заносит в реестр «Инфраструктура и расходы» данные, которые сообщил владелец.
// Ничего не додумывает: чего владелец не сообщил (например, стоимость следующего продления домена),
// остаётся пустым и помечается в note как «уточнить».
//
// Запуск: node scripts/seed-infra.cjs [--dry]
const dry = process.argv.includes('--dry');

// Все даты — как сообщил владелец. Время сервера: оплачен до 06.01.2027 14:22 МСК = 11:22 UTC.
const ITEMS = [
  {
    id: 'infra-vps-msk', kind: 'vps', name: 'Сервер KILIM (VPS)', provider: 'Moscow Server',
    url: 'https://my.msk.sh/', accountUrl: 'https://my.msk.sh/',
    amount: 307, currency: 'RUB', period: 'monthly',
    paidUntil: '2027-01-06T11:22:00.000Z',
    reminderDays: [7, 3, 1, 0],
    responsible: 'Кемал',
    note: 'Тариф VDS-XEON-RU-1, сервер srv-94638.msk.sh. Последняя оплата 06.12.2026, счёт INV-3048, долг 0 ₽. Напоминания: 30.12.2026 (−7), 03.01.2027 (−3), 05.01.2027 (−1), 06.01.2027 14:22 МСК.'
  },
  {
    id: 'infra-domain-kilim', kind: 'domain', name: 'Домен kilim.site', provider: 'REG.RU',
    url: 'https://www.reg.ru/', accountUrl: 'https://www.reg.ru/',
    amount: null, currency: 'RUB', period: 'yearly',
    paidUntil: '2027-12-06T00:00:00+03:00',
    reminderDays: [30, 7, 3, 1, 0],
    responsible: 'Кемал',
    note: 'Регистрация 249 ₽, действует до 06.12.2027, продление ежегодное. Стоимость следующего продления — уточнить у REG.RU (владелец не сообщал).'
  },
  {
    id: 'infra-ai-starimg', kind: 'ai_text', name: 'Токены ИИ — текст', provider: 'StarIMG',
    url: 'https://ai.starimg.ru/', accountUrl: 'https://ai.starimg.ru/',
    amount: null, currency: 'RUB', period: 'once',
    paidUntil: null,
    reminderDays: [30, 15, 5, 0],
    responsible: 'Кемал',
    note: 'Пакет 10 000 000 токенов (ранее 115 ₽), модель gpt-6.2-sol, резерв gpt-6.1-sol. Точный баланс, стоимость пакета и дату последней покупки — сверить в кабинете: локальная оценка расхода не является балансом провайдера.'
  },
  {
    id: 'infra-ai-aikeys', kind: 'ai_image', name: 'ИИ-изображения (примерка)', provider: 'AIKeysForYou',
    url: 'https://aikeysforyou.com/', accountUrl: 'https://aikeysforyou.com/',
    amount: null, currency: 'RUB', period: 'once',
    paidUntil: null,
    reminderDays: [30, 15, 5, 0],
    responsible: 'Кемал',
    note: 'Модель gpt-image-2 для виртуальной примерки. Баланс и стоимость пакета — уточнить в кабинете провайдера.'
  }
];

async function main() {
  const { db } = require('../lib/db.cjs');
  if (dry) { console.log(JSON.stringify({ event: 'infra.seed.dry', items: ITEMS.map(i => i.id) })); return; }
  const p = await db();
  await p.query(require('../lib/schema.cjs'));
  const infra = require('../lib/infra.cjs');
  const out = [];
  for (const item of ITEMS) {
    const exists = (await p.query('SELECT id FROM mirazh_infra WHERE id=$1', [item.id])).rows[0];
    const saved = await infra.save(p, { ...item, active: true }, 'seed-owner-data');
    out.push({ id: saved.id, existed: !!exists });
  }
  console.log(JSON.stringify({ event: 'infra.seed.done', items: out }));
}

main().catch(e => { console.error(JSON.stringify({ event: 'infra.seed.failed', error: String((e && e.message) || e).slice(0, 300) })); process.exit(1); });
