import requests,json5,re,json,sys,time,html,os,datetime
from pathlib import Path
from bs4 import BeautifulSoup
from urllib.parse import urljoin,urlparse
from concurrent.futures import ThreadPoolExecutor
sys.stdout.reconfigure(encoding='utf-8')
# Credentials come from the environment (GitHub Actions secrets) or are typed in; they are never stored.
from import_guard import ImportSetupError, ImportDropError, credentials, check_supplier_drops
login, password = credentials()
if not (login and password) and sys.stdin.isatty():
 login = login or input('Supplier login: '); password = password or input('Supplier password: ')
if not (login and password):
 print('::error::Не заданы секреты поставщика SUPPLIER_LOGIN / SUPPLIER_PASSWORD. Каталог не изменён. Инструкция: docs/STOCK-SYNC.md');sys.exit(2)
previous=json.loads(Path('data/catalog.json').read_text(encoding='utf-8')) if Path('data/catalog.json').exists() else []
# Full rebuild: sizes and products the supplier no longer has stay on the site as "Нет в наличии".
all_products={};report=[]
def parse(text,key):
 m=re.search(r'\b'+key+r'\s*:\s*',text)
 if not m:return None
 value,error,pos=json5.parse(text[m.end():],consume_trailing=False)
 if error: raise ValueError(error[:100])
 return value
# IMPORT_HOSTS=kovry-opt.ru updates one supplier site; products of the other site are kept as they are.
HOSTS=[h for h in ['https://carpet.msk.ru','https://kovry-opt.ru'] if not os.environ.get('IMPORT_HOSTS') or urlparse(h).hostname in os.environ['IMPORT_HOSTS'].split(',')]
for host in HOSTS:
 session=requests.Session(); r=session.post(host+'/catalog/',data={'AUTH_FORM':'Y','TYPE':'AUTH','USER_LOGIN':login,'USER_PASSWORD':password},timeout=45);r.encoding='utf-8'
 if 'name="USER_PASSWORD"' in r.text:raise RuntimeError('Authentication failed: '+host)
 soup=BeautifulSoup(r.text,'html.parser')
 links={urljoin(host,a['href']).split('?')[0] for a in soup.select('a[href]') if re.match(r'^/catalog/[^/]+/[^/]+/$',a['href'])}
 # Include country roots: they contain collections not always expanded in the menu.
 links.update(urljoin(host,a['href']) for a in soup.select('a[href]') if re.match(r'^/catalog/[^/]+/$',a['href']))
 def get(url):
  for attempt in range(6):
   try:rr=session.get(url,timeout=60);time.sleep(1)
   except requests.RequestException:time.sleep(5*(attempt+1));continue  # dropped connection: wait and retry
   if rr.status_code==200:
    rr.encoding='utf-8'
    if 'name="USER_PASSWORD"' not in rr.text:return url,rr.text
   try:session.post(host+'/',data={'AUTH_FORM':'Y','TYPE':'AUTH','USER_LOGIN':login,'USER_PASSWORD':password},timeout=45);time.sleep(1)
   except requests.RequestException:time.sleep(5)
  raise RuntimeError('Supplier page unavailable: '+url+' HTTP '+str(rr.status_code))
 queue=[host+'/catalog/'+country+'/' for country in (['turtsiya'] if 'carpet.msk' in host else ['turtsiya','iran','kitay'])];seen=set();count=0
 while queue:
  batch=[u for u in queue if u not in seen];queue=[]
  with ThreadPoolExecutor(max_workers=1) as pool:
   for url,text in map(get,batch):
    seen.add(url);sp=BeautifulSoup(text,'html.parser')
    for a in sp.select('a[href]'):
     if False:
      link=urljoin(host,a['href'])
      if link not in seen:queue.append(link)
    for tag in sp.find_all('script'):
     js=tag.get_text()
     if 'items: [' not in js:continue
     items=parse(js,'items');props=parse(js,'skuProps') or {};pagination=parse(js,'pagination') or {}
     for n in range(2,1+(int(pagination.get('totalRecords',0))+99)//100):
      link=url.split('?')[0]+'?PAGEN_1='+str(n)
      if link not in seen:queue.append(link)
     for item in items:
      pid=urlparse(host).hostname.split('.')[0]+'-'+str(item['id'])
      pr={p['code']:p.get('value','') for p in item.get('props',[])}
      propdefs={str(p['ID']):p for arr in props.values() for p in arr}
      sizes=[]
      for variant in item.get('products',{}).values():
       values={}
       for k,v in variant.get('tree',{}).items():
        d=propdefs.get(k.replace('PROP_',''),{});values[d.get('CODE',k)]=d.get('VALUES',{}).get(str(v),{}).get('NAME',str(v))
       label=values.get('RAZMER') or values.get('SIZE') or variant.get('name') or 'Размер уточняется'
       shape=values.get('FORMA','');shape={'P':'прямоугольный','OV':'овальный','D':'ковровая дорожка','K':'круглый','KR':'круглый','KV':'квадратный'}.get(shape,shape);dm=re.search(r'(\d+(?:,\d+)?)x(\d+(?:,\d+)?)',str(values.get('RAZMER') or ''))
       if dm and dm[1]==dm[2] and shape in ('овальный','прямоугольный'):shape='круглый' if shape=='овальный' else 'квадратный'  # equal sides: round / square
       qty=variant.get('inStock')
       # Sold-out sizes stay on the site marked as such; the owner can override any status in the cabinet.
       stock='Нет в наличии' if qty is not None and float(qty or 0)<=0 else ('В наличии у поставщика' if float(qty or 0)>0 else 'Наличие уточняется')
       sizes.append({'label':str(label)+' м'+(' · '+str(shape) if shape else ''),'retailPrice':None,'stockStatus':stock,'supplierVariantId':str(variant['id'])})
      gallery=[]
      preview=item.get('preview') or {};src=preview.get('SRC')
      for photo in ([{'src':src}] if src else [])+item.get('gallery',[]):
       src=photo.get('src') or photo.get('SRC')
       if src and urljoin(host,src) not in [x['src'] for x in gallery]:gallery.append({'src':urljoin(host,src),'label':'Фото поставщика '+str(len(gallery)+1)})
      if not gallery:gallery=[{'src':'/assets/photo-unavailable.svg','label':'Фото поставщик не предоставил'}]
      country=pr.get('STRANA','Уточняется')
      all_products[pid]={'id':pid,'sku':item.get('vendorCode') or str(item['id']),'name':item['name'],'collection':pr.get('KOLLEKTSIYA',''),'category':'turkey' if country=='Турция' else 'iran' if country.lower()=='иран' else 'other','country':('Иран' if country.lower()=='иран' else country),'properties':pr,'supplier':urlparse(host).hostname,'sourceUrl':urljoin(host,item['url']),'shape':'См. выбранный размер','color':pr.get('KODTSVETA','См. фото'),'material':pr.get('MATERIAL','Уточняется'),'density':pr.get('PLOTNOST','Уточняется'),'pileHeight':pr.get('VYSOTA_VORSA','Уточняется'),'weight':'Уточняется','photos':gallery,'interiorSrc':None,'missingPhotos':['Дополнительные ракурсы и фото в интерьере уточняются у поставщика'],'sizes':sizes or [{'label':'Размер уточняется','retailPrice':None,'stockStatus':'Уточняется'}],'reviews':[]}
    Path('private').mkdir(exist_ok=True)
    Path('private/catalog-import-checkpoint.json').write_text(json.dumps(list(all_products.values()),ensure_ascii=False),encoding='utf-8')
    count+=1
    print(host,'pages',count,'products',len(all_products),flush=True)
  queue=list(dict.fromkeys(queue))
 report.append({'host':host,'pages':len(seen)})
all_products={k:v for k,v in all_products.items() if v['sizes']}
imported={urlparse(h).hostname for h in HOSTS}
# Guard BEFORE restoring old products: a supplier that silently returned an empty page must stop the
# import instead of marking the whole catalogue as sold out.
try:
 check_supplier_drops(previous, list(all_products.values()), imported)
except ImportDropError as exc:
 print('::error::'+str(exc));sys.exit(1)
# Products the supplier no longer lists are kept as "Нет в наличии" instead of disappearing.
for old in previous:
 if old['id'] not in all_products and old.get('supplier') not in imported:
  all_products[old['id']]=old;continue
 if old['id'] not in all_products:
  old['sizes']=[{**s,'stockStatus':'Нет в наличии'} for s in old['sizes']];all_products[old['id']]=old
if previous and len(all_products)<len(previous)*0.6:
 raise RuntimeError(f'Import looks incomplete: {len(all_products)} products vs {len(previous)} before; catalog left unchanged')
# Collections are counted from the supplier's own property; genuinely new arrivals are compared with the previous catalog.
from import_report import collection_stats, new_collections
stats, unassigned = collection_stats(list(all_products.values()))
fresh = new_collections(previous, list(all_products.values()))
Path('data/catalog.json').write_text(json.dumps(list(all_products.values()),ensure_ascii=False),encoding='utf-8')
Path('data/import-report.json').write_text(json.dumps({'sources':report,'products':len(all_products),'collections':len(stats),'withoutCollection':unassigned,'newCollections':fresh,'pricesIncluded':False,'importDate':datetime.date.today().isoformat()},ensure_ascii=False,indent=2),encoding='utf-8')
print('COMPLETE',len(all_products))
