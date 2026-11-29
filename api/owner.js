const auth=require('../lib/auth.cjs');
const {calculate}=require('../lib/commerce.cjs');
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='POST')return res.status(405).json({error:'POST required'});
 try{auth.safeRequest(req);auth.permit(await auth.actor(req),["owner", "editor"]);}catch(e){return auth.respondError(res,e);}
 try {
  const b=req.body||{};const result=calculate(b);
  if(b.action!=='invoice')return res.json(result);
  // Payable orders are created in the CRM finance section (/api/finance) and stored in the database.
  return res.status(410).json({error:'Счета теперь создаются в разделе «Финансы» кабинета'});
 }catch{return res.status(400).json({error:'Проверьте числа и настройки расчёта'});}
};
