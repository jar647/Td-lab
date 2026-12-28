/* Mount display-only closing-price records on analyst and Learning Center pages. */
(function(){
'use strict';
const api=globalThis.PropShopClosingPriceValue;
function style(){
 if(typeof document==='undefined'||document.getElementById('closing-price-value-style'))return;
 const el=document.createElement('style');el.id='closing-price-value-style';
 el.textContent='.closing-price-record-line{margin:3px 0;font-size:12px;line-height:1.45;color:#c5e1d3;overflow-wrap:anywhere}.closing-price-record-line strong{color:#eafff4}.closing-price-record-line.small-sample span{color:#d8c59a}.closing-price-records h3{margin:4px 0 6px}.closing-price-records h4{margin:10px 0 4px;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#9fb8aa}';
 document.head.appendChild(el);
}
function ensureContainers(){
 if(typeof document==='undefined'||document.querySelector('[data-closing-price-value]'))return;
 const path=typeof location!=='undefined'?location.pathname:'';
 if(!/analyst\.html$/i.test(path))return;
 const section=document.createElement('section');section.className='panel';section.id='closing-price-records';
 const heading=document.createElement('h2');heading.textContent='Closing-price records';
 const body=document.createElement('div');body.setAttribute('data-closing-price-value','ALL');body.textContent='Loading closing-price records…';
 section.appendChild(heading);section.appendChild(body);
 const hitRate=document.getElementById('hit-rate-records');
 if(hitRate&&hitRate.parentNode){hitRate.parentNode.insertBefore(section,hitRate.nextSibling);return;}
 const anchor=document.getElementById('results');
 if(anchor&&anchor.parentNode){anchor.parentNode.insertBefore(section,anchor);return;}
 const main=document.querySelector('main');if(main)main.insertBefore(section,main.firstChild);else document.body.appendChild(section);
}
function mount(root,data){
 if(!api||!data||!data.sports){root.innerHTML='<p class="muted">Closing-price records unavailable. No closing-price claim.</p>';return;}
 root.innerHTML=api.renderAll(data);
}
async function load(){
 style();ensureContainers();
 const roots=[...document.querySelectorAll('[data-closing-price-value]')];if(!roots.length)return;
 roots.forEach(root=>{root.innerHTML='<p class="muted">Loading closing-price records…</p>'});
 try{
  const res=await fetch('./data/recommendations/closing_price_value.json',{cache:'no-store'});
  if(!res.ok)throw Error('Report not published');
  const data=await res.json();if(data.schema!==1)throw Error('Unknown report schema');
  roots.forEach(root=>mount(root,data));
 }catch(e){roots.forEach(root=>{root.innerHTML='<p class="muted">Closing-price records unavailable. No closing-price claim.</p>'})}
}
if(typeof document!=='undefined'){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',load);else load();}
globalThis.PropShopClosingPriceValueUI={mount,load,ensureContainers};
})();
