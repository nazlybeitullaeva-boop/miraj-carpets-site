// Public payment endpoint: order summary by private link, payment start, status after return, YooKassa webhook.
const core = require('../lib/payments/core.cjs');
const auth = require('../lib/auth.cjs');
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST required' });
  try {
    if (req.query?.hook === 'yookassa') return res.status(200).json(await core.webhook(req));
    const b = req.body || {};
    const ip = String(req.headers?.['x-real-ip'] || req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0];
    if (b.action === 'status') { if (b.refresh === true) await auth.limit('pay-status:' + ip, 120); return res.json(await core.customerStatus(b.ref, { refresh: b.refresh === true })); }
    if (b.action && b.action !== 'pay') throw auth.fail(400, 'Неизвестное действие');
    const cfg = require('../lib/payments/config.cjs').paymentConfig();
    if (!cfg.pricesApproved) throw auth.fail(409, 'Стоимость заказа ещё не согласована. Оплата недоступна.');
    await auth.limit('pay-ip:' + ip, 30);
    return res.json(await core.startPayment(b.ref, typeof b.method === 'string' ? b.method : 'any'));
  } catch (e) { return auth.respondError(res, e); }
};
