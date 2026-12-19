const {randomUUID,randomBytes}=require('node:crypto');const {db,tx,configured}=require('../lib/db.cjs');const a=require('../lib/auth.cjs');
async function ensureSetupTable(p){await p.query('CREATE TABLE IF NOT EXISTS mirazh_setup_tokens(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_by TEXT, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT now())');}
module.exports=async(req,res)=>{res.setHeader('Cache-Control','no-store');try{
 if(process.env.CRM_ENABLED==='0')throw a.fail(410,'Кабинет отключён');
 if(!['GET','POST'].includes(req.method))throw a.fail(405,'Метод не поддерживается');
 a.safeRequest(req);const b=req.body||{};const q=req.query||{};
 if(req.method==='GET'){
  if(!configured())return res.json({database:false,user:null});
  if(q.setup){
   const raw=String(q.setup||'').trim();
   if(!/^[a-f0-9]{48,128}$/.test(raw))return res.json({valid:false,error:'Недействительная ссылка активации'});
   const p=await db();await ensureSetupTable(p);
   const r=await p.query('SELECT t.expires_at,t.used_at,u.username,u.role FROM mirazh_setup_tokens t JOIN mirazh_users u ON u.id=t.user_id WHERE t.token_hash=$1',[a.digest(raw)]);
   const row=r.rows[0];
   if(!row||row.used_at||new Date(row.expires_at).getTime()<Date.now())return res.json({valid:false,error:'Ссылка устарела или уже использована'});
   return res.json({valid:true,username:row.username,role:row.role,expiresAt:row.expires_at});
  }
  let user=null;try{user=await a.actor(req);}catch(e){if(e.status!==401)throw e;}
  return res.json({database:true,user});
 }
 if(b.action==='magic-login'){
  const ip=String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0].trim();
  await a.limit('setup-ip:'+ip,15);
  const raw=String(b.token||'').trim();
  if(!/^[a-f0-9]{48,128}$/.test(raw))throw a.fail(400,'Недействительная ссылка входа');
  const p=await db();await ensureSetupTable(p);
  let target=null;
  await tx(async c=>{
   const r=await c.query('SELECT t.token_hash,t.user_id,t.expires_at,t.used_at,u.username,u.role,u.active FROM mirazh_setup_tokens t JOIN mirazh_users u ON u.id=t.user_id WHERE t.token_hash=$1 FOR UPDATE',[a.digest(raw)]);
   const row=r.rows[0];
   if(!row||row.used_at||!row.active||new Date(row.expires_at).getTime()<Date.now())throw a.fail(410,'Ссылка устарела или уже использована');
   await c.query('UPDATE mirazh_setup_tokens SET used_at=now() WHERE token_hash=$1',[row.token_hash]);
   await c.query('INSERT INTO mirazh_audit(id,actor,action,after_content) VALUES($1,$2,$3,$4)',[randomUUID(),row.user_id,'magic-login',JSON.stringify({username:row.username,role:row.role})]);
   target={id:row.user_id,username:row.username,role:row.role};
  });
  const session=await a.newSession(res,target.id);
  return res.json({ok:true,user:target,session});
 }
 if(b.action==='setup-password'){
  const ip=String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0].trim();
  await a.limit('setup-ip:'+ip,15);
  const raw=String(b.token||'').trim();
  if(!/^[a-f0-9]{48,128}$/.test(raw))throw a.fail(400,'Недействительная ссылка активации');
  const hash=await a.passwordHash(b.newPassword);
  const p=await db();await ensureSetupTable(p);
  let target=null;
  await tx(async c=>{
   const r=await c.query('SELECT t.token_hash,t.user_id,t.expires_at,t.used_at,u.username,u.role FROM mirazh_setup_tokens t JOIN mirazh_users u ON u.id=t.user_id WHERE t.token_hash=$1 FOR UPDATE',[a.digest(raw)]);
   const row=r.rows[0];
   if(!row||row.used_at||new Date(row.expires_at).getTime()<Date.now())throw a.fail(410,'Ссылка устарела или уже использована');
   await c.query('UPDATE mirazh_setup_tokens SET used_at=now() WHERE token_hash=$1',[row.token_hash]);
   await c.query('UPDATE mirazh_users SET password_hash=$1, active=true WHERE id=$2',[hash,row.user_id]);
   await c.query('DELETE FROM mirazh_sessions WHERE user_id=$1',[row.user_id]);
   await c.query('INSERT INTO mirazh_audit(id,actor,action,after_content) VALUES($1,$2,$3,$4)',[randomUUID(),row.user_id,'setup-password',JSON.stringify({username:row.username,role:row.role})]);
   target={id:row.user_id,username:row.username,role:row.role};
  });
  const session=await a.newSession(res,target.id);
  return res.json({ok:true,user:target,session});
 }
 if(b.action==='login'){
  const username=String(b.username||'').trim().toLowerCase();if(!/^[a-z0-9._@+-]{3,64}$/.test(username))throw a.fail(401,'Неверный логин или пароль');await a.limit('login-ip:'+String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0],50);await a.limit('login:'+username);const p=await db();let r=await p.query('SELECT * FROM mirazh_users WHERE username=$1',[username]);let user=r.rows[0];
  // First owner account from OWNER_LOGIN + OWNER_PASSWORD_HASH (scrypt): created on first successful login, ignored once the account exists.
  const boot=String(process.env.OWNER_LOGIN||'').trim().toLowerCase();
  if(boot&&username===boot&&(!user||a.retired(user))&&process.env.OWNER_PASSWORD_HASH&&await a.passwordMatches(b.password,process.env.OWNER_PASSWORD_HASH)){const id=randomUUID();await tx(async c=>{if(user){await c.query('DELETE FROM mirazh_passkeys WHERE user_id=$1',[user.id]);await c.query('DELETE FROM mirazh_users WHERE id=$1',[user.id]);}await c.query('INSERT INTO mirazh_users(id,username,password_hash,role) VALUES($1,$2,$3,$4)',[id,username,process.env.OWNER_PASSWORD_HASH,'owner']);await c.query('INSERT INTO mirazh_audit(id,actor,action,after_content) VALUES($1,$2,$3,$4)',[randomUUID(),id,'bootstrap-owner',JSON.stringify({id,username})]);});user=(await p.query('SELECT * FROM mirazh_users WHERE id=$1',[id])).rows[0];}
  const matched=await a.passwordMatches(b.password,user?.password_hash);if(!matched||!user.active||a.retired(user))throw a.fail(401,'Неверный логин или пароль');await a.clearLimit('login:'+username);const session=await a.newSession(res,user.id);return res.json({user:{id:user.id,username:user.username,role:user.role},session});
 }
 if(b.action==='logout'){const token=a.cookie(req)||String(req.headers['x-mirazh-session']||'');if(token&&configured())await(await db()).query('DELETE FROM mirazh_sessions WHERE token_hash=$1',[a.digest(token)]);res.setHeader('Set-Cookie',`${a.cookieName}=; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);return res.json({ok:true});}
 const user=await a.actor(req);
 if(b.action==='change-password'){
  if(user.bootstrap)throw a.fail(409,'Войдите по личному логину');
  const hash=await a.passwordHash(b.newPassword);
  await tx(async c=>{const r=await c.query('SELECT password_hash FROM mirazh_users WHERE id=$1 FOR UPDATE',[user.id]);if(!await a.passwordMatches(b.currentPassword,r.rows[0]?.password_hash))throw a.fail(401,'Текущий пароль неверен');await c.query('UPDATE mirazh_users SET password_hash=$1 WHERE id=$2',[hash,user.id]);await c.query('DELETE FROM mirazh_sessions WHERE user_id=$1',[user.id]);await c.query('INSERT INTO mirazh_audit(id,actor,action) VALUES($1,$2,$3)',[randomUUID(),user.id,'change-password']);});const session=await a.newSession(res,user.id);return res.json({ok:true,session});
 }
 a.permit(user,['owner']);
 if(b.action==='users'){const r=await(await db()).query('SELECT id,username,role,active,created_at FROM mirazh_users ORDER BY created_at');return res.json({users:r.rows.filter(u=>!a.retired(u))});}
 if(b.action==='create-setup-link'){
  const p=await db();await ensureSetupTable(p);
  const u=(await p.query('SELECT id,username,role FROM mirazh_users WHERE id=$1',[String(b.id||'')])).rows[0];
  if(!u)throw a.fail(404,'Пользователь не найден');
  const token=randomBytes(32).toString('hex');
  const exp=new Date(Date.now()+48*3600000);
  await p.query('INSERT INTO mirazh_setup_tokens(token_hash,user_id,created_by,expires_at) VALUES($1,$2,$3,$4)',[a.digest(token),u.id,user.id,exp]);
  await p.query('INSERT INTO mirazh_audit(id,actor,action,after_content) VALUES($1,$2,$3,$4)',[randomUUID(),user.id,'create-setup-link',JSON.stringify({target:u.username,role:u.role})]);
  return res.json({ok:true,username:u.username,url:a.origin()+'/owner.html?setup='+token,expiresAt:exp.toISOString()});
 }
 if(b.action==='create-user'){
  const username=String(b.username||'').trim().toLowerCase();if(!/^[a-z0-9._@+-]{3,64}$/.test(username)||!['owner','developer','editor','viewer'].includes(b.role))throw a.fail(400,'Логин: 3–64 латинских символа, цифры, точка, дефис или подчёркивание. Выберите роль.');
  const hash=await a.passwordHash(b.password);const id=randomUUID();await tx(async c=>{const old=(await c.query('SELECT id,created_at FROM mirazh_users WHERE username=$1',[username])).rows[0];if(old&&!a.retired(old))throw a.fail(409,'Этот логин уже занят');if(old){await c.query('DELETE FROM mirazh_passkeys WHERE user_id=$1',[old.id]);await c.query('DELETE FROM mirazh_sessions WHERE user_id=$1',[old.id]);await c.query('DELETE FROM mirazh_users WHERE id=$1',[old.id]);}await c.query('INSERT INTO mirazh_users(id,username,password_hash,role) VALUES($1,$2,$3,$4)',[id,username,hash,b.role]);await c.query('INSERT INTO mirazh_audit(id,actor,action,after_content) VALUES($1,$2,$3,$4)',[randomUUID(),user.id,'create-user',JSON.stringify({id,username,role:b.role})]);});return res.json({id,username,role:b.role});
 }
 if(b.action==='reset-password'){
  const hash=await a.passwordHash(b.password);await tx(async c=>{const r=await c.query('UPDATE mirazh_users SET password_hash=$1 WHERE id=$2 RETURNING id',[hash,b.id]);if(!r.rows.length)throw a.fail(404,'Пользователь не найден');await c.query('DELETE FROM mirazh_sessions WHERE user_id=$1',[b.id]);await c.query('DELETE FROM mirazh_passkeys WHERE user_id=$1',[b.id]);await c.query('INSERT INTO mirazh_audit(id,actor,action,after_content) VALUES($1,$2,$3,$4)',[randomUUID(),user.id,'reset-password',JSON.stringify({id:b.id})]);});return res.json({ok:true});
 }
 if(b.action==='disable-user'){
  if(b.id===user.id)throw a.fail(409,'Нельзя отключить собственный вход');
  await tx(async c=>{const r=await c.query('SELECT * FROM mirazh_users WHERE id=$1 FOR UPDATE',[b.id]);if(!r.rows[0])throw a.fail(404,'Пользователь не найден');if(r.rows[0].role==='owner')throw a.fail(409,'Отключение владельца здесь не допускается');await c.query('UPDATE mirazh_users SET active=false WHERE id=$1',[b.id]);await c.query('DELETE FROM mirazh_sessions WHERE user_id=$1',[b.id]);await c.query('INSERT INTO mirazh_audit(id,actor,action,after_content) VALUES($1,$2,$3,$4)',[randomUUID(),user.id,'disable-user',JSON.stringify({id:b.id})]);});return res.json({ok:true});
 }
 throw a.fail(400,'Неизвестное действие');
 }catch(e){return a.respondError(res,e);}};
