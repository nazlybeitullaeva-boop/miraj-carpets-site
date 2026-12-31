#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Фактическая сверка наличия с кабинетами поставщиков (не mock, не «по коду»).

Что делает:
 1) входит в оптовые кабинеты carpet.msk.ru и kovry-opt.ru (SUPPLIER_LOGIN / SUPPLIER_PASSWORD);
 2) читает по каждому варианту (товар + размер) реальное число единиц `inStock`, которое отдаёт поставщик;
 3) сверяет с data/catalog.json по supplierVariantId: совпало / расхождения / ложно «в наличии» у нас /
    новинки поставщика, которых нет у нас / варианты, пропавшие у поставщика;
 4) с --apply перезаписывает статусы и количество в data/catalog.json с отметкой времени проверки
    (stockCheckedAt) — после этого scripts/sync-stock-db.cjs разносит подтверждённые данные по всей экосистеме.

Без доступов скрипт НИЧЕГО не выдумывает: печатает, что именно нужно, и выходит с кодом 2.

Запуск:
  SUPPLIER_LOGIN=… SUPPLIER_PASSWORD=… python3 scripts/verify_live_stock.py            # только проверка
  SUPPLIER_LOGIN=… SUPPLIER_PASSWORD=… python3 scripts/verify_live_stock.py --apply    # проверка + обновление каталога
  SUPPLIER_LOGIN=… SUPPLIER_PASSWORD=… python3 scripts/verify_live_stock.py --hosts kovry-opt.ru --limit 30
"""
import datetime
import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.parse import urljoin, urlparse

sys.stdout.reconfigure(encoding='utf-8')

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / 'data' / 'catalog.json'
REPORTS = ROOT / 'reports'
HOSTS = [h for h in ('https://carpet.msk.ru', 'https://kovry-opt.ru')
         if not os.environ.get('IMPORT_HOSTS') or urlparse(h).hostname in os.environ['IMPORT_HOSTS'].split(',')]
STATUS_IN = 'В наличии у поставщика'
STATUS_OUT = 'Нет в наличии'
STATUS_UNKNOWN = 'Наличие уточняется'


def die_no_credentials():
    need = [k for k in ('SUPPLIER_LOGIN', 'SUPPLIER_PASSWORD') if not os.environ.get(k)]
    msg = {
        'event': 'live.stock.check.blocked',
        'checked': False,
        'reason': 'нет доступов к кабинетам поставщиков',
        'missing_env': need,
        'what_is_needed': [
            'SUPPLIER_LOGIN и SUPPLIER_PASSWORD оптового кабинета carpet.msk.ru (и kovry-opt.ru, если логин отдельный), '
            'передать в переменных окружения запуска или положить в /etc/kilim.env на VPS (chmod 600)',
            'либо уже авторизованный архив страниц кабинета — тогда укажите путь в SUPPLIER_DUMP_DIR',
        ],
        'note': 'Остатки обеих площадок закрыты формой USER_PASSWORD: публично их не получить, '
                'поэтому проверка не выполнена и наличие НЕ подтверждено.',
    }
    print(json.dumps(msg, ensure_ascii=False, indent=2))
    sys.exit(2)


def login(session, host, login_value, password):
    r = session.post(host + '/catalog/',
                     data={'AUTH_FORM': 'Y', 'TYPE': 'AUTH', 'USER_LOGIN': login_value, 'USER_PASSWORD': password},
                     timeout=45)
    r.encoding = 'utf-8'
    if 'name="USER_PASSWORD"' in r.text:
        print(json.dumps({'event': 'live.stock.check.blocked', 'host': host,
                          'reason': 'кабинет не принял логин/пароль (осталась форма авторизации)'}, ensure_ascii=False))
        sys.exit(2)
    return r.text


def parse(js, key):
    import json5
    m = re.search(r'\b' + key + r'\s*:\s*', js)
    if not m:
        return None
    value, error, _ = json5.parse(js[m.end():], consume_trailing=False)
    if error:
        raise ValueError(error[:120])
    return value


def original_photos(item, host):
    """Only original URLs from the same authorized supplier item."""
    gallery = item.get('gallery') or []
    if not isinstance(gallery, list):
        gallery = []
    seen, out = set(), []
    for entry in [item.get('preview')] + gallery:
        src = entry if isinstance(entry, str) else (entry.get('src') or entry.get('SRC')) if isinstance(entry, dict) else None
        if not src:
            continue
        url = urljoin(host, src)
        parsed = urlparse(url)
        if parsed.scheme != 'https' or parsed.hostname != urlparse(host).hostname or not re.match(r'^/upload/[\w./-]+\.(?:jpe?g|png|webp)$', parsed.path, re.I) or url in seen:
            continue
        seen.add(url)
        out.append({'src': url, 'label': 'Фото поставщика ' + str(len(out)+1)})
    return out


def recover_photos(catalog, live_by_host):
    by_product = {}
    for host, rows in live_by_host.items():
        for row in rows.values():
            if row.get('productKey') and row.get('photos'):
                by_product.setdefault((host,row['productKey']), {}).update({ph['src']:ph for ph in row['photos']})
    added = products = 0
    for p in catalog:
        candidates = by_product.get((p.get('supplier'),p.get('id')), {})
        if not candidates:
            continue
        photos = [ph for ph in (p.get('photos') or []) if ph.get('src') and 'photo-unavailable' not in ph['src']]
        known = {ph['src'] for ph in photos}
        new = [ph for src,ph in candidates.items() if src not in known]
        if new:
            p['photos'] = photos + new
            added += len(new)
            products += 1
    return {'candidateOriginalsAdded':added,'productsWithNewOriginals':products}


def walk(session, host, country_slugs, limit, pause):
    """Возвращает {supplierVariantId: {qty, label, productKey, name, url}} по всем страницам каталога."""
    from bs4 import BeautifulSoup
    found = {}
    queue = [host + '/catalog/' + c + '/' for c in country_slugs]
    seen = set()
    pages = 0
    while queue and (limit == 0 or len(found) < limit):
        url = queue.pop(0)
        if url in seen:
            continue
        seen.add(url)
        for attempt in range(4):
            try:
                rr = session.get(url, timeout=60)
            except Exception:
                time.sleep(3 * (attempt + 1))
                continue
            if rr.status_code == 200:
                rr.encoding = 'utf-8'
                if 'name="USER_PASSWORD"' not in rr.text:
                    break
            time.sleep(2)
        else:
            raise RuntimeError('не удалось открыть ' + url)
        time.sleep(pause)
        pages += 1
        soup = BeautifulSoup(rr.text, 'html.parser')
        for a in soup.select('a[href]'):
            href = a['href']
            if re.match(r'^/catalog/[^/]+/[^/]+/$', href) or re.match(r'^/catalog/[^/]+/$', href):
                link = urljoin(host, href)
                if link not in seen:
                    queue.append(link)
        for tag in soup.find_all('script'):
            js = tag.get_text()
            if 'items: [' not in js:
                continue
            items = parse(js, 'items') or []
            props = parse(js, 'skuProps') or {}
            pagination = parse(js, 'pagination') or {}
            for n in range(2, 1 + (int(pagination.get('totalRecords', 0)) + 99) // 100):
                link = url.split('?')[0] + '?PAGEN_1=' + str(n)
                if link not in seen:
                    queue.append(link)
            for item in items:
                prefix = urlparse(host).hostname.split('.')[0]
                product_key = prefix + '-' + str(item['id'])
                photos = original_photos(item, host)
                propdefs = {str(p['ID']): p for arr in (props or {}).values() for p in arr}
                for variant in (item.get('products') or {}).values():
                    values = {}
                    for k, v in (variant.get('tree') or {}).items():
                        d = propdefs.get(k.replace('PROP_', ''), {})
                        values[d.get('CODE', k)] = d.get('VALUES', {}).get(str(v), {}).get('NAME', str(v))
                    label = values.get('RAZMER') or values.get('SIZE') or variant.get('name') or ''
                    raw_qty = variant.get('inStock')
                    try:
                        qty = int(float(raw_qty)) if raw_qty not in (None, '') else None
                    except (TypeError, ValueError):
                        qty = None
                    found[str(variant['id'])] = {
                        'qty': qty, 'label': str(label), 'productKey': product_key,
                        'name': item.get('name') or '', 'price': variant.get('price'),
                        'url': urljoin(host, item.get('url') or ''), 'photos': photos,
                    }
        if limit and len(found) >= limit:
            break
    return found, pages


def compare(supplier_host, live, catalog):
    ours = {}
    for p in catalog:
        if (p.get('supplier') or '') != urlparse(supplier_host).hostname:
            continue
        for s in p.get('sizes') or []:
            vid = str(s.get('supplierVariantId') or '')
            if not vid:
                continue
            ours[vid] = {'productId': p['id'], 'label': s.get('label') or '', 'status': s.get('stockStatus') or '',
                         'qty': s.get('stockQty'), 'name': p.get('name') or ''}
    matched = false_in = false_out = qty_changed = 0
    examples_false_in, examples_changed, new_at_supplier, gone = [], [], [], []
    for vid, o in ours.items():
        live_v = live.get(vid)
        if live_v is None:
            gone.append({'variantId': vid, 'productId': o['productId'], 'size': o['label'], 'ourStatus': o['status']})
            continue
        matched += 1
        lq = live_v['qty']
        we_in = 'нет' not in o['status'].lower() and o['status'] != STATUS_UNKNOWN
        if lq is not None:
            if we_in and lq <= 0:
                false_in += 1
                if len(examples_false_in) < 10:
                    examples_false_in.append({'variantId': vid, 'productId': o['productId'], 'name': o['name'],
                                              'size': o['label'], 'ourStatus': o['status'], 'supplierQty': lq,
                                              'url': live_v['url']})
            elif not we_in and lq > 0:
                false_out += 1
            if o.get('qty') is not None and int(o['qty']) != lq:
                qty_changed += 1
                if len(examples_changed) < 10:
                    examples_changed.append({'variantId': vid, 'productId': o['productId'], 'size': o['label'],
                                             'was': o['qty'], 'now': lq})
    for vid, lv in live.items():
        if vid not in ours and len(new_at_supplier) < 2000:
            new_at_supplier.append({'variantId': vid, 'productId': lv['productKey'], 'name': lv['name'],
                                    'size': lv['label'], 'supplierQty': lv['qty'], 'url': lv['url']})
    return {
        'host': urlparse(supplier_host).hostname,
        'modelsAtSupplier': len({v['productKey'] for v in live.values()}),
        'variantsAtSupplier': len(live),
        'variantsOnOurSide': len(ours),
        'matched': matched,
        'falseInStockOnKilim': false_in,
        'falselyOutOnKilim': false_out,
        'qtyChanged': qty_changed,
        'newAtSupplierMissingOnKilim': len(new_at_supplier),
        'goneFromSupplierButOnKilim': len(gone),
        'examplesFalseInStock': examples_false_in,
        'examplesQtyChanged': examples_changed,
        'examplesNew': new_at_supplier[:10],
        'examplesGone': gone[:10],
        '_live': live,
    }


def apply_to_catalog(catalog, live_by_host, checked_at):
    """Проставляет подтверждённые поставщиком количество и статус; чего не видели — «Наличие уточняется»."""
    changed = 0
    for p in catalog:
        host = (p.get('supplier') or '')
        if host not in live_by_host:
            continue  # этот поставщик в текущем запуске не проверялся — его данные не трогаем
        live = live_by_host[host]
        for s in p.get('sizes') or []:
            vid = str(s.get('supplierVariantId') or '')
            lv = live.get(vid)
            if not vid or lv is None or lv.get('productKey') != p.get('id'):
                s['stockStatus'] = STATUS_UNKNOWN
                s.pop('stockQty', None)
                # Unverified observations must not replace the last confirmation timestamp.
                continue
            qty = lv['qty']
            s['stockStatus'] = STATUS_UNKNOWN if qty is None else (STATUS_OUT if qty <= 0 else STATUS_IN)
            if qty is None:
                s.pop('stockQty', None)
            else:
                s['stockQty'] = qty
            s['stockCheckedAt'] = checked_at
            changed += 1
    return changed


def main():
    if not (os.environ.get('SUPPLIER_LOGIN') and os.environ.get('SUPPLIER_PASSWORD')):
        die_no_credentials()
    import requests
    login_value = os.environ['SUPPLIER_LOGIN']
    password = os.environ['SUPPLIER_PASSWORD']
    limit = int(os.environ.get('VERIFY_LIMIT') or 0)
    pause = float(os.environ.get('VERIFY_PAUSE') or 0.5)
    do_apply = '--apply' in sys.argv
    catalog = json.loads(CATALOG.read_text(encoding='utf-8'))
    checked_at = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()
    results, live_by_host = [], {}
    for host in HOSTS:
        session = requests.Session()
        login(session, host, login_value, password)
        country = ['turtsiya'] if 'carpet.msk' in host else ['turtsiya', 'iran', 'kitay']
        live, pages = walk(session, host, country, limit, pause)
        if not live:
            raise RuntimeError('кабинет вернул 0 вариантов — сверка невозможна, наличие не подтверждаем: ' + host)
        res = compare(host, live, catalog)
        res['pagesRead'] = pages
        live_by_host[urlparse(host).hostname] = live
        results.append(res)
    report = {
        'event': 'live.stock.check.done', 'checked': True, 'checkedAt': checked_at,
        'periodicityOnServer': 'см. cron/таймер: scripts/sync-stock-db.cjs + scripts/import_suppliers.py',
        'suppliers': [{k: v for k, v in r.items() if k != '_live'} for r in results],
    }
    REPORTS.mkdir(exist_ok=True)
    stamp = checked_at[:10]
    (REPORTS / ('live-stock-%s.json' % stamp)).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    if do_apply:
        changed = apply_to_catalog(catalog, live_by_host, checked_at)
        report['photos'] = recover_photos(catalog, live_by_host)
        tmp = CATALOG.with_suffix('.json.tmp')
        tmp.write_text(json.dumps(catalog, ensure_ascii=False, indent=1), encoding='utf-8')
        os.replace(tmp, CATALOG)
        report['appliedToCatalog'] = changed
        (REPORTS / ('live-stock-%s.json' % stamp)).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({'event': 'live.stock.applied', 'variants': changed, 'catalog': str(CATALOG)}, ensure_ascii=False))
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
