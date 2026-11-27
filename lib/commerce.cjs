const crypto = require('node:crypto');
function money(n) { if (!Number.isFinite(n) || n < 0 || n > 100000000) throw Error('Invalid amount'); return Math.round(n * 100); }
function calculate({cost,markup=0,delivery=0,feePercent=0,taxPercent=0}) {
 const base=money(Number(cost)), shipping=money(Number(delivery));
 for(const x of [markup,feePercent,taxPercent]) if(!Number.isFinite(Number(x))||Number(x)<0||Number(x)>10000)throw Error('Invalid percentage');
 const deductions=(Number(feePercent)+Number(taxPercent))/100;
 if(deductions>=1)throw Error('Deductions must be less than 100%');
 const total=Math.ceil((base*(1+Number(markup)/100)+shipping)/(1-deductions));
 if(!Number.isSafeInteger(total)||total>10000000000)throw Error('Total exceeds supported amount');
 return {supplier:base/100,delivery:shipping/100,total:total/100,fees:Math.round(total*Number(feePercent)/100)/100,tax:Math.round(total*Number(taxPercent)/100)/100,profit:Math.round(total*(1-deductions)-base-shipping)/100};
}
function sign(data,key){if(!key)throw Error('Signing unavailable');const payload=Buffer.from(JSON.stringify(data)).toString('base64url');return payload+'.'+crypto.createHmac('sha256',key).update(payload).digest('base64url');}
function verify(token,key){if(!key||typeof token!=='string'||token.length>8192||token.split('.').length!==2)throw Error('Invalid invoice');const [p,s]=token.split('.');const expected=crypto.createHmac('sha256',key).update(p||'').digest('base64url');if(!s||s.length!==expected.length||!crypto.timingSafeEqual(Buffer.from(s),Buffer.from(expected)))throw Error('Invalid signature');const data=JSON.parse(Buffer.from(p,'base64url'));if(!data.exp||Date.now()>data.exp||!Number.isSafeInteger(data.amount)||data.amount<=0)throw Error('Expired or invalid invoice');return data;}
function admin(req){const wanted=process.env.OWNER_API_TOKEN;const got=(req.headers.authorization||'').replace(/^Bearer /,'');return !!wanted&&Buffer.byteLength(got)===Buffer.byteLength(wanted)&&crypto.timingSafeEqual(Buffer.from(got),Buffer.from(wanted));}
module.exports={money,calculate,sign,verify,admin};
