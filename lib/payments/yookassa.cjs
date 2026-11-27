'use strict';
// YooKassa provider adapter: HTTP, retries with a fixed Idempotence-Key, receipts and webhook source checks.
// API reference: https://yookassa.ru/developers/api
const { fail } = require('./config.cjs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const money = cents => ({ value: (cents / 100).toFixed(2), currency: 'RUB' });
const cents = v => Math.round(Number(v) * 100);

class ProviderError extends Error {
  constructor(message, { status = 502, retryable = false, code = '' } = {}) { super(message); this.status = status; this.retryable = retryable; this.code = code; }
}

function client(cfg, { fetchImpl = globalThis.fetch, attempts = 3, delay = 400 } = {}) {
  const auth = 'Basic ' + Buffer.from(cfg.shopId + ':' + cfg.secretKey).toString('base64');
  async function call(method, path, body, idempotenceKey) {
    let last;
    for (let i = 0; i < attempts; i++) {
      try {
        const r = await fetchImpl(cfg.apiBase + path, {
          method, signal: AbortSignal.timeout(15000),
          headers: { Authorization: auth, 'Content-Type': 'application/json', ...(idempotenceKey ? { 'Idempotence-Key': idempotenceKey } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {})
        });
        let data = {}; try { data = await r.json(); } catch {}
        if (r.ok) return data;
        // 429 and 5xx are safe to repeat: the same Idempotence-Key returns the original operation.
        const retryable = r.status === 429 || r.status >= 500;
        last = new ProviderError(data.description || 'ЮKassa отклонила запрос', { status: retryable ? 503 : 502, retryable, code: data.code || String(r.status) });
        if (!retryable) throw last;
      } catch (e) {
        if (e instanceof ProviderError && !e.retryable) throw e;
        last = e instanceof ProviderError ? e : new ProviderError('ЮKassa временно недоступна', { status: 503, retryable: true, code: 'network' });
      }
      if (i < attempts - 1) await sleep(delay * 2 ** i);
    }
    throw last;
  }
  return {
    createPayment: (body, key) => call('POST', '/payments', body, key),
    getPayment: id => call('GET', '/payments/' + encodeURIComponent(id)),
    createRefund: (body, key) => call('POST', '/refunds', body, key),
    getRefund: id => call('GET', '/refunds/' + encodeURIComponent(id))
  };
}

function receiptItems(items, cfg) {
  return items.map(it => ({
    description: it.name.slice(0, 128), quantity: String(it.quantity), amount: money(it.price), vat_code: cfg.receipt.vatCode,
    payment_mode: cfg.receipt.paymentMode, payment_subject: it.kind === 'delivery' ? 'service' : 'commodity'
  }));
}
function receipt(order, items, cfg) {
  if (cfg.receipts !== 'yookassa') return undefined;
  const c = order.customer || {};
  if (!c.email && !c.phone) throw fail(409, 'Для чека нужен email или телефон покупателя');
  return { customer: { ...(c.email ? { email: c.email } : {}), ...(c.phone ? { phone: c.phone } : {}) }, items: receiptItems(items, cfg), ...(cfg.receipt.taxSystemCode ? { tax_system_code: cfg.receipt.taxSystemCode } : {}) };
}

// Official notification sources: https://yookassa.ru/developers/using-api/webhooks
const V4 = [['185.71.76.0', 27], ['185.71.77.0', 27], ['77.75.153.0', 25], ['77.75.156.11', 32], ['77.75.156.35', 32], ['77.75.154.128', 25]];
const ip4 = s => s.split('.').reduce((n, x) => (n << 8) + Number(x), 0) >>> 0;
function trustedSource(ip) {
  if (!ip) return false;
  ip = ip.trim().replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return V4.some(([net, bits]) => (bits === 32 ? ip === net : ((ip4(ip) ^ ip4(net)) >>> (32 - bits)) === 0));
  return /^2a02:5180:/i.test(ip);
}
function clientIp(req) {
  const h = req.headers || {};
  if (process.env.VERCEL || process.env.TRUST_PROXY === 'true') return String(h['x-real-ip'] || h['x-vercel-forwarded-for'] || '').split(',')[0].trim();
  return req.socket?.remoteAddress || '';
}
module.exports = { client, receipt, receiptItems, trustedSource, clientIp, money, cents, ProviderError };
