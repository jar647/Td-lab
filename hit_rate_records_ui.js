/* Mount display-only hit-rate records on pages with [data-hit-rate-records] or auto-mount on NBA, NFL and analyst pages. */
(function(){
'use strict';
const api=globalThis.PropShopHitRateRecords;
function style(){
 if(typeof document==='undefined'||document.getElementById('hit-rate-records-style'))return;
 const el=document.createElement('style');el.id='hit-rate-records-style';
 el.textContent='.hit-rate-records-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:12px}.hit-rate-records h3{margin:4px 0 6px}.hit-rate-records h4{margin:10px 0 4px;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#9fb8aa}.hit-rate-record-line{margin:3px 0;font-size:12px;line-height:1.45;color:#c5e1d3;overflow-wrap:anywhere}.hit-rate-record-line strong{color:#eafff4}.hit-rate-record-line.small-sample span{color:#d8c59a}';
 document.head.appendChild(el);
}
function ensureContainers(){
 if(typeof document==='undefined'||document.querySelector('[data-hit-rate-records]'))return;
 const path=typeof location!=='undefined'?location.pathname:'';
 let mode='NFL',anchor=null,title='NFL hit-rate records',id='nfl-hit-rate-records';
 if(/nba\.html$/i.test(path)){mode='NBA';title='NBA hit-rate records';id='nba-hit-rate-records';anchor=document.getElementById('nba-best-slips-today');}
 else if(/analyst\.html$/i.test(path)){mode='ALL';title='Model and market hit-rate records';id='hit-rate-records';anchor=document.getElementById('results');}
 else{anchor=document.getElementById('nfl-best-slips-today');}
 const section=document.createElement('section');section.className='panel';section.id=id;
 const heading=document.createElement('h2');heading.textContent=title;
 const body=document.createElement('div');body.setAttribute('data-hit-rate-records',mode);body.textContent='Loading graded records…';
 section.appendChild(heading);section.appendChild(body);
 if(anchor&&anchor.parentNode){if(mode==='ALL'&&anchor.id==='results')anchor.parentNode.insertBefore(section,anchor);else anchor.parentNode.insertBefore(section,anchor.nextSibling);}
 else{const main=document.querySelector('main');if(main)main.insertBefore(section,main.firstChild);else document.body.appendChild(section);}
}
function mount(root,data){
 const mode=root.getAttribute('data-hit-rate-records')||'ALL';
 if(!api||!data||!data.sports){root.innerHTML='<p class="muted">Graded records unavailable. No hit-rate claim.</p>';return;}
 root.innerHTML=mode==='ALL'?api.renderAll(data):api.renderSport(data,mode);
}
async function load(){
 style();ensureContainers();
 const roots=[...document.querySelectorAll('[data-hit-rate-records]')];if(!roots.length)return;
 roots.forEach(root=>{root.innerHTML='<p class="muted">Loading graded records…</p>'});
 try{
  const res=await fetch('./data/recommendations/hit_rate_records.json',{cache:'no-store'});
  if(!res.ok)throw Error('Report not published');
  const data=await res.json();if(data.schema!==1)throw Error('Unknown report schema');
  roots.forEach(root=>mount(root,data));
 }catch(e){roots.forEach(root=>{root.innerHTML='<p class="muted">Graded records unavailable. No hit-rate claim.</p>'})}
}
if(typeof document!=='undefined'){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',load);else load();}
globalThis.PropShopHitRateRecordsUI={mount,load,ensureContainers};
})();
