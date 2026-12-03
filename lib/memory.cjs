 'use strict';
const {randomUUID, createHash}=require('node:crypto');
// Append-only journal: stale request snapshots cannot overwrite another turn.
async function append(p,key,turns,legacy=false){
 for(const [index,h] of turns.entries()){
  const data={...h,text:String(h.text||'').slice(0,12000),at:h.at||new Date().toISOString()};
  const id=legacy ? createHash('sha256').update(key+'|'+index+'|'+JSON.stringify(h)).digest('hex') : randomUUID();
  await p.query('INSERT INTO mirazh_ai_messages(id,chat_key,role,data) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING',[id,key,h.role,JSON.stringify(data)]);
 }
}
async function load(p,key,limit=40){
 const rows=(await p.query('SELECT data FROM mirazh_ai_messages WHERE chat_key=$1 ORDER BY seq DESC LIMIT $2',[key,limit])).rows;
 return rows.reverse().map(r=>r.data);
}
module.exports={append,load};
