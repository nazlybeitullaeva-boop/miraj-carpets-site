const auth=require('../lib/auth.cjs');
const {calculate,sign,admin,money}=require('../lib/commerce.cjs');
const {randomUUID}=require('node:crypto');
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='POST')return res.status(405).json({error:'POST required'});
 try{auth.safeRequest(req);auth.permit(await auth.actor(req),["owner", "editor"]);}catch(e){return auth.respondError(res,e);}
 try {
  const b=req.body||{};const result=calculate(b);
  if(b.action!=='invoice')return res.json(result);
  if(process.env.PRICES_APPROVED!=='true')return res.status(409).json({error:'Розничные цены пока не утверждены'});
  const invoice={id:randomUUID(),amount:money(result.total),exp:Date.now()+86400000,description:String(b.description||'Ковёр Мираж').slice(0,128)};
  const token=sign(invoice,process.env.INVOICE_SIGNING_KEY);
  return res.json({result,token,paymentUrl:(process.env.SITE_URL||'https://uzor-doma.vercel.app')+'/payment.html#'+token});
 }catch{return res.status(400).json({error:'Проверьте числа и настройки расчёта'});}
};
