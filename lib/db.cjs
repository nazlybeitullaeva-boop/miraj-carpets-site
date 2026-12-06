const {Pool}=require('pg');
let pool,ready;
function configured(){return !!(process.env.DATABASE_URL||process.env.POSTGRES_URL);}
function getPool(){
 if(global.__mirazhTestPool&&process.env.NODE_ENV==='test')return global.__mirazhTestPool;
 if(!configured()){const e=new Error('Постоянное хранилище ещё не подключено');e.status=503;throw e;}
 if(!pool){const url=new URL(process.env.DATABASE_URL||process.env.POSTGRES_URL);const local=/^(localhost|127\.0\.0\.1|::1)$/.test(url.hostname);for(const k of ['sslmode','sslcert','sslkey','sslrootcert'])url.searchParams.delete(k);pool=new Pool({connectionString:url.toString(),...(local?{}:{ssl:{rejectUnauthorized:true}}),max:local?10:3,idleTimeoutMillis:10000,connectionTimeoutMillis:10000,statement_timeout:15000});}
 return pool;
}
async function db(){const p=getPool();if(!ready)ready=p.query(require('./schema.cjs')).catch(e=>{ready=null;throw e;});await ready;return p;}
async function tx(fn){const client=await(await db()).connect();try{await client.query('BEGIN');const value=await fn(client);await client.query('COMMIT');return value;}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
module.exports={db,tx,configured};
