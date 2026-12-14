const auth=require('../lib/auth.cjs');
const {admin}=require('../lib/commerce.cjs');
const catalog=require('../data/catalog.json');
module.exports=async(req,res)=>{
 if(req.query?.module==='reviews')return require('../lib/reviews-handler.cjs')(req,res);
 if(req.query?.module==='seo'){
  res.setHeader('Cache-Control','no-store');
  try{auth.safeRequest(req);auth.permit(await auth.actor(req),["owner","editor"]);}catch(e){return auth.respondError(res,e);}
  const p=await require('../lib/db.cjs').db();
  const seoAgent=require('../lib/seo-agent.cjs'),journal=require('../lib/journal.cjs');
  if(req.method==='GET'){
   const [settings,articles,analytics,competitors,audit]=await Promise.all([
    seoAgent.getSettings(p),journal.all(p,{includeDrafts:true}),
    seoAgent.latestSnapshot(p,'analytics'),seoAgent.latestSnapshot(p,'competitors'),seoAgent.latestSnapshot(p,'audit')
   ]);
   return res.json({settings,articles:articles.map(a=>({slug:a.slug,h1:a.h1,category:a.category,status:a.status,version:a.version,publishedAt:a.publishedAt,updatedAt:a.updatedAt})),analytics,competitors,audit});
  }
  if(req.method==='POST'){
   const {action,slug,version,patch,task}=req.body||{};
   if(action==='settings'&&patch)return res.json({ok:true,settings:await seoAgent.saveSettings(p,patch,'owner-api')});
   if(action==='publish'&&slug)return res.json({ok:true,article:await journal.setStatus(p,slug,'published','owner-api')});
   if(action==='archive'&&slug)return res.json({ok:true,article:await journal.setStatus(p,slug,'archived','owner-api')});
   if(action==='rollback'&&slug)return res.json({ok:true,article:await journal.rollback(p,slug,version,'owner-api')});
   if(action==='run'&&['analytics','competitors','article','improve','weekly-report'].includes(task)){
    const out=await seoAgent.executeTask(p,task,{},{effectivePricing:pool=>require('./catalog.js').effectivePricing(pool),env:process.env,fetchImpl:globalThis.fetch});
    return res.json({ok:true,result:out});
   }
   return res.status(400).json({error:'Unknown SEO action'});
  }
  return res.status(405).json({error:'GET or POST required'});
 }
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='GET')return res.status(405).json({error:'GET required'});
 try{auth.safeRequest(req);auth.permit(await auth.actor(req),["owner", "editor", "viewer"]);}catch(e){return auth.respondError(res,e);}
 const issues=catalog.map(p=>({id:p.id,name:p.name,sku:p.sku,missing:[
  ...(p.photos.every(x=>x.src.startsWith('/assets/'))?['Фото']:[]),
  ...(!p.interiorSrc?['Подтверждённое фото в интерьере']:[]),
  ...(!p.properties?.TSVET&&!p.properties?.COLOR?['Цвет']:[]),
  ...(!p.properties?.STIL&&!p.properties?.STYLE?['Стиль']:[]),
  ...(p.sizes.some(s=>!s.supplierVariantId)?['Идентификатор варианта']:[])
 ]}));
 res.json({products:catalog.length,variants:catalog.reduce((n,p)=>n+p.sizes.length,0),missingPhotos:issues.filter(x=>x.missing.includes('Фото')).length,issues,integrations:{gemini:!!require('../lib/gemini.cjs').textModel(),payment:!!process.env.YOOKASSA_SHOP_ID,cdek:!!process.env.CDEK_CLIENT_ID},persistence:require('../lib/db.cjs').configured()?'database':'download-only'});
};
