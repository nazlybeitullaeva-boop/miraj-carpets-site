'use strict';
// Готовый к покупке клиент → заявка в CRM + немедленное уведомление Кемалу + официальный контакт владельца покупателю.
//
// Зачем отдельный модуль: раньше заказ создавался только когда модель вернула intent=order И покупатель
// оставил телефон, а «как оплатить?»/«когда привезёте?» по уже выбранному ковру оставались обычной
// консультацией — горячий клиент не попадал к владельцу. Здесь одно место, где решается «это готовность
// к покупке или ещё вопрос об условиях», и один формат карточки для владельца.
//
// Границы: модуль ничего не обещает сам — текст покупателю отдаётся только после того, как сервер
// подтвердил создание заявки, а «уведомление доставлено» берётся из результата Telegram-отправки.

const { sendOwnerTelegram, telegramConfigured } = require('./notify.cjs');

// Прямая готовность: покупатель говорит о действии, а не о намерении изучить.
// Русские слова: \b в JS работает только по ASCII, поэтому границы задаём явно.
const DIRECT = [
  /(?<![а-яa-z])беру(?![а-яa-z])|(?<![а-яa-z])забираю(?![а-яa-z])|оформля\S*|(?<![а-яa-z])оформи(?![а-яa-z])|выписыва\S*|(?<![а-яa-z])берём(?![а-яa-z])/,
  /давайте\s+(оформ|заказ|покупа|бер)/,
  /мне\s+подходит|этот\s+подходит|подходит\s+этот|тот\s+самый\s+беру|остановлюсь\s+на\s+этом/,
  /хочу\s+(заказ|купить|этот|такой|оформ)/,
  /готов\S*\s+(купить|оплат|оформ|заказ)/
];
// Вопросы, которые задаёт только тот, кто уже решил: оплата и доставка по выбранному ковру.
const CHECKOUT = [
  /как\s+(мне\s+)?(оплат|перевест|заплат)/,
  /куда\s+(перевод|платить|оплат|деньг)/,
  /пришлите\s+(реквизит|счёт|счет|карту|номер\s+карт)/,
  /можно\s+(уже\s+)?(оплатить|заплатить|перевести)/,
  /реквизит/,
  /как\s+оформ(им|ляем|ить)\s+доставк/,
  /когда\s+(сможете\s+)?(привез|достав|пришл)/,
  /когда\s+будет\s+доставка|сроки?\s+доставки/,
  /как\s+получ(у|ить)\s+(заказ|ковёр|ковер)/
];
// Общие вопросы об условиях: без выбранного ковра это ещё консультация, заказ не создаём.
const GENERAL = [
  /сколько\s+стоит\s+доставка|доставка\s+в\s+\w+|как\s+вы\s+доставля|доставляете\s+ли/,
  /какие\s+способы\s+оплаты|можно\s+ли\s+оплатить\s+при\s+получении|есть\s+ли\s+рассрочк/
];
const norm = t => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

// Что сказал покупатель: { signal: 'direct' | 'checkout' | 'general' | '', hot: boolean }
// hot — «спрашивает про оплату/доставку» ИЛИ «говорит, что берёт». Решение «создавать заявку»
// принимает вызывающий код: он знает, выбран ли конкретный ковёр и его размер.
function readiness(text) {
  const t = norm(text);
  if (!t) return { signal: '', hot: false };
  if (DIRECT.some(re => re.test(t))) return { signal: 'direct', hot: true };
  if (CHECKOUT.some(re => re.test(t))) return { signal: 'checkout', hot: true };
  if (GENERAL.some(re => re.test(t))) return { signal: 'general', hot: false };
  return { signal: '', hot: false };
}

const rub = n => (n === null || n === undefined ? '' : Number(n).toLocaleString('ru-RU') + ' ₽');

// Краткое содержание переговоров: последние реплики покупателя, без служебных пометок.
function story(history, limit = 4) {
  return (history || [])
    .filter(m => m && m.role === 'user' && m.text)
    .slice(-limit)
    .map(m => String(m.text).replace(/\s+/g, ' ').trim().slice(0, 160))
    .join(' → ');
}

function ownerContact(contacts) {
  const tg = String((contacts && (contacts.ownerTelegram || contacts.telegram)) || '').replace(/^@/, '');
  return /^[A-Za-z0-9_]{5,32}$/.test(tg) ? '@' + tg : '';
}
// Личная ссылка на Кемала: покупатель открывает чат одним нажатием.
function ownerLink(contacts) {
  const tg = String((contacts && (contacts.ownerTelegram || contacts.telegram)) || '').replace(/^@/, '');
  return /^[A-Za-z0-9_]{5,32}$/.test(tg) ? 'https://t.me/' + tg : '';
}
// Как покупателю связаться: ник и ссылка.
function ownerHandle(contacts) {
  const at = ownerContact(contacts), link = ownerLink(contacts);
  return at && link ? at + ' — ' + link : (link || at);
}

// Карточка владельцу по утверждённому шаблону. Только сведения, которые покупатель сам сообщил.
function ownerCard({ lead, items = [], buyer = {}, contact = '', siteUrl = '' }) {
  const it = items[0] || {};
  const stock = lead && lead.stockNote ? lead.stockNote : (lead && lead.stock && lead.stock.length ? lead.stock[0].status : 'подтвердим при связи');
  const lines = [
    '🔥 ГОТОВЫЙ К ПОКУПКЕ КЛИЕНТ',
    '',
    'Имя клиента: ' + (buyer.name || '—'),
    'Telegram / телефон: ' + ([buyer.telegram ? '@' + String(buyer.telegram).replace(/^@/, '') : '', buyer.phone || ''].filter(Boolean).join(' · ')
      || (contact || 'покупатель в чате — ответьте в этом диалоге')),
    'Выбранный ковёр: ' + (it.name || '—'),
    'Артикул: ' + (it.sku || '—'),
    'Размер: ' + (it.size || 'не назван'),
    'Стоимость: ' + (lead && lead.total ? rub(lead.total) : it.price ? rub(it.price) : 'по прайсу'),
    'Количество и наличие: ' + (it.qty || 1) + ' шт. · ' + stock,
    'Город доставки: ' + (buyer.city || '—'),
    'Предпочтительный способ оплаты: ' + (buyer.payment || 'обсудить с клиентом'),
    'Краткое содержание переговоров: ' + (buyer.story || '—'),
    (it.photo ? 'Фото: ' + it.photo : ''),
    'Ссылка на товар: ' + (it.id && siteUrl ? siteUrl + '/?product=' + encodeURIComponent(it.id) : '—'),
    'Номер заявки CRM: ' + (lead && lead.number ? lead.number : '—')
  ];
  if (buyer.stockPending) lines.splice(11, 0, 'Наличие: требует подтверждения (данные поставщика не подтверждены)');
  return lines.filter(l => l !== '').join('\n');
}

// Кнопка «открыть диалог» — ведёт в кабинет владельца к нужному чату (Telegram поддерживает URL-кнопки).
function keyboard({ siteUrl, chatKey, visitorId }) {
  const key = chatKey || (visitorId ? 'web:' + visitorId : '');
  if (!siteUrl || !key) return null;
  return { inline_keyboard: [[{ text: '💬 Открыть диалог', url: siteUrl + '/owner.html#chat=' + encodeURIComponent(key) }]] };
}

// Уведомление владельцу сразу после создания заявки. Возвращает, ушло ли сообщение в Telegram.
async function notifyOwner(p, { lead, items, buyer, contact, siteUrl, leadId, fetchImpl }) {
  if (!telegramConfigured()) return { sent: false, reason: 'telegram-not-configured' };
  const text = ownerCard({ lead, items, buyer, contact, siteUrl });
  const r = await sendOwnerTelegram(text, { fetchImpl, excludeChatId: buyer.telegramChat || '', keyboard: keyboard({ siteUrl, chatKey: buyer.chatKey, visitorId: buyer.visitorId }) });
  if (!r.ok) {
    console.warn(JSON.stringify({ event: 'kilim.sales-handoff.failed', leadId: leadId || null, reason: r.reason || 'send-failed' }));
  }
  return r;
}

// Текст покупателю. Утверждение «передала» — только когда заявка создана сервером.
function buyerText({ number, contact, pending = false, reused = false, notified = null }) {
  const who = contact || '';
  // «Передала» говорим, только когда заявка создана сервером и владелец получил уведомление.
  const base = reused
    ? `Заказ ${number} уже в работе у Кемала${who ? ' — связаться с ним можно напрямую: ' + who : ''}.`
    : notified === false
      ? `Заявка ${number} создана. Уведомление Кемалу отправляем — оно может прийти с задержкой.${who ? ' Написать напрямую: ' + who + '.' : ''}`
      : `Отлично, передала ваш заказ Кемалу${number ? ' (' + number + ')' : ''}. Он поможет завершить оплату и согласовать доставку.${who ? ' Написать Кемалу: ' + who + '.' : ''}`;
  return pending
    ? base + '\nНаличие этого размера ещё подтверждаем — Кемал напишет, как только ответит поставщик.'
    : base;
}

// После передачи клиент ничего не заполняет: убираем из ответа просьбы прислать адрес, этаж, домофон, телефон.
// Остальная часть ответа (цена, наличие, условия) остаётся — это не замена интеллекта, а один узкий фильтр.
const INTAKE = /(укажите|напишите|пришлите|оставьте|дайте|сообщите|назовите|уточните|нужн[ыо]|продиктуйте|скажите)[^.!?\n]{0,90}(адрес|этаж|домофон|телефон|имя|город|получател|данные)/i;
const FIELD = /(город|адрес|этаж|домофон|телефон|имя|получател|данные)/i;
const BULLET = /^\s*([•\-*–]|\d+[.)])\s*/;
const HEADER = /(пришлите|укажите|сообщите|оставьте|нужн[ыо]|для оформления|данные для)/i;
// После передачи клиент ничего не заполняет: убираем из ответа просьбы прислать адрес, этаж, домофон, телефон,
// город и данные получателя — в том числе списком («Для оформления пришлите: • город…»).
// Остальная часть ответа (цена, наличие, условия) остаётся: это узкий фильтр, а не замена интеллекта модели.
function stripIntake(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const bullet = BULLET.test(line);
    if (INTAKE.test(line)) continue;                                  // просьба в строке
    if (bullet && FIELD.test(line)) continue;                         // пункт списка с личными данными
    if (!bullet && /:\s*$/.test(line) && HEADER.test(line)) continue; // заголовок «Для оформления пришлите:»
    const parts = line.split(/(?<=[.!?])\s+/).filter(part => !INTAKE.test(part));
    const rest = parts.join(' ').trim();
    if (rest) out.push(rest);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Подтверждение уже оформленного заказа (заявка создана): номер, сумма и контакт владельца.
function receiptText({ number, total = null, contact = '', pending = false }) {
  const sum = total ? ', сумма ' + rub(total) : '';
  const tail = contact ? ' Связаться с ним можно напрямую: ' + contact + '.' : '';
  return `Заказ ${number} оформлен${sum}. Кемал поможет завершить оплату и согласовать доставку.${tail}` +
    (pending ? '\nНаличие этого размера ещё подтверждаем — напишем, как только ответит поставщик.' : '');
}

// Торг по выбранному ковру: заказ не оформляем, но и не теряем покупателя — запрос уходит
// владельцу на согласование цены.
function discountText({ contact = '', number = '' }) {
  const where = number ? ' (обращение ' + number + ')' : '';
  return 'Передала Кемалу ваш запрос по цене' + where + ' — он ответит по скидке и условиям.' +
    (contact ? ' Связаться напрямую: ' + contact + '.' : '') +
    '\nЗаказ пока не оформляю, чтобы не согласовывать цену задним числом.';
}

module.exports = { stripIntake, ownerLink, ownerHandle, discountText, receiptText, readiness, story, ownerCard, ownerContact, buyerText, notifyOwner, keyboard, DIRECT, CHECKOUT, GENERAL };
