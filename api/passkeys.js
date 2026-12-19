const {randomUUID}=require('node:crypto');const {db,tx}=require('../lib/db.cjs');const a=require('../lib/auth.cjs');
const rpID=()=>new URL(a.origin()).hostname;
module.exports=async(req,res)=>{res.setHeader('Cache-Control','no-store');try{
 if(process.env.CRM_ENABLED==='0')throw a.fail(410,'Кабинет отключён');
 if(req.method!=='POST')throw a.fail(405,'POST required');a.safeRequest(req);const b=req.body||{};const w=await import('@simplewebauthn/server');const p=await db();
 if(b.action==='register-options'){
  const user=await a.actor(req);if(user.bootstrap)throw a.fail(409,'Сначала создайте личный логин и войдите по паролю');
  const keys=(await p.query('SELECT id,transports FROM mirazh_passkeys WHERE user_id=$1',[user.id])).rows;
  const options=await w.generateRegistrationOptions({rpName:'Kilim',rpID:rpID(),userID:new TextEncoder().encode(user.id),userName:user.username,attestationType:'none',excludeCredentials:keys.map(k=>({id:k.id,transports:k.transports})),authenticatorSelection:{residentKey:'required',userVerification:'required'}});
  const id=randomUUID();await p.query('INSERT INTO mirazh_challenges(id,challenge,kind,user_id,expires_at) VALUES($1,$2,$3,$4,$5)',[id,options.challenge,'register',user.id,new Date(Date.now()+300000)]);return res.json({id,options});
 }
 if(b.action==='register-verify'){
  const user=await a.actor(req);const r=await p.query('DELETE FROM mirazh_challenges WHERE id=$1 AND kind=$2 AND user_id=$3 AND expires_at>now() RETURNING challenge',[b.id,'register',user.id]);if(!r.rows[0])throw a.fail(400,'Запрос истёк. Начните регистрацию заново');
  const result=await w.verifyRegistrationResponse({response:b.response,expectedChallenge:r.rows[0].challenge,expectedOrigin:a.origin(),expectedRPID:rpID(),requireUserVerification:true});if(!result.verified)throw a.fail(400,'Ключ не подтверждён');const c=result.registrationInfo.credential;
  await tx(async q=>{await q.query('INSERT INTO mirazh_passkeys(id,user_id,public_key,counter,transports) VALUES($1,$2,$3,$4,$5)',[c.id,user.id,Buffer.from(c.publicKey).toString('base64'),c.counter,JSON.stringify(c.transports||[])]);await q.query('INSERT INTO mirazh_audit(id,actor,action) VALUES($1,$2,$3)',[randomUUID(),user.id,'register-passkey']);});return res.json({ok:true});
 }
 if(b.action==='login-options'){
  await a.limit('passkey:'+String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0],30);
  await p.query('DELETE FROM mirazh_challenges WHERE expires_at<now()');
  const options=await w.generateAuthenticationOptions({rpID:rpID(),userVerification:'required'});const id=randomUUID();await p.query('INSERT INTO mirazh_challenges(id,challenge,kind,expires_at) VALUES($1,$2,$3,$4)',[id,options.challenge,'login',new Date(Date.now()+300000)]);return res.json({id,options});
 }
 if(b.action==='login-verify'){
  const r=await p.query('DELETE FROM mirazh_challenges WHERE id=$1 AND kind=$2 AND expires_at>now() RETURNING challenge',[b.id,'login']);if(!r.rows[0])throw a.fail(400,'Запрос истёк. Повторите вход');
  const rows=await p.query('SELECT k.*,u.username,u.role,u.active,u.created_at FROM mirazh_passkeys k JOIN mirazh_users u ON u.id=k.user_id WHERE k.id=$1',[b.response?.id]);const key=rows.rows[0];if(!key?.active||a.retired(key))throw a.fail(401,'Не удалось войти с этим ключом');
  const result=await w.verifyAuthenticationResponse({response:b.response,expectedChallenge:r.rows[0].challenge,expectedOrigin:a.origin(),expectedRPID:rpID(),requireUserVerification:true,credential:{id:key.id,publicKey:new Uint8Array(Buffer.from(key.public_key,'base64')),counter:Number(key.counter),transports:key.transports}});if(!result.verified)throw a.fail(401,'Подтверждение устройства не принято');
  const updated=await p.query('UPDATE mirazh_passkeys SET counter=$1 WHERE id=$2 AND counter=$3 RETURNING id',[result.authenticationInfo.newCounter,key.id,key.counter]);if(!updated.rows.length)throw a.fail(409,'Повторите вход');const session=await a.newSession(res,key.user_id);return res.json({user:{id:key.user_id,username:key.username,role:key.role},session});
 }
 throw a.fail(400,'Неизвестное действие');
 }catch(e){return a.respondError(res,e);}};
