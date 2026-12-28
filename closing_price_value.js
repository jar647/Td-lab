/* Display-only closing-price value from stored graded picks with Hard Rock main-line pick and closing quotes. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;root.PropShopClosingPriceValue=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
const SMALL_SAMPLE=30;
const MARKET_LABELS={
 NBA:{points:'Points',rebounds:'Rebounds',assists:'Assists',threes:'Threes',steals:'Steals',blocks:'Blocks',stocks:'Steals + Blocks','Steals + Blocks':'Steals + Blocks',pr:'Points + Rebounds',points_rebounds:'Points + Rebounds','Points + Rebounds':'Points + Rebounds',pa:'Points + Assists',points_assists:'Points + Assists','Points + Assists':'Points + Assists',ra:'Rebounds + Assists',rebounds_assists:'Rebounds + Assists','Rebounds + Assists':'Rebounds + Assists',pra:'PRA',PRA:'PRA'},
 NFL:{passYards:'Passing yards',pass_yds:'Passing yards',passTDs:'Passing TDs',pass_tds:'Passing TDs',rushYards:'Rushing yards',rush_yds:'Rushing yards',recYards:'Receiving yards',rec_yds:'Receiving yards',rushRecYards:'Rush + receiving yards',receptions:'Receptions',anytime_td:'Anytime TD',winner:'Winner'}
};
const MARKET_ORDER={
 NBA:['Points','Rebounds','Assists','Points + Rebounds','Points + Assists','Rebounds + Assists','PRA','Threes','Steals','Blocks','Steals + Blocks'],
 NFL:['Passing yards','Passing TDs','Rushing yards','Receiving yards','Rush + receiving yards','Receptions','Anytime TD']
};
const MARKET_ALIASES={
 NBA:{pr:'points_rebounds',pa:'points_assists',ra:'rebounds_assists',pra:'pra','Points + Rebounds':'points_rebounds','Points + Assists':'points_assists','Rebounds + Assists':'rebounds_assists',PRA:'pra','Steals + Blocks':'stocks'},
 NFL:{passYards:'pass_yds',passTDs:'pass_tds',rushYards:'rush_yds',recYards:'rec_yds',rushRecYards:'rush_rec_yds',anytime_td:'player_anytime_td'}
};
function num(value){return typeof value==='number'&&Number.isFinite(value)}
function time(value){return typeof value==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(value)?Date.parse(value):NaN}
function esc(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function validOdds(odds){return num(odds)&&Math.abs(odds)>=100}
function impliedProbability(odds){if(!validOdds(odds))return null;return odds<0?(-odds)/((-odds)+100):100/(odds+100)}
function advantagePp(entryOdds,closingOdds){
 const entry=impliedProbability(entryOdds),closing=impliedProbability(closingOdds);
 if(entry===null||closing===null)return null;
 return (closing-entry)*100;
}
function beatClose(entryOdds,closingOdds){
 const value=advantagePp(entryOdds,closingOdds);
 return value!==null&&value>1e-9;
}
function isGraded(pick){return !!(pick&&pick.outcome&&['win','loss'].includes(pick.outcome.status))}
function isHardRockMainPick(pick){
 if(!pick||pick.bookmaker!=='hardrockbet')return false;
 if(pick.line_type!==undefined&&pick.line_type!=='main')return false;
 if(!validOdds(pick.americanOdds))return false;
 const observed=time(pick.priceObservedAt),captured=time(pick.capturedAt),start=time(pick.startsAt);
 if(!num(observed)||!num(start)||!num(captured))return false;
 return observed<=captured&&observed<start;
}
function marketLabel(sport,market){const key=String(market??'');return (MARKET_LABELS[sport]||{})[key]||key||'Unknown market'}
function quoteMarket(pick){return (MARKET_ALIASES[pick.sport]||{})[pick.market]||pick.market}
function quoteLine(pick){
 if(num(pick.quotedLine))return pick.quotedLine;
 if(num(pick.line))return pick.side==='at_least'?pick.line-0.5:pick.line;
 return null;
}
function quoteSide(pick){return pick.side==='at_least'?'over':pick.side}
function quoteMatchesPick(pick,quote,entryObserved,start){
 if(!quote||quote.bookmaker!=='hardrockbet')return false;
 if(quote.line_type!==undefined&&quote.line_type!=='main')return false;
 if(!validOdds(quote.american_odds))return false;
 const observed=time(quote.observed_at);
 if(!num(observed)||!(observed<start)||!(observed>entryObserved))return false;
 if(String(quote.game_id)!==String(pick.gameId))return false;
 if(String(quote.player_id)!==String(pick.playerId))return false;
 if(quote.market!==quoteMarket(pick))return false;
 if(quote.side!==quoteSide(pick))return false;
 const line=quoteLine(pick);
 return num(line)&&Number(quote.line)===Number(line);
}
function closingQuoteForPick(pick,snapshots){
 if(!isHardRockMainPick(pick))return null;
 const entryObserved=time(pick.priceObservedAt),start=time(pick.startsAt);
 if(!num(entryObserved)||!num(start))return null;
 let best=null,bestAt=-Infinity;
 for(const snapshot of snapshots||[]){
  for(const quote of (snapshot&&snapshot.markets)||[]){
   if(!quoteMatchesPick(pick,quote,entryObserved,start))continue;
   const at=time(quote.observed_at);
   if(at>bestAt){best=quote;bestAt=at;}
  }
 }
 return best;
}
function closingRecord(pick,quote){
 const entry=impliedProbability(pick.americanOdds),closing=impliedProbability(quote.american_odds);
 const advantage=(closing-entry)*100;
 return {
  bookmaker:'hardrockbet',
  line_type:quote.line_type||'main',
  americanOdds:quote.american_odds,
  observedAt:quote.observed_at,
  impliedProbability:Math.round(closing*1e6)/1e6,
  advantagePp:Math.round(advantage*1e4)/1e4,
  beatClose:advantage>1e-9
 };
}
function attach(picks,snapshots){
 if(!Array.isArray(snapshots)||!snapshots.length)return picks;
 return (picks||[]).map(pick=>{
  if(!isGraded(pick))return pick;
  const quote=closingQuoteForPick(pick,snapshots);
  return quote?{...pick,closingPrice:closingRecord(pick,quote)}:pick;
 });
}
function storedClosingValid(pick){
 const closing=pick&&pick.closingPrice;
 if(!closing||closing.bookmaker!=='hardrockbet')return false;
 if(closing.line_type!==undefined&&closing.line_type!=='main')return false;
 if(!validOdds(closing.americanOdds))return false;
 const observed=time(closing.observedAt),entryObserved=time(pick.priceObservedAt),start=time(pick.startsAt);
 if(!num(observed)||!num(entryObserved)||!num(start))return false;
 return observed>entryObserved&&observed<start;
}
function formatAdvantage(value){
 if(!num(value))return '';
 const rounded=Math.round(value*10)/10;
 const sign=rounded>0?'+':'';
 return sign+rounded.toFixed(1);
}
function lineText(record){
 if(!record||!record.graded)return 'no graded picks yet';
 if(!record.paired)return 'no closing price on '+record.graded+' graded '+(record.graded===1?'pick':'picks');
 let text='Beat close '+record.shareBeatPercent+'% on '+record.paired+' graded '+(record.paired===1?'pick':'picks')+' with both prices · average '+formatAdvantage(record.averageAdvantagePp)+' points implied win chance · no closing price: '+record.noClosingPrice;
 if(record.smallSample)text+=' · small sample (under '+SMALL_SAMPLE+'), not a strong claim';
 return text;
}
function recordEntry(label,rows){
 const graded=rows.filter(isGraded);
 const pairedRows=graded.filter(pick=>isHardRockMainPick(pick)&&storedClosingValid(pick));
 const advantages=pairedRows.map(pick=>advantagePp(pick.americanOdds,pick.closingPrice.americanOdds));
 const paired=pairedRows.length;
 const beat=advantages.filter(value=>value>1e-9).length;
 const average=paired?advantages.reduce((sum,value)=>sum+value,0)/paired:null;
 const record={
  key:label,label,graded:graded.length,paired,noClosingPrice:graded.length-paired,beat,
  shareBeatPercent:paired?Math.round(beat/paired*100):null,
  averageAdvantagePp:average===null?null:Math.round(average*1e4)/1e4,
  smallSample:paired>0&&paired<SMALL_SAMPLE
 };
 record.display=lineText(record);
 return record;
}
function build(picks,now=Date.now()){
 const active=(picks||[]).filter(pick=>pick&&['NBA','NFL'].includes(pick.sport)&&pick.board!=='Automatic OVER alternate lines'&&!(pick.sport==='NBA'&&(pick.market==='first_basket'||pick.board==='Top 5 first basket')));
 const sports={};
 for(const sport of ['NBA','NFL']){
  const rows=active.filter(pick=>pick.sport===sport),markets=new Map();
  for(const pick of rows){
   const market=marketLabel(sport,pick.market);
   if(!markets.has(market))markets.set(market,[]);
   markets.get(market).push(pick);
  }
  const order=MARKET_ORDER[sport]||[];
  const marketRecords=[...markets].map(([label,list])=>recordEntry(label,list)).sort((a,b)=>{const ai=order.indexOf(a.label),bi=order.indexOf(b.label);return (ai<0?999:ai)-(bi<0?999:bi)||a.label.localeCompare(b.label)});
  sports[sport]={overall:recordEntry(sport,rows),markets:marketRecords};
 }
 return {schema:1,generatedAt:new Date(now).toISOString(),smallSampleThreshold:SMALL_SAMPLE,scope:'Graded picks with a stored Hard Rock main-line pick price and a later stored Hard Rock main-line closing price before the scheduled start. Display only; these rates do not choose picks, slips or parlays.',limits:['Closing price is the last stored Hard Rock main-line quote for the same game, player, market, side and line before the scheduled start. Missing, earlier, alternate-line or other-book quotes are not used.','A pick beat the close when its pick-time implied win chance was lower than the closing implied win chance. Equal prices are not a win on the close.','Picks without both prices stay excluded and count as no closing price; they are never counted as a win or loss on the close.','Under 30 graded picks with both prices is a small sample and is not a strong claim.'],sports};
}
function compact(report){
 const rows=list=>list.map(entry=>[entry.label,entry.graded,entry.paired,entry.noClosingPrice,entry.beat,entry.shareBeatPercent,entry.averageAdvantagePp,entry.smallSample?1:0]);
 const sportData=sport=>{const s=report.sports[sport];return {overall:rows([s.overall])[0],markets:rows(s.markets)};};
 return {schema:1,generatedAt:report.generatedAt,smallSampleThreshold:report.smallSampleThreshold,scope:report.scope,limits:report.limits,sports:Object.fromEntries(['NBA','NFL'].map(sport=>[sport,sportData(sport)]))};
}
function expand(row){
 const [label,graded,paired,noClosingPrice,beat,shareBeatPercent,averageAdvantagePp,small]=row;
 const record={key:label,label,graded,paired,noClosingPrice,beat,shareBeatPercent,averageAdvantagePp,smallSample:!!small};
 record.display=lineText(record);
 return record;
}
function hydrate(data){
 if(!data||data.schema!==1||!data.sports)return data;
 const out={...data,sports:{}};
 for(const sport of ['NBA','NFL']){
  const s=data.sports[sport];if(!s)continue;
  const overall=Array.isArray(s.overall)?expand(s.overall):s.overall;
  out.sports[sport]={overall,markets:(s.markets||[]).map(row=>Array.isArray(row)?expand(row):row)};
 }
 return out;
}
function renderRecord(record){
 return '<p class="closing-price-record-line'+(record.smallSample?' small-sample':'')+'" data-closing-record-key="'+esc(record.key)+'"><strong>'+esc(record.label)+'</strong> <span>'+esc(record.display)+'</span></p>';
}
function renderSport(data,sport){
 data=hydrate(data);
 const s=data&&data.sports&&data.sports[sport];
 if(!s)return '<p class="muted">No closing-price records are available for '+esc(sport)+'. No closing-price claim.</p>';
 return '<div class="closing-price-records" data-closing-price-sport="'+esc(sport)+'"><h3>'+esc(sport)+' closing-price records</h3><p class="muted">'+esc(data.scope||'')+'</p><div><h4>Overall</h4>'+renderRecord(s.overall)+'</div><div><h4>By prop market</h4>'+(s.markets||[]).map(renderRecord).join('')+'</div></div>';
}
function renderAll(data){return ['NBA','NFL'].map(sport=>renderSport(data,sport)).join('')}
return {SMALL_SAMPLE,validOdds,impliedProbability,advantagePp,beatClose,isGraded,isHardRockMainPick,marketLabel,quoteMarket,quoteSide,quoteLine,quoteMatchesPick,closingQuoteForPick,closingRecord,attach,storedClosingValid,formatAdvantage,lineText,recordEntry,build,compact,hydrate,renderRecord,renderSport,renderAll};
});
