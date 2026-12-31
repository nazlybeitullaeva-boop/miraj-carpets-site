const {current,availability}=require('../lib/current-catalog.cjs');const P=require('../assets/pricing.js');const {effectivePricing}=require('./catalog.js');const {db,configured}=require('../lib/db.cjs');
const escape=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Русское склонение: 1 размер, 4 размера, 12 размеров (нужно и в описании, и в SEO-тексте).
const plural=(n,one,few,many)=>{const a=Math.abs(n)%100,b=a%10;return a>10&&a<20?many:b===1?one:b>=2&&b<=4?few:many};
// Supplier photo proxy. kovry-opt.ru serves photos only to logged-in wholesale accounts, so the
// server logs in with SUPPLIER_LOGIN / SUPPLIER_PASSWORD (env, never sent to the browser),
// keeps the session cookie in memory and caches each photo for 30 days.
const IMG_HOSTS=new Set(['carpet.msk.ru','kovry-opt.ru']);
const sessions=new Map(), logins=new Map();
const WIDTHS=new Set([160,320,480,640,1080,1920]);
async function login(host){
 if(logins.has(host))return logins.get(host);
 const promise=performLogin(host).finally(()=>logins.delete(host));logins.set(host,promise);return promise;
}
async function performLogin(host){
 if(!process.env.SUPPLIER_LOGIN||!process.env.SUPPLIER_PASSWORD)return '';
 const body=new URLSearchParams({AUTH_FORM:'Y',TYPE:'AUTH',USER_LOGIN:process.env.SUPPLIER_LOGIN,USER_PASSWORD:process.env.SUPPLIER_PASSWORD});
 const r=await fetch('https://'+host+'/catalog/',{method:'POST',body,redirect:'manual',signal:AbortSignal.timeout(15000),headers:{'User-Agent':'Mozilla/5.0 (compatible; KilimCatalog/1.0)'}});
 const cookie=(r.headers.getSetCookie?.()||[]).map(c=>c.split(';')[0]).join('; ');
 sessions.set(host,cookie);return cookie;
}
async function upstream(u,cookie){
 return fetch(u,{signal:AbortSignal.timeout(15000),headers:{'User-Agent':'Mozilla/5.0 (compatible; KilimCatalog/1.0)','Accept':'image/*',...(cookie?{Cookie:cookie}:{})}});
}
async function image(req,res){
 let u;try{u=new URL(String(req.query.img));}catch{res.statusCode=400;return res.end();}
 if(u.protocol!=='https:'||!IMG_HOSTS.has(u.hostname)||!/^\/upload\/[\w./-]+\.(jpe?g|png|webp)$/i.test(u.pathname)){res.statusCode=400;return res.end();}
 try{
  let r=await upstream(u,sessions.get(u.hostname));
  if(!r.ok||!(r.headers.get('content-type')||'').startsWith('image/')){const cookie=await login(u.hostname);if(cookie)r=await upstream(u,cookie);}
  const type=r.headers.get('content-type')||'';
  if(!r.ok||!type.startsWith('image/')){res.setHeader('X-Upstream',r.status+' '+type.slice(0,30)+(process.env.SUPPLIER_LOGIN?'':' no-supplier-login'));res.statusCode=r.status===404?404:502;res.setHeader('Cache-Control','no-store');return res.end();}
  let body=Buffer.from(await r.arrayBuffer()),outType=type;
  const w=Number(req.query.w);
  try {
   const decoded=require('sharp')(body,{failOn:'error',limitInputPixels:40000000}).rotate();
   if(WIDTHS.has(w))decoded.resize({width:w,withoutEnlargement:true});
   const jpeg=String(req.headers?.accept||'').includes('image/webp')===false;
   body=await (jpeg?decoded.jpeg({quality:82}):decoded.webp({quality:78})).toBuffer();
   outType=jpeg?'image/jpeg':'image/webp';
  }catch{res.setHeader('Cache-Control','no-store');res.statusCode=502;return res.end();}
  res.setHeader('Vary','Accept');
  res.setHeader('Content-Type',outType);res.setHeader('Cache-Control','public, max-age=86400, s-maxage=2592000, stale-while-revalidate=86400');
  res.statusCode=200;return res.end(body);
 }catch(e){res.setHeader('X-Upstream','error '+String(e.cause?.code||e.name).slice(0,40));res.statusCode=504;return res.end();}
}
module.exports=async(req,res)=>{
 if(req.method!=='GET'&&req.method!=='HEAD'){res.statusCode=405;return res.end();}
 if(req.query?.img)return image(req,res);
 if(req.query?.sitemap||req.query?.landing||req.query?.llms||req.query?.journal){
  const seo=require('../lib/seo.cjs');let pool=null;if(configured()){try{pool=await db();}catch{}}
  const tg=String(process.env.MANAGER_TELEGRAM||'').replace(/^@/,''),contacts={phone:/^\+?[0-9 ()-]{10,20}$/.test(process.env.MANAGER_PHONE||'')?process.env.MANAGER_PHONE:null,telegram:/^[A-Za-z0-9_]{5,32}$/.test(tg)?tg:null};
  if(req.query.llms){res.setHeader('Content-Type','text/plain; charset=utf-8');res.setHeader('Cache-Control','public, max-age=3600, s-maxage=3600');return res.end(await seo.llmsTxt(effectivePricing,pool,req.query.llms==='full'));}
  if(req.query.sitemap){res.setHeader('Content-Type','application/xml; charset=utf-8');res.setHeader('Cache-Control','public, max-age=1800, s-maxage=3600');return res.end(await seo.sitemap(effectivePricing,pool));}
  if(req.query.journal){
   // Журнал KILIM, RSS, ключ IndexNow и страница бренда /o-kilim/ (lib/journal.cjs).
   const out=await require('../lib/journal.cjs').route({effectivePricing,pool,contacts},{journal:String(req.query.journal),q:req.query.q,preview:req.query.preview});
   if(!out){res.statusCode=404;res.setHeader('Content-Type','text/html; charset=utf-8');res.setHeader('Cache-Control','no-store');return res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="robots" content="noindex"><title>Страница не найдена — KILIM</title><h1>Страница не найдена</h1><p><a href="/journal/">Журнал KILIM</a> · <a href="/">Каталог ковров</a></p></html>');}
   res.statusCode=out.status;res.setHeader('Content-Type',out.type);res.setHeader('Cache-Control',out.cache);return res.end(out.body);
  }
  const html=await seo.landing(String(req.query.landing),effectivePricing,pool,contacts);
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if(!html){res.statusCode=404;return res.end('<!doctype html><html lang="ru"><title>Раздел не найден — Kilim</title><h1>Раздел не найден</h1><a href="/">Открыть каталог</a></html>');}
  res.setHeader('Cache-Control','public, max-age=600, s-maxage=3600, stale-while-revalidate=86400');return res.end(html);
 }
 const p=current().find(x=>x.id===req.query?.id);res.setHeader('Content-Type','text/html; charset=utf-8');
 if(!p){res.statusCode=404;res.setHeader('Cache-Control','no-store');return res.end('<!doctype html><html lang="ru"><title>Ковёр не найден — Kilim</title><h1>Ковёр не найден</h1><a href="/">Открыть каталог</a></html>');}
 res.setHeader('Cache-Control','no-cache, must-revalidate');
 let edit={};if(configured()){try{edit=(await(await db()).query('SELECT content FROM mirazh_publications WHERE product_id=$1',[p.id])).rows[0]?.content||{};}catch{res.statusCode=503;return res.end('Карточка временно недоступна. Повторите позже.');}}
 let row=null;try{row=P.table(await effectivePricing(configured()?await db():null)).get(P.key(p.collection))||null;}catch{}
 const priced=p.sizes.map(x=>({availability:availability(x),label:P.perMeter(x.label)?'Ковровая дорожка шириной '+String(x.label).split('x')[0]+' м, цена за пог. м':x.label,price:row?P.sizePrice(x.label,row.pricePerM2):null})),prices=priced.map(x=>x.price).filter(Boolean),rub=n=>Number(n).toLocaleString('ru-RU')+' ₽';
 const base=(process.env.SITE_URL||'https://kilim.site').replace(/\/$/,''),url=base+'/catalog/'+p.id+'/';
 const seo=require('../lib/seo.cjs'),cSlug=seo.colSlug(p.collection);
 const countrySlug=p.country==='Иран'?'iranskie-kovry':p.country==='Китай'?'kitajskie-kovry':'tureckie-kovry';
 const countryAdj=p.country==='Иран'?'иранский':p.country==='Китай'?'китайский':'турецкий';
 // Только настоящие фото этого ковра и максимум один реальный интерьер из хранилища владельца
 // после сверки с оригиналом. Старый шаблонный манифест с пятью
 // коллажами «комнат» не используется: это не интерьеры этого ковра.
 let interior=null;
 if(configured()){try{
  const ph=await(await db()).query("SELECT id,interior_size FROM mirazh_photos WHERE product_id=$1 AND label = 'Интерьер: проверено' ORDER BY position,created_at DESC LIMIT 1",[p.id]);
  if(ph.rows[0]&&p.sizes.some(size=>size.label===ph.rows[0].interior_size))interior={src:'/api/catalog?photo='+encodeURIComponent(ph.rows[0].id),label:'В интерьере',size:ph.rows[0].interior_size,isInterior:true};
 }catch{}}
 const seenPh=new Set(),raw=[...(p.photos||[]),...(interior?[interior]:[])].filter(x=>{if(!x||!x.src||seenPh.has(x.src))return false;seenPh.add(x.src);return true;});
 // Кабинет поставщика не отдаёт фото анонимно: при серверном логине идём через авторизованный прокси.
 const canProxy=true;
 const gallery=raw.map(x=>canProxy&&/^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(x.src)?{...x,src:'/api/product?img='+encodeURIComponent(x.src)+'&w=1080'}:x);
 const interiorText=interior?' и фото ковра в интерьере':'';
 const name=edit.title||p.name,description=edit.description||`${p.name} — ${countryAdj} ковёр коллекции ${p.collection}. Материал: ${p.material}. В каталоге ${p.sizes.length} ${plural(p.sizes.length,'размер','размера','размеров')}${interiorText} и виртуальная примерка в вашей комнате по фото. Доставка по Москве и всей России.`;
 const seoTitle=edit.seoTitle||`${name} — купить ${countryAdj} ковёр ${p.collection}${prices.length?' от '+rub(Math.min(...prices)):''} | Kilim`;
 const seoDescription=edit.seoDescription||`${p.name} (${p.collection}, ${p.country}). ${prices.length?'Цены от '+rub(Math.min(...prices))+'. ':''}${p.sizes.length} ${plural(p.sizes.length,'размер','размера','размеров')}${interiorText}, виртуальная примерка по фото. Доставка по Москве и России.`;
 let reviews=[];try{reviews=(await require('../lib/reviews.cjs').list()).filter(r=>r.productId===p.id);}catch{}
 const rated=reviews.filter(r=>Number(r.rating)>0);
 const avgRating=rated.length?Number((rated.reduce((s,r)=>s+Number(r.rating),0)/rated.length).toFixed(1)):null;
 const offers=priced.filter(x=>x.price>0).map(x=>({
   '@type':'Offer',name:x.label,url,price:x.price,priceCurrency:'RUB',availability:x.availability,
   seller:{'@id':base+'/#organization', '@type':'OnlineStore',name:'Kilim'}
 }));
 const productSchema={'@context':'https://schema.org','@type':'Product',name,sku:p.sku,category:`Ковры / ${p.country} / ${p.collection}`,countryOfOrigin:p.country,image:gallery.filter(x=>!x.src.includes('photo-unavailable')).map(x=>new URL(x.src,base).href),description,material:p.material,url,...(offers.length?{offers}:{}),...(avgRating?{aggregateRating:{'@type':'AggregateRating',ratingValue:avgRating,reviewCount:rated.length}}:{})};
 const crumbSchema={'@context':'https://schema.org','@type':'BreadcrumbList',itemListElement:[{ '@type':'ListItem',position:1,name:'Kilim',item:base+'/'},{ '@type':'ListItem',position:2,name:'Коллекции',item:base+'/kovry/kollekcii/'},{ '@type':'ListItem',position:3,name:p.collection,item:base+'/kovry/'+cSlug+'/'},{ '@type':'ListItem',position:4,name,item:url}]};
 const heroOg=gallery[0]||p.photos[0]||{src:'/assets/og-cover.jpg'};
 const html=`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${escape(seoTitle)}</title><meta name="description" content="${escape(seoDescription)}"><link rel="canonical" href="${escape(url)}"><meta name="robots" content="index, follow, max-image-preview:large"><link rel="icon" href="/favicon.ico?v=2">${require('../lib/seo-head.cjs').html()}<meta property="og:site_name" content="Kilim"><meta property="og:locale" content="ru_RU"><meta property="og:title" content="${escape(seoTitle)}"><meta property="og:description" content="${escape(seoDescription)}"><meta property="og:type" content="product"><meta property="og:url" content="${escape(url)}"><meta property="og:image" content="${escape(new URL(heroOg.src,base).href)}"><meta name="twitter:card" content="summary_large_image"><style>body{font:16px/1.6 Inter,system-ui,sans-serif;background:#FAF7F2;color:#1C1614;max-width:1120px;margin:auto;padding:20px 18px 40px}h1{font:400 clamp(26px,4.5vw,44px)/1.14 Georgia,serif;margin:8px 0 10px}h2{font:400 22px/1.2 Georgia,serif;margin:26px 0 10px}a{color:inherit}nav{font-size:13px;color:#7A6E66;margin-bottom:16px}nav a{text-decoration:none;border-bottom:1px solid rgba(154,124,62,.35)}.gallery{display:flex;gap:14px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:6px}.gallery img{object-fit:contain;max-width:100%;width:440px;height:520px;background:#FFF;border:1px solid #ECE5D8;border-radius:12px;scroll-snap-align:start;flex-shrink:0}.button{display:inline-block;background:#1C1614;color:#EFE4CE;padding:13px 22px;border-radius:10px;text-decoration:none;margin:12px 10px 12px 0;font-size:14px;font-weight:500}.button.sec{background:#FFFDF9;color:#1C1614;border:1px solid #D8CCB4}.sizes{display:flex;flex-wrap:wrap;gap:8px;padding:0;list-style:none}.sizes li{padding:8px 13px;background:#FFF;border:1px solid #ECE5D8;border-radius:8px;font-size:14px}p{max-width:74ch;color:#3A312C}.description{white-space:pre-line}.links{margin-top:26px;padding-top:16px;border-top:1px solid #E5DCCB;font-size:13px;color:#6E645C}.links a{text-decoration:none;border-bottom:1px solid rgba(154,124,62,.35)}</style><link rel="stylesheet" href="/assets/reviews.css"><link rel="stylesheet" href="/assets/theme.css"><script>(function(){try{var s=localStorage.getItem('kilim-theme');var t=(s==='dark'||s==='light')?s:(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');document.documentElement.dataset.theme=t;}catch(e){}})();</script><script src="/assets/theme.js" defer></script><script src="/assets/reviews.js" defer></script></head><body><nav aria-label="Хлебные крошки"><a href="/">Kilim</a> / <a href="/kovry/${countrySlug}/">${escape(p.country)}</a> / <a href="/kovry/${cSlug}/">${escape(p.collection)}</a> / <span>${escape(name)}</span></nav><h1>${escape(name)}</h1><p>${escape(p.country)} · Коллекция <a href="/kovry/${cSlug}/">${escape(p.collection)}</a> · ${escape(p.material)} · Артикул ${escape(p.sku)}</p><section><h2>Основные фотографии</h2><div class="gallery" data-product-gallery>${gallery.filter(x=>!x.isInterior&&!x.src.includes("photo-unavailable")).map((x,i)=>`<img ${i?'loading="lazy" decoding="async"':'fetchpriority="high" decoding="async"'} width="440" height="520" src="${escape(x.src)}" alt="${escape(`${name} — ${countryAdj} ковёр ${p.collection}, ${x.label||'фото '+(i+1)}`)}">`).join('') || '<img width="440" height="520" src="/assets/photo-unavailable.svg" alt="Фото уточняется">'}</div></section>${interior?`<section><h2>В интерьере</h2><div class="gallery"><img loading="lazy" decoding="async" width="440" height="520" src="${escape(interior.src)}" alt="${escape(name)} в интерьере"></div><p>${escape(interior.size)} · AI-визуализация</p></section>`:''}<p class="description">${escape(description)}</p><h2>Размеры и цены</h2><ul class="sizes">${priced.map(x=>`<li>${escape(x.label)}${x.availability ? (x.availability.endsWith('/InStock') ? ' · В наличии' : ' · Нет в наличии') : ' · Наличие уточняется'}${x.price?' — <strong>'+rub(x.price)+'</strong>':''}</li>`).join('')}</ul><p>${row?'Цена за м²: <strong>'+rub(row.pricePerM2)+'</strong>. Цена размера = площадь × цена за м².':'Стоимость уточняется.'} Наличие подтверждает владелец магазина перед заказом.</p><a class="button" href="/?product=${encodeURIComponent(p.id)}#catalog">Примерить в комнате и оформить заказ</a><a class="button sec" href="https://t.me/Kemal_Mark_X?text=${encodeURIComponent(`Здравствуйте! Вопрос по ковру ${name} (арт. ${p.sku}): ${url}`)}" target="_blank" rel="noopener noreferrer">Спросить консультанта в Telegram</a><h2>Доставка и условия</h2><p>Доставка курьером по Москве и МО, отправка по всей России (СДЭК, ПЭК, Деловые Линии, Почта России). Способ доставки, срок и оплата согласуются до подтверждения заказа. Выездной примерки на дому нет — используйте бесплатную виртуальную примерку по фото комнаты в карточке товара.</p><section><h2>Отзывы покупателей</h2>${reviews.length?reviews.map(require('../lib/review-page.cjs').card).join(''):'<p>Отзывов об этом ковре пока нет — вы можете оставить первый после покупки.</p>'}<a href="/reviews">Все отзывы о магазине Kilim</a></section><div class="links">Смотрите также: <a href="/kovry/${cSlug}/">Все ковры ${escape(p.collection)}</a> · <a href="/kovry/${countrySlug}/">${p.country==='Иран'?'Иранские':p.country==='Китай'?'Китайские':'Турецкие'} ковры</a> · <a href="/kovry/kovry-v-gostinuyu/">Ковры в гостиную</a> · <a href="/kovry/kovry-200x300/">Ковры 200×300</a> · <a href="/kovry/kollekcii/">Все коллекции</a></div><script type="application/ld+json">${JSON.stringify([productSchema,crumbSchema]).replace(/</g,'\\u003c')}</script><script src="/assets/product-gallery.js?v=20261231" defer></script></body></html>`;
 res.statusCode=200;res.end(req.method==='HEAD'?'':html);
};
