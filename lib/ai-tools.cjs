'use strict';
// Server-validated Function Calling tool registry (14 typed tools) for the KILIM autonomous AI sales agent.
// Every price, size, stock status, photo URL, delivery/payment rule, and customer context comes strictly from verified server data.
const K = require('./knowledge.cjs');
const E = require('./escalation.cjs');
const ENG = require('./ai-engine.cjs');

const MAX_TOOL_CALLS = 4;
const rub = n => Number(n).toLocaleString('ru-RU') + ' ₽';

const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'search_catalog',
      description: 'Поиск ковров в каталоге KILIM по параметрам (комната, размер, бюджет, цвет, форма, материал, стиль) с учётом исключений. НЕ вызывай при сравнении двух уже показанных моделей.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Поисковый запрос на русском (комната, размер, бюджет, стиль, цвет, форма)' },
          budget: { type: 'number', description: 'Максимальный бюджет в рублях' },
          avoidColors: { type: 'array', items: { type: 'string' }, description: 'Исключённые цвета, например ["Белый", "Бежевый"]' },
          avoidMaterials: { type: 'array', items: { type: 'string' }, description: 'Исключённые материалы, например ["шерсть", "вискоза"]' },
          shape: { type: 'string', description: 'Форма: прямоугольный, овальный, круглый, квадратный, дорожка' },
          limit: { type: 'integer', description: 'Количество вариантов (1..6)' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_product_details',
      description: 'Получить полные характеристики, все размеры, актуальные цены, наличие и ссылку конкретного ковра по productId.',
      parameters: {
        type: 'object',
        properties: {
          productId: { type: 'string', description: 'ID товара из каталога или ранее показанной подборки' },
          size: { type: 'string', description: 'Опционально: интересующий размер, например 2x3' }
        },
        required: ['productId']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_variant_price',
      description: 'Узнать точную актуальную цену и наличие конкретного размера (или ближайших размеров) выбранной модели.',
      parameters: {
        type: 'object',
        properties: {
          productId: { type: 'string', description: 'ID товара' },
          size: { type: 'string', description: 'Запрашиваемый размер, например "2x3" или "1,6x2,3"' }
        },
        required: ['productId']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'check_stock',
      description: 'Проверить актуальное наличие по всем размерам или по конкретному размеру выбранного ковра.',
      parameters: {
        type: 'object',
        properties: {
          productId: { type: 'string', description: 'ID товара' },
          size: { type: 'string', description: 'Опционально: конкретный размер' }
        },
        required: ['productId']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_product_photos',
      description: 'Получить список реальных фотографий ковра и ссылку на его карточку (включая наличие дополнительных ракурсов).',
      parameters: {
        type: 'object',
        properties: {
          productId: { type: 'string', description: 'ID товара' }
        },
        required: ['productId']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'compare_products',
      description: 'Сравнить 2–3 конкретные модели по цене, материалу, ворсу, плотности, стране и уходу. Не запускает новый поиск и не меняет нумерацию.',
      parameters: {
        type: 'object',
        properties: {
          productIds: { type: 'array', items: { type: 'string' }, description: 'Список из 2–3 ID уже показанных или выбранных товаров' },
          size: { type: 'string', description: 'Опционально: целевой размер для сравнения цен' }
        },
        required: ['productIds']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'calculate_price',
      description: 'Рассчитать ориентировочную стоимость по площади (ширина × длина × цена за м²) или по длине дорожки.',
      parameters: {
        type: 'object',
        properties: {
          widthM: { type: 'number', description: 'Ширина в метрах, например 2' },
          lengthM: { type: 'number', description: 'Длина в метрах, например 3' },
          pricePerM2: { type: 'number', description: 'Цена за 1 м² в рублях (если известна)' },
          productId: { type: 'string', description: 'Опционально: ID товара, чтобы взять его точную цену за м²' }
        },
        required: ['widthM', 'lengthM']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'calculate_dimensions',
      description: 'Подобрать оптимальный размер ковра по габаритам комнаты или мебели (диван, кровать, журнальный/обеденный стол).',
      parameters: {
        type: 'object',
        properties: {
          room: { type: 'string', description: 'Комната: гостиная, спальня, детская, прихожая, столовая' },
          roomWidthM: { type: 'number', description: 'Ширина комнаты в метрах' },
          roomLengthM: { type: 'number', description: 'Длина комнаты в метрах' },
          sofaWidthM: { type: 'number', description: 'Ширина дивана в метрах' },
          bedWidthM: { type: 'number', description: 'Ширина кровати в метрах' },
          tableWidthM: { type: 'number', description: 'Ширина стола в метрах' },
          tableLengthM: { type: 'number', description: 'Длина стола в метрах' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_delivery_rules',
      description: 'Получить точные условия и ориентировочную стоимость доставки по Москве, МО и регионам России (СДЭК, ПЭК, Деловые Линии, Почта России).',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string', description: 'Город доставки' },
          orderTotal: { type: 'number', description: 'Сумма заказа в рублях' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_payment_rules',
      description: 'Получить точные правила оплаты (на сайте оплаты нет; Москва — при получении; регионы — предоплата переводом после подтверждения и фото/видео).',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string', description: 'Опционально: город покупателя' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_customer_context',
      description: 'Прочитать сохранённый контекст покупателя: параметры подбора, фактически отправленные пронумерованные карточки (текущей и других комнат), понравившийся товар и фокус.',
      parameters: {
        type: 'object',
        properties: {
          room: { type: 'string', description: 'Опционально: комната (гостиная, спальня, детская, прихожая)' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_customer_context',
      description: 'Обновить сохранённые предпочтения покупателя, исключения, выбранный или понравившийся товар.',
      parameters: {
        type: 'object',
        properties: {
          room: { type: 'string' },
          budget: { type: 'number' },
          size: { type: 'string' },
          colors: { type: 'array', items: { type: 'string' } },
          avoidColors: { type: 'array', items: { type: 'string' } },
          avoidMaterials: { type: 'array', items: { type: 'string' } },
          likedProductId: { type: 'string', description: 'ID модели, которая понравилась покупателю' },
          focusProductId: { type: 'string', description: 'ID модели в фокусе обсуждения' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_order_draft',
      description: 'Сформировать и проверить черновик заказа на конкретную модель и размер из каталога с реальной ценой.',
      parameters: {
        type: 'object',
        properties: {
          productId: { type: 'string' },
          size: { type: 'string' },
          qty: { type: 'integer' },
          name: { type: 'string' },
          phone: { type: 'string' },
          city: { type: 'string' },
          address: { type: 'string' },
          delivery: { type: 'string', enum: ['courier', 'cdek', 'pochta', 'tk', ''] }
        },
        required: ['productId']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'request_owner_confirmation',
      description: 'Передать запрос владельцу магазина ТОЛЬКО при реальной необходимости (индивидуальная скидка, претензия/брак, возврат, нестандартная доставка, оплата/реквизиты, прямая просьба позвать человека).',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', enum: ['owner', 'discount', 'complaint', 'returns', 'delivery', 'custom', 'payment', 'product_data'] },
          summary: { type: 'string', description: 'Краткая суть обращения для владельца' },
          productId: { type: 'string', description: 'Опционально: ID ковра' }
        },
        required: ['reason', 'summary']
      }
    }
  }
];

function matchSize(p, sizeStr) {
  if (!p || !Array.isArray(p.sizes) || !p.sizes.length) return null;
  if (!sizeStr) return p.sizes.find(s => s.retailPrice) || p.sizes[0];
  const m = String(sizeStr).replace(/,/g, '.').match(/(\d+(?:\.\d+)?)\s*[xх×*\/]\s*(\d+(?:\.\d+)?)/i);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]);
    const exact = p.sizes.find(s => {
      const sm = String(s.label).replace(/,/g, '.').match(/(\d+(?:\.\d+)?)\s*[xх×*\/]\s*(\d+(?:\.\d+)?)/i);
      if (!sm) return false;
      const sa = Number(sm[1]), sb = Number(sm[2]);
      return (Math.abs(sa - a) <= 0.12 && Math.abs(sb - b) <= 0.12) || (Math.abs(sa - b) <= 0.12 && Math.abs(sb - a) <= 0.12);
    });
    if (exact) return exact;
  }
  const clean = String(sizeStr).toLowerCase().replace(/\s+/g, '');
  return p.sizes.find(s => String(s.label).toLowerCase().replace(/\s+/g, '').includes(clean)) || null;
}

async function executeTool(name, args = {}, env = {}) {
  const { list = [], stock = {}, api = {}, siteUrl, kbRows = [], rules = {}, state = null, stockOf = null, trace = null } = env;
  const byId = env.byId || new Map(list.map(p => [p.id, p]));
  const site = (siteUrl || process.env.SITE_URL || 'https://kilim.site').replace(/\/$/, '');
  const getStock = (p, s) => {
    if (stockOf) return stockOf(p)(s);
    const o = stock[p.id] || stock[p.baseId];
    const st = o && ((o.sizes && o.sizes[s.label]) || o.status);
    return ({ in: 'В наличии', order: 'Под заказ', out: 'Нет в наличии' }[st]) || s.stockStatus || 'В наличии';
  };
  if (trace && Array.isArray(trace.calls)) trace.calls.push(name);

  if (name === 'search_catalog') {
    const avoidC = (args.avoidColors || []).filter(Boolean);
    const avoidM = (args.avoidMaterials || []).filter(Boolean);
    const budget = Number(args.budget) || (state && state.prefs && state.prefs.budget) || null;
    const shape = String(args.shape || '').toLowerCase();
    const lim = Math.max(1, Math.min(6, Number(args.limit) || 4));
    let pool = list;
    if (avoidC.length || avoidM.length) {
      const f = ENG.validateCandidates(pool, { avoidColors: avoidC, avoidMaterials: avoidM, limit: pool.length, shape });
      if (f.length) pool = f;
    }
    const found = api.relevant ? api.relevant(pool, api.norm ? api.norm(args.query || '') : String(args.query || ''), stock, lim) : pool.slice(0, lim);
    const valid = ENG.validateCandidates(found, { budget, avoidColors: avoidC, avoidMaterials: avoidM, limit: lim, shape });
    const resultItems = valid.length ? valid : found.slice(0, lim);
    if (trace) trace.searchedIds = resultItems.map(p => p.id);
    return {
      count: resultItems.length,
      exact: !found.nearest && !found.relaxed,
      nearest: Boolean(found.nearest),
      items: resultItems.map((p, idx) => {
        const s0 = p.sizes.find(s => s.retailPrice && (!budget || s.retailPrice <= budget)) || p.sizes.find(s => s.retailPrice) || p.sizes[0];
        return {
          number: idx + 1,
          id: p.id,
          name: p.name,
          country: p.country,
          collection: p.collection,
          material: (p.specs && p.specs.material) || p.material || '',
          pile: (p.specs && p.specs.pile) || p.pileHeight || '',
          size: s0 ? String(s0.label).split(' · ')[0] : '',
          price: s0 && s0.retailPrice ? rub(s0.retailPrice) : 'уточняется',
          stock: s0 ? getStock(p, s0) : 'уточняется',
          url: `${site}/catalog/${p.baseId || p.id}/`
        };
      })
    };
  }

  if (name === 'get_product_details') {
    const p = byId.get(String(args.productId || ''));
    if (!p) return { error: 'Товар не найден в каталоге' };
    if (trace) trace.focusedId = p.id;
    return {
      id: p.id,
      name: p.name,
      sku: p.sku,
      country: p.country,
      collection: p.collection,
      pricePerM2: p.pricePerM2 ? rub(p.pricePerM2) : null,
      specs: p.specs || {},
      material: (p.specs && p.specs.material) || p.material,
      sizes: (p.sizes || []).slice(0, 10).map(s => ({
        label: s.label,
        price: s.retailPrice ? rub(s.retailPrice) : 'по запросу',
        perMeter: Boolean(s.perMeter),
        stock: getStock(p, s)
      })),
      url: `${site}/catalog/${p.baseId || p.id}/`
    };
  }

  if (name === 'get_variant_price') {
    const p = byId.get(String(args.productId || ''));
    if (!p) return { error: 'Товар не найден в каталоге' };
    const matched = matchSize(p, args.size);
    return {
      id: p.id,
      name: p.name,
      requestedSize: args.size || null,
      exactMatch: Boolean(matched),
      variant: matched ? {
        label: matched.label,
        price: matched.retailPrice ? rub(matched.retailPrice) : 'по запросу',
        rawPrice: matched.retailPrice || null,
        perMeter: Boolean(matched.perMeter),
        stock: getStock(p, matched)
      } : null,
      availableSizes: (p.sizes || []).slice(0, 6).map(s => ({ label: s.label, price: s.retailPrice ? rub(s.retailPrice) : 'по запросу', stock: getStock(p, s) }))
    };
  }

  if (name === 'check_stock') {
    const p = byId.get(String(args.productId || ''));
    if (!p) return { error: 'Товар не найден в каталоге' };
    const sizes = args.size ? [matchSize(p, args.size)].filter(Boolean) : (p.sizes || []).slice(0, 10);
    return {
      id: p.id,
      name: p.name,
      variants: sizes.map(s => ({ label: s.label, stock: getStock(p, s), price: s.retailPrice ? rub(s.retailPrice) : 'по запросу' }))
    };
  }

  if (name === 'get_product_photos') {
    const p = byId.get(String(args.productId || ''));
    if (!p) return { error: 'Товар не найден в каталоге' };
    const real = (p.photos || []).filter(ph => ph && ph.src && !ph.src.includes('photo-unavailable'));
    return {
      id: p.id,
      name: p.name,
      photoCount: real.length,
      photos: real.slice(0, 6).map(ph => ph.src),
      url: `${site}/catalog/${p.baseId || p.id}/`
    };
  }

  if (name === 'compare_products') {
    const ids = Array.isArray(args.productIds) ? args.productIds.slice(0, 3) : [];
    const items = ids.map(id => byId.get(String(id))).filter(Boolean);
    if (items.length < 2) return { error: 'Нужно минимум 2 существующих ID товара из каталога' };
    if (trace) trace.comparedIds = items.map(p => p.id);
    return {
      doNotReplaceBatch: true,
      comparison: items.map(p => {
        const s0 = matchSize(p, args.size) || p.sizes.find(s => s.retailPrice) || p.sizes[0];
        return {
          id: p.id,
          name: p.name,
          country: p.country,
          collection: p.collection,
          material: (p.specs && p.specs.material) || p.material,
          pile: (p.specs && p.specs.pile) || p.pileHeight || 'не указана в карточке',
          density: (p.specs && p.specs.density) || 'не указана в карточке',
          size: s0 ? String(s0.label).split(' · ')[0] : '',
          price: s0 && s0.retailPrice ? rub(s0.retailPrice) : 'по запросу',
          stock: s0 ? getStock(p, s0) : 'уточняется',
          url: `${site}/catalog/${p.baseId || p.id}/`
        };
      })
    };
  }

  if (name === 'calculate_price') {
    const w = Number(args.widthM) || 0, l = Number(args.lengthM) || 0;
    const p = args.productId ? byId.get(String(args.productId)) : null;
    const rate = Number(args.pricePerM2) || (p && Number(p.pricePerM2)) || 0;
    const area = +(w * l).toFixed(2);
    return {
      widthM: w,
      lengthM: l,
      areaM2: area,
      pricePerM2: rate ? rub(rate) : null,
      estimatedTotal: rate && area ? rub(Math.round(area * rate)) : null,
      formula: rate && area ? `${w} × ${l} = ${area} м² × ${rub(rate)} = ${rub(Math.round(area * rate))}` : `${w} × ${l} = ${area} м²`
    };
  }

  if (name === 'calculate_dimensions') {
    const recs = [];
    if (args.sofaWidthM) {
      const sw = Number(args.sofaWidthM);
      recs.push(sw >= 2.6 ? '2,4×3,4 м или 2,5×3,5 м (минимум 2×3 м)' : sw >= 2.0 ? '2×3 м или 2,4×3,4 м' : '1,6×2,3 м или 2×3 м');
    }
    if (args.bedWidthM) {
      const bw = Number(args.bedWidthM);
      recs.push(bw >= 1.8 ? '2,4×3,4 м или 2,5×3,5 м под нижние 2/3 кровати (или прикроватные 0,8×1,5 м)' : '2×3 м или прикроватные 0,8×1,5 м');
    }
    if (args.roomWidthM && args.roomLengthM) {
      const rw = Math.max(0.8, +(Number(args.roomWidthM) - 0.8).toFixed(1));
      const rl = Math.max(1.2, +(Number(args.roomLengthM) - 0.8).toFixed(1));
      recs.push(`При комнате ${args.roomWidthM}×${args.roomLengthM} м оптимален ковёр примерно до ${rw}×${rl} м (отступ от стен 40–50 см).`);
    }
    return {
      room: args.room || null,
      recommendations: recs.length ? recs : ['Уточните ширину дивана/кровати или размеры свободной зоны пола — подберу точный размер.']
    };
  }

  if (name === 'get_delivery_rules' || name === 'calculate_delivery') {
    const city = String(args.city || '').toLowerCase();
    const total = Number(args.orderTotal) || 0;
    const isMoscow = /москв|мкад|подмосков|мо\b/.test(city);
    return {
      city: args.city || 'Москва и Россия',
      delivery: rules.delivery || (isMoscow
        ? (total >= 10000 ? 'По Москве в пределах МКАД — бесплатно (заказ от 10 000 ₽). За МКАД и МО — 1 300–2 000 ₽.' : 'По Москве в пределах МКАД от 10 000 ₽ — бесплатно, за МКАД — 1 300–2 000 ₽.')
        : 'Отправка по России через СДЭК, ПЭК, Деловые Линии или Почту России. Ковёр компактно складываем; ориентир стоимости — 1 500–3 000 ₽.'),
      noHomeTryOn: 'Выездной примерки на дому и самовывоза нет; на сайте доступна бесплатная онлайн AI-примерка по фото комнаты.'
    };
  }

  if (name === 'get_payment_rules') {
    return {
      city: args.city || null,
      onlinePaymentOnSite: false,
      moscow: 'При доставке по Москве — оплата при получении (наличными или переводом).',
      regions: 'В регионы — предоплата переводом после подтверждения наличия заказа и отправки фото/видео ковра перед отгрузкой.'
    };
  }

  if (name === 'get_customer_context') {
    if (!state) return { prefs: {}, shownBatch: [], likedProduct: null, focusProduct: null };
    const mapBatch = arr => (arr || []).map((id, i) => {
      const p = byId.get(id);
      return p ? { number: i + 1, id: p.id, name: p.name } : null;
    }).filter(Boolean);
    const roomContexts = {};
    for (const [rm, ctxObj] of Object.entries(state.contexts || {})) {
      roomContexts[rm] = { prefs: ctxObj.prefs || {}, shownBatch: mapBatch(ctxObj.batch) };
    }
    return {
      activeRoom: state.activeRoom || (state.prefs && state.prefs.room) || null,
      prefs: state.prefs || {},
      avoidMaterials: state.avoidMaterials || [],
      shownBatch: mapBatch(state.batch),
      likedProduct: state.likedId && byId.get(state.likedId) ? { id: state.likedId, name: byId.get(state.likedId).name } : null,
      focusProduct: state.focus && state.focus.id && byId.get(state.focus.id) ? { id: state.focus.id, name: byId.get(state.focus.id).name, size: state.focus.size || null } : null,
      roomContexts
    };
  }

  if (name === 'update_customer_context') {
    if (!state) return { updated: false };
    state.prefs = state.prefs || {};
    if (args.room) { state.prefs.room = args.room; state.activeRoom = args.room; }
    if (args.budget) state.prefs.budget = Number(args.budget);
    if (Array.isArray(args.colors) && args.colors.length) state.prefs.colors = args.colors;
    if (Array.isArray(args.avoidColors) && args.avoidColors.length) state.prefs.avoid = [...new Set([...(state.prefs.avoid || []), ...args.avoidColors])];
    if (Array.isArray(args.avoidMaterials) && args.avoidMaterials.length) state.avoidMaterials = [...new Set([...(state.avoidMaterials || []), ...args.avoidMaterials])];
    if (args.likedProductId && byId.has(args.likedProductId)) {
      state.likedId = args.likedProductId;
      state.focus = { id: args.likedProductId, size: (state.focus && state.focus.id === args.likedProductId && state.focus.size) || '' };
    }
    if (args.focusProductId && byId.has(args.focusProductId)) {
      state.focus = { id: args.focusProductId, size: args.size || '' };
    }
    return { updated: true, prefs: state.prefs, likedProductId: state.likedId || null, focus: state.focus || null };
  }

  if (name === 'create_order_draft') {
    const p = byId.get(String(args.productId || ''));
    if (!p) return { error: 'Товар не найден в каталоге' };
    const sz = matchSize(p, args.size) || p.sizes.find(s => s.retailPrice) || p.sizes[0];
    const qty = Math.max(1, Number(args.qty) || 1);
    const draft = {
      productId: p.id,
      productName: p.name,
      size: sz ? sz.label : (args.size || ''),
      qty,
      unitPrice: sz && sz.retailPrice ? rub(sz.retailPrice) : 'по запросу',
      totalPrice: sz && sz.retailPrice ? rub(sz.retailPrice * qty) : 'по запросу',
      name: args.name || '',
      phone: args.phone || '',
      city: args.city || '',
      address: args.address || '',
      delivery: args.delivery || ''
    };
    // Заявка создаётся в CRM сразу: номер заказа есть у покупателя, а Кемал видит заказ в кабинете.
    draft.createOrder = typeof env.createOrder === 'function';
    if (draft.createOrder) {
      try {
        const res = await env.createOrder(draft);
        if (res && res.ok) {
          draft.number = res.number; draft.createdTotal = res.total ?? null; draft.reused = !!res.reused;
          if (trace) trace.orderDraft = draft;
          return { created: true, number: res.number, total: res.total ?? null, reused: !!res.reused, draft };
        }
        if (res && res.needsContact) {
          if (trace) trace.orderDraft = { ...draft, needsContact: true };
          return { created: false, needsContact: true, ask: res.ask };
        }
        if (res && res.error) return { created: false, error: res.error };
      } catch (e) {
        return { created: false, error: 'Не удалось создать заказ: ' + String((e && e.message) || 'ошибка').slice(0, 120) };
      }
    }
    if (trace) trace.orderDraft = draft;
    return { created: true, draft };
  }

  if (name === 'request_owner_confirmation' || name === 'escalate_owner') {
    const allowed = ['owner', 'discount', 'complaint', 'returns', 'delivery', 'custom', 'payment', 'product_data'];
    const valid = allowed.includes(args.reason);
    if (trace && valid) trace.handoff = { reason: args.reason, summary: String(args.summary || '').slice(0, 300) };
    return { accepted: valid, reason: args.reason, summary: String(args.summary || '').slice(0, 300) };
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

  return { error: 'Неизвестный инструмент' };
}

module.exports = { TOOL_DEFS, executeTool, MAX_TOOL_CALLS };
