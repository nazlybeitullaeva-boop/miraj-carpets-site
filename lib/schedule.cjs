'use strict';
// Ежедневное расписание в часовом поясе владельца.
//
// Зачем отдельный модуль: раньше синхронизация шла «каждые N часов от момента старта»,
// то есть время обхода зависело от перезапусков сервиса. Теперь обход привязан к
// календарю — каждый день в 04:00 по Москве, независимо от того, когда сервис поднялся.
// Москва — UTC+3 без перехода на летнее время, но смещение считается через Intl,
// чтобы расписание осталось верным и для другого часового пояса (STOCK_SYNC_TZ).

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;

// Смещение пояса относительно UTC в миллисекундах для конкретного момента.
function offsetMs(timeZone, date) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const p = {};
  for (const part of dtf.formatToParts(date)) p[part.type] = part.value;
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day),
    Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

// Настенное время в поясе → момент UTC (две попытки: смещение может зависеть от даты).
function zonedToUtc(timeZone, y, month, day, hour, minute) {
  const guess = Date.UTC(y, month - 1, day, hour, minute, 0);
  let t = guess - offsetMs(timeZone, new Date(guess));
  const second = offsetMs(timeZone, new Date(t));
  if (second !== offsetMs(timeZone, new Date(guess))) t = guess - second;
  return new Date(t);
}

// Части настенного времени в поясе.
function wallClock(timeZone, date) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit'
  });
  const p = {};
  for (const part of dtf.formatToParts(date)) p[part.type] = part.value;
  return { y: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour) % 24, minute: Number(p.minute) };
}

function parseAt(at = '04:00') {
  const m = HHMM.exec(String(at).trim());
  if (!m) throw new Error('Время должно быть в формате ЧЧ:ММ, получено: ' + at);
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

// Ближайший момент «ежедневно в at» по времени пояса. Если сегодняшнее время уже прошло — завтра.
function nextDaily(at = '04:00', { timeZone = 'Europe/Moscow', from = new Date() } = {}) {
  const { hour, minute } = parseAt(at);
  const now = wallClock(timeZone, from);
  let today = zonedToUtc(timeZone, now.y, now.month, now.day, hour, minute);
  if (today.getTime() <= from.getTime()) {
    const next = new Date(Date.UTC(now.y, now.month - 1, now.day) + 86400000);
    const d = new Date(next);
    today = zonedToUtc(timeZone, d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, minute);
  }
  return today;
}

// Понятная подпись для журнала: «11.12.2026 04:00 (Europe/Moscow)».
function describe(date, timeZone = 'Europe/Moscow') {
  if (!date) return '—';
  const w = wallClock(timeZone, date);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(w.day)}.${pad(w.month)}.${w.y} ${pad(w.hour)}:${pad(w.minute)} (${timeZone})`;
}

module.exports = { nextDaily, describe, parseAt, offsetMs, wallClock, zonedToUtc };
