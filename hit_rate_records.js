/* Display-only hit-rate records from stored graded picks with Hard Rock main-line prices. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;root.PropShopHitRateRecords=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
const SMALL_SAMPLE=30;
const MARKET_LABELS={
 NBA:{points:'Points',rebounds:'Rebounds',assists:'Assists',threes:'Threes',steals:'Steals',blocks:'Blocks',stocks:'Steals + Blocks','Steals + Blocks':'Steals + Blocks',pr:'Points + Rebounds',points_rebounds:'Points + Rebounds','Points + Rebounds':'Points + Rebounds',pa:'Points + Assists',points_assists:'Points + Assists','Points + Assists':'Points + Assists',ra:'Rebounds + Assists',rebounds_assists:'Rebounds + Assists','Rebounds + Assists':'Rebounds + Assists',pra:'PRA',PRA:'PRA'},
 NFL:{passYards:'Passing yards',passTDs:'Passing TDs',rushYards:'Rushing yards',recYards:'Receiving yards',rushRecYards:'Rush + receiving yards',receptions:'Receptions',anytime_td:'Anytime TD',winner:'Winner'}
};
const MARKET_ORDER={
 NBA:['Points','Rebounds','Assists','Points + Rebounds','Points + Assists','Rebounds + Assists','PRA','Threes','Steals','Blocks','Steals + Blocks'],
 NFL:['Passing yards','Passing TDs','Rushing yards','Receiving yards','Rush + receiving yards','Receptions','Anytime TD']
};
function num(value){return typeof value==='number'&&Number.isFinite(value)}
function time(value){return typeof value==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(value)?Date.parse(value):NaN}
function esc(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function validOdds(odds){return num(odds)&&Math.abs(odds)>=100}
function breakEvenAmerican(odds){if(!validOdds(odds))return null;return odds<0?(-odds)/((-odds)+100):100/(odds+100)}
function americanText(odds){return odds>0?'+'+odds:String(odds)}
function isGraded(pick){return !!(pick&&pick.outcome&&['win','loss'].includes(pick.outcome.status))}
function isHardRockMainLine(pick){
 if(!pick||pick.bookmaker!=='hardrockbet')return false;
 if(pick.line_type!==undefined&&pick.line_type!=='main')return false;
 if(!validOdds(pick.americanOdds))return false;
 const observed=time(pick.priceObservedAt),captured=time(pick.capturedAt),starts=time(pick.startsAt);
 if(!num(observed)||!num(captured)||!num(starts))return false;
 if(observed>captured||observed>=starts)return false;
 return true;
}
function eligible(pick){return isGraded(pick)&&isHardRockMainLine(pick)}
function marketLabel(sport,market){const key=String(market??'');return (MARKET_LABELS[sport]||{})[key]||key||'Unknown market'}
function entry(label,rows){
 const graded=rows.filter(eligible);
 const wins=graded.filter(pick=>pick.outcome.status==='win').length,losses=graded.length-wins;
 const odds=graded.map(pick=>pick.americanOdds);
 const rates=graded.map(pick=>breakEvenAmerican(pick.americanOdds));
 const averageBreakEven=rates.length?rates.reduce((sum,value)=>sum+value,0)/rates.length:null;
 const uniqueOdds=[...new Set(odds)];
 const breakEvenAt=uniqueOdds.length===1?uniqueOdds[0]:null;
 const hitRate=graded.length?wins/graded.length:null;
 const hitRatePercent=hitRate===null?null:Math.round(hitRate*100);
 const breakEvenPercent=averageBreakEven===null?null:Math.round(averageBreakEven*100);
 const breakEvenKind=graded.length===0?null:breakEvenAt!==null?'single':'average';
 const breakEvenLine=graded.length===0?null:breakEvenAt!==null?'needs '+breakEvenPercent+'% at '+americanText(breakEvenAt):'needs '+breakEvenPercent+'% average break-even';
 const smallSample=graded.length>0&&graded.length<SMALL_SAMPLE;
 const record={key:label,label,graded:graded.length,wins,losses,hitRate,hitRatePercent,breakEven:averageBreakEven,breakEvenPercent,breakEvenAt,breakEvenKind,breakEvenLine,smallSample};
 record.display=lineText(record);
 return record;
}
function lineText(record){
 if(!record||!record.graded)return 'no graded picks yet';
 let text='Hit rate '+record.hitRatePercent+'% on '+record.graded+' graded '+(record.graded===1?'pick':'picks')+' · '+record.breakEvenLine;
 if(record.smallSample)text+=' · small sample (under '+SMALL_SAMPLE+'), not a strong claim';
 return text;
}
function build(picks,now=Date.now()){
 const active=(picks||[]).filter(pick=>pick&&['NBA','NFL'].includes(pick.sport)&&pick.board!=='Automatic OVER alternate lines'&&!(pick.sport==='NBA'&&(pick.market==='first_basket'||pick.board==='Top 5 first basket')));
 const sports={};
 for(const sport of ['NBA','NFL']){
  const rows=active.filter(pick=>pick.sport===sport),models=new Map(),markets=new Map();
  for(const pick of rows){
   const model=String(pick.modelVersion||'Unknown model');
   if(!models.has(model))models.set(model,[]);models.get(model).push(pick);
   const market=marketLabel(sport,pick.market);
   if(!markets.has(market))markets.set(market,[]);markets.get(market).push(pick);
  }
  const modelRecords=[...models].map(([label,list])=>entry(label,list)).sort((a,b)=>b.graded-a.graded||a.label.localeCompare(b.label));
  const order=MARKET_ORDER[sport]||[];
  const marketRecords=[...markets].map(([label,list])=>entry(label,list)).sort((a,b)=>{const ai=order.indexOf(a.label),bi=order.indexOf(b.label);return (ai<0?999:ai)-(bi<0?999:bi)||a.label.localeCompare(b.label)});
  sports[sport]={models:modelRecords,markets:marketRecords};
 }
 return {schema:1,generatedAt:new Date(now).toISOString(),smallSampleThreshold:SMALL_SAMPLE,scope:'Graded picks with a valid stored Hard Rock main-line price only. Display only; these rates do not choose picks, slips or parlays.',limits:['Hit rate = wins divided by graded wins and losses. Pushes, voids, pending picks and picks without a valid stored Hard Rock main-line price are excluded.','Break-even is the implied probability of the stored Hard Rock price. Mixed prices use the average break-even across the graded picks in that record.','Shared games and players are related outcomes, not independent trials.','Under 30 graded picks is a small sample and is not a strong claim.'],sports};
}
function compact(report){
 const rows=list=>list.map(e=>[e.label,e.graded,e.wins,e.breakEvenAt,e.breakEvenPercent,e.breakEvenKind,e.smallSample?1:0]);
 return {schema:1,generatedAt:report.generatedAt,smallSampleThreshold:report.smallSampleThreshold,scope:report.scope,limits:report.limits,sports:Object.fromEntries(['NBA','NFL'].map(sport=>[sport,{models:rows(report.sports[sport].models),markets:rows(report.sports[sport].markets)}]))};
}
function expand(row){
 const [label,graded,wins,breakEvenAt,breakEvenPercent,breakEvenKind,small]=row;
 const losses=graded-wins,hitRatePercent=graded?Math.round(wins/graded*100):null;
 const breakEvenLine=graded?(breakEvenKind==='single'?'needs '+breakEvenPercent+'% at '+americanText(breakEvenAt):'needs '+breakEvenPercent+'% average break-even'):null;
 const record={key:label,label,graded,wins,losses,hitRatePercent,breakEvenAt,breakEvenPercent,breakEvenKind,smallSample:!!small,breakEvenLine};
 record.display=lineText(record);return record;
}
function hydrate(data){
 if(!data||data.schema!==1||!data.sports)return data;
 const out={...data,sports:{}};
 for(const sport of ['NBA','NFL']){
  const s=data.sports[sport];if(!s)continue;
  const rows=list=>(list||[]).map(row=>Array.isArray(row)?expand(row):row);
  out.sports[sport]={models:rows(s.models),markets:rows(s.markets)};
 }
 return out;
}
function renderRecord(record){
 return '<p class="hit-rate-record-line'+(record.smallSample?' small-sample':'')+'" data-record-key="'+esc(record.key)+'"><strong>'+esc(record.label)+'</strong> <span>'+esc(record.display)+'</span></p>';
}
function renderSport(data,sport){
 data=hydrate(data);
 const s=data&&data.sports&&data.sports[sport];
 if(!s)return '<p class="muted">No graded records are available for '+esc(sport)+'. No hit-rate claim.</p>';
 return '<div class="hit-rate-records" data-record-sport="'+esc(sport)+'"><h3>'+esc(sport)+' hit-rate records</h3><p class="muted">'+esc(data.scope||'')+'</p><div class="hit-rate-records-grid"><div><h4>By model</h4>'+s.models.map(renderRecord).join('')+'</div><div><h4>By prop market</h4>'+s.markets.map(renderRecord).join('')+'</div></div></div>';
}
function renderAll(data){return ['NBA','NFL'].map(sport=>renderSport(data,sport)).join('')}
return {SMALL_SAMPLE,breakEvenAmerican,americanText,isGraded,isHardRockMainLine,eligible,marketLabel,lineText,entry,build,compact,hydrate,renderRecord,renderSport,renderAll};
});
