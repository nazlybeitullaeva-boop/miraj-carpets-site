const {verify}=require('../lib/commerce.cjs');
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='POST')return res.status(405).json({error:'POST required'});
 if(process.env.PRICES_APPROVED!=='true')return res.status(409).json({error:'Стоимость заказа ещё не согласована. Оплата недоступна.'});
 if(!process.env.YOOKASSA_SHOP_ID||!process.env.YOOKASSA_SECRET_KEY)return res.status(503).json({error:'ЮKassa пока не подключена'});
 try{
  const invoice=verify(req.body?.invoice,process.env.INVOICE_SIGNING_KEY);
  const headers={Authorization:'Basic '+Buffer.from(process.env.YOOKASSA_SHOP_ID+':'+process.env.YOOKASSA_SECRET_KEY).toString('base64'),'Content-Type':'application/json'};
  const base='https://api.yookassa.ru/v3/payments';
  if(req.body.paymentId){
   if(!/^[a-zA-Z0-9-]{10,64}$/.test(req.body.paymentId))throw Error();
   const r=await fetch(base+'/'+req.body.paymentId,{headers,signal:AbortSignal.timeout(15000)});const p=await r.json();
   if(!r.ok||p.metadata?.invoice_id!==invoice.id||Math.round(Number(p.amount?.value)*100)!==invoice.amount||p.amount?.currency!=='RUB')throw Error();
   return res.json({status:p.status,paid:p.paid===true&&p.status==='succeeded',test:p.test});
  }
  if(process.env.PAYMENT_MODE!=='test'||!process.env.YOOKASSA_SECRET_KEY.startsWith('test_'))return res.status(409).json({error:'Боевой режим требует настройки чеков и проверки магазина'});
  const returnUrl=(process.env.SITE_URL||'https://uzor-doma.vercel.app')+'/payment.html';
  const r=await fetch(base,{method:'POST',headers:{...headers,'Idempotence-Key':invoice.id},signal:AbortSignal.timeout(15000),body:JSON.stringify({amount:{value:(invoice.amount/100).toFixed(2),currency:'RUB'},capture:true,confirmation:{type:'redirect',return_url:returnUrl},description:invoice.description,metadata:{invoice_id:invoice.id}})});
  const p=await r.json();if(!r.ok)throw Error();
  // Only test-shop keys may be installed until live-mode commissioning.
  if(p.test!==true)return res.status(409).json({error:'Нужны ключи тестового магазина ЮKassa'});
  return res.json({paymentId:p.id,confirmationUrl:p.confirmation.confirmation_url,test:true});
 }catch{return res.status(400).json({error:'Не удалось обработать платёж. Проверьте срок счёта или повторите позже.'});}
};
