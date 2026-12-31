// Public catalog extras (published texts, effective price list, manager contacts) and owner price editing.
const {randomUUID}=require('node:crypto');
const {db,tx,configured}=require('../lib/db.cjs');
const a=require('../lib/auth.cjs');
const defaults=require('../data/pricing.json');
const P=require('../assets/pricing.js');
const leads=require('../lib/leads.cjs');
const stock=require('../lib/stock.cjs');
const crm=require('../lib/crm.cjs');
const ai=require('../lib/ai.cjs');
const sales=require('../lib/sales.cjs');
const telegram=require('../lib/telegram.cjs');
const waitlist=require('../lib/waitlist.cjs');
const {notify,deliver}=require('../lib/notify.cjs');
const {paymentConfig}=require('../lib/payments/config.cjs');
const SITE=(process.env.SITE_URL||'https://kilim.site').replace(/\/$/,'');
const room=require('../lib/room-preview.cjs');const cm=require('../lib/chatmedia.cjs');
// Room preview limits: shared through the database; per server instance when no database is connected (local stand).
const roomHits=new Map();
async function roomLimit(bucket,max){
  if(configured())return a.limit(bucket,max);
  const now=Date.now(),e=roomHits.get(bucket);
  if(!e||e.expires<now){roomHits.set(bucket,{count:1,expires:now+15*60000});return;}
  if(++e.count>max)throw a.fail(429,'Слишком много попыток. Повторите через 15 минут.');
}
const clientIp=req=>String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0].trim();

// Supplier photo hosts the site can show: kovry-opt.ru serves photos only after the server logs in.
function photoAccess(){return {'kovry-opt.ru':true,'carpet.msk.ru':true};}
const customerAssistantEnabled=()=>process.env.CRM_ENABLED!=='0'&&process.env.CUSTOMER_ASSISTANT==='1';
function contacts(){
  const assistantEnabled=customerAssistantEnabled();
  const tg=String(process.env.MANAGER_TELEGRAM||'').replace(/^@/,'');
  const mg=String(process.env.AI_MANAGER_TELEGRAM||'').replace(/^@/,'');
  // AI manager's Telegram by phone number (business account without a public username): t.me/+79780000000.
  const mp=String(process.env.AI_MANAGER_PHONE||'').replace(/[^0-9]/g,'').replace(/^8(?=\d{10}$)/,'7');
  const manager=assistantEnabled&&/^[A-Za-z0-9_]{5,32}$/.test(mg)?mg:null,telegram=/^[A-Za-z0-9_]{5,32}$/.test(tg)?tg:'Kemal_Mark_X',managerPhone=assistantEnabled&&/^\d{10,15}$/.test(mp)?mp:null;
  // One ready link to the chat where buyers write: AI manager by username, then by phone, then the shop's own Telegram.
  const chat=manager?'https://t.me/'+manager:managerPhone?'https://t.me/+'+managerPhone:telegram?'https://t.me/'+telegram:null;
  return {manager,managerPhone,telegram,ownerTelegram:telegram,chat,assistantEnabled,phone:/^\+?[0-9 ()-]{10,20}$/.test(process.env.MANAGER_PHONE||'')?process.env.MANAGER_PHONE:'+7 978 798-13-05'};
}
async function botName(p){try{return (await p.query("SELECT value FROM mirazh_settings WHERE key='tg-bot'")).rows[0]?.value?.username||null;}catch{return null;}}
// Everything the consultant, the bot and the back-in-stock check need, for one request.
async function context(p){
  const pricing=await effectivePricing(p),pub=await stock.publicData(p);
  const note=async n=>{await notify(p,n);try{await deliver(p);}catch{}};
  // Live data for the ИИ-менеджер: owner photos and videos per product, and the owner's sales rules (discounts, options, notes).
  return {pool:p,contacts:contacts(),effectivePricing:()=>Promise.resolve(pricing),stock:pub.stock,photos:pub.photos,videos:pub.videos,rules:await sales.loadRules(p),limit:a.limit,siteUrl:SITE,
    // Перед оформлением заказа — свежая проверка наличия и количества у поставщика,
    // не дожидаясь ежедневного обхода: своя база, при сомнении — живая карточка кабинета.
    createLead:async body=>{
      if(String(body&&body.kind||'')==='order'&&Array.isArray(body.items)&&body.items.length){
        const g=await require('../lib/stock-gate.cjs').checkOrder({pool:p,items:body.items,catalog:require('../data/catalog.json')});
        if(!g.ok){
          const b=g.blocked[0]||{};
          const text=b.reason==='qty'
            ? 'Сейчас у поставщика '+b.have+' шт. в размере '+b.size+', а нужно '+b.want+'. Подтвердим частями или предложим другой размер.'
            : 'Этого размера сейчас нет у поставщика: '+g.blocked.map(x=>x.size).filter(Boolean).join(', ')+'. Выберите другой размер — подберём похожий.';
          throw Object.assign(new Error(text),{stockBlocked:true,gate:g});
        }
        if(g.pending&&g.pending.length)body.stockPending=true;
      }
      return leads.create(p,body,pricing);
    },notify:note,send:(chat,text)=>telegram.send(chat,text)};
}
async function backInStock(p){try{const c=await context(p);return await waitlist.check(p,{notify:c.notify,send:telegram.configured()?c.send:null});}catch{return null;}}
// Defaults from the owner's price list, overridden by prices the owner saved in the cabinet.
async function effectivePricing(p){
  const out={note:defaults.note,collections:JSON.parse(JSON.stringify(defaults.collections))};
  if(!p)return out;
  const row=(await p.query("SELECT value FROM mirazh_settings WHERE key='pricing'")).rows[0];
  for(const [name,v] of Object.entries(row?.value||{})){
    const k=Object.keys(out.collections).find(n=>P.key(n)===P.key(name))||name;
    out.collections[k]={...(out.collections[k]||{country:v.country||''}),...v};
  }
  return out;
}
function validate(b){
  const name=String(b.collection||'').trim().toUpperCase();
  if(!/^[A-Z0-9 ()\-]{2,40}$/.test(name))throw a.fail(400,'Укажите название коллекции латиницей');
  const price=Number(b.pricePerM2);
  if(!Number.isFinite(price)||price<100||price>1000000)throw a.fail(400,'Цена за м² — от 100 до 1 000 000 ₽');
  const country=['Турция','Иран','Китай'].includes(b.country)?b.country:undefined;
  const design=P.DESIGN_LIST.includes(b.design)?b.design:undefined;
  return {name,value:{pricePerM2:Math.round(price),hidden:b.hidden===true,sale:b.sale===true,...(country?{country}:{}),...(design?{design}:{})}};
}

module.exports=async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if(req.query&&req.query.hook==='telegram'){// Telegram webhook: verified by the secret header; retry failures so the durable inbox can resume.
    if(process.env.CRM_ENABLED==='0')return res.json({ok:true});
    if(req.method!=='POST'||!telegram.verify(req))return res.status(401).json({ok:false});
    try{if(configured()){const p=await db();await telegram.handle(req.body||{},{...await context(p),customerAssistant:customerAssistantEnabled(),oidc:String(req.headers['x-vercel-oidc-token']||'')});}}catch(e){console.error('telegram',e&&e.retryable?'retryable':'request-failed');return res.status(503).json({ok:false});}
    return res.json({ok:true});
  }
  try{
    if(req.method==='GET'){
      if(req.query&&req.query.reviews){return res.json({reviews:configured()?await require('../lib/feedback.cjs').published(await db(),String(req.query.reviews).slice(0,120)):[]});}
      if(req.query&&req.query.order){// buyer's own order page (private link)
        if(process.env.CRM_ENABLED==='0')return res.status(410).json({error:'Уточните статус заказа у консультанта.',contacts:contacts()});
        if(!configured())return res.status(404).json({error:'Заказ не найден'});
        try{return res.json({order:await crm.orderByToken(await db(),req.query.order),contacts:contacts()});}catch(e){return res.status(e.status||503).json({error:e.status?e.message:'Сервис временно недоступен'});}
      }
      if(req.query&&req.query.photo){// owner's uploaded photo
        if(!configured())return res.status(404).end();
        const ph=await stock.photo(await db(),req.query.photo);if(!ph)return res.status(404).end();
        res.setHeader('Content-Type',ph.mime);res.setHeader('Cache-Control','public, max-age=86400, s-maxage=31536000, immutable');res.setHeader('X-Content-Type-Options','nosniff');
        return res.end(Buffer.from(ph.data,'base64'));
      }
      if(!configured())return res.json({publications:[],pricing:await effectivePricing(null),contacts:contacts(),photoAccess:photoAccess(),stock:{},manual:[],photos:{},roomPreview:room.enabled()});
      const p=await db();
      if(customerAssistantEnabled())await telegram.ensure(p,SITE);
      const r=await p.query('SELECT product_id,content FROM mirazh_publications');
      let hits=[];if(process.env.CRM_ENABLED!=='0'){try{hits=await crm.hits(p);}catch{}}
      return res.json({publications:r.rows,pricing:await effectivePricing(p),contacts:{...contacts(),bot:customerAssistantEnabled()?await botName(p):null},hits,photoAccess:photoAccess(),...await stock.publicData(p),roomPreview:room.enabled()});
    }
    if(req.method!=='POST')throw a.fail(405,'Метод не поддерживается');
    a.safeRequest(req);const body=req.body||{};
    if(process.env.CRM_ENABLED==='0'&&['lead','chat','chat-poll','track','restock-subscribe','feedback-submit','feedback-withdraw'].includes(body.action))return res.status(410).json({error:'Напишите консультанту в Telegram.',contacts:contacts()});
    // Public forms carry a few short fields: a huge body is junk, not a request (owner photo uploads are not limited here).
    const media=body.action==='chat'&&(body.photos!=null||body.voice!=null);// photos / voice message: up to the platform's 4.5 MB body
    if(['lead','chat','chat-poll','track'].includes(body.action)&&Number(req.headers['content-length']||JSON.stringify(body).length)>(media?4500000:32768))throw a.fail(413,media?'Файлы слишком большие — отправьте меньше фото или голосовое покороче':'Слишком длинное сообщение');
    if(['feedback-submit','feedback-withdraw'].includes(body.action)){
      if(JSON.stringify(body).length>12000)throw a.fail(413,'Слишком большой запрос');
      await a.limit('feedback:'+clientIp(req),20,60);
      let result;await tx(async p=>{const f=require('../lib/feedback.cjs');result=body.action==='feedback-submit'?await f.submit(p,body):await f.withdraw(p,body);});
      return res.json(result);
    }
    if(body.action==='lead'){// public: storefront request for the owner
      if(!configured())throw a.fail(503,'Приём заявок временно недоступен');
      const ip=String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0].trim();
      // Bots fill the hidden "website" field: answer as if accepted, store nothing.
      if(body.website)return res.json({ok:true,number:'З-'+new Date().toISOString().slice(2,10).replace(/-/g,'')+'-'+String(1000+Math.floor(Math.random()*9000))});
      await a.limit('lead-ip:'+ip,20);const phone=String(body.phone||'').replace(/\D/g,'');if(phone.length>=10)await a.limit('lead-phone:'+phone.slice(-10),10);const p=await db();
      // Последняя проверка наличия перед обещанием товара: своя база, при сомнении — карточка поставщика.
      if(String(body.kind||'')==='order'&&Array.isArray(body.items)&&body.items.length){
        const gate=await require('../lib/stock-gate.cjs').checkOrder({pool:p,items:body.items,catalog:require('../data/catalog.json')});
        if(!gate.ok){
          const b=gate.blocked[0]||{};
          const text=b.reason==='qty'
            ? 'Сейчас у поставщика '+b.have+' шт. в размере '+b.size+', а нужно '+b.want+'. Подтвердим частями или предложим другой размер.'
            : 'Этого размера сейчас нет у поставщика: '+gate.blocked.map(x=>x.size).filter(Boolean).join(', ')+'. Выберите другой размер или напишите консультанту — подберём похожий.';
          throw a.fail(409,text);
        }
        if(gate.pending&&gate.pending.length)body.stockPending=true;
      }
      return res.json({ok:true,...await leads.create(p,body,await effectivePricing(p))});
    }
    if(body.action==='room-preview'){// public: «Примерить в моей комнате» — the buyer's room photo with the chosen carpet (photo is not stored)
      if(!room.enabled())throw a.fail(503,'Примерка в комнате скоро будет доступна.');
      room.product(body.productId);
      await room.validateImage(room.parseRoomImage(body.image));// validate before spending a limit slot
      const L=room.limits();await roomLimit('room-ip:'+clientIp(req),L.perIp);await roomLimit('room-total',L.total);
      try{return res.json({image:await room.generate(body,fetch,String(req.headers['x-vercel-oidc-token']||''))});}
      catch(e){
        // Причину пишем ВСЕГДА и до ответа клиенту: иначе в журнале пусто и непонятно, виноват ключ, лимит или провайдер.
        console.error(JSON.stringify({event:'kilim.room-preview.error',status:e&&e.status||0,name:String(e&&e.name||''),message:String(e&&e.message||'').slice(0,300)}));
        if(e.name==='TimeoutError')throw a.fail(504,'Нейросеть отвечает слишком долго. Повторите попытку.');
        if(e.status===502)throw a.fail(502,'Сервис примерки временно недоступен. Повторите позже.');
        throw e.status?e:a.fail(502,'Не удалось создать примерку. Повторите позже.');
      }
    }
    if(body.action==='stock-db'){// public: живое наличие из PostgreSQL по вариантам (товар+размер)
      const ids=(Array.isArray(body.ids)?body.ids:[]).filter(x=>/^[\p{L}\p{N}][\p{L}\p{N} ._:·,()\/-]{0,79}$/u.test(String(x))).slice(0,60).map(String);
      if(!ids.length)throw a.fail(400,'Не указаны товары');
      const inv=require('../lib/inventory.cjs');
      try{const rows=await inv.availability(await db(),{productIds:ids});return res.json({variants:rows,source:'db'});}
      catch{// база недоступна — не выдаём это за «нет в наличии»
        return res.json({variants:[],source:'unavailable'});
      }
    }
    if(body.action==='restock-subscribe'){// public: «сообщите, когда появится»
      await a.limit('restock-ip:'+clientIp(req),20,60);
      const out=await require('../lib/restock.cjs').subscribe(await db(),body,{notify:require('../lib/notify.cjs').notify,botUsername:process.env.TELEGRAM_BOT_USERNAME||'carpets_manager_bot'});
      return res.json({ok:true,...out});
    }
    if(body.action==='chat'){// public AI consultation is available only in explicitly enabled releases
      if(!customerAssistantEnabled())return res.status(503).json({error:'Напишите консультанту в Telegram, он поможет с подбором и заказом.',contacts:contacts()});
      if(!configured())throw a.fail(503,'Чат временно недоступен — напишите нам в Telegram или WhatsApp');
      const visitor=/^[a-z0-9-]{8,40}$/.test(String(body.visitorId||''))?body.visitorId:null;
      if(!visitor)throw a.fail(400,'Обновите страницу');
      const photos=media?cm.parsePhotos(body.photos):[],voice=media?cm.parseVoice(body.voice):null;// validate before spending limit slots
      await a.limit('chat-ip:'+clientIp(req),40,60);await a.limit('chat-v:'+visitor,25,60);
      if(media){await a.limit('chat-media-ip:'+clientIp(req),30,60);await a.limit('chat-media-v:'+visitor,20,60);}
      const p=await db(),ctx=await context(p),page=String(body.page||'').slice(0,300);
      const semantic=require('../lib/semantic-consult.cjs').enabled();
      const textLimit=semantic?12000:600;
      const fragments=!voice&&Array.isArray(body.fragments)?body.fragments.slice(0,6).filter(t=>typeof t==='string').map(t=>t.slice(0,textLimit).trim()).filter(Boolean):[];
      let text=fragments.length>1?fragments.join('\n').slice(-12000):String(body.text||'').slice(-textLimit),transcript=null;
      if(voice){// a voice message: transcribed, then handled like typed text
        transcript=await cm.transcribe(voice);
        if(transcript)text=(text?text+'\n':'')+transcript.slice(0,600);
        if(!text&&!photos.length){// not recognised: the manager listens to it in Telegram and answers in this chat
          const sent=await cm.forwardToOwner({voice,caption:'🎤 Голосовое из чата сайта (не распозналось — прослушайте), посетитель '+visitor}).catch(()=>false);
          if(sent){try{await a.limit('chat-handoff:'+visitor,3,60);await ctx.createLead({kind:'ask',channel:'site',visitorId:visitor,page,comment:'🎤 Голосовое сообщение в чате сайта (не распозналось автоматически) — прослушайте в Telegram и ответьте в кабинете.'});}catch{}}
          return res.json({reply:sent?'Голосовое получили — прослушаем и ответим вам здесь, в чате. Если удобнее, напишите вопрос текстом — так ответим сразу.':'Не расслышал вас. Запишите ещё раз или напишите вопрос текстом — артикул, размер или что ищете.',handoff:sent,transcript:''});}
      }
      ctx.oidc=String(req.headers['x-vercel-oidc-token']||'');
      ctx.roomPreview=room.enabled();
      const label=(photos.length?`[фото ×${photos.length}] `:'')+(voice?'🎤 ':'');
      const out=await require('../lib/sitechat.cjs').handle(ctx,{visitor,text,fragments,quote:typeof body.quote==='string'?body.quote.slice(0,800):'',images:photos,label,productId:String(body.productId||'').slice(0,120),size:String(body.size||'').slice(0,120),page});
      if(photos.length||(voice&&out&&out.handoff))await cm.forwardToOwner({photos,voice:out&&out.handoff?voice:null,caption:`${photos.length?'📷':'🎤'} Из чата сайта, посетитель ${visitor}${text?':\n'+text:''}`}).catch(()=>{});
      if(!out)return res.json({reply:null,transcript});
      return res.json({...out,transcript});
    }
    if(body.action==='chat-poll'){// public: answers typed by the owner in the cabinet for this site chat
      if(!configured())return res.json({messages:[]});
      const visitor=/^[a-z0-9-]{8,40}$/.test(String(body.visitorId||''))?body.visitorId:null;if(!visitor)return res.json({messages:[]});
      await a.limit('chat-poll:'+clientIp(req),240,60);
      const since=Date.parse(body.since||'')||0,p=await db(),key='web:'+visitor;
      await ai.loadChat(p,key); // Migrate old rows before polling.
      return res.json({messages:await require('../lib/memory.cjs').ownerReplies(p,key,since)});
    }
    if(body.action==='track'){// anonymous browsing history for the customer card (no personal data)
      if(!configured())return res.json({ok:true});
      const ip=String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0].trim();
      await a.limit('track-ip:'+ip,400);await crm.track(await db(),body);return res.json({ok:true});
    }
    const user=await a.actor(req);
    if(body.action==='feedback-list'){a.permit(user,['owner','editor']);return res.json({feedback:await require('../lib/feedback.cjs').list(await db()),mode:'semi-automatic'});}
    if(body.action==='feedback-moderate'){a.permit(user,['owner']);let result;await tx(async p=>{result=await require('../lib/feedback.cjs').moderate(p,user,body);});return res.json(result);}
    if(body.action==='customers'){a.permit(user,['owner','editor']);return res.json({customers:await crm.customers(await db(),body)});}
    if(body.action==='customer'){a.permit(user,['owner','editor']);return res.json(await crm.history(await db(),body.id));}
    if(body.action==='customer-note'){a.permit(user,['owner','editor']);await tx(async c=>{await crm.addNote(c,user,body);});return res.json({ok:true});}
    if(body.action==='leads'){a.permit(user,['owner','editor']);return res.json(await leads.list(await db(),body));}
    if(body.action==='sales-rules'){a.permit(user,['owner','editor']);const p=await db();// the ИИ-менеджер's sales rules: read (anyone in the cabinet), change (owner only)
      if(body.rules===undefined)return res.json({rules:await sales.loadRules(p),defaults:sales.DEFAULT_RULES});
      a.permit(user,['owner']);let out;await tx(async c=>{out=await sales.saveRules(c,user,body);});return res.json({ok:true,rules:out});}
    const ownerActions={'stock-set':stock.setStock,'video-set':stock.setVideo,'own-save':stock.saveManual,'own-delete':stock.deleteManual,'photo-add':stock.addPhoto,'photo-delete':stock.deletePhoto};
    if(ownerActions[body.action]){a.permit(user,['owner','editor']);let out;await tx(async c=>{out=await ownerActions[body.action](c,user,body);});const back=body.action==='stock-set'?await backInStock(await db()):null;return res.json({ok:true,result:out||null,backInStock:back});}
    if(body.action==='interior-generate'){a.permit(user,['owner','editor']);throw a.fail(410,'Автоматическая генерация фото для каталога отключена');}
    if(body.action==='integrations'){a.permit(user,['owner']);const p=await db(),pay=paymentConfig();
      return res.json({telegram:await telegram.status(p),ownerChat:!!process.env.TELEGRAM_CHAT_ID,interiors:{configured:false},ai:{configured:!!ai.configured(),model:ai.configured()||null,dailyLimit:Number(process.env.AI_DAILY_LIMIT)||400},
        payments:{ready:pay.ready,mode:pay.mode,live:process.env.LIVE_PAYMENTS_ENABLED==='true',problems:pay.problems},contacts:contacts(),supplier:!!(process.env.SUPPLIER_LOGIN&&process.env.SUPPLIER_PASSWORD),site:SITE});}
    // Реестр «Инфраструктура и расходы»: сервер, домен, пакеты ИИ, любые регулярные платежи.
    if(body.action==='infra-list'){a.permit(user,['owner','editor']);const p=await db();return res.json({items:await require('../lib/infra.cjs').list(p),expenses:await require('../lib/infra.cjs').expenses(p,{months:Number(body.months)||1}),sync:await require('../lib/inventory.cjs').lastRun(p).catch(()=>null)});}
    if(body.action==='infra-save'){a.permit(user,['owner']);const p=await db();const out=await require('../lib/infra.cjs').save(p,body,user.id);return res.json({ok:true,item:out});}
    if(body.action==='infra-paid'){a.permit(user,['owner','editor']);const p=await db();const out=await require('../lib/infra.cjs').markPaid(p,{id:String(body.id||''),actor:user.id,amount:body.amount,note:body.note});return res.json({ok:true,...out});}
    if(body.action==='infra-snooze'){a.permit(user,['owner','editor']);const p=await db();return res.json({ok:true,...await require('../lib/infra.cjs').snooze(p,{id:String(body.id||''),days:body.days,actor:user.id})});}
    // CRM «Ожидают поступления»: подписки на возврат товара в наличие.
    if(body.action==='restock-list'){a.permit(user,['owner','editor']);return res.json({waiting:await require('../lib/restock.cjs').list(await db(),{state:body.state||'waiting',limit:Number(body.limit)||200})});}
    if(body.action==='restock-cancel'){a.permit(user,['owner','editor']);return res.json({ok:true,...await require('../lib/restock.cjs').cancel(await db(),{id:String(body.id||'')})});}
    // Мониторинг инфраструктуры: склад, синхронизации, напоминания, токены, сбои поставщиков.
    // Всё только владельцу: суммы и контакты наружу не отдаём.
    if(body.action==='monitoring'){a.permit(user,['owner','editor']);const p=await db();
      const inv=require('../lib/inventory.cjs'),inf=require('../lib/infra.cjs'),al=require('../lib/token-alerts.cjs');
      const run=await inv.lastRun(p).catch(()=>null);
      const usage=await require('../lib/ai-usage.cjs').report(p).catch(()=>null);
      const items=await inf.list(p).catch(()=>[]);
      const due=items.filter(i=>i.active&&i.paidUntil&&inf.daysLeft(i.paidUntil)!==null&&inf.daysLeft(i.paidUntil)<=7).map(i=>({name:i.name,daysLeft:inf.daysLeft(i.paidUntil),amount:i.amount}));
      const fails=(await p.query("SELECT kind,created_at,data FROM mirazh_events WHERE kind IN ('stock.failed','ai.provider_unavailable') AND created_at > now() - interval '3 days' ORDER BY created_at DESC LIMIT 20").catch(()=>({rows:[]}))).rows;
      const variants=(await p.query("SELECT status,count(*)::int AS n FROM mirazh_stock_variants GROUP BY status").catch(()=>({rows:[]}))).rows;
      return res.json({stock:{lastRun:run?{at:run.startedAt,status:run.status,changed:run.stats&&run.stats.changed,error:run.error}:null,byStatus:Object.fromEntries(variants.map(v=>[v.status,v.n]))},
        renewals:{dueSoon:due},tokens:usage?{used:usage.reportedTokens,limit:usage.budget,remainingPercent:al.remaining(usage.reportedTokens,usage.budget)}:null,
        incidents:fails.map(f=>({kind:f.kind,at:f.created_at,detail:(f.data&&f.data.error)||null})),
        checkedAt:new Date().toISOString()});}
    // Токены ИИ: наша оценка расхода и пороги (это не баланс провайдера).
    if(body.action==='tokens-status'){a.permit(user,['owner','editor']);const p=await db();const report=await require('../lib/ai-usage.cjs').report(p);const t=require('../lib/token-alerts.cjs');return res.json({report,remainingPercent:t.remaining(report.monthTokens??report.total,null),limit:Number(process.env.AI_MONTHLY_TOKENS)||0,thresholds:t.THRESHOLDS});}
    if(body.action==='ai-check'){a.permit(user,['owner']);await a.limit('ai-check:'+user.id,10,60);return res.json(await require('../lib/gemini.cjs').check());}
    if(body.action==='telegram-connect'){a.permit(user,['owner']);const out=await telegram.connect(await db(),SITE);return res.json({ok:true,...out});}
    if(body.action==='lead-delete'){a.permit(user,['owner']);const p=await db();const r=await p.query("DELETE FROM mirazh_leads WHERE id=$1 AND status='canceled' RETURNING number",[String(body.id||'').slice(0,64)]);if(!r.rows.length)throw a.fail(409,'Удалить можно только отменённую заявку');await p.query('DELETE FROM mirazh_customer_leads WHERE lead_id=$1',[body.id]);await p.query('DELETE FROM mirazh_lead_tokens WHERE lead_id=$1',[body.id]);await p.query('INSERT INTO mirazh_audit(id,actor,action,product_id) VALUES($1,$2,$3,$4)',[randomUUID(),user.id,'lead-delete',r.rows[0].number]);return res.json({ok:true});}
    if(body.action==='lead-paid'){a.permit(user,['owner','editor']);let out;await tx(async c=>{out=await require('../lib/chatpay.cjs').confirm(c,user,body);});return res.json({ok:true,lead:out});}
    if(body.action==='lead-reply'){a.permit(user,['owner','editor']);const p=await db();
      const lead=(await p.query('SELECT * FROM mirazh_leads WHERE id=$1',[String(body.id||'').slice(0,64)])).rows[0];if(!lead)throw a.fail(404,'Заявка не найдена');
      try{return res.json({ok:true,where:await telegram.replyToLead(p,lead,body.text,user.username,{learn:body.learn!==false})});}catch(e){throw a.fail(e.status||502,e.message);}}
    // ИИ-менеджер: база знаний (подтверждённые ответы владельца, правила продаж) и аналитика самостоятельности.
    const kb=require('../lib/knowledge.cjs');
    if(body.action==='ai-kb'){a.permit(user,['owner','editor']);return res.json(await kb.list(await db(),{section:String(body.section||''),q:String(body.q||'').slice(0,100)}));}
    if(body.action==='ai-kb-save'){a.permit(user,['owner','editor']);const p=await db();const out=await kb.save(p,user,body);
      await p.query('INSERT INTO mirazh_audit(id,actor,action,product_id,after_content) VALUES($1,$2,$3,$4,$5)',[randomUUID(),user.id,'ai-kb-save',out.id,JSON.stringify({question:String(body.question||'').slice(0,300),section:out.section,active:body.active!==false})]);
      return res.json({ok:true,...out});}
    if(body.action==='ai-kb-delete'){a.permit(user,['owner']);const p=await db();await kb.remove(p,body.id);
      await p.query('INSERT INTO mirazh_audit(id,actor,action,product_id) VALUES($1,$2,$3,$4)',[randomUUID(),user.id,'ai-kb-delete',String(body.id||'').slice(0,64)]);return res.json({ok:true});}
    if(body.action==='ai-usage'){a.permit(user,['owner','editor']);return res.json(await require('../lib/ai-usage.cjs').report(await db()));}
    if(body.action==='ai-stats'){a.permit(user,['owner','editor']);return res.json(await require('../lib/ai-log.cjs').stats(await db(),{from:body.from,to:body.to}));}
    if(body.action==='ai-config'){
      a.permit(user,['owner']);const p=await db();
      const row=(await p.query("SELECT value FROM mirazh_settings WHERE key='ai_config'")).rows[0];
      const cur={enabled:true,primaryModel:process.env.GEMINI_CHAT_MODEL||'gemini-3.8-flash',fallbackModel:process.env.GEMINI_FALLBACK_MODEL||'gemini-3.1-pro',dailyLimit:Number(process.env.AI_DAILY_LIMIT)||400,...(row?.value||{})};
      if(body.config===undefined)return res.json({config:cur});
      const next={
        enabled:body.config.enabled!==false,
        primaryModel:/^[a-zA-Z0-9._-]{3,64}$/.test(String(body.config.primaryModel||''))?String(body.config.primaryModel):cur.primaryModel,
        fallbackModel:/^[a-zA-Z0-9._-]{3,64}$/.test(String(body.config.fallbackModel||''))?String(body.config.fallbackModel):cur.fallbackModel,
        dailyLimit:Math.max(10,Math.min(5000,Number(body.config.dailyLimit)||cur.dailyLimit))
      };
      await p.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES('ai_config',$1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()",[JSON.stringify(next),user.id]);
      await p.query('INSERT INTO mirazh_audit(id,actor,action,before_content,after_content) VALUES($1,$2,$3,$4,$5)',[randomUUID(),user.id,'ai-config',JSON.stringify(cur),JSON.stringify(next)]);
      return res.json({ok:true,config:next});
    }
    if(body.action==='ai-chats'){
      a.permit(user,['owner','editor']);const p=await db();
      const rows=(await p.query(`
        SELECT m.chat_key,
          COUNT(*)::int AS msg_count,
          MAX(m.created_at) AS last_at,
          (ARRAY_AGG(COALESCE(m.data->>'text', m.data->'parts'->0->>'text', '') ORDER BY m.seq DESC))[1] AS last_text,
          (ARRAY_AGG(m.role ORDER BY m.seq DESC))[1] AS last_role,
          s.state AS state_data
        FROM mirazh_ai_messages m
        LEFT JOIN mirazh_ai_state s ON s.chat_key=m.chat_key
        GROUP BY m.chat_key, s.state
        ORDER BY MAX(m.created_at) DESC
        LIMIT 60
      `)).rows;
      return res.json({chats:rows.map(r=>{
        const ch=r.chat_key.startsWith('tg-b:')?'Telegram Business':r.chat_key.startsWith('tg:')?'Telegram':'Сайт';
        const st=r.state_data||{};
        return {chatKey:r.chat_key,channel:ch,msgCount:r.msg_count,lastAt:r.last_at,lastText:String(r.last_text||'').slice(0,160),lastRole:r.last_role,pausedUntil:st.pausedUntil||null,prefs:st.prefs||null};
      })});
    }
    if(body.action==='ai-chat-history'){
      a.permit(user,['owner','editor']);const p=await db();
      const ck=String(body.chatKey||'').slice(0,120);if(!ck)throw a.fail(400,'Укажите диалог');
      const msgs=(await p.query("SELECT role, COALESCE(data->>'text', data->'parts'->0->>'text', '') AS text, created_at FROM mirazh_ai_messages WHERE chat_key=$1 ORDER BY seq ASC LIMIT 200",[ck])).rows;
      const st=(await p.query('SELECT state FROM mirazh_ai_state WHERE chat_key=$1',[ck])).rows[0]?.state||{};
      return res.json({chatKey:ck,messages:msgs,state:st});
    }
    if(body.action==='ai-chat-takeover'){
      a.permit(user,['owner']);const p=await db();
      const ck=String(body.chatKey||'').slice(0,120);if(!ck)throw a.fail(400,'Укажите диалог');
      const mode=body.mode==='resume'?'resume':'pause';
      const cur=(await p.query('SELECT state FROM mirazh_ai_state WHERE chat_key=$1',[ck])).rows[0]?.state||{};
      const pausedUntil=mode==='pause'?Date.now()+24*3600000:null;
      const next={...cur,pausedUntil};
      // Останавливаем ассистента по-настоящему: раньше запись шла только в состояние для интерфейса,
      // а проверка паузы читала таблицу чатов — перехват из кабинета не работал.
      if(mode==='pause'){await require('../lib/ai.cjs').pause(p,ck);}else{await require('../lib/ai.cjs').resume(p,ck);}
      await p.query('INSERT INTO mirazh_ai_state(chat_key,state,updated_at) VALUES($1,$2,now()) ON CONFLICT(chat_key) DO UPDATE SET state=EXCLUDED.state,updated_at=now()',[ck,JSON.stringify(next)]);
      let delivered=null;
      if(typeof body.text==='string'&&body.text.trim()){
        const replyText=body.text.trim().slice(0,2000);
        await p.query('INSERT INTO mirazh_ai_messages(id,chat_key,role,data) VALUES($1,$2,$3,$4)',[randomUUID(),ck,'owner',JSON.stringify({text:replyText,by:user.username})]);
        delivered=ck.startsWith('tg:')||ck.startsWith('tg-b:')?'saved-tg':'site-chat';
      }
      await p.query('INSERT INTO mirazh_audit(id,actor,action,product_id,after_content) VALUES($1,$2,$3,$4,$5)',[randomUUID(),user.id,'ai-takeover',ck,JSON.stringify({mode,delivered})]);
      return res.json({ok:true,chatKey:ck,pausedUntil,delivered});
    }
    if(body.action==='ai-errors'){
      a.permit(user,['owner','editor']);const p=await db();
      const errs=(await p.query("SELECT model,status,total_tokens,elapsed_ms,created_at FROM mirazh_ai_usage WHERE status <> 'ok' AND status NOT LIKE '%:ok' ORDER BY created_at DESC LIMIT 50")).rows;
      const gaps=(await p.query("SELECT chat_key,channel,reason,topic,question,created_at FROM mirazh_ai_log WHERE handoff=true OR gap=true ORDER BY created_at DESC LIMIT 50")).rows;
      const usage=await require('../lib/ai-usage.cjs').report(p);
      return res.json({usage,errors:errs,escalations:gaps});
    }
    if(body.action==='lead-status'){a.permit(user,['owner','editor']);let row;await tx(async c=>{row=await leads.setStatus(c,user,body);});
      // Tell the buyer in their chat (Telegram or the site chat) that the order is in work / done — only when the owner left the tick on.
      let told='';if(body.notify===true){try{told=await leads.tellBuyer(await db(),row,telegram,user.username);}catch{}}
      return res.json({ok:true,lead:row,told});}
    a.permit(user,['owner']);
    const {name,value}=validate(body);
    await tx(async c=>{
      const row=(await c.query("SELECT value FROM mirazh_settings WHERE key='pricing' FOR UPDATE")).rows[0];
      const all={...(row?.value||{})};const before=all[name]||null;all[name]=value;
      await c.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES('pricing',$1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()",[JSON.stringify(all),user.id]);
      await c.query('INSERT INTO mirazh_audit(id,actor,action,product_id,before_content,after_content) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),user.id,'pricing',name,JSON.stringify(before),JSON.stringify(value)]);
    });
    return res.json({ok:true,pricing:await effectivePricing(await db())});
  }catch(e){
    if(req.method==='GET')return res.status(503).json({error:'Редакционные данные временно недоступны',publications:[]});
    return a.respondError(res,e);
  }
};
module.exports.effectivePricing=effectivePricing;
module.exports.backInStock=backInStock;
