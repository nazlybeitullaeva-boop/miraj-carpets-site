const auth=require('../lib/auth.cjs');
const {admin}=require('../lib/commerce.cjs');
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='POST')return res.status(405).json({error:'POST required'});
 try{auth.safeRequest(req);auth.permit(await auth.actor(req),["owner", "editor"]);}catch(e){return auth.respondError(res,e);}
 const b=req.body||{};
 if(!/^\d{6}$/.test(b.postcode||'')||!/^\d{6}$/.test(process.env.SHIP_FROM_POSTCODE||''))return res.status(409).json({error:'Укажите индекс получателя и настройте индекс отправителя'});
 const pkg={weight:Number(b.weight),length:Number(b.length),width:Number(b.width),height:Number(b.height)};
 if(Object.values(pkg).some(v=>!Number.isInteger(v)||v<=0)||pkg.weight>100000||Math.max(pkg.length,pkg.width,pkg.height)>500)return res.status(400).json({error:'Нужны реальные вес в граммах и габариты упакованного ковра в сантиметрах'});
 if(b.carrier!=='cdek')return res.status(503).json({error:'Почта России: требуется подключить договор, ключ API и подтвердить допустимость габаритов. Отправление не создано.'});
 if(!process.env.CDEK_CLIENT_ID||!process.env.CDEK_CLIENT_SECRET||!process.env.CDEK_DEVELOPER_KEY)return res.status(503).json({error:'СДЭК: API ещё не подключён'});
 try{
 const base=process.env.CDEK_MODE==='live'?'https://api.cdek.ru/v2':'https://api.edu.cdek.ru/v2';
 const t=await fetch(base+'/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'client_credentials',client_id:process.env.CDEK_CLIENT_ID,client_secret:process.env.CDEK_CLIENT_SECRET}),signal:AbortSignal.timeout(12000)});
 const token=await t.json();if(!t.ok||!token.access_token)throw Error();
 const r=await fetch(base+'/calculator/tariffAndService',{method:'POST',headers:{Authorization:'Bearer '+token.access_token,'developer-key':process.env.CDEK_DEVELOPER_KEY,'Content-Type':'application/json'},signal:AbortSignal.timeout(15000),body:JSON.stringify({type:1,currency:1,lang:'rus',from_location:{postal_code:process.env.SHIP_FROM_POSTCODE,country_code:'RU'},to_location:{postal_code:b.postcode,country_code:'RU'},packages:[pkg]})});
 const result=await r.json();if(!r.ok||result.errors)throw Error();return res.json({carrier:'cdek',mode:process.env.CDEK_MODE==='live'?'live':'test',result,shipmentCreated:false});
 }catch{return res.status(502).json({error:'Перевозчик не подтвердил расчёт. Повторите позже; отправление не создано.'});}
};
