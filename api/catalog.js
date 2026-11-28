// Public catalog extras (published texts, effective price list, manager contacts) and owner price editing.
const {randomUUID}=require('node:crypto');
const {db,tx,configured}=require('../lib/db.cjs');
const a=require('../lib/auth.cjs');
const defaults=require('../data/pricing.json');
const P=require('../assets/pricing.js');
const leads=require('../lib/leads.cjs');
const stock=require('../lib/stock.cjs');
const crm=require('../lib/crm.cjs');

// Supplier photo hosts the site can show: kovry-opt.ru serves photos only after the server logs in.
function photoAccess(){return {'kovry-opt.ru':!!(process.env.SUPPLIER_LOGIN&&process.env.SUPPLIER_PASSWORD),'carpet.msk.ru':true};}
function contacts(){
  const tg=String(process.env.MANAGER_TELEGRAM||'').replace(/^@/,'');
  return {telegram:/^[A-Za-z0-9_]{5,32}$/.test(tg)?tg:null,phone:/^\+?[0-9 ()-]{10,20}$/.test(process.env.MANAGER_PHONE||'')?process.env.MANAGER_PHONE:null};
}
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
  try{
    if(req.method==='GET'){
      if(req.query&&req.query.order){// buyer's own order page (private link)
        if(!configured())return res.status(404).json({error:'Заказ не найден'});
        try{return res.json({order:await crm.orderByToken(await db(),req.query.order),contacts:contacts()});}catch(e){return res.status(e.status||503).json({error:e.status?e.message:'Сервис временно недоступен'});}
      }
      if(req.query&&req.query.photo){// owner's uploaded photo
        if(!configured())return res.status(404).end();
        const ph=await stock.photo(await db(),req.query.photo);if(!ph)return res.status(404).end();
        res.setHeader('Content-Type',ph.mime);res.setHeader('Cache-Control','public, max-age=86400, s-maxage=31536000, immutable');res.setHeader('X-Content-Type-Options','nosniff');
        return res.end(Buffer.from(ph.data,'base64'));
      }
      if(!configured())return res.json({publications:[],pricing:await effectivePricing(null),contacts:contacts(),photoAccess:photoAccess(),stock:{},manual:[],photos:{}});
      const p=await db();
      const r=await p.query('SELECT product_id,content FROM mirazh_publications');
      return res.json({publications:r.rows,pricing:await effectivePricing(p),contacts:contacts(),photoAccess:photoAccess(),...await stock.publicData(p)});
    }
    if(req.method!=='POST')throw a.fail(405,'Метод не поддерживается');
    a.safeRequest(req);const body=req.body||{};
    if(body.action==='lead'){// public: storefront request for the owner
      if(!configured())throw a.fail(503,'Приём заявок временно недоступен');
      const ip=String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0].trim();
      // Bots fill the hidden "website" field: answer as if accepted, store nothing.
      if(body.website)return res.json({ok:true,number:'З-'+new Date().toISOString().slice(2,10).replace(/-/g,'')+'-'+String(1000+Math.floor(Math.random()*9000))});
      await a.limit('lead-ip:'+ip,20);const phone=String(body.phone||'').replace(/\D/g,'');if(phone.length>=10)await a.limit('lead-phone:'+phone.slice(-10),10);const p=await db();
      return res.json({ok:true,...await leads.create(p,body,await effectivePricing(p))});
    }
    if(body.action==='track'){// anonymous browsing history for the customer card (no personal data)
      if(!configured())return res.json({ok:true});
      const ip=String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0].trim();
      await a.limit('track-ip:'+ip,400);await crm.track(await db(),body);return res.json({ok:true});
    }
    const user=await a.actor(req);
    if(body.action==='customers'){a.permit(user,['owner','editor']);return res.json({customers:await crm.customers(await db(),body)});}
    if(body.action==='customer'){a.permit(user,['owner','editor']);return res.json(await crm.history(await db(),body.id));}
    if(body.action==='customer-note'){a.permit(user,['owner','editor']);await tx(async c=>{await crm.addNote(c,user,body);});return res.json({ok:true});}
    if(body.action==='leads'){a.permit(user,['owner','editor']);return res.json(await leads.list(await db(),body));}
    const ownerActions={'stock-set':stock.setStock,'own-save':stock.saveManual,'own-delete':stock.deleteManual,'photo-add':stock.addPhoto,'photo-delete':stock.deletePhoto};
    if(ownerActions[body.action]){a.permit(user,['owner','editor']);let out;await tx(async c=>{out=await ownerActions[body.action](c,user,body);});return res.json({ok:true,result:out||null});}
    if(body.action==='lead-status'){a.permit(user,['owner','editor']);let row;await tx(async c=>{row=await leads.setStatus(c,user,body);});return res.json({ok:true,lead:row});}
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
