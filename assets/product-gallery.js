'use strict';
(function () {
 const placeholder='/assets/photo-unavailable.svg';
 for(const gallery of document.querySelectorAll('.gallery')){
  const handle=img=>{
   if(img.getAttribute('src')===placeholder){img.alt='';img.style.visibility='hidden';return;}
   img.remove();
   if(!gallery.querySelector('img')){
    const next=document.createElement('img');next.src=placeholder;next.alt='Фото уточняется';next.width=440;next.height=520;gallery.append(next);
   }
  };
  gallery.addEventListener('error',e=>{if(e.target.tagName==='IMG')handle(e.target);},true);
  for(const img of gallery.querySelectorAll('img')){img.style.fontSize='0';img.style.color='transparent';if(img.complete&&!img.naturalWidth)handle(img);}
 }
})();
