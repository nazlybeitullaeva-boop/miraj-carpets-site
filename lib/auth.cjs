const crypto=require('node:crypto');const {promisify}=require('node:util');const scrypt=promisify(crypto.scrypt);const {db}=require('./db.cjs');const {admin}=require('./commerce.cjs');
const cookieName='__Secure-mirazh-session';
const fail=(status,message)=>Object.assign(new Error(message),{status});
const digest=x=>crypto.createHash('sha256').update(x).digest('hex');
function origin(){return new URL(process.env.SITE_URL||'https://kilim.site').origin;}
// Действия, которые только читают данные: их можно звать без Origin (серверные проверки,
// мониторинг). Всё, что меняет данные, по-прежнему требует Origin сайта.
const READ_ONLY_ACTIONS=new Set(['stock-db']);
function safeRequest(req){
  if(req.method==='GET')return;
  if(admin(req))return;
  const action=req.body&&req.body.action;
  if(READ_ONLY_ACTIONS.has(action)&&req.headers.origin===undefined)return;
  if(req.headers.origin!==origin()||req.headers['x-requested-with']!=='Mirazh')throw fail(403,'Запрос отклонён. Обновите страницу кабинета.');
}
function cookie(req,name=cookieName){return (req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='))?.slice(name.length+1)||'';}
// ACCESS_RESET_AT (ISO time): every account created before it is retired — its password, sessions and Face ID stop working.
function resetAt(){const t=Date.parse(process.env.ACCESS_RESET_AT||'');return Number.isFinite(t)?t:null;}
function retired(u){const t=resetAt();return !!(t&&u&&new Date(u.created_at).getTime()<t);}
async function actor(req){if(process.env.CRM_ENABLED==='0')throw fail(410,'Кабинет отключён');if(admin(req))return {id:'owner-key',username:'Владелец',role:'owner',bootstrap:true};const token=cookie(req)||String(req.headers['x-mirazh-session']||'');if(!/^[a-f0-9]{64}$/.test(token))throw fail(401,'Войдите в кабинет');const result=await(await db()).query('SELECT u.id,u.username,u.role,u.created_at FROM mirazh_sessions s JOIN mirazh_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active=true',[digest(token)]);const u=result.rows[0];if(!u||retired(u))throw fail(401,'Сессия завершена. Войдите снова');return {id:u.id,username:u.username,role:u.role};}
function permit(user,roles){const eff=user&&user.role==='developer'?'owner':user&&user.role;if(!roles.includes(user&&user.role)&&!roles.includes(eff))throw fail(403,'Недостаточно прав для этого действия');}
async function passwordHash(password){if(typeof password!=='string'||password.length<12||password.length>256)throw fail(400,'Пароль должен содержать от 12 до 256 символов');const salt=crypto.randomBytes(16).toString('hex');const key=await scrypt(password,salt,64);return salt+':'+key.toString('hex');}
async function passwordMatches(password,stored){if(typeof password!=='string'||password.length>256)return false;const [salt,hash]=(stored||'').split(':');const key=await scrypt(password,salt||'dummy-login-salt',64);const expected=Buffer.from(hash||'00'.repeat(64),'hex');return expected.length===key.length&&crypto.timingSafeEqual(key,expected)&&!!hash;}
// Owner stays signed in on their own devices for 14 days (SESSION_DAYS); "Выйти" or a password change ends it.
const SESSION_SECONDS=Math.round(Math.min(30,Math.max(1,Number(process.env.SESSION_DAYS)||14))*86400);
async function newSession(res,id){const token=crypto.randomBytes(32).toString('hex');await(await db()).query('INSERT INTO mirazh_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)',[digest(token),id,new Date(Date.now()+SESSION_SECONDS*1000)]);res.setHeader('Set-Cookie',`${cookieName}=${token}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`);return token;}
async function limit(bucket,max=8,minutes=15){const p=await db();const key=digest(bucket);const existing=await p.query('INSERT INTO mirazh_login_limits(bucket,attempts,expires_at) VALUES($1,1,$2) ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN mirazh_login_limits.expires_at<now() THEN 1 ELSE mirazh_login_limits.attempts+1 END,expires_at=CASE WHEN mirazh_login_limits.expires_at<now() THEN EXCLUDED.expires_at ELSE mirazh_login_limits.expires_at END RETURNING attempts',[key,new Date(Date.now()+minutes*60000)]);if(existing.rows[0].attempts>max)throw fail(429,minutes===15?"Слишком много попыток. Повторите через 15 минут.":"Слишком много сообщений. Попробуйте позже.");}
async function clearLimit(bucket){await(await db()).query('DELETE FROM mirazh_login_limits WHERE bucket=$1',[digest(bucket)]);}
function respondError(res,e){if(process.env.KILIM_DEBUG)console.error('RESPOND-ERROR:',e&&e.stack);return res.status(e.status||503).json({error:e.status?e.message:'Сервис временно недоступен. Изменения не подтверждены; повторите позже.'});}
module.exports={retired,actor,permit,safeRequest,origin,cookie,cookieName,digest,fail,passwordHash,passwordMatches,newSession,limit,clearLimit,respondError};
