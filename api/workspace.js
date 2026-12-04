const auth=require('../lib/auth.cjs');
const {admin}=require('../lib/commerce.cjs');
const catalog=require('../data/catalog.json');
module.exports=async(req,res)=>{
 if(req.query?.module==='reviews')return require('../lib/reviews-handler.cjs')(req,res);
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
