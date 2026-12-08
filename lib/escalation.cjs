'use strict';
// Когда ИИ-менеджер имеет право передать диалог владельцу — решает сервер, а не модель.
// Раньше модель возвращала один флаг handoff и ставила его на любой вопрос, ответа на который не было
// в коротком списке ФАКТОВ (в том числе на обычные экспертные вопросы), а сервер слепо создавал заявку владельцу.
// Теперь модель обязана назвать причину из закрытого списка; передача без допустимой причины отклоняется,
// ответ остаётся у менеджера, а пробел записывается в аналитику, чтобы владелец мог пополнить базу знаний.
const REASONS = {
  discount: 'Скидка сверх полномочий',
  delivery: 'Нестандартная доставка или оплата',
  payment: 'Подтверждение оплаты',
  returns: 'Возврат, обмен, гарантия',
  complaint: 'Претензия или конфликт',
  product_data: 'Нет критичных данных о товаре',
  custom: 'Индивидуальный заказ, опт, нестандартный размер',
  owner: 'Покупатель просит владельца',
  unavailable: 'ИИ недоступен'
};
// Exceptional reasons: the owner's call by the shop rules (they do not count against autonomy).
const EXCEPTIONAL = ['discount', 'delivery', 'payment', 'returns', 'complaint', 'product_data', 'custom', 'owner'];
const MAX_DISCOUNT = 10; // the standard discount the manager may name himself (see shopFacts)

// What the buyer's own words say. hard: always the owner's call. soft: the owner's call unless the knowledge base
// already holds his answer (e.g. return conditions, delivery to Crimea, wholesale terms).
// max — the discount the owner's sales rules allow (lib/sales.cjs); more is always the owner's call.
function noOrderRequested(q) {
  const t = String(q || '').toLowerCase().replace(/ё/g, 'е');
  return /(?:пока\s+)?(?:заказ\s+)?не\s+оформл|(?:не\s+создавай|не\s+оформляй|без\s+оформлен)/.test(t);
}
function detect(q, max = MAX_DISCOUNT) {
  const t = String(q || '').toLowerCase().replace(/ё/g, 'е');
  if (/(?:согласова\S*|обсуд\S*|утверд\S*|договор\S*).{0,40}(?:цен|скидк|услов).{0,30}(?:владельц|кемал|хозяин|руководител)|(?:владельц|кемал\S*).{0,30}(?:согласова\S*|обсуд\S*).{0,30}(?:цен|скидк)/.test(t) ||
      /(?:если\s+договоримся\s+по\s+цене|договоримся\s+по\s+цене.*готов\S*\s+куп)/.test(t)) {
    return { reason: 'discount', hard: true };
  }
  if (/(позов|позвать|соедин|переключ|поговорить|связаться|свяжите|дайте|нужен|хочу|можно|переда\S*|согласова\S*)\S*\s+(\S+\s+){0,3}(менеджер|владельц|кемал|хозяин|хозяином|руководител|директор|живым|живой|живого|человек|оператор)/.test(t) ||
    /(живой человек|живого человека|настоящ\S* человек|не с ботом|не бот а человек)/.test(t)) return { reason: 'owner', hard: true };
  if (/(брак|бракован|претензи|жалоб|испорч|поврежд|порван|дырк|не тот (ковер|размер|цвет)|прислали не|пришел не|обманул|верните деньги|возврат денег|деньги назад|роспотреб|в суд)/.test(t) &&
    !/(?:если|в случае|а если|что будет|что делать|как быть|при доставк\S* повред|упаков)/.test(t)) return { reason: 'complaint', hard: true };
  if (/(хочу|хотим|нужно|надо|будем|прошу|оформ\S*|как)\s+(\S+\s+)?(вернуть|возврат|обменять|обмен)/.test(t) && !/(можно ли|если не подойд|если не понрав|а если)/.test(t)) return { reason: 'returns', hard: true };
  const pct = (t.match(/(\d{1,3})\s*(%|процент)/) || [])[1];
  if (/скидк|уступ|дешевле|торг/.test(t) && pct && Number(pct) > max && Number(pct) <= 100) return { reason: 'discount', hard: true };
  if (/(возврат|вернуть|обмен|обменять|гаранти)/.test(t)) return { reason: 'returns', hard: false };
  if (/(крым|севастопол|симфероп|ялт|керч|евпатор|феодос|алушт|судак|джанко|казахстан|беларус|белорус|армени|киргиз|узбек|за границ|в другую страну|почт\S* росси|транспортн\S* компани|деловы\S* лини|пэк\b|байкал)/.test(t)) return { reason: 'delivery', hard: false };
  if (/\d\s*(x|х|на|\*)\s*\d.*под заказ|под заказ.*\d\s*(x|х|на|\*)\s*\d/.test(t) || /(нестандарт|изготов|на заказ|под мой размер|под наш размер|по моему размеру|обрез|отрез|подрез|обреж|отреж|подреж|опт(ом|овый|овая|овые|овик)?(\s|$)|оптов|для магазина|для гостиниц|для отел|для ресторан|для офиса партией)/.test(t)) return { reason: 'custom', hard: false };
  return null;
}

// Turns what the model said into the final decision.
// in: { q, handoff, reason (model), covered(reason) → bool: the knowledge base answers it }
// out: { handoff, reason, rejected } — rejected: the model wanted to hand over without a valid reason (answered by the manager).
function decide({ q, handoff, reason, covered = () => false, maxDiscount = MAX_DISCOUNT }) {
  const d = detect(q, maxDiscount);
  if (d && d.hard) return { handoff: true, reason: d.reason, rejected: null };
  if (d && !d.hard && !covered(d.reason)) return { handoff: true, reason: d.reason, rejected: null };
  if (!handoff) return { handoff: false, reason: null, rejected: null };
  if (reason && EXCEPTIONAL.includes(reason) && !(d && d.reason === reason && covered(reason))) return { handoff: true, reason, rejected: null };
  return { handoff: false, reason: null, rejected: reason && reason !== 'none' ? reason : 'no_reason' };
}

// Promises generated by the model are never evidence that a request exists.
const DEFER = /(?:уточню|уточним|узнаю|проверю и|вернусь|передам|попрошу|сообщу|напишу (?:вам )?(?:позже|как)|отвечу (?:вам )?позже|(?:менеджер|владелец|коллега).{0,55}(?:уточня|ответит|свяжется|проверит)|ответ (?:появится|будет) позже)/i;
function stripDeferrals(text) {
  return String(text || '').split('\n').map(line=>line.split(/(?<=[.!?])\s+/)
    .filter(sentence=>sentence && !DEFER.test(sentence)).join(' ').trim()).join('\n').replace(/\n{3,}/g,'\n\n').trim();
}
// Clarifying answer when the manager has nothing confident to say: one concrete step, no «уточню у владельца».
const CLARIFY = 'Подскажу точнее, если напишете чуть подробнее: для какой комнаты ковёр, какой размер нужен и какой бюджет? Сразу подберу варианты с ценами и наличием 🤝';

module.exports = { REASONS, EXCEPTIONAL, MAX_DISCOUNT, detect, decide, noOrderRequested, stripDeferrals, CLARIFY };
