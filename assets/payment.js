// Оплата ЮKassa: отдельный файл вместо inline-скрипта, чтобы страница жила под строгим CSP
// (script-src 'self'), как остальные страницы сайта.
'use strict';
(()=>{
const $=id=>document.getElementById(id),rub=c=>(c/100).toLocaleString('ru-RU',{style:'currency',currency:'RUB'});
const params=new URLSearchParams(location.search);let ref='';
if(location.hash.length>1){ref=location.hash.slice(1);const id=ref.split('.')[0];localStorage.setItem('pay:'+id,JSON.stringify({ref,at:Date.now()}));history.replaceState(null,'',location.pathname+'?order='+encodeURIComponent(id));}
else if(params.get('order')){try{const s=JSON.parse(localStorage.getItem('pay:'+params.get('order')));if(s&&Date.now()-s.at<30*86400000)ref=s.ref;}catch{}}
async function api(body){const r=await fetch('/api/payment',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,ref})});let d;try{d=await r.json();}catch{throw Error('Нет связи с сервером. Проверьте интернет и повторите.');}if(!r.ok)throw Error(d.error||'Ошибка');return d;}
function state(kind,title,text){$('state').hidden=false;$('state-icon').textContent={ok:'✓',bad:'✕',wait:'…',info:'ℹ'}[kind];$('state-icon').className='icon '+(kind==='ok'?'ok':kind==='bad'?'bad':'');$('state-title').textContent=title;$('state-text').textContent=text||'';}
let polls=0;
function render(d){
 $('subtitle').textContent=`${d.shopName} · заказ ${d.number}`;$('test-mode').hidden=!d.test;$('summary').hidden=false;
 $('items').replaceChildren(...d.items.map(i=>{const tr=document.createElement('tr'),a=document.createElement('td'),b=document.createElement('td');a.textContent=i.name+(i.quantity>1?` × ${i.quantity}`:'');b.textContent=rub(i.price*i.quantity);tr.append(a,b);return tr;}));
 $('total').textContent=rub(d.amount);$('pay').textContent='Оплатить '+rub(d.amount);
 if(!$('methods').children.length)$('methods').replaceChildren(...d.methods.map((m,i)=>{const l=document.createElement('label'),r=document.createElement('input');r.type='radio';r.name='method';r.value=m.id;r.checked=i===0;l.append(r,document.createTextNode(m.label));return l;}));
 const canPay=['awaiting_payment','pending'].includes(d.status)&&!d.expired;$('pay-form').hidden=!canPay;$('state').hidden=true;
 if(['paid','partially_refunded'].includes(d.status))return state('ok','Оплата прошла успешно','Спасибо! Подтверждение оплаты получено от ЮKassa. Мы свяжемся с вами для согласования доставки.'+(d.test?' (тестовый платёж)':''));
 if(d.status==='refunded')return state('info','По заказу оформлен возврат','Деньги возвращаются на исходный способ оплаты. Срок зачисления зависит от банка.');
 if(d.status==='cancelled')return state('bad','Заказ отменён','Если это ошибка, свяжитесь с магазином.');
 if(d.status==='awaiting_approval')return state('info','Заказ проверяется','Оплата станет доступна после подтверждения магазином. Обновите страницу позже.');
 if(d.expired&&canPay===false&&d.status!=='paid')return state('bad','Срок оплаты истёк','Запросите у магазина новую ссылку.');
 if(d.payment?.status==='canceled'&&params.get('order'))state('bad','Оплата не прошла',(d.payment.reason||'Платёж отменён')+'. Деньги не списаны. Можно повторить оплату или выбрать другой способ.');
 else if(d.status==='pending'&&params.get('order')){state('wait','Проверяем оплату…','Ожидаем подтверждение от ЮKassa. Обычно это занимает несколько секунд.');if(polls++<20)setTimeout(load,3000);else state('info','Оплата ещё обрабатывается','Если вы завершили оплату, статус обновится автоматически. Можно закрыть страницу — повторно платить не нужно.');}
}
async function load(){try{render(await api({action:'status',refresh:true}));}catch(e){$('subtitle').textContent='';state('bad','Не удалось открыть заказ',e.message);}}
$('pay-form').onsubmit=async e=>{e.preventDefault();const b=$('pay');if(b.disabled)return;b.disabled=true;const label=b.textContent;b.innerHTML='<span class="spinner"></span>Переход в ЮKassa…';$('error').textContent='';
 try{const d=await api({action:'pay',method:new FormData(e.target).get('method')||'any'});location.assign(d.confirmationUrl);}
 catch(err){$('error').textContent=err.message;b.disabled=false;b.textContent=label;load();}};
window.addEventListener('pageshow',e=>{if(e.persisted){$('pay').disabled=false;load();}});
if(!ref){$('subtitle').textContent='';state('bad','Ссылка на оплату не найдена','Откройте ссылку из сообщения магазина ещё раз.');}else load();
})();
