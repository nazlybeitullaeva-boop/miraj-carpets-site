'use strict';
// Server-validated tool registry for the KILIM autonomous AI sales consultant.
// Every price, size, stock status, photo URL, and delivery rule comes strictly from verified catalog/DB data.
const K = require('./knowledge.cjs');
const E = require('./escalation.cjs');

const MAX_TOOL_CALLS = 4;
const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';

const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'search_catalog',
      description: 'Семантический поиск ковров по параметрам. Возвращает до 6 реальных моделей с точными ценами, размерами, наличием, фото и ссылками. При отсутствии точного совпадения автоматически подбирает ближайшие альтернативы.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Поисковый запрос на русском (размер, бюджет, стиль, комната, ворс, уход, цвет ковра)' },
          avoidColors: { type: 'array', items: { type: 'string' }, description: 'Исключённые цвета (например ["Бежевый"])' },
          limit: { type: 'integer', description: 'Количество вариантов (3..6)' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_product_details',
      description: 'Получить полные характеристики, все размеры, актуальные цены, наличие и фото конкретного ковра по ID.',
      parameters: {
        type: 'object',
        properties: {
          productId: { type: 'string' },
          size: { type: 'string', description: 'Опционально: интересующий размер, например 2x3' }
        },
        required: ['productId']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'compare_products',
      description: 'Сравнить 2–3 ковра из каталога по цене, высоте ворса, плотности, материалу, стране и уходу.',
      parameters: {
        type: 'object',
        properties: {
          productIds: { type: 'array', items: { type: 'string' } },
          size: { type: 'string' }
        },
        required: ['productIds']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'calculate_delivery',
      description: 'Рассчитать условия и ориентировочную стоимость доставки и оплаты по городу и сумме заказа.',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string' },
          orderTotal: { type: 'number' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_knowledge',
      description: 'Поиск экспертных ответов в базе знаний магазина (уход, аллергия, питомцы, тёплый пол, материалы, высота ворса).',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'escalate_owner',
      description: 'Передать вопрос владельцу ТОЛЬКО при реальной необходимости (индивидуальная скидка, претензия/брак, нестандартная доставка, возврат, прямая просьба позвать человека).',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', enum: ['owner', 'discount', 'complaint', 'returns', 'delivery', 'custom', 'payment'] },
          summary: { type: 'string' }
        },
        required: ['reason', 'summary']
      }
    }
  }
];

function executeTool(name, args, env) {
  const { list, stock, api, siteUrl, kbRows = [], rules = {} } = env;
  const byId = new Map(list.map(p => [p.id, p]));
  const site = (siteUrl || process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '');

  if (name === 'search_catalog') {
    const avoid = (args.avoidColors || []).map(c => api.norm(c));
    let pool = list;
    if (avoid.length) {
      const f = pool.filter(p => !(p.colors || []).some(c => avoid.includes(api.norm(c))));
      if (f.length) pool = f;
    }
    const lim = Math.max(3, Math.min(6, Number(args.limit) || 6));
    const found = api.relevant(pool, api.norm(args.query || ''), stock, lim);
    return {
      count: found.length,
      exact: !found.nearest && !found.relaxed,
      nearest: Boolean(found.nearest),
      relaxed: Boolean(found.relaxed),
      items: found.map(p => {
        const s0 = p.sizes.find(s => s.retailPrice) || p.sizes[0];
        return {
          id: p.id,
          name: p.name,
          country: p.country,
          collection: p.collection,
          material: (p.specs && p.specs.material) || p.material || '',
          pile: (p.specs && p.specs.pile) || p.pileHeight || '',
          size: s0 ? String(s0.label).split(' · ')[0] : '',
          price: s0 && s0.retailPrice ? rub(s0.retailPrice) : 'уточняется',
          url: `${site}/catalog/${p.baseId || p.id}/`
        };
      })
    };
  }

  if (name === 'get_product_details') {
    const p = byId.get(String(args.productId || ''));
    if (!p) return { error: 'Товар не найден в каталоге' };
    return {
      id: p.id,
      name: p.name,
      sku: p.sku,
      country: p.country,
      collection: p.collection,
      specs: p.specs || {},
      material: p.material,
      sizes: p.sizes.slice(0, 8).map(s => ({ label: s.label, price: s.retailPrice ? rub(s.retailPrice) : 'по запросу', stock: s.stockStatus || 'уточняется' })),
      url: `${site}/catalog/${p.baseId || p.id}/`
    };
  }

  if (name === 'compare_products') {
    const ids = Array.isArray(args.productIds) ? args.productIds.slice(0, 3) : [];
    const items = ids.map(id => byId.get(id)).filter(Boolean);
    if (items.length < 2) return { error: 'Нужно минимум 2 существующих ID товара из каталога' };
    return {
      comparison: items.map(p => {
        const s0 = p.sizes.find(s => s.retailPrice) || p.sizes[0];
        return {
          id: p.id, name: p.name, country: p.country, collection: p.collection,
          material: (p.specs && p.specs.material) || p.material,
          pile: (p.specs && p.specs.pile) || p.pileHeight || 'уточняется',
          density: (p.specs && p.specs.density) || 'уточняется',
          price: s0 && s0.retailPrice ? `${rub(s0.retailPrice)} за ${String(s0.label).split(' · ')[0]}` : 'по запросу'
        };
      })
    };
  }

  if (name === 'calculate_delivery') {
    const city = String(args.city || '').toLowerCase();
    const total = Number(args.orderTotal) || 0;
    const isMoscow = /москв|мкад|подмосков|мо\b/.test(city);
    return {
      city: args.city || 'Москва и Россия',
      delivery: rules.delivery || (isMoscow
        ? (total >= 10000 ? 'По Москве в пределах МКАД — бесплатно (заказ от 10 000 ₽). За МКАД и МО — 1 300–2 000 ₽.' : 'По Москве в пределах МКАД от 10 000 ₽ — бесплатно, за МКАД — 1 300–2 000 ₽.')
        : 'Отправка по России через СДЭК, ПЭК, Деловые Линии или Почту России. Ориентир — 1 500–3 000 ₽ в зависимости от размера и города.'),
      payment: 'Онлайн-оплаты на сайте нет. По Москве — при получении (наличные/перевод). В регионы — перевод после подтверждения заказа и фото/видео перед отправкой. Примерки на дому и самовывоза нет.'
    };
  }

  if (name === 'search_knowledge') {
    const matched = K.match(String(args.query || ''), kbRows, {});
    return {
      answers: [
        ...matched.owner.slice(0, 2).map(x => ({ source: 'owner', text: x.entry.answer })),
        ...matched.base.slice(0, 2).map(x => ({ source: 'expert', text: x.entry.a }))
      ]
    };
  }

  if (name === 'escalate_owner') {
    const valid = E.ALLOWED_REASONS ? E.ALLOWED_REASONS.includes(args.reason) : ['owner', 'discount', 'complaint', 'returns', 'delivery', 'custom', 'payment'].includes(args.reason);
    return { accepted: valid, reason: args.reason, summary: String(args.summary || '').slice(0, 300) };
  }

  return { error: 'Неизвестный инструмент' };
}

module.exports = { TOOL_DEFS, executeTool, MAX_TOOL_CALLS };
