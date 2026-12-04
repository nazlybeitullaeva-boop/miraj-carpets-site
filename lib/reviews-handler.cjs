const a=require('./auth.cjs'),reviews=require('./reviews.cjs');
module.exports=async(req,res)=>{if(req.query?.view==='blocked'){res.statusCode=404;return res.end();}if(req.query?.view==='page')return require('./review-page-handler.cjs')(req,res);if(req.query?.view==='media')return require('./review-media-handler.cjs')(req,res);res.setHeader('Cache-Control','no-store');try{
 if(req.method==='GET'){const admin=req.query?.admin==='1';if(admin)a.permit(await a.actor(req),['owner','editor','viewer']);let rows=await reviews.list(admin);if(!admin&&req.query?.productId)rows=rows.filter(r=>r.productId===req.query.productId);return res.json({reviews:rows,stats:reviews.stats(admin?rows.map(r=>r.content):rows)});}
 if(req.method!=='POST')throw a.fail(405,'Метод не поддерживается');a.safeRequest(req);return res.json(await reviews.save(req.body||{},await a.actor(req)));
}catch(e){return a.respondError(res,e);}};
