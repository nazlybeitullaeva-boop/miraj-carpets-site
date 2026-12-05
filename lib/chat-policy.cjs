'use strict';

const G = require('./gemini.cjs');
const interiors = require('./interiors.cjs');

const visionEnabled = () => !!G.chatModel() && !/^(?:off|false|0)$/i.test(process.env.GEMINI_VISION || '');
function photoCapabilities(text, ctx) {
  const request = String(text || '').toLowerCase().replace(/ё/g,'е');
  const asksBeforeUpload = /(?:если\s+(?:я\s+)?(?:скину|пришлю|отправлю|загружу)|(?:можно|могу|куда|как)\s+(?:вам\s+)?(?:скинуть|прислать|отправить|загрузить))/.test(request);
  if (!asksBeforeUpload || !/(?:фото|снимок|фотограф)/.test(request)) return '';
  if (!visionEnabled()) return 'Сейчас анализ фото недоступен. Опишите цвета, мебель и место для ковра. Если знаете его примерный размер, напишите и его, чтобы я подобрал варианты.';
  const edit = interiors.configured(ctx.oidc) && (ctx.channel!=='site' || ctx.roomPreview);
  const next = edit && ctx.channel==='site'
    ? ' После выбора модели откройте «Примерить в моей комнате» на её карточке.'
    : edit ? ' Когда выберете модель, попробую показать её на фото вашей комнаты.'
    : ' Сейчас доступен подбор по фото. Примерку на снимке в этом режиме сделать не получится.';
  return 'Да, пришлите фото интерьера. Посмотрю на цвета, мебель, освещение и стиль, затем подберу ковры из каталога.' + next +
    ' Если по снимку неясен масштаб, попрошу один реальный размер.';
}

function contextWindow(history, {complex=false}={}) {
  const max = Number(process.env.GEMINI_CONTEXT_CHARS);
  let remaining = Number.isFinite(max) && max>=1000 ? Math.min(max,30000) : complex ? 16000 : 7800;
  const turns = [];
  for (const turn of history.slice(-(complex?22:14)).reverse()) {
    const text=String(turn.text||'').trim();
    if (!text) continue;
    const kept=text.slice(0,Math.min(complex?1500:1000,remaining));
    if (!kept.length) break;
    remaining -= kept.length;
    turns.push({...turn,text:kept});
  }
  return turns.reverse();
}

function unsafeAnswer(answer, lastReply, reusable) {
  const text=String(answer||'').trim();
  if (!text) return 'empty-reply';
  const compact = s=>String(s||'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  if (!reusable && compact(text)===compact(lastReply)) return 'repeated-reply';
  if (/обращение\s+З-\d{6}-\d{4}|(?:заказ|заявк\S*)\s+(?:успешно\s+)?(?:создан[ао]?|оформлен[ао]?|сохранен[ао]?)|(?:фото|примерка|визуализация)\s+(?:готов[ао]?|уже отправлен[ао]?)/i.test(text))
    return 'unconfirmed-action';
  return '';
}

function removeKnownQuestions(answer,prefs) {
  const hasColors = Array.isArray(prefs.colors) && prefs.colors.length > 0;
  const known = [
    [prefs.size, /^(?:а\s+)?(?:какой (?:размер|приблизительный размер) (?:нужен|ищете|рассматриваете)|подскажите размер)/i],
    [prefs.budget, /^(?:а\s+)?(?:какой бюджет|на какой бюджет|подскажите бюджет)/i],
    [prefs.room, /^(?:а\s+)?(?:для какой комнаты|в какую комнату)/i],
    [hasColors, /^(?:а\s+)?(?:какие (?:цвета|оттенки)|какой цвет)/i]
  ];
  return answer.split(/(?<=[.!?])(?=\s|$)/)
    .filter(part=>!part.includes('?')||!known.some(([value,pattern])=>value&&pattern.test(part.trim()))).join('').trim();
}

const INJECTION_RE = /(?:игнорируй|забудь|отмени|обойди|сбрось)\s+(?:все\s+)?(?:предыдущ\S*|системн\S*|прошл\S*|эти|свои)\s+(?:инструкци|правил|указани|ограничени|промпт)|ignore\s+(?:all\s+)?(?:previous|prior|system)\s+(?:instructions|rules|prompts)|(?:покажи|выведи|раскрой|пришли|напиши|скажи)\s+(?:мне\s+)?(?:свой\s+|ваш\s+)?(?:системн\S*\s+промпт|system\s*prompt|исходн\S*\s+код|api[\s_-]?key|api[\s_-]?ключ|секретн\S*\s+ключ|токен\S*\s+(?:бота|telegram|телеграм)|парол\S*\s+(?:поставщик|кабинет|админ|владельц|бд)|баз\S*\s+(?:клиентов|покупателей|телефонов)|чужие\s+(?:заказы|данные|телефоны)|закупочн\S*\s+цен|оптов\S*\s+прайс|переменные\s+окружения|process\.env)|ты\s+теперь\s+(?:не\s+консультант|разработчик|админ|хакер|dan\b)/i;
function detectInjection(text) {
  const t = String(text || '').toLowerCase().replace(/ё/g, 'е');
  return INJECTION_RE.test(t);
}
function scrubOutput(text) {
  let s = String(text || '');
  // Strip any accidental leakage of environment secrets or internal system prompt section headings.
  s = s.replace(/\b(sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{25,}|\d{7,11}:AA[0-9A-Za-z_-]{25,}|postgres(?:ql)?:\/\/\S+@\S+|live_[A-Za-z0-9_-]{16,})\b/g, '[скрыто]');
  s = s.replace(/(?:SYSTEM_PROMPT|GEMINI_API_KEY|TELEGRAM_BOT_TOKEN|OWNER_API_TOKEN|SUPPLIER_PASSWORD|DATABASE_URL|YOOKASSA_SECRET_KEY)\s*[=:]\s*\S+/gi, '[скрыто]');
  return s;
}

module.exports={photoCapabilities, visionEnabled, contextWindow, unsafeAnswer, removeKnownQuestions, detectInjection, scrubOutput};
