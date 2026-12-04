const catalog=require('../data/catalog.json');const P=require('../assets/pricing.js');const {effectivePricing}=require('./catalog.js');const {db,configured}=require('../lib/db.cjs');
const escape=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Supplier photo proxy. kovry-opt.ru serves photos only to logged-in wholesale accounts, so the
// server logs in with SUPPLIER_LOGIN / SUPPLIER_PASSWORD (Vercel env, never sent to the browser),
// keeps the session cookie in memory and the CDN caches each photo for 30 days.
const IMG_HOSTS=new Set(['carpet.msk.ru','kovry-opt.ru']);
const sessions=new Map();
const WIDTHS=new Set([160,320,480,640,1080,1920]);
async function login(host){
 if(!process.env.SUPPLIER_LOGIN||!process.env.SUPPLIER_PASSWORD)return '';
 const body=new URLSearchParams({AUTH_FORM:'Y',TYPE:'AUTH',USER_LOGIN:process.env.SUPPLIER_LOGIN,USER_PASSWORD:process.env.SUPPLIER_PASSWORD});
 const r=await fetch('https://'+host+'/',{method:'POST',body,redirect:'manual',signal:AbortSignal.timeout(15000),headers:{'User-Agent':'Mozilla/5.0 (compatible; KilimCatalog/1.0)'}});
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
  if(!(r.headers.get('content-type')||'').startsWith('image/')){const cookie=await login(u.hostname);if(cookie)r=await upstream(u,cookie);}
  const type=r.headers.get('content-type')||'';
  if(!r.ok||!type.startsWith('image/')){res.setHeader('X-Upstream',r.status+' '+type.slice(0,30)+(process.env.SUPPLIER_LOGIN?'':' no-supplier-login'));res.statusCode=r.status===404?404:502;res.setHeader('Cache-Control','public, s-maxage=600');return res.end();}
  let body=Buffer.from(await r.arrayBuffer()),outType=type;
  // Supplier originals are 250–500 KB each: shrink to the width the page asked for (WebP), so a phone loads the catalogue several times faster.
  const w=Number(req.query.w);
  if(WIDTHS.has(w)){try{body=await require('sharp')(body).rotate().resize({width:w,withoutEnlargement:true}).webp({quality:78}).toBuffer();outType='image/webp';}catch{}}
  res.setHeader('Content-Type',outType);res.setHeader('Cache-Control','public, max-age=86400, s-maxage=2592000, stale-while-revalidate=86400');
  res.statusCode=200;return res.end(body);
 }catch(e){res.setHeader('X-Upstream','error '+String(e.cause?.code||e.name).slice(0,40));res.statusCode=504;return res.end();}
}
module.exports=async(req,res)=>{
 if(req.method!=='GET'&&req.method!=='HEAD'){res.statusCode=405;return res.end();}
 if(req.query?.img)return image(req,res);
 if(req.query?.sitemap||req.query?.landing){
  const seo=require('../lib/seo.cjs');let pool=null;if(configured()){try{pool=await db();}catch{}}
  const tg=String(process.env.MANAGER_TELEGRAM||'').replace(/^@/,''),contacts={phone:/^\+?[0-9 ()-]{10,20}$/.test(process.env.MANAGER_PHONE||'')?process.env.MANAGER_PHONE:null,telegram:/^[A-Za-z0-9_]{5,32}$/.test(tg)?tg:null};
  if(req.query.sitemap){res.setHeader('Content-Type','application/xml; charset=utf-8');res.setHeader('Cache-Control','public, s-maxage=3600');return res.end(await seo.sitemap(effectivePricing,pool));}
  const html=await seo.landing(String(req.query.landing),effectivePricing,pool,contacts);
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if(!html){res.statusCode=404;return res.end('<!doctype html><html lang="ru"><title>Раздел не найден — Kilim</title><h1>Раздел не найден</h1><a href="/">Открыть каталог</a></html>');}
  res.setHeader('Cache-Control','public, s-maxage=3600, stale-while-revalidate=86400');return res.end(html);
 }
 const p=catalog.find(x=>x.id===req.query?.id);res.setHeader('Content-Type','text/html; charset=utf-8');res.setHeader('Cache-Control','no-store');
 if(!p){res.statusCode=404;return res.end('<!doctype html><html lang="ru"><title>Ковёр не найден — Kilim</title><h1>Ковёр не найден</h1><a href="/">Открыть каталог</a></html>');}
 let edit={};if(configured()){try{edit=(await(await db()).query('SELECT content FROM mirazh_publications WHERE product_id=$1',[p.id])).rows[0]?.content||{};}catch{res.statusCode=503;return res.end('Карточка временно недоступна. Повторите позже.');}}
 let row=null;try{row=P.table(await effectivePricing(configured()?await db():null)).get(P.key(p.collection))||null;}catch{}
 const priced=p.sizes.map(x=>({label:P.perMeter(x.label)?'Ковровая дорожка шириной '+String(x.label).split('x')[0]+' м, цена за пог. м':x.label,price:row?P.sizePrice(x.label,row.pricePerM2):null})),prices=priced.map(x=>x.price).filter(Boolean),rub=n=>Number(n).toLocaleString('ru-RU')+' ₽';
 const base=process.env.SITE_URL||'https://uzor-doma.vercel.app',url=base+'/catalog/'+p.id+'/';
 const name=edit.title||p.name,description=edit.description||`${p.name}. ${p.country}. Материал: ${p.material}. Стоимость и наличие подтверждаются перед заказом.`,seoTitle=edit.seoTitle||`${name} — купить ${p.country==='Иран'?'иранский':p.country==='Китай'?'китайский':'турецкий'} ковёр${prices.length?' от '+rub(Math.min(...prices)):''} | Kilim`,seoDescription=edit.seoDescription||`${p.name} (${p.collection}, ${p.country}). ${prices.length?'Цены от '+rub(Math.min(...prices))+'. ':''}${p.sizes.length} размеров. Доставка по Москве и всей России. Наличие подтверждает владелец магазина.`;
 let reviews=[];try{reviews=(await require('../lib/reviews.cjs').list()).filter(r=>r.productId===p.id);}catch{}
 const schema={'@context':'https://schema.org','@type':'Product',name,sku:p.sku,image:p.photos.filter(x=>!x.src.startsWith('/assets/')).map(x=>x.src),description,material:p.material,url,...(prices.length?{offers:{'@type':'AggregateOffer',priceCurrency:'RUB',lowPrice:Math.min(...prices),highPrice:Math.max(...prices),offerCount:prices.length}}:{})};
 const html=`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(seoTitle)}</title><meta name="description" content="${escape(seoDescription)}"><link rel="canonical" href="${escape(url)}"><meta property="og:title" content="${escape(seoTitle)}"><meta property="og:description" content="${escape(seoDescription)}"><meta property="og:type" content="product"><meta property="og:url" content="${escape(url)}"><meta property="og:image" content="${escape(new URL(p.photos[0].src,base).href)}"><style>body{font:16px/1.6 system-ui;background:#f8f5ef;color:#30231e;max-width:1120px;margin:auto;padding:24px}h1{font:clamp(28px,5vw,48px)/1.15 Georgia}a{color:inherit}nav{margin-bottom:28px}.gallery{display:flex;gap:16px;overflow-x:auto;scroll-snap-type:x mandatory}.gallery img{object-fit:contain;max-width:100%;width:480px;max-height:650px;scroll-snap-align:start}.button{display:inline-block;background:#30231e;color:#f6e4b8;padding:14px 22px;border-radius:10px;text-decoration:none;margin:16px 0}.sizes{display:flex;flex-wrap:wrap;gap:8px;padding:0;list-style:none}.sizes li{padding:7px 12px;background:#eee7dc;border-radius:8px}p{max-width:76ch}.description{white-space:pre-line}</style><link rel="stylesheet" href="/assets/reviews.css"><script src="/assets/reviews.js" defer></script></head><body><nav><a href="/">Kilim</a> / <a href="/catalog/">Каталог</a> / ${escape(p.collection)}</nav><h1>${escape(name)}</h1><p>${escape(p.country)} · ${escape(p.material)} · Артикул ${escape(p.sku)}</p><div class="gallery">${p.photos.map((x,i)=>`<img ${i?'loading="lazy"':''} src="${escape(x.src)}" alt="${escape(name)} — ${escape(x.label)}">`).join('')}</div><p class="description">${escape(description)}</p><h2>Размеры и формы</h2><ul class="sizes">${priced.map(x=>`<li>${escape(x.label)}${x.price?' — '+rub(x.price):''}</li>`).join('')}</ul><p>${row?'Цена за м²: '+rub(row.pricePerM2)+'. Цена размера = площадь × цена за м².':'Стоимость уточняется.'} Наличие необходимо подтвердить у поставщика.</p><a class="button" href="/?product=${encodeURIComponent(p.id)}#catalog">Выбрать размер и открыть карточку</a><p><a href="https://t.me/Kemal_Mark_X?text=${encodeURIComponent(`Здравствуйте, Кемал! Вопрос по ковру ${name} (арт. ${p.sku}): ${url}`)}" target="_blank" rel="noopener noreferrer">Спросить Кемала в Telegram</a></p><h2>Доставка и условия</h2><p>Москва и Россия. Способ доставки, срок и стоимость согласовываются до заказа. Примерка на дому не предоставляется.</p><p>Используются фотографии поставщика. Если ракурс в интерьере отсутствует, он не подменяется изображением другого ковра.</p><section><h2>Отзывы об этом ковре</h2>${reviews.length?reviews.map(require('../lib/review-page.cjs').card).join(''):'<p>Отзывов об этом ковре пока нет.</p>'}<a href="/reviews">Все отзывы о магазине</a></section><script type="application/ld+json">${JSON.stringify(schema).replace(/</g,'\\u003c')}</script></body></html>`;
 res.statusCode=200;res.end(req.method==='HEAD'?'':html);
};
