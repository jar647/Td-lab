/* CoOk It Up local quick-slip organizer. Picks stay on this device. */
(function(root){
 'use strict';
 const KEY='cookitup_quick_slip_v1';
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const encode=value=>encodeURIComponent(JSON.stringify(value)).replace(/'/g,'%27');
 const decode=value=>JSON.parse(decodeURIComponent(value));
 let picks=[];
 try{const saved=JSON.parse(root.localStorage?.getItem(KEY)||'[]');if(Array.isArray(saved))picks=saved}catch(_){}
 const listeners=new Set();
 let panel,launcher,ratingRecovery;
 function save(){try{root.localStorage?.setItem(KEY,JSON.stringify(picks))}catch(_){}update();for(const fn of listeners)fn()}
 function button(pick){return '<button type="button" class="quick-slip-add" data-quick-slip="'+encode(pick)+'">＋ Add to Quick Slip</button>'}
 function createButton(pick){
  const el=root.document.createElement('button');el.type='button';el.className='quick-slip-add';el.dataset.quickSlip=encode(pick);el.textContent='＋ Add to Quick Slip';return el;
 }
 function nflSide(pick){
  const explicit=String(pick.side||'').trim().toLowerCase().replace(/[ -]+/g,'_');
  if(explicit)return explicit==='atleast'?'at_least':explicit;
  const label=String(pick.recommendation||'').trim();
  const direction=/^(over|under)\b/i.exec(label);
  if(direction)return direction[1].toLowerCase();
  if(/^\d+(?:\.\d+)?\s*\+/.test(label))return 'at_least';
  const line=pick.recommendationLine??pick.line;
  if(line===null||line===undefined||line==='')return 'winner';
  const numeric=Number(line);
  return Number.isFinite(numeric)?Number.isInteger(numeric)?'at_least':'over':'unknown';
 }
 function addFromButton(button){
  let pick;try{pick=decode(button.dataset.quickSlip)}catch(_){return}
  for(const [inputKey,valueKey] of [['lineInputId','line'],['overOddsInputId','overOdds'],['underOddsInputId','underOdds']]){
   const input=pick[inputKey]&&root.document?.getElementById(pick[inputKey]);
   if(input)pick[valueKey]=input.value.trim()||null;
   delete pick[inputKey];
  }
  if(pick.sport==='NBA'){
   pick.ratingRecalculated=false;pick.ratingNote=null;
   const price=pick.ratedSide&&pick[String(pick.ratedSide).toLowerCase()+'Odds'];
   if(!validRating(pick)||Number(pick.line)!==Number(pick.ratedLine)||!price||Number(price)!==Number(pick.ratedOdds)||String(pick.side).toUpperCase()!==pick.ratedSide)pick.propScore=null;
   pick.ratingSavedAt=pick.propScore===null?null:new Date().toISOString();
  }
  const baseKey=[pick.sport,pick.game,pick.player,pick.market,pick.recommendationLine??pick.line??''].join('|').toLowerCase();
  const nfl=String(pick.sport||'').toUpperCase()==='NFL',side=nfl?nflSide(pick):null;
  const key=nfl?baseKey+'|'+side:baseKey;
  // Legacy NFL keys have no direction. Match them only when their original
  // recommendation means the same thing; OVER 80 and 80+ settle differently.
  const exists=picks.findIndex(p=>nfl?(p.key===key||p.key===baseKey)&&nflSide(p)===side:p.key===key);
  if(exists>=0)picks[exists]={...picks[exists],...pick,key};else picks.push({...pick,key});
  save();
  const old=button.textContent;button.textContent='Added ✓';button.classList.add('is-added');
  setTimeout(()=>{if(button.isConnected){button.textContent=old;button.classList.remove('is-added')}},1200);
 }
 function recommendation(pick){
  if(pick.recommendation)return pick.recommendation;
  const line=pick.recommendationLine??pick.line;
  const market=pick.market||'Player prop';
  if(line===null||line===undefined||line==='')return market;
  const numeric=Number(line);
  return Number.isFinite(numeric)?(Number.isInteger(numeric)?numeric+'+ '+market:'Over '+numeric+' '+market):String(line)+' '+market;
 }
 function validRating(pick){return typeof pick.propScore==='number'&&Number.isInteger(pick.propScore)&&pick.propScore>=0&&pick.propScore<=100}
 function formatRating(pick){
  if(pick.researchMethod==='unpriced-over-alt-v1')return 'Matchup confidence '+esc(pick.matchupConfidence??pick.researchScore)+'/100 · heuristic, not probability · unpriced';
  if(pick.sport!=='NBA')return '';
  if(pick.researchMethod==='position-history')return 'Position matchup · historical results';
  if(Number(pick.matchupBoost)>0&&pick.matchupGames)return 'Matchup research · not a priced bet';
  if(!validRating(pick))return pick.ratingNote?'Rating unavailable · '+pick.ratingNote:'No saved rating';
  const odds=Number(pick.ratedOdds),price=Number.isFinite(odds)&&Math.abs(odds)>=100?' · at '+(odds>0?'+':'')+odds:'';
  return (pick.ratingRecalculated?'Recalculated rating ':'Saved rating ')+pick.propScore+'/100'+price+' · ranking, not win probability';
 }
 function scoreBadge(pick){
  const score=[pick.propScore,pick.researchScore,pick.matchupConfidence]
   .find(value=>Number.isFinite(value)&&value>=0&&value<=100);
  if(score===undefined)return '';
  const kind=validRating(pick)?'Saved prop rating':'Matchup score';
  return '<span class="quick-slip-score" aria-label="'+kind+' '+score+' out of 100">'+score+'/100</span>';
 }
 function positionSuffix(pick){
  const code=String(pick.position||'').toUpperCase();
  return pick.sport==='NBA'&&['PG','SG','SF','PF','C'].includes(code)?' · '+code:'';
 }
 function row(pick,index){
  const has=(value)=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value));
  const sample=has(pick.sampleHits)&&has(pick.sampleSize)&&Number(pick.sampleSize)>0
   ?'<span class="quick-slip-sample">Sample '+esc(pick.sampleHits)+'/'+esc(pick.sampleSize)+' ('+(100*Number(pick.sampleHits)/Number(pick.sampleSize)).toFixed(0)+'%)</span>':'';
  const matchupResearch=pick.sport==='NBA'&&Number.isFinite(Number(pick.matchupBoost))&&Number(pick.matchupBoost)>0&&Number.isFinite(Number(pick.matchupGames))
   ?'<span class="quick-slip-sample">Matchup adjustment +'+(100*Number(pick.matchupBoost)).toFixed(1)+'% · '+esc(pick.matchupGames)+' opponent games · research only</span>':'';
  const firstBasket=pick.sport==='NBA'&&pick.market==='First basket'&&has(pick.firstBasketProbability)&&Number(pick.firstBasketProbability)>=0&&Number(pick.firstBasketProbability)<=1
   ?'<span class="quick-slip-sample">First basket estimate '+(100*Number(pick.firstBasketProbability)).toFixed(1)+'% · experimental, unvalidated</span>':'';
  const scenario=has(pick.scenarioRate)
   ?'<span class="quick-slip-sample">Scenario '+(100*Number(pick.scenarioRate)).toFixed(1)+'% · uncalibrated</span>':'';
  const matchup=has(pick.matchupEdge)
   ?'<span class="quick-slip-sample">Matchup '+(Number(pick.matchupEdge)>=0?'+':'')+(100*Number(pick.matchupEdge)).toFixed(0)+'% vs sample</span>':'';
  const edge=has(pick.estimatedEdge)
   ?'<span class="quick-slip-edge">Edge '+(Number(pick.estimatedEdge)>=0?'+':'')+(100*Number(pick.estimatedEdge)).toFixed(1)+'% vs '+esc(pick.edgeBasis||'price')+' · uncalibrated</span>':'';
  return '<article class="quick-slip-row"><div class="quick-slip-pick"><div><div class="quick-slip-name"><strong>'+esc((pick.player||'Player')+positionSuffix(pick))+'</strong>'+scoreBadge(pick)+'</div><div class="quick-slip-recommendation">'+esc(recommendation(pick))+'</div><div class="quick-slip-evidence">'+(formatRating(pick)?'<span class="quick-slip-rating">'+esc(formatRating(pick))+'</span>':'')+firstBasket+matchupResearch+sample+matchup+scenario+edge+'</div></div><button type="button" class="quick-slip-remove" aria-label="Remove '+esc(pick.player||'player')+' from Quick Slip" data-slip-remove="'+index+'">×</button></div></article>';
 }
 function recoverRatings(resolve){
  let recovered=0,unresolved=0,changed=false;
  for(const pick of picks){
   if(pick.sport!=='NBA'||['position-history','unpriced-over-alt-v1'].includes(pick.researchMethod)||validRating(pick))continue;
   const result=resolve({...pick});if(!result)continue;
   if(validRating(result)){
    for(const key of ['propScore','ratedLine','ratedSide','ratedOdds','overOdds','underOdds'])if(result[key]!==undefined)pick[key]=result[key];
    pick.ratingRecalculated=true;pick.ratingSavedAt=new Date().toISOString();delete pick.ratingNote;recovered++;
   }else{pick.ratingNote=String(result.ratingNote||'Needs a price check');unresolved++}
   changed=true;
  }
  if(changed)save();return {recovered,unresolved};
 }
 function update(){
  if(!panel||!launcher)return;
  const count=panel.querySelector('[data-slip-count]');if(count)count.textContent=String(picks.length);
  launcher.textContent='Quick Slip · '+picks.length;
  const repair=panel.querySelector('.quick-slip-repair');if(repair)repair.hidden=!ratingRecovery||!picks.some(p=>p.sport==='NBA'&&!['position-history','unpriced-over-alt-v1'].includes(p.researchMethod)&&!validRating(p));
  const list=panel.querySelector('[data-slip-list]');if(!list)return;
  list.innerHTML=picks.length?picks.map(row).join(''):'<p class="quick-slip-empty">Your slip is empty. Tap “Add to Quick Slip” beside a recommendation.</p>';
 }
 function open(){panel?.scrollIntoView({behavior:'smooth',block:'start'})}
 function remove(index){picks.splice(index,1);save()}
 function mount(){
  if(root.document.getElementById('quickSlipPanel'))return;
  const style=root.document.createElement('style');
  style.textContent='.quick-slip-panel{scroll-margin-top:18px;border:1px solid #42a77a;background:#10291e;border-radius:14px;padding:16px;margin:14px 0;color:#eafff4}.quick-slip-panel h2{margin:0 0 6px}.quick-slip-help,.quick-slip-meta{font-size:12px;line-height:1.5;color:#a9c7b7}.quick-slip-row{border-top:1px solid #315644;padding:12px 0}.quick-slip-pick{display:flex;justify-content:space-between;align-items:center;gap:12px}.quick-slip-pick strong{font-size:16px}.quick-slip-name{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px}.quick-slip-score{display:inline-block;padding:2px 7px;border:1px solid #398660;border-radius:6px;background:#163a2b;color:#8bf2bf;font-size:12px;line-height:1.4;font-weight:800;white-space:nowrap}.quick-slip-recommendation{font-weight:750;color:#72f1b8;margin-top:3px}.quick-slip-evidence{display:flex;flex-wrap:wrap;gap:5px 12px;margin-top:4px}.quick-slip-sample,.quick-slip-edge{font-size:12px;line-height:1.5;color:#a9c7b7}.quick-slip-rating{display:block;flex-basis:100%;font-size:14px;font-weight:800;color:#72f1b8}.quick-slip-edge{color:#ffce7d}.quick-slip-add{display:inline-block;margin:8px 0;padding:9px 12px;border:1px solid #269b69;border-radius:9px;background:#123927;color:#72f1b8;font-weight:800;cursor:pointer}.quick-slip-add.is-added{background:#1b8259;color:white}.quick-slip-remove,.quick-slip-clear{border:1px solid #55705f;border-radius:8px;background:#16281e;color:#eafff4;padding:5px 10px;cursor:pointer}.quick-slip-remove{width:34px;height:34px;flex:none;font-size:23px;line-height:1}.quick-slip-launcher{position:fixed;right:14px;bottom:18px;z-index:10000;border:1px solid #68f3b4;border-radius:999px;background:#0f3525;color:#88ffbf;padding:12px 16px;font-weight:900;box-shadow:0 5px 20px #0008}.quick-slip-empty{color:#b6cfc0}.quick-slip-warning{color:#ffce7d;font-size:12px;margin:8px 0}';
  root.document.head.appendChild(style);
  panel=root.document.createElement('section');panel.id='quickSlipPanel';panel.className='quick-slip-panel';
  panel.innerHTML='<h2>Quick Slip <span data-slip-count>0</span></h2><p class="quick-slip-help">Your saved player props in one place. Enter every selection manually in your sportsbook.</p><div data-slip-list></div><p class="quick-slip-warning">Research organizer only. Check the live line, price, player status, and parlay eligibility yourself. Nothing is sent to Hard Rock.</p><button type="button" class="quick-slip-repair" hidden>Recover missing ratings</button><p id="quickSlipRatingStatus" class="quick-slip-meta" role="status"></p><button type="button" class="quick-slip-clear">Clear slip</button>';
  const main=root.document.querySelector('main');if(main)main.prepend(panel);else root.document.body.prepend(panel);
  launcher=root.document.createElement('button');launcher.type='button';launcher.id='quickSlipLauncher';launcher.className='quick-slip-launcher';launcher.textContent='Quick Slip · 0';launcher.setAttribute('aria-label','Open Quick Slip');
  if(root.document.querySelector('.foot'))launcher.style.bottom='calc(88px + env(safe-area-inset-bottom))';
  root.document.body.appendChild(launcher);
  root.document.addEventListener('click',event=>{
   const addButton=event.target.closest?.('.quick-slip-add');if(addButton){addFromButton(addButton);return}
   if(event.target.closest?.('#quickSlipLauncher')){open();return}
   if(event.target.closest?.('.quick-slip-repair')){const result=ratingRecovery?.();const status=root.document.getElementById('quickSlipRatingStatus');if(status)status.textContent=result?result.recovered+' ratings recovered; '+result.unresolved+' need attention.':'NBA inputs are still loading. Try again in a moment.';return}
   const removeButton=event.target.closest?.('[data-slip-remove]');if(removeButton){remove(Number(removeButton.dataset.slipRemove));return}
   if(event.target.closest?.('.quick-slip-clear')){picks=[];save()}
  });
  update();
 }
 const api={onChange:fn=>{listeners.add(fn);return ()=>listeners.delete(fn)},button,createButton,addFromButton,formatRecommendation:recommendation,formatRating,recoverRatings,setRatingRecovery:fn=>{ratingRecovery=fn;update()},add:pick=>{const b={dataset:{quickSlip:encode(pick)},textContent:'Added',classList:{add(){}},isConnected:false};addFromButton(b)},open,clear:()=>{picks=[];save()},getPicks:()=>picks.map(x=>({...x}))};
 root.CookItUpQuickSlip=api;
 if(root.document)mount();
})(typeof window!=='undefined'?window:globalThis);
(function(){if(typeof document==='undefined'||typeof window==='undefined')return;const load=()=>{if(document.getElementById('hit-rate-records-loader'))return;const core=document.createElement('script');core.id='hit-rate-records-loader';core.async=false;core.src='./hit_rate_records.js?v=hit-rate-records-v1';core.onload=()=>{const ui=document.createElement('script');ui.src='./hit_rate_records_ui.js?v=hit-rate-records-v1';ui.onload=()=>{const close=document.createElement('script');close.src='./closing_price_value.js?v=closing-price-value-v1';close.onload=()=>{const closeUi=document.createElement('script');closeUi.src='./closing_price_value_ui.js?v=closing-price-value-v1';document.head.appendChild(closeUi);};document.head.appendChild(close);};document.head.appendChild(ui);};document.head.appendChild(core);};if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',load);else load();})();
