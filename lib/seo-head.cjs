'use strict';
// Коды подтверждения Яндекс Вебмастера / Google Search Console и счётчик Яндекс Метрики для <head>.
// Источник: переменные окружения (/etc/kilim.env) или настройки SEO-агента в базе (команда владельца
// «/seo set …» в Telegram). Значения кешируются в памяти, чтобы отдача страниц не ждала базу.
let state = { yandex: '', google: '', metrika: '', indexnow: '' };
const clean = (v, re) => { const s = String(v || '').trim(); return re.test(s) ? s : ''; };
function apply(settings = {}, env = process.env) {
  state = {
    yandex: clean(env.YANDEX_VERIFICATION || settings.yandexVerification, /^[a-zA-Z0-9_-]{6,80}$/),
    google: clean(env.GOOGLE_VERIFICATION || settings.googleVerification, /^[a-zA-Z0-9_-]{6,120}$/),
    metrika: clean(env.YANDEX_METRIKA_ID || settings.metrikaId, /^\d{5,12}$/),
    indexnow: clean(env.INDEXNOW_KEY || settings.indexNowKey, /^[a-zA-Z0-9-]{8,128}$/)
  };
  return state;
}
apply();
async function refresh(p) {
  if (!p) return apply();
  try {
    const r = await p.query("SELECT value FROM mirazh_settings WHERE key='seo-agent'");
    return apply(r.rows[0]?.value || {});
  } catch { return state; }
}
// Метрика без Вебвизора: сайт запрещает показ во фреймах (X-Frame-Options: DENY), запись сессий там не воспроизвести.
function html() {
  let out = '';
  if (state.yandex) out += `<meta name="yandex-verification" content="${state.yandex}">`;
  if (state.google) out += `<meta name="google-site-verification" content="${state.google}">`;
  if (state.metrika) out += `<script>(function(m,e,t,r,i,k,a){m[i]=m[i]||function(){(m[i].a=m[i].a||[]).push(arguments)};m[i].l=1*new Date();for(var j=0;j<document.scripts.length;j++){if(document.scripts[j].src===r){return;}}k=e.createElement(t),a=e.getElementsByTagName(t)[0],k.async=1,k.src=r,a.parentNode.insertBefore(k,a)})(window,document,"script","https://mc.yandex.ru/metrika/tag.js","ym");ym(${state.metrika},"init",{clickmap:true,trackLinks:true,accurateTrackBounce:true,ecommerce:"dataLayer"});</script><noscript><div><img src="https://mc.yandex.ru/watch/${state.metrika}" style="position:absolute;left:-9999px" alt=""></div></noscript>`;
  return out;
}
const indexNowKey = () => state.indexnow;
const current = () => ({ ...state });
module.exports = { apply, refresh, html, indexNowKey, current };
