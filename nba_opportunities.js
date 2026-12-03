/* NBA tracking opportunities. Source-backed only: never infer official tracking from box scores. */
(function(root){
 'use strict';
 const finite=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
 function rowsFor(feed,id,tip){
  const entries=feed&&feed.players&&feed.players[String(id)];
  const rows=Array.isArray(entries)?entries:Array.isArray(entries?.games)?entries.games:[];
  return rows.filter(r=>Number.isFinite(Date.parse(r.date))&&Date.parse(r.date)<tip)
   .filter(r=>finite(r.potential_assists)||finite(r.rebound_chances))
   .sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
 }
 function avg(rows,key,n){const values=rows.slice(0,n).map(r=>r[key]).filter(finite);return values.length?values.reduce((a,b)=>a+b,0)/values.length:null}
 function summary(feed,id,tip){
  const rows=rowsFor(feed,id,tip);
  const licensed=feed?.players?.[String(id)]?.averages;
  if(feed?.aggregation==='season_per_game'&&licensed&&Date.parse(feed?.data_as_of||'')<tip){return {count:0,season:true,potentialAssists5:null,potentialAssists10:null,reboundChances5:null,reboundChances10:null,seasonAssists:licensed.potential_assists_season??null,seasonRebounds:licensed.rebound_chances_season??null,assistConversion5:null,reboundConversion5:null};}
  const snapshot=feed?.players?.[String(id)];
  const asOf=Date.parse(feed?.data_as_of||'');
  if(snapshot?.averages&&Number.isFinite(asOf)&&asOf<tip){const a=snapshot.averages;return {count:0,rolling:true,potentialAssists5:a.potential_assists_5??null,potentialAssists10:a.potential_assists_10??null,reboundChances5:a.rebound_chances_5??null,reboundChances10:a.rebound_chances_10??null,assistConversion5:null,reboundConversion5:null};}
  return {count:rows.length,potentialAssists5:avg(rows,'potential_assists',5),
   potentialAssists10:avg(rows,'potential_assists',10),
   reboundChances5:avg(rows,'rebound_chances',5),
   reboundChances10:avg(rows,'rebound_chances',10),
   assistConversion5:ratio(rows,'assists','potential_assists',5),
   reboundConversion5:ratio(rows,'rebounds','rebound_chances',5)};
 }
 function ratio(rows,num,den,n){const v=rows.slice(0,n).filter(r=>finite(r[num])&&finite(r[den])&&r[den]>0);if(!v.length)return null;const d=v.reduce((a,r)=>a+r[den],0);return d?v.reduce((a,r)=>a+r[num],0)/d:null}
 function boxScoreProxy(games,id,tip){
  if(!Number.isFinite(tip))return null;
  const rows=[];
  for(const game of (Array.isArray(games)?games:[])){
   const date=Date.parse(game.date);
   if(game.status!=='STATUS_FINAL'||game.season_type!==2||!Number.isFinite(date)||date+4*3600000>tip)continue;
   const player=(game.players||[]).find(p=>String(p.id)===String(id)&&!p.didNotPlay);
   if(!player)continue;
   const field=key=>{
    const value=String(player.stats?.[key]??'').trim();
    return /^\d+$/.test(value)?Number(value):null;
   };
   const attempts=/^\d+-(\d+)$/.exec(String(player.stats?.FG??'').trim());
   const minutes=parseFloat(player.stats?.MIN);
   if(!(minutes>0))continue;
   rows.push({date,fga:attempts?Number(attempts[1]):null,assists:field('AST'),rebounds:field('REB')});
  }
  rows.sort((a,b)=>b.date-a.date);
  const recent=rows.slice(0,10);
  if(!recent.length)return null;
  return {games:recent.length,attempts:avg(recent,'fga',10),assists:avg(recent,'assists',10),rebounds:avg(recent,'rebounds',10)};
 }
 function render(feed,id,tip,escapeHtml,games){
  const x=summary(feed,id,tip),esc=escapeHtml||String;
  const fmt=v=>v===null?'N/A':v.toFixed(1);
  const pct=v=>v===null?'N/A':(v*100).toFixed(0)+'%';
  const date=Date.parse(feed?.data_as_of||feed?.generated_at||feed?.generated_at_utc||'');
  const stale=!Number.isFinite(date)||Date.now()-date>7*86400000;
  if(stale||!x.count&&!x.rolling&&!x.season){
   const proxy=boxScoreProxy(games,id,Math.min(tip,Date.now()));
   if(!proxy)return '<p class="muted">Tracking opportunities and recent box-score proxies unavailable.</p>';
   return '<p class="muted"><strong>Box-score opportunity proxies</strong> · ESPN · '+proxy.games+' prior games<br>'+
    'Recorded field-goal attempts '+fmt(proxy.attempts)+' · assists '+fmt(proxy.assists)+' · rebounds '+fmt(proxy.rebounds)+
    '<br>Official potential assists and rebound chances unavailable.</p>';
  }
  const stamp=feed?.generated_at||feed?.generated_at_utc||'not supplied';
  if(x.season)return '<p class="muted"><strong>Opportunity tracking · season per-game</strong> · '+esc(feed.source||'licensed provider')+' · refreshed '+esc(stamp)+'<br>Potential assists: '+fmt(x.seasonAssists)+' · Rebound chances: '+fmt(x.seasonRebounds)+'<br>Last 5 / Last 10: unavailable from this feed.</p>';
  return '<p class="muted"><strong>Opportunity tracking</strong> · '+(x.rolling?'official rolling averages':x.count+' prior games')+' · '+esc(feed.source||'Source unspecified')+' · refreshed '+esc(stamp)+
   '<br>Potential assists L5 / L10: '+fmt(x.potentialAssists5)+' / '+fmt(x.potentialAssists10)+
   ' · Assist conversion L5: '+pct(x.assistConversion5)+
   '<br>Rebound chances L5 / L10: '+fmt(x.reboundChances5)+' / '+fmt(x.reboundChances10)+
   ' · Rebound conversion L5: '+pct(x.reboundConversion5)+'</p>';
 }
 root.CookNBAOpportunities={summary,render,boxScoreProxy};
})(typeof window!=='undefined'?window:globalThis);
