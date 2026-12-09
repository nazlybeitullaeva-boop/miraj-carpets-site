'use strict';
// Пороги расхода токенов ИИ: 30 / 15 / 5 % остатка и полное исчерпание.
//
// Важно: это НАША оценка по счётчику расхода (mirazh_ai_usage), а не баланс провайдера.
// Поэтому текст честный: «по нашей оценке осталось ~18 % пакета», без выдуманных сумм и дат.
// Каждый порог отправляется один раз за период (mirazh_ai_thresholds), повторно не спамим.
const { randomUUID } = require('node:crypto');
const THRESHOLDS = [30, 15, 5]; // % остатка, при которых предупреждаем
const period = (now = new Date()) => now.toISOString().slice(0, 7); // YYYY-MM
const rub = n => Number(n || 0).toLocaleString('ru-RU');

// remaining % от месячного лимита (если лимит не задан — считать нечего, честно возвращаем null).
function remaining(used, limit = Number(process.env.AI_MONTHLY_TOKENS) || 0) {
  if (!limit) return null;
  return Math.max(0, Math.round((1 - Number(used || 0) / limit) * 100));
}

// Какой порог перешли в этом месяце (сработает самый низкий из достигнутых и ещё не отправленных).
function crossed(left, already = []) {
  if (left === null) return null;
  if (left <= 0) return 0;
  return THRESHOLDS.filter(t => left <= t && !already.includes(t)).sort((a, b) => a - b)[0] ?? null;
}

function message(left, { limit, used } = {}) {
  if (left === 0) return `Пакет токенов израсходован (по нашей оценке). Пополните пакет у продавца — новые ответы ИИ приостановятся до пополнения.\nИзрасходовано: ${rub(used)} из ${rub(limit)}.`;
  return `Осталось примерно ${left}% пакета токенов ИИ (по нашей оценке расхода, не баланс провайдера).\nИзрасходовано: ${rub(used)} из ${rub(limit)}. Пополнить: https://ai.starimg.ru/`;
}

// Проверка и отправка. used — сколько токенов израсходовано за текущий месяц.
async function check(p, used, { notify, now = new Date() } = {}) {
  const limit = Number(process.env.AI_MONTHLY_TOKENS) || 0;
  const left = remaining(used, limit);
  if (left === null) return { skipped: true, reason: 'no-limit' };
  const per = period(now);
  const sent = (await p.query('SELECT threshold FROM mirazh_ai_thresholds WHERE period=$1', [per])).rows.map(r => Number(r.threshold));
  const hit = crossed(left, sent);
  if (hit === null) return { left, sent: null };
  await p.query('INSERT INTO mirazh_ai_thresholds(id,period,threshold) VALUES($1,$2,$3) ON CONFLICT (period,threshold) DO NOTHING', [randomUUID(), per, hit]);
  const text = message(hit, { limit, used });
  if (notify) {
    await notify({
      key: 'ai-tokens:' + per + ':' + hit, category: 'ai', severity: hit === 0 || hit <= 5 ? 'critical' : 'warning',
      title: hit === 0 ? 'Токены ИИ исчерпаны' : `Токены ИИ: осталось ~${hit}%`, body: text,
      keyboard: { inline_keyboard: [[{ text: 'Оплатить', url: 'https://ai.starimg.ru/' }, { text: 'Оплачено', callback_data: 'tokens:paid:' + per }]] }
    }).catch(() => {});
  }
  return { left, threshold: hit, text };
}

module.exports = { THRESHOLDS, remaining, crossed, message, check, period };
