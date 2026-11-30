'use strict';
// Per-deployment configuration. Every shop runs its own deployment, database and YooKassa account,
// so financial data of different merchants never share storage or credentials.
const METHOD_TYPES = ['bank_card', 'sbp', 'yoo_money', 'sberbank', 'tinkoff_bank', 'sber_loan'];
const METHOD_LABELS = { bank_card: 'Банковская карта', sbp: 'СБП', yoo_money: 'ЮMoney', sberbank: 'SberPay', tinkoff_bank: 'T-Pay', sber_loan: 'Кредит или рассрочка от Сбера', any: 'Все способы на странице ЮKassa' };
const fail = (status, message) => Object.assign(new Error(message), { status });

function paymentConfig(env = process.env) {
  const mode = env.PAYMENT_MODE === 'live' ? 'live' : 'test';
  const shopId = env.YOOKASSA_SHOP_ID || '';
  const secretKey = env.YOOKASSA_SECRET_KEY || '';
  const methods = String(env.YOOKASSA_METHODS || 'bank_card,sbp').split(',').map(s => s.trim()).filter(m => METHOD_TYPES.includes(m));
  const receipts = env.RECEIPTS_MODE || 'off';
  const problems = [];
  if (!shopId || !secretKey) problems.push('Не заданы YOOKASSA_SHOP_ID и YOOKASSA_SECRET_KEY');
  if (mode === 'test' && secretKey && !secretKey.startsWith('test_')) problems.push('В тестовом режиме нужен ключ тестового магазина (test_…)');
  if (mode === 'live') {
    if (secretKey && !secretKey.startsWith('live_')) problems.push('В рабочем режиме нужен боевой ключ (live_…)');
    if (env.LIVE_PAYMENTS_ENABLED !== 'true') problems.push('Владелец не разрешил приём реальных платежей (LIVE_PAYMENTS_ENABLED=true)');
    if (!['yookassa', 'external'].includes(receipts)) problems.push('Для рабочего режима выберите способ формирования чеков (RECEIPTS_MODE)');
  }
  let receipt = null;
  if (receipts === 'yookassa') {
    const vat = Number(env.YOOKASSA_VAT_CODE), tax = env.YOOKASSA_TAX_SYSTEM_CODE ? Number(env.YOOKASSA_TAX_SYSTEM_CODE) : null;
    const paymentMode = env.YOOKASSA_RECEIPT_PAYMENT_MODE;
    if (!Number.isInteger(vat) || vat < 1 || vat > 12) problems.push('YOOKASSA_VAT_CODE не задан: укажите код НДС по вашему налоговому режиму');
    if (tax !== null && (!Number.isInteger(tax) || tax < 1 || tax > 6)) problems.push('YOOKASSA_TAX_SYSTEM_CODE должен быть от 1 до 6');
    if (!['full_prepayment', 'full_payment'].includes(paymentMode)) problems.push('YOOKASSA_RECEIPT_PAYMENT_MODE: full_prepayment или full_payment');
    receipt = { vatCode: vat, taxSystemCode: tax, paymentMode };
  } else if (!['off', 'external'].includes(receipts)) problems.push('RECEIPTS_MODE: off, yookassa или external');
  return {
    mode, shopId, secretKey, methods: methods.length ? methods : ['bank_card'], receipts, receipt, problems, ready: problems.length === 0,
    siteUrl: (env.SITE_URL || 'https://uzor-doma.vercel.app').replace(/\/$/, ''),
    shopName: env.SHOP_NAME || 'Kilim', shopSlug: env.SHOP_SLUG || 'mirazh',
    pricesApproved: env.PRICES_APPROVED === 'true',
    webhookSecret: env.YOOKASSA_WEBHOOK_SECRET || '',
    webhookIpCheck: env.YOOKASSA_WEBHOOK_IP_CHECK !== 'false',
    apiBase: env.YOOKASSA_API_BASE || 'https://api.yookassa.ru/v3'
  };
}
module.exports = { paymentConfig, METHOD_TYPES, METHOD_LABELS, fail };
