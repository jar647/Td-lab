/* NBA possession research engine. All injury/rest/rotation adjustments are explicit
 * assumptions, not fitted causal effects. No market input changes these draws. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;root.CookNBAPossessions=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
const contextAPI=typeof module==='object'&&module.exports?require('./nba_game_context.js'):globalThis.CookNBAGameContext;
const VERSION='nba-possession-audit-v11-rebound-possession',clamp=(x,a,b)=>Math.max(a,Math.min(b,x)),mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:0;
const finite=x=>x!==null&&x!==undefined&&x!==''&&Number.isFinite(Number(x))?Number(x):null;
 const recordedCount=x=>{const n=finite(x);return Number.isInteger(n)&&n>=0?n:null;};
const norm=x=>String(x||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const LEG_FIELDS={points:['points'],rebounds:['rebounds'],assists:['assists'],threes:['threes'],pra:['points','rebounds','assists'],pr:['points','rebounds'],pa:['points','assists'],ra:['rebounds','assists'],pointsrebounds:['points','rebounds'],pointsassists:['points','assists'],reboundsassists:['rebounds','assists'],steals:['steals'],blocks:['blocks'],stocks:['steals','blocks'],stealsblocks:['steals','blocks'],stlblk:['steals','blocks']};
// Partial shot-location samples inform rim vs other-two contrast,
// without replacing the independently observed aggregate box-score rate.
function zoneCentered(base,rim,mid,share,zone){
 if(zone!=='rim'&&zone!=='mid'||![base,rim,mid,share].every(Number.isFinite)||share<0||share>1)return base;
 return base+(zone==='rim'?1-share:-share)*(rim-mid);
}
// Blend offense's rotation-adjusted offensive rebound probability with
// opponent's observed allowance on the same offensive/defensive glass.
function offensiveReboundProbability(attack,defense){
 return Number.isFinite(defense.allowOrb)?(attack.orb+defense.allowOrb)/2:attack.orb;
}
function min(p){const x=p.stats?.MIN;if(String(x).includes(':')){const [m,s]=String(x).split(':').map(Number);return m+s/60}return finite(x)}
// Props use a longer-run baseline plus a recent-appearance rate, not a raw count average.
function propRate(rows,count,useRecent=true){
 const rate=rs=>rs.reduce((sum,p)=>sum+count(p),0)/rs.reduce((sum,p)=>sum+min(p),0);
 const baseline=rate(rows),recent=rows.slice(0,5);
 return useRecent&&rows.length>=6&&recent.length>=3?.7*baseline+.3*rate(recent):baseline;
}
function pair(x){if(typeof x!=='string'||!/^\d+-\d+$/.test(x))return null;return x.split('-').map(Number)}
function box(players){const out={pts:0,fgm:0,fga:0,tpm:0,tpa:0,ftm:0,fta:0,orb:0,drb:0,ast:0,to:0,minutes:0};let n=0;
 for(const p of players){if(p.didNotPlay)continue;const fg=pair(p.stats?.FG),tp=pair(p.stats?.['3PT']),ft=pair(p.stats?.FT),m=min(p),orb=finite(p.stats?.OREB),drb=finite(p.stats?.DREB),ast=finite(p.stats?.AST),to=finite(p.stats?.TO),pts=finite(p.stats?.PTS);
 // ESPN sometimes emits a nonparticipant with MIN='--', all-zero stats and
 // didNotPlay=false. Omit that row only with affirmative zero-stat evidence;
 // a missing minute value with any production still invalidates the box score.
 if(!p.starter&&(m===0||String(p.stats?.MIN).trim()==='--')&&fg&&tp&&ft&&[...fg,...tp,...ft,orb,drb,ast,to,pts].every(x=>x===0))continue;
 if(!fg||!tp||!ft||[m,orb,drb,ast,to,pts].some(x=>x===null||x<0)||fg[0]>fg[1]||tp[1]>fg[1]||tp[0]>fg[0]||ft[0]>ft[1]||2*fg[0]+tp[0]+ft[0]!==pts||finite(p.stats?.REB)!==null&&finite(p.stats.REB)!==orb+drb)return null;
 n++;out.pts+=pts;out.fgm+=fg[0];out.fga+=fg[1];out.tpm+=tp[0];out.tpa+=tp[1];out.ftm+=ft[0];out.fta+=ft[1];out.orb+=orb;out.drb+=drb;out.ast+=ast;out.to+=to;out.minutes+=m;
 }return n>=5&&out.minutes>=225&&out.fga>30&&out.pts===2*out.fgm+out.tpm+out.ftm?out:null;
}
function allocate(weights,total=240,cap=40){
 const entries=Object.entries(weights).filter(([,v])=>v>0),out={};
 const limit=id=>typeof cap==='number'?cap:cap[id]??40;
 if(entries.reduce((sum,[id])=>sum+limit(id),0)<total)return null;
 let left=total,pending=entries;
 while(pending.length){
  const sum=pending.reduce((s,[,w])=>s+w,0),full=pending.filter(([id,w])=>left*w/sum>limit(id));
  if(!full.length){for(const [id,w]of pending)out[id]=left*w/sum;break;}
  for(const [id]of full){out[id]=limit(id);left-=limit(id);}
  const ids=new Set(full.map(([id])=>id));pending=pending.filter(([id])=>!ids.has(id));
 }
 return out;
}
// Starter-first rotation: lock supported historical starter means before
// distributing the remaining regulation minutes. Bench is internal only.
// Infer game length only when both teams' unique observed minutes agree.
function historicalGameDuration(game){
 const totals=[game.home,game.away].map(team=>{
  const seen=new Set();let total=0;
  for(const p of game.players||[]){const id=String(p.id),m=min(p);if(p.team!==team||p.didNotPlay||seen.has(id)||!(m>0)||m>80)continue;seen.add(id);total+=m;}
  return total;
 });
 const periods=Math.max(0,Math.round((totals[0]+totals[1]-480)/50));
 return totals.every(x=>Math.abs(x-(240+25*periods))<=6)?48+5*periods:null;
}
function regulationMinutes(minutes,duration){
 return Number.isFinite(duration)&&duration>=48?Math.min(48,minutes*48/duration):Math.min(48,minutes);
}
function starterMinuteEvidence(history){
 const rows=(history||[]).filter(r=>Number.isFinite(r.minutes)&&r.minutes>0&&r.minutes<=80);
 const starts=rows.filter(r=>r.starter===true),meanRows=rs=>rs.length?rs.reduce((n,r)=>n+r.minutes,0)/rs.length:null;
 const selected=starts.length>=2?starts.slice(0,10):rows.slice(0,10);
 return {last5:meanRows(starts.slice(0,5)),last10:meanRows(starts.slice(0,10)),availableHistory:meanRows(starts),games:starts.length,observedReferenceMinutes:meanRows(selected),referenceMinutes:meanRows(selected.map(r=>({minutes:regulationMinutes(r.minutes,r.gameDuration)}))),overtimeGames: selected.filter(r=>r.gameDuration>48).length,unknownDurationGames:selected.filter(r=>!Number.isFinite(r.gameDuration)).length,regulationBasis:'48-minute equivalent; proportional estimate for historical overtime games',basis:starts.length>=2?'last_10_starts':'recent_appearances_fallback'};
}
function starterFirstMinutes(players,weights,drawWeights=false){
 const starters=players.filter(p=>p.starting===true),bench=players.filter(p=>p.starting!==true);
 if(starters.length!==5||!bench.length)return null;
 const fixed={};
 for(const p of starters){
  const evidence=starterMinuteEvidence(p.starterMinuteHistory||p.statHistory);
  if(!Number.isFinite(evidence.referenceMinutes))return null;
  const cap=p.minutesLimit??48;
  const average=evidence.referenceMinutes;
  fixed[p.id]=Math.min(cap,drawWeights?weights[p.id]:average);
  if(!Number.isFinite(fixed[p.id])||fixed[p.id]<=0)return null;
 }
 const remaining=240-Object.values(fixed).reduce((n,v)=>n+v,0);
 if(!(remaining>0))return null;
 const residual=allocate(Object.fromEntries(bench.map(p=>[p.id,weights[p.id]])),remaining,playerLimits(bench));
 return residual?{...fixed,...residual}:null;
}
function playerLimits(players){return Object.fromEntries(players.filter(p=>p.minutesLimit!==null&&p.minutesLimit!==undefined).map(p=>[p.id,p.minutesLimit]));}
// Recent absence is a workload sensitivity, never an injury designation.
function recentAbsenceFactor(player,team,prior,status){
 if(['ACTIVE','AVAILABLE','PROBABLE'].includes(status))return 1;
 const seen=new Set(),games=[];
 for(const g of prior){
  if(g.home!==team&&g.away!==team||seen.has(String(g.id)))continue;
  seen.add(String(g.id));games.push(g);if(games.length===3)break;
 }
 if(games.length!==3||games.some(g=>!Array.isArray(g.players)||g.players.filter(p=>p.team===team&&!p.didNotPlay&&(min(p)||0)>0).length<5))return 1;
 return games.every(g=>!g.players.some(p=>String(p.id)===String(player)&&p.team===team&&!p.didNotPlay&&(min(p)||0)>0))?.5:1;
}
function confirmedLimit(report,id,game,now){
 const limits=(report?.injuries||[]).filter(row=>{
  const rule=row.minutes_restriction,at=Date.parse(rule?.reported_at);
  return String(row.player_id||'')===String(id)&&rule?.confirmed===true&&String(rule.game_id)===String(game.id)&&
   typeof rule.source==='string'&&rule.source.trim()&&at<=now&&now-at<=12*3600000&&
   Number.isFinite(rule.max_minutes)&&rule.max_minutes>=1&&rule.max_minutes<=48;
 }).sort((a,b)=>Date.parse(b.minutes_restriction.reported_at)-Date.parse(a.minutes_restriction.reported_at));
 return limits[0]?.minutes_restriction.max_minutes??null;
}
// Keep reserves available. Depth and appearance frequency reduce their
// allocation without turning a missed box score into an injury designation.
function tieredRotationWeights(players, weights){
 const ranked=[...players].sort((a,b)=>weights[b.id]-weights[a.id]);
 const coreCount=Math.min(9,ranked.length);
 return Object.fromEntries(ranked.map((player,index)=>{
  const prior=weights[player.id];
  const starter=player.starting===true||player.stableStarter===true;
  if(starter){
   const starts=(player.statHistory||[]).filter(row=>row.starter&&row.minutes>0).slice(0,10);
   const anchor=starts.length>=3?mean(starts.map(row=>row.minutes)):prior;
   return [player.id,.7*anchor+.3*prior];
  }
  if(index<coreCount)return [player.id,prior];
  const participation=clamp(player.rotationShare??1,0,1);
  return [player.id,prior*(.35+.65*participation**2)];
 }));
}
// Research allocation: reserve any incremental workload for core bench.
function capRotationSpillover(players,weights,planned,history=[]){
 const caps=playerLimits(players);
 const baseline=allocate(weights,240,caps);
 if(!baseline)return null;
 const core=players.filter(p=>!p.starting&&!p.stableStarter)
  .sort((a,b)=>weights[b.id]-weights[a.id]).slice(0,4);
 const coreIds=new Set(core.map(p=>p.id));
 for(const player of players)if(!coreIds.has(player.id))caps[player.id]=baseline[player.id];
 // Replace a fraction of the core bench shares within the same budget.
 // This does not add a second absence boost to the total workload.
 const shares=Object.fromEntries(core.map(p=>[p.id,0]));
 let evidence=0;
 for(const {played,similarity} of history){
  const total=core.reduce((sum,p)=>sum+(played[p.id]||0),0);
  if(total<=0)continue;
  evidence+=similarity;
  for(const p of core)shares[p.id]+=similarity*(played[p.id]||0)/total;
 }
 if(evidence>0){
  const blend=evidence/(evidence+8);
  const budget=core.reduce((sum,p)=>sum+planned[p.id],0);
  for(const p of core)planned[p.id]=planned[p.id]*(1-blend)+budget*blend*shares[p.id]/evidence;
 }
 return allocate(planned,240,caps)??baseline;
}
function boundedMinutes(weights,lower,upper,total){const out={...lower};let left=total-Object.values(out).reduce((a,b)=>a+b,0),pending=Object.keys(weights).filter(id=>upper[id]-out[id]>1e-8);if(left< -1e-6||pending.reduce((s,id)=>s+upper[id]-out[id],0)<left-1e-6)throw Error('Quarter rotation budget unavailable');while(left>1e-8&&pending.length){const sum=pending.reduce((s,id)=>s+Math.max(.001,weights[id]),0),full=pending.filter(id=>left*Math.max(.001,weights[id])/sum>=upper[id]-out[id]);if(!full.length){for(const id of pending)out[id]+=left*Math.max(.001,weights[id])/sum;left=0;break}for(const id of full){left-=upper[id]-out[id];out[id]=upper[id]}pending=pending.filter(id=>!full.includes(id))}return out;}
function records(feed,cutoff){const seen=new Set();return (feed.games||[]).filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2&&Date.parse(g.date)<cutoff&&!seen.has(String(g.id))&&seen.add(String(g.id))).map(g=>{const h=box((g.players||[]).filter(p=>p.team===g.home)),a=box((g.players||[]).filter(p=>p.team===g.away));if(!h||!a)return null;
 // Common box-score possession approximation, averaged over opponents and normalized for overtime.
 const overtimePeriods=Math.max(0,Math.round((h.minutes+a.minutes-480)/50)),expectedMinutes=240+25*overtimePeriods;if(Math.abs(h.minutes-expectedMinutes)>6||Math.abs(a.minutes-expectedMinutes)>6)return null;
 const duration=(h.minutes+a.minutes)/10,poss=((h.fga+.44*h.fta-h.orb+h.to)+(a.fga+.44*a.fta-a.orb+a.to))/2;
 return poss>50&&duration>=45?{...g,h,a,poss:poss*48/duration,duration}:null;
 }).filter(Boolean).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));}
function build(game,feed,injuries,rosters,now=Date.now(),options={}){
 const originalAvailability=injuries;
 if(!options.historical&&contextAPI)injuries=contextAPI.availability(options.context,game,injuries,now);
 const tip=Date.parse(game.date),cutoff=Math.min(tip,now),fresh=(d,h)=>d&&(!d.status||d.status==='ok')&&Date.parse(d.generated_at)<=now+300000&&now-Date.parse(d.generated_at)<=h*3600000;
 if(!Number.isFinite(tip))throw Error('Tipoff is unavailable');
 if(!options.historical&&(game.status!=='STATUS_SCHEDULED'||now>=tip))throw Error('Pregame simulation closed after tipoff');
 if(!options.historical&&(!fresh(feed,12)||!fresh(injuries,12)||!fresh(rosters,72)))throw Error('Fresh game, injury and roster feeds are required for rotation simulation');
 if(!options.historical&&!Array.isArray(injuries?.injuries))throw Error('Injury report schema unavailable');
 const hist=records(feed,cutoff);if(hist.length<8)throw Error('At least eight earlier complete shooting box scores are required');
 const league=hist.flatMap(g=>[{...g.h,poss:g.poss,duration:g.duration},{...g.a,poss:g.poss,duration:g.duration}]),total=k=>league.reduce((s,x)=>s+x[k],0);
 const zoneTotal=(zone,key)=>hist.filter(g=>g.shot_profile?.available).reduce((sum,g)=>sum+Object.values(g.shot_profile.teams||{}).reduce((s,t)=>s+(t[zone]?.[key]||0),0),0);
 const L={rim:zoneTotal('rim','attempts')>=100?zoneTotal('rim','made')/zoneTotal('rim','attempts'):null,mid:zoneTotal('two_other','attempts')>=100?zoneTotal('two_other','made')/zoneTotal('two_other','attempts'):null,two:(total('fgm')-total('tpm'))/Math.max(1,total('fga')-total('tpa')),three:total('tpm')/Math.max(1,total('tpa')),ft:total('ftm')/Math.max(1,total('fta')),pace:mean(hist.map(g=>g.poss)),ortg:100*total('pts')/league.reduce((s,x)=>s+x.poss*x.duration/48,0)};
 L.orb=total('orb')/Math.max(1,total('orb')+total('drb'));
 L.liveRebound=clamp((total('orb')+total('drb'))/Math.max(1,total('fga')-total('fgm')+.5*(total('fta')-total('ftm'))),.5,1);
 const teams={},warnings=[],uncertain=[];
 // Prop-only long-run rate baseline: all verified completed season
 // appearances by player ID. Current rotations and teammate splits continue
 // to use the existing current-team sample and qualification checks.
 const seasonStartForRates=Date.UTC(new Date(tip).getUTCFullYear()-(new Date(tip).getUTCMonth()<9),9,1);
 const validRateRow=p=>!p.didNotPlay&&min(p)>=1&&pair(p.stats?.FG)&&pair(p.stats?.['3PT'])&&pair(p.stats?.FT)&&finite(p.stats?.AST)!==null&&finite(p.stats?.OREB)!==null&&finite(p.stats?.DREB)!==null;
 const allSeasonRates=new Map();
 if(options.propLongRunRates===true)for(const g of hist){
  const date=Date.parse(g.date);if(date<seasonStartForRates||date+4*3600000>cutoff)continue;
  const unique=new Map();for(const p of g.players||[]){const id=String(p.id??'');if(!id)continue;unique.set(id,unique.has(id)?null:p)}
  for(const [id,p] of unique){if(!p||![g.home,g.away].includes(p.team)||!validRateRow(p))continue;
   if(!allSeasonRates.has(id))allSeasonRates.set(id,[]);allSeasonRates.get(id).push(p);
  }
 }
 const absenceHistory=(feed.games||[]).filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2&&Date.parse(g.date)+4*3600000<=cutoff).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
 for(const team of [game.home,game.away]){
  const longHistory=hist.filter(g=>[g.home,g.away].includes(team)).slice(0,20),hs=longHistory.slice(0,12);if(hs.length<3)throw Error(team+': at least three complete earlier team box scores required');
  const own=g=>g.home===team?g.h:g.a,opp=g=>g.home===team?g.a:g.h,rows=hs.map(own),def=hs.map(opp),sum=(rs,k)=>rs.reduce((s,x)=>s+x[k],0),pos=hs.reduce((s,g)=>s+g.poss*g.duration/48,0),shrink=hs.length/(hs.length+12);
  const two=(sum(def,'fgm')-sum(def,'tpm'))/Math.max(1,sum(def,'fga')-sum(def,'tpa')),three=sum(def,'tpm')/Math.max(1,sum(def,'tpa'));
  const ids=options.historical?null:rosters.teams?.[team];if(!options.historical&&(!Array.isArray(ids)||!ids.length))throw Error(team+': current roster missing');
  const rosterIds=new Set((ids||[]).map(String));
  const useRecentWorkload=options.propRecentWorkloadWithAbsences===true&&(injuries.injuries||[]).some(
   row=>rosterIds.has(String(row.player_id||row.id||''))&&['OUT','INACTIVE','DOUBTFUL','SUSPENDED'].includes(String(row.status||'').toUpperCase())
  );
  const observed=new Map();for(const g of longHistory)for(const p of g.players||[]){if(p.team!==team||p.didNotPlay||(min(p)||0)<1||ids&&!ids.map(String).includes(String(p.id)))continue;
   if(!observed.has(String(p.id)))observed.set(String(p.id),[]);observed.get(String(p.id)).push(p);}
  const players=[],absent=[];
  // Minute evidence is independent of shooting-stat completeness or a 12-game team window.
  const seasonStart=Date.UTC(new Date(tip).getUTCFullYear()-(new Date(tip).getUTCMonth()<9),9,1);
  const minuteHistories=new Map(),minuteGames=new Set();
  for(const g of absenceHistory){if(Date.parse(g.date)<seasonStart||minuteGames.has(String(g.id))||![g.home,g.away].includes(team))continue;minuteGames.add(String(g.id));const gameDuration=historicalGameDuration(g),seen=new Set();for(const row of g.players||[]){const id=String(row.id),m=min(row);if(row.team!==team||row.didNotPlay||!(m>0)||m>80||seen.has(id))continue;seen.add(id);if(!minuteHistories.has(id))minuteHistories.set(id,[]);minuteHistories.get(id).push({minutes:m,gameDuration,starter:row.starter===true,gameId:String(g.id),date:g.date});}}

  // Only explicitly recorded DNPs and positive-minute appearances establish
  // historical teammate state. Missing box-score rows are not absences.
  const teammateStates=new Map(),gameByRow=new Map();
  if(options.propRecentRates===true&&!options.historical){
   for(const g of hs){
    const states=new Map();
    for(const p of g.players||[]){
     if(p.team!==team)continue;
     gameByRow.set(p,states);
     const id=String(p.id),state=p.didNotPlay===true?'absent':p.didNotPlay!==true&&min(p)>=1?'present':null;
     if(state!==null)states.set(id,states.has(id)?null:state);
    }
    for(const [id,state] of states)if(state!==null){
     if(!teammateStates.has(id))teammateStates.set(id,[]);
     teammateStates.get(id).push(state);
    }
   }
  }
  const recentPlayers=new Set(hs.flatMap(g=>(g.players||[]).filter(p=>p.team===team&&!p.didNotPlay&&(min(p)||0)>=1)));
  const recentIds=new Set([...recentPlayers].map(p=>String(p.id)));
  for(const [id,appearances]of observed){if(!recentIds.has(id))continue;const p=appearances[0],recent=appearances.slice(0,5),baseline=mean(recent.map(min));if(recent.length<3||baseline<5)continue;
   const injuryMatches=(injuries.injuries||[]).filter(x=>String(x.player_id||x.id||'')===id||norm(x.player||x.name)===norm(p.name)),statuses=[...new Set(injuryMatches.map(x=>String(x.status||'UNKNOWN').toUpperCase()))];const status=options.historical?'HISTORICAL AVAILABILITY UNKNOWN':statuses.length>1?'UNKNOWN':statuses[0]||'NOT LISTED';
   if(/\b(OUT|INACTIVE|DOUBTFUL|SUSPENDED)\b/.test(status)){absent.push(p.name);continue}
   const pending=!options.historical&&!['NOT LISTED','ACTIVE','AVAILABLE','PROBABLE'].includes(status);if(pending&&baseline>=15)uncertain.push(p.name);
   const valid=appearances.filter(p=>recentPlayers.has(p)).filter(p=>pair(p.stats?.FG)&&pair(p.stats?.['3PT'])&&pair(p.stats?.FT)&&finite(p.stats?.AST)!==null&&finite(p.stats?.OREB)!==null&&finite(p.stats?.DREB)!==null);
   if(valid.length<3)continue;
   const rateRows=options.propLongRunRates===true?(allSeasonRates.get(id)||[]):valid;
   if(rateRows.length<3)continue;
   const mins=rateRows.reduce((s,p)=>s+min(p),0),ps=k=>rateRows.reduce((s,p)=>{const q=pair(p.stats[k]);return [s[0]+q[0],s[1]+q[1]]},[0,0]),fg=ps('FG'),tp=ps('3PT'),ft=ps('FT');
   // Missing current-team defensive evidence stays missing; earlier teams
   // may refine an already-supported rate but cannot establish eligibility.
   const defensiveRows=key=>valid.filter(x=>recordedCount(x.stats?.[key])!==null).length>=3?rateRows.filter(x=>recordedCount(x.stats?.[key])!==null):[];
   const stealsRows=defensiveRows('STL'),blocksRows=defensiveRows('BLK');
   // Condition prop opportunity rates on the recent observed role, with
   // shrinkage toward the full sample to avoid overreacting to promotions.
   const currentRole=recent.slice(0,3).filter(x=>x.starter===true).length>=2;
   const roleRate=(rows,count)=>{
    const baseline=propRate(rows,count,options.propLongRunRates!==true);
    if(options.propLongRunRates===true)return baseline;
    const matching=rows.filter(x=>x.starter===currentRole);
    if(matching.length<3)return baseline;
    const share=matching.length/(matching.length+6);
    return baseline*(1-share)+propRate(matching,count)*share;
   };
   // Select a single supported high-minute teammate context; do not stack
   // correlated absence effects or infer that unlisted injuries mean a return.
   const splitCandidates=[];
   for(const [tid,states] of teammateStates){
    if(tid===id||!ids?.map(String).includes(tid))continue;
    const prior=observed.get(tid)||[],typical=mean(prior.slice(0,5).map(min));
    if(prior.length<3||typical<20)continue;
    const statuses=[...new Set((injuries.injuries||[]).filter(x=>String(x.player_id||x.id||'')===tid).map(x=>String(x.status||'UNKNOWN').toUpperCase()))];
    if(statuses.length>1)continue;
    const status=statuses[0]||'NOT LISTED';
    const state=['OUT','INACTIVE','SUSPENDED'].includes(status)?'absent':(['ACTIVE','AVAILABLE'].includes(status)&&states[0]==='absent'?'present':null);
    if(!state)continue;
    const sameRole=valid.filter(x=>x.starter===currentRole);
    const present=sameRole.filter(x=>gameByRow.get(x)?.get(tid)==='present');
    const missing=sameRole.filter(x=>gameByRow.get(x)?.get(tid)==='absent');
    if(present.length<3||missing.length<3)continue;
    splitCandidates.push({id:tid,name:prior[0].name,state,typical,present,missing});
   }
   splitCandidates.sort((a,b)=>b.typical-a.typical||a.id.localeCompare(b.id));
   const split=splitCandidates[0];
   const splitRate=(rows,count)=>{
    const baseline=roleRate(rows,count);
    if(!split)return baseline;
    const present=rows.filter(x=>split.present.includes(x)),missing=rows.filter(x=>split.missing.includes(x));
    if(present.length<3||missing.length<3)return baseline;
    const matching=split.state==='absent'?missing:present;
    const share=matching.length/(matching.length+12);
    return baseline*(1-share)+propRate(matching,count,options.propLongRunRates!==true)*share;
   };
   const rate=count=>options.propRecentRates===true?splitRate(rateRows,count):rateRows.reduce((sum,x)=>sum+count(x),0)/mins;
   const defensiveRate=(rows,key)=>rows.length>=3?(options.propRecentRates===true?roleRate(rows,x=>recordedCount(x.stats[key])):rows.reduce((sum,x)=>sum+recordedCount(x.stats[key]),0)/Math.max(1,rows.reduce((sum,x)=>sum+min(x),0))):null;
   const rotationRows=hs.filter(g=>g.rotation_profile?.available).map(g=>g.rotation_profile.players?.[id]).filter(Boolean);const quarterWeights=rotationRows.length>=3?[0,1,2,3].map(q=>mean(rotationRows.map(r=>r.quarters[q]))):null;
   const zones=hs.filter(g=>g.shot_profile?.available).map(g=>g.shot_profile.players?.[id]).filter(Boolean),za=(z,k)=>zones.reduce((sum,x)=>sum+(x[z]?.[k]||0),0),zoneN=za('rim','attempts')+za('two_other','attempts');
   const starterRows=appearances.filter(p=>p.starter===true),benchRows=appearances.filter(p=>p.starter===false);
   const recentRole=recent.slice(0,3).filter(p=>p.starter===true).length>=2;
   const matching=recentRole?starterRows:benchRows;
   const roleHistory=matching.length>=3?matching:appearances;
   const participation=hs.slice(0,8).filter(g=>(g.players||[]).some(row=>String(row.id)===id&&recentPlayers.has(row))).length/Math.min(hs.length,8);
   const stability=matching.length>=3&&roleHistory.slice(0,5).filter(row=>min(row)>=20).length>=3;
   // Established starter workload is conditional on playing. Fringe roles
   // instead occupy their observed share of team games; treating every
   // intermittent bench role as a full-time rotation slot dilutes starters.
   // Keep legacy historical sensitivity available for research comparisons.
   const historicalSensitivity=options.rotationAbsenceSensitivity===true||options.historical&&options.rotationAbsenceSensitivity!==false;
   const stableStarter=recent.length>=5&&recent.filter(row=>row.starter===true&&min(row)>=20).length>=4;
   const rotationShare=hs.filter(g=>(g.players||[]).some(row=>String(row.id)===id&&recentPlayers.has(row))).length/hs.length;
   const consistency=historicalSensitivity?(stability?Math.max(.9,participation):.4+.6*participation):stableStarter?1:rotationShare;
   const absenceFactor=historicalSensitivity?recentAbsenceFactor(id,team,absenceHistory,status):1;
   const weight=useRecentWorkload?.65*mean(recent.slice(0,3).map(min))+.35*baseline:absenceFactor*consistency*(.55*mean(roleHistory.slice(0,5).map(min))+.30*mean(roleHistory.slice(0,12).map(min))+.15*mean(roleHistory.map(min)));
   if(absenceFactor<1)warnings.push(p.name+': recent absence workload sensitivity; not a confirmed injury');
   const minutesLimit=options.historical?null:confirmedLimit(injuries,id,game,now)??confirmedLimit(originalAvailability,id,game,now);
   players.push({longRunRateGames:rateRows.length,longRunRateScope:options.propLongRunRates===true?'all_teams_verified_season':'current_team_recent_window',starterMinuteHistory:minuteHistories.get(id)||[],minutesLimit,absenceFactor,participation,consistency,rotationShare,stableStarter,...(split?{teammateSplit:{id:split.id,name:split.name,state:split.state,presentGames:split.present.length,absentGames:split.missing.length,shrinkage: (split.state==='absent'?split.missing:split.present).length/((split.state==='absent'?split.missing:split.present).length+12)}}:{}),statHistory:valid.map(x=>({minutes:min(x),starter:x.starter,points:Number(x.stats.PTS),rebounds:Number(x.stats.OREB)+Number(x.stats.DREB),assists:Number(x.stats.AST),threes:pair(x.stats['3PT'])[0],steals:recordedCount(x.stats?.STL),blocks:recordedCount(x.stats?.BLK)})),roleMinutes:{starter:mean(starterRows.map(min)),starterGames:starterRows.length,bench:mean(benchRows.map(min)),benchGames:benchRows.length},recentStarterRate:recent.filter(p=>p.starter===true).length/recent.length,quarterWeights,rimShare:zoneN>=30&&L.rim!==null?za('rim','attempts')/zoneN:null,rimFG:L.rim!==null?(za('rim','made')+20*L.rim)/(za('rim','attempts')+20):null,midFG:L.mid!==null?(za('two_other','made')+20*L.mid)/(za('two_other','attempts')+20):null,id,name:p.name,team,status,pending,baseline,weight,fga:rate(x=>pair(x.stats.FG)[1]),tpa:rate(x=>pair(x.stats['3PT'])[1]),fta:rate(x=>pair(x.stats.FT)[1]),ast:rate(x=>finite(x.stats.AST)||0),to:rate(x=>finite(x.stats.TO)||0),orb:rate(x=>finite(x.stats.OREB)||0),drb:rate(x=>finite(x.stats.DREB)||0),stl:defensiveRate(stealsRows,'STL'),blk:defensiveRate(blocksRows,'BLK'),two:(fg[0]-tp[0]+20*L.two)/(fg[1]-tp[1]+20),three:(tp[0]+30*L.three)/(tp[1]+30),ft:(ft[0]+20*L.ft)/(ft[1]+20),sample:valid.length});
  }
  const caps=playerLimits(players);
  // Shadow-only: use prior games with the supported core players present
  // together, not the target game's actual participants or final outcomes.
  const core=players.filter(p=>p.stableStarter&&!p.pending);
  const matched=options.researchMatchedLineup&&core.length>=3?hs.filter(g=>core.every(p=>g.players.some(row=>String(row.id)===p.id&&row.team===team&&!row.didNotPlay&&min(row)>0))):[];
  const rotationScenarios=matched.length>=3?matched.slice(0,8).map(g=>Object.fromEntries(players.flatMap(p=>{
   const row=g.players.find(x=>String(x.id)===p.id&&x.team===team&&!x.didNotPlay&&min(x)>0);
   return row?[[p.id,min(row)*48/g.duration]]:[];
  }))).filter(x=>Object.keys(x).length>=6):[];
  if(options.researchMatchedLineupRates&&matched.length>=3){
   for(const p of players){
    const sample=matched.flatMap(g=>{const row=g.players.find(x=>String(x.id)===p.id&&x.team===team&&!x.didNotPlay&&min(x)>0);return row?[row]:[]});
    if(sample.length<3)continue;
    const blend=sample.length/(sample.length+6),minutes=sample.reduce((s,x)=>s+min(x),0);
    for(const [field,key] of [['orb','OREB'],['drb','DREB']]){
     const counts=sample.map(row=>finite(row.stats?.[key]));
     if(minutes>0&&counts.every(x=>x!==null&&x>=0))p[field]=(1-blend)*p[field]+blend*counts.reduce((s,x)=>s+x,0)/minutes;
    }
   }
  }
  const minutes=allocate(Object.fromEntries(players.map(p=>[p.id,p.weight])),240,caps);if(!minutes)throw Error(team+': fewer than six supported active rotation players');
  for(const p of players)if(p.minutesLimit!==null)warnings.push(p.name+': sourced '+p.minutesLimit+'-minute cap');
  // Expose workload reductions rather than silently treating them as injury evidence.
  for(const p of players){
   const allocated=minutes[p.id];
   p.workloadAudit={recentMean:p.baseline,rotationWeight:p.weight,allocatedMinutes:allocated,confirmedCap:p.minutesLimit,absenceFactor:p.absenceFactor,participation:p.participation,consistency:p.consistency,rotationShare:p.rotationShare,stableStarter:p.stableStarter,delta:allocated-p.baseline};
   if(p.baseline>=20&&allocated<p.baseline*.85&&p.minutesLimit===null)warnings.push(p.name+': workload audit required; recent mean '+p.baseline.toFixed(1)+' min, allocated '+allocated.toFixed(1)+' min; no sourced minutes cap');
  }
  const rest=(tip-Date.parse(hs[0].date))/86400000,venue=hs.filter(g=>(g.home===team)===(game.home===team)),venueShift=venue.length>=3?(mean(venue.map(g=>own(g).pts/(g.poss*g.duration/48)))-sum(rows,'pts')/pos)*venue.length/(venue.length+12):0;
  // Opponent strength correction from opponents' earlier allowance, shrunk heavily.
  const schedule=hs.map(g=>{const opponent=g.home===team?g.away:g.home,prior=hist.filter(h=>[h.home,h.away].includes(opponent)&&Date.parse(h.date)<Date.parse(g.date)).slice(0,10);return prior.length>=3?mean(prior.map(h=>(h.home===opponent?h.a.pts:h.h.pts)/(h.poss*h.duration/48))):L.ortg/100});
  const strength=clamp((L.ortg/100-mean(schedule))*.25,-.03,.03);
  const zoneDefense=zone=>{const known=hs.filter(g=>g.shot_profile?.available).map(g=>g.shot_profile.teams?.[g.home===team?g.away:g.home]).filter(Boolean),attempts=known.reduce((s,x)=>s+(x[zone]?.attempts||0),0),made=known.reduce((s,x)=>s+(x[zone]?.made||0),0),prior=zone==='rim'?L.rim:L.mid;return attempts>=30&&prior!==null?(made/attempts-prior)*known.length/(known.length+12):null};
  teams[team]={...(options.researchMatchedLineup?{rotationScenarios,matchedCoreIds:core.map(p=>p.id),matchedGames:matched.length}:{}),rotationProfileGames:hs.filter(g=>g.rotation_profile?.available).length,rimDefense:zoneDefense('rim'),midDefense:zoneDefense('two_other'),shotProfileGames:hs.filter(g=>g.shot_profile?.available).length,players,minutes,absent,liveRebound:clamp(((sum(rows,'orb')+sum(def,'drb'))/Math.max(1,sum(rows,'fga')-sum(rows,'fgm')+.5*(sum(rows,'fta')-sum(rows,'ftm'))))*shrink+L.liveRebound*(1-shrink),.5,1),allowLiveRebound:clamp(((sum(def,'orb')+sum(rows,'drb'))/Math.max(1,sum(def,'fga')-sum(def,'fgm')+.5*(sum(def,'fta')-sum(def,'ftm'))))*shrink+L.liveRebound*(1-shrink),.5,1),allowOrb:sum(def,'orb')/Math.max(1,sum(def,'orb')+sum(rows,'drb')),historicalOrb:sum(rows,'orb')/rows.length,historicalAst:sum(rows,'ast')/rows.length,venueChanged:hs[0].home!==game.home,rest,games:hs.length,pace:mean(hs.map(g=>g.poss)),twoDefense:(two-L.two)*shrink,threeDefense:(three-L.three)*shrink,turnover:clamp(sum(rows,'to')/pos,.05,.25),forceTurnover:clamp(sum(def,'to')/pos,.05,.25),ftTrips:clamp(.5*sum(rows,'fta')/pos,.04,.3),allowFT:clamp(.5*sum(def,'fta')/pos,.04,.3),orb:clamp(sum(rows,'orb')/Math.max(1,sum(rows,'orb')+sum(def,'drb')),.1,.4),assist:clamp(sum(rows,'ast')/Math.max(1,sum(rows,'fgm')),.3,.85),venueShift,strength};
  if(players.some(p=>minutes[p.id]>p.baseline*1.4&&minutes[p.id]-p.baseline>6))warnings.push(team+': substantial rotation redistribution');
 }
 const allIds=Object.values(teams).flatMap(t=>t.players.map(p=>p.id));if(new Set(allIds).size!==allIds.length)throw Error('Player appears on both current rosters');
 const model={version:VERSION,game:{id:String(game.id),home:game.home,away:game.away,date:game.date},teams,league:L,pace:clamp((teams[game.home].pace+teams[game.away].pace+L.pace)/3,75,120),paceSamples:hist.map(g=>g.poss),uncertain,warnings,generatedAt:new Date(now).toISOString(),inputTimes:{games:feed.generated_at,injuries:injuries.generated_at,rosters:rosters.generated_at},historical:!!options.historical,limits:'Player rebounds are credited only on the historically estimated live-rebound share of misses; dead-ball/team rebounds are uncredited. Estimated possessions from shooting box scores, not play-by-play counts. Steals and blocks are heuristic credits from recorded player rates and the same modeled opponent turnovers and missed shots, not calibrated tracking outcomes. Shot-distance contrasts are centered on aggregate box-score shooting and defensive rates; otherwise two/three-point splits are used. Tonight’s defensive assignments are not confirmed; historical exposure/defender tracking mixtures apply only with fresh sources. Optical tracking locations are unavailable. Rest, home-court and rotation effects are heuristic. Back-to-back venue-change is a small fatigue proxy; actual travel mileage and flight schedules are unavailable. Questionable participation is an equal-weight sensitivity scenario, not an injury probability. Uncalibrated.'};
 if(uncertain.length)warnings.push('Questionable players: equal-weight in/out sensitivity, not confirmed participation');
 if(contextAPI&&!options.historical)contextAPI.apply(model,options.context,now,{projectPropStarters:options.propRecentRates===true});
 for(const team of Object.values(teams)){
  const caps=playerLimits(team.players);
  const starterPlan=starterFirstMinutes(team.players,Object.fromEntries(team.players.map(p=>[p.id,p.weight])));
  if(starterPlan){team.starterFirst=true;team.minutes=starterPlan;for(const p of team.players){p.weight=starterPlan[p.id];p.workloadAudit={...p.workloadAudit,allocatedMinutes:p.weight,starterFirst:true};}continue;}
  if(!Object.keys(caps).length)continue;
  team.minutes=allocate(Object.fromEntries(team.players.map(p=>[p.id,p.weight])),240,caps);
  if(!team.minutes)throw Error('Confirmed restrictions leave an unsupported rotation.');
 }
 return model;
}
function random(seed){let s=seed>>>0;return ()=>{s+=0x6D2B79F5;let t=s;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296}}
// Sample within a known role so a past bench stint does not become a
// projected starter's low-minute outcome. Center before adjusting the weights.
function workloadFactors(player, team) {
 const history=(team.starterFirst&&player.starting?(player.starterMinuteHistory||player.statHistory||[]).map(row=>({...row,minutes:regulationMinutes(row.minutes,row.gameDuration)})):(player.statHistory||[])).filter(row=>Number.isFinite(row.minutes)&&row.minutes>0);
 const role=team.starters?.length===5?player.starting:undefined;
 const sample=history.filter(row=>role===undefined||row.starter===role).slice(0,8);
 if(sample.length<4)return null;
 const center=mean(sample.map(row=>row.minutes));
 return sample.map(row=>1+.75*(row.minutes/center-1));
}
function draws(model,count=10000,seed=6472026,options={}){
 if(!Number.isInteger(count)||count<1000||count>100000)throw Error('Runs must be between 1000 and 100000');
 const varyWorkload=options.playerWorkloadVariation===true;
 const workloadRng=random((seed^0xD1B54A35)>>>0),rotationRng=random((seed^0x7F4A7C15)>>>0);
 const workload=varyWorkload?Object.fromEntries(Object.values(model.teams).flatMap(team=>
  team.players.map(player=>[player.id,workloadFactors(player,team)]))):{};
 const rng=random(seed),defensiveRng=random((seed^0x9E3779B9)>>>0),gauss=()=>Math.sqrt(-2*Math.log(Math.max(1e-12,rng())))*Math.cos(2*Math.PI*rng()),g=model.game,home=[],away=[],players=Object.values(model.teams).flatMap(t=>t.players),sums=Object.fromEntries(players.map(p=>[p.id,{points:0,rebounds:0,assists:0,threes:0,steals:0,blocks:0,stocks:0,minutes:0,played:0}])),legs=(options.legs||[]).slice(0,5),legWins=legs.map(()=>0),pairWins=legs.map(()=>legs.map(()=>0));const playerOutcomes=options.collectPlayerOutcomes?{}:null,collectDefense=!!options.collectPlayerOutcomes||legs.some(l=>(LEG_FIELDS[norm(l.market)]||[]).some(k=>k==='steals'||k==='blocks'));let allWin=0,overtime=0,overtimePeriods=0,blowouts=0;const regulationSums=Object.fromEntries(players.map(p=>[p.id,0]));
 const reboundAudit=options.collectReboundAudit?Object.fromEntries(Object.keys(model.teams).map(t=>[t,{possessions:0,turnovers:0,fga:0,fgm:0,tpa:0,tpm:0,fta:0,ftm:0,missFG:0,ftTrips:0,missFinalFT:0,rebChances:0,liveRebounds:0,orb:0,drb:0}])):null;
 // Pre-size regular JS arrays for deep simulations. Keep the existing array
 // contract (including fractional minutes), draw ordering and RNG streams.
 // Avoid geometric backing-store growth while retaining all exact outcomes.
 const outcomeFields=['points','rebounds','assists','threes'];
 const playerFields=players.map(p=>[...outcomeFields,...(options.collectPlayerMinutes?['minutes']:[]),...(p.stl!==null?['steals']:[]),...(p.blk!==null?['blocks']:[]),...(p.stl!==null&&p.blk!==null?['stocks']:[])]);
 if(playerOutcomes)for(let i=0;i<players.length;i++)playerOutcomes[players[i].id]=Object.fromEntries(playerFields[i].map(k=>[k,new Array(count)]));
 const prepareChoice=(ps,weight,exclude)=>{const values=ps.map(p=>p.id===exclude?0:Math.max(0,weight(p))),sum=values.reduce((a,b)=>a+b,0);return ()=>{if(!sum)return null;let n=rng()*sum;for(let i=0;i<ps.length;i++){n-=values[i];if(n<=0)return ps[i]}return ps.at(-1)};};
 const legPlayers=legs.map(leg=>{const matches=players.filter(p=>leg.player_id?String(p.id)===String(leg.player_id):norm(p.name)===norm(leg.player));if(matches.length!==1||!LEG_FIELDS[norm(leg.market)]||!['over','under'].includes(String(leg.side).toLowerCase())||!Number.isFinite(Number(leg.line))||leg.line===null||String(leg.line).trim()==='')throw Error('Saved simulator leg has an unsupported player, market, side or line');const candidate=matches[0],fields=LEG_FIELDS[norm(leg.market)];if(fields.some(k=>k==='steals'&&candidate.stl===null||k==='blocks'&&candidate.blk===null))throw Error('Defensive prop requires recorded STL and BLK history');return candidate;});
 // Balanced participation combinations are sensitivity scenarios, not injury probabilities.
 const noise=options.researchNoiseScale??1;
 const research=options.researchDistribution;
 const paceNoise=research?.fixedPace?0:noise;
 const teamHeat=research?.noTeamHeat?0:.018*noise;
 const commonHeat=research?.noSharedHeat?0:.008*noise;
 if(!Number.isFinite(noise)||noise<0||noise>1)throw Error('Unsupported research noise scale');
 const pending=players.filter(p=>p.pending).sort((a,b)=>String(a.id).localeCompare(String(b.id)));
 const scenarioCount=options.availabilityScenarios&&!options.availability&&pending.length>0&&pending.length<=5&&Math.floor(count/2**pending.length)>=1000?2**pending.length:0;
 const scenarioRows=Array.from({length:scenarioCount},(_,mask)=>({mask,active:pending.filter((p,i)=>mask&(1<<i)).map(p=>String(p.id)),inactive:pending.filter((p,i)=>!(mask&(1<<i))).map(p=>String(p.id)),count:0,scoreBins:{margin:{},total:{}}}));
 const pendingIndex=new Map(pending.map((p,i)=>[String(p.id),i]));
 for(let run=0;run<count;run++){
  const scenario=scenarioRows[run%scenarioCount];
  if(run%500===0&&typeof options.onProgress==='function')options.onProgress(run,count);
  const states={};for(const team of [g.home,g.away]){const t=model.teams[team],eligible=t.players.filter(p=>!p.pending||(scenario?Boolean(scenario.mask&(1<<pendingIndex.get(String(p.id)))):options.availability==='in'||options.availability!=='out'&&rng()<.5)),scenarios=research?.matchedRotation?(t.rotationScenarios||[]).filter(row=>{
   const members=eligible.filter(p=>row[p.id]>0||p.starting||p.pending||p.stableStarter);
   return members.length>=6&&members.reduce((sum,p)=>sum+(p.minutesLimit??40),0)>=240;
  }):[],sampledRotation=scenarios.length>=3?scenarios[Math.floor(rotationRng()*scenarios.length)]:null,
  active=sampledRotation?eligible.filter(p=>sampledRotation[p.id]>0||p.starting||p.pending||p.stableStarter):eligible,weights=Object.fromEntries(active.map(p=>{
   const factors=workload[p.id];
   return [p.id,sampledRotation?.[p.id]>0?.65*sampledRotation[p.id]+.35*p.weight:p.weight*(factors?factors[Math.floor(workloadRng()*factors.length)]:1)];
  }));const planned=research?.tieredRotation?tieredRotationWeights(active,weights):weights;const starterPlan=t.starterFirst?starterFirstMinutes(active,weights,true):null;const minutes=starterPlan||(research?.capRotationSpillover?capRotationSpillover(active,weights,planned,research.lineupBenchShares?t.lineupBenchHistory:undefined):allocate(planned,240,playerLimits(active)));if(!minutes)throw Error(team+': in/out scenario lacks six supported rotation players');const weighted=key=>active.reduce((sum,p)=>sum+minutes[p.id]*p[key],0);states[team]={...t,turnover:clamp((t.turnover+weighted('to')/t.pace)/2,.05,.25),ftTrips:clamp((t.ftTrips+.5*weighted('fta')/t.pace)/2,.04,.3),orb:clamp(t.orb*weighted('orb')/Math.max(1,t.historicalOrb),.08,.4),assist:clamp(t.assist*weighted('ast')/Math.max(1,t.historicalAst),.2,.85),active,minutes,stats:Object.fromEntries(t.players.map(p=>[p.id,{points:0,rebounds:0,assists:0,threes:0,steals:0,blocks:0,stocks:0,minutes:0}])),turnovers:0,missedFG:0,score:0,heat:gauss()*teamHeat};}
  const sampled=model.paceSamples[Math.floor(rng()*model.paceSamples.length)],pace=clamp(model.pace+.65*paceNoise*(sampled-model.league.pace)+gauss()*1.5*paceNoise,70,130),sharedHeat=gauss()*commonHeat;
  const period=(duration,late,qIndex=-1)=>{
   for(const team of [g.home,g.away]){const s=states[team],large=!s.starterFirst&&!research?.noBlowoutRotation&&late&&Math.abs(states[g.home].score-states[g.away].score)>=18;
    const weights=Object.fromEntries(s.active.map(p=>[p.id,s.minutes[p.id]*(qIndex>=0&&p.quarterWeights?Math.max(.05,p.quarterWeights[qIndex])/(Math.max(.1,p.quarterWeights.reduce((a,b)=>a+b,0))/4):1)*(large?(s.minutes[p.id]>=28?.8:1.15):1)]));const lower={},upper={};for(const p of s.active){const spent=s.stats[p.id].minutes,remaining=s.minutes[p.id]-spent;lower[p.id]=qIndex>=0&&!large?Math.max(0,remaining-12*(3-qIndex)):0;upper[p.id]=qIndex>=0?Math.max(0,Math.min(12,large?(p.minutesLimit??40)-spent:remaining)):Math.max(0,Math.min(duration,(p.minutesLimit??Infinity)-spent));}s.periodMinutes=boundedMinutes(weights,lower,upper,5*duration);if(!s.periodMinutes)throw Error('Unsupported period rotation');for(const p of s.active)s.stats[p.id].minutes+=s.periodMinutes[p.id];
   }
   for(const team of [g.home,g.away]){const s=states[team],d=states[team===g.home?g.away:g.home];s.matchupDeltas=Object.fromEntries(s.active.map(p=>[p.id,contextAPI?contextAPI.defensiveDelta(p,d.active,d.periodMinutes):null]));}
   for(const team of [g.home,g.away]){
    const s=states[team],mins=p=>s.periodMinutes[p.id];
    const prior=research?.marginalBenchRates?s.benchOpportunityPrior:null;
    const opportunity=(p,key)=>{
     const exposure=mins(p);
     if(!prior||p.starting||p.stableStarter||!(s.minutes[p.id]>p.baseline))return exposure*p[key];
     // Regress only the extra share of court time. Keep the team's event volume.
     const extra=exposure*(1-p.baseline/s.minutes[p.id]);
     return exposure*p[key]+.5*extra*(prior[key]-p[key]);
    };
    s.choices={fg:prepareChoice(s.active,p=>mins(p)*p.fga),ft:prepareChoice(s.active,p=>mins(p)*p.fta),
     orb:prepareChoice(s.active,p=>opportunity(p,'orb')),drb:prepareChoice(s.active,p=>opportunity(p,'drb')),
     ast:Object.fromEntries(s.active.map(p=>[p.id,prepareChoice(s.active,x=>opportunity(x,'ast'),p.id)]))};
   }
   const possessions=research?.distributePace&&qIndex>=0
    ?Math.round(pace*(qIndex+1)/4)-Math.round(pace*qIndex/4)
    :Math.round(pace*duration/48);
   for(let n=0;n<possessions;n++)for(const team of [g.home,g.away]){
    const s=states[team],d=states[team===g.home?g.away:g.home],mins=p=>s.periodMinutes[p.id],restPenalty=s.rest<1.3?(.005+(s.venueChanged?.0025:0)):0,context=clamp(s.venueShift*.25+s.strength+(team===g.home?.004:-.004)-restPenalty,-.025,.025);
    const turn=(s.turnover+d.forceTurnover)/2,ftTrip=(s.ftTrips+d.allowFT)/2;
    const rebound=()=>{if(reboundAudit)reboundAudit[team].rebChances++;if(rng()>(s.liveRebound+d.allowLiveRebound)/2)return false;if(reboundAudit)reboundAudit[team].liveRebounds++;const offensive=rng()<offensiveReboundProbability(s,d),t=offensive?s:d,p=(offensive?t.choices.orb:t.choices.drb)();if(p){t.stats[p.id].rebounds++;if(reboundAudit)reboundAudit[offensive?team:team===g.home?g.away:g.home][offensive?'orb':'drb']++;}return offensive};
    const audit=reboundAudit?.[team];
    if(audit)audit.possessions++;
    const event=rng();if(event<turn){s.turnovers++;if(audit)audit.turnovers++;continue;}
    if(event<turn+ftTrip){if(reboundAudit)reboundAudit[team].ftTrips++;
     const p=s.choices.ft();
     let retained=false;
     if(p)for(let k=0;k<2;k++){
      if(audit)audit.fta++;
      if(rng()<p.ft){if(audit)audit.ftm++;s.stats[p.id].points++;s.score++}
      else if(k===1){if(reboundAudit)reboundAudit[team].missFinalFT++;retained=rebound();}
     }
     // A recovered final missed free throw retains the same possession.
     // Explicit false remains available for historical sensitivity research.
     if(research?.continueAfterFTRebound===false||!retained)continue;
    }
    for(let attempt=0;attempt<5;attempt++){
     const p=s.choices.fg();if(!p)break;const three=rng()<p.tpa/Math.max(.001,p.fga),zone=!three&&p.rimShare!==null&&d.rimDefense!==null&&d.midDefense!==null?(rng()<p.rimShare?'rim':'mid'):null,teamDefense=three?d.threeDefense:zoneCentered(d.twoDefense,d.rimDefense,d.midDefense,p.rimShare,zone),tracked=s.matchupDeltas[p.id],defense=tracked===null?teamDefense:.8*teamDefense+.2*tracked,shooting=(three?p.three:zoneCentered(p.two,p.rimFG,p.midFG,p.rimShare,zone))+defense,chance=clamp(shooting+s.heat+sharedHeat+context+(model.strengthAnchor?.shotOffsets?.[team]||0),.12,.85);
     if(audit){audit.fga++;if(three)audit.tpa++;}
     if(rng()<chance){if(audit){audit.fgm++;if(three)audit.tpm++;}const pts=three?3:2;s.stats[p.id].points+=pts;if(three)s.stats[p.id].threes++;s.score+=pts;if(rng()<s.assist){const helper=s.choices.ast[p.id]();if(helper)s.stats[helper.id].assists++}break;}
     s.missedFG++;if(reboundAudit)reboundAudit[team].missFG++;if(!rebound())break;
    }
   }
  };
  for(let q=0;q<4;q++)period(12,q===3,q);if(Math.abs(states[g.home].score-states[g.away].score)>=18)blowouts++;
  for(const p of players)regulationSums[p.id]+=states[p.team].stats[p.id].minutes;
  let ot=0;while(states[g.home].score===states[g.away].score){ot++;period(5,false);if(ot>20)throw Error('Overtime failed to resolve')}
  if(ot)overtime++;overtimePeriods+=ot;
  const stats={...states[g.home].stats,...states[g.away].stats};
   // Count defensive production within the same outcome draw as points and rebounds.
   // A separate random stream leaves the original offensive/score simulation unchanged.
   if(collectDefense){
   for(const team of [g.home,g.away]){
    const defending=states[team],attacking=states[team===g.home?g.away:g.home];
    for(const [market,rateField,opportunities] of [['steals','stl',attacking.turnovers],['blocks','blk',attacking.missedFG]]){
     const supported=defending.active.filter(p=>Number.isFinite(p[rateField])&&p[rateField]>=0);
     const weights=supported.map(p=>({player:p,weight:p[rateField]*defending.stats[p.id].minutes})),
      expected=weights.reduce((sum,x)=>sum+x.weight,0),chance=clamp(expected/Math.max(1,opportunities),0,.95);
     for(let event=0;event<opportunities;event++){
      if(defensiveRng()>=chance)continue;
      let ticket=defensiveRng()*expected;
      for(const target of weights){ticket-=target.weight;if(ticket<=0){stats[target.player.id][market]++;break;}}
     }
    }
   }
   }
   for(const p of players)stats[p.id].stocks=stats[p.id].steals+stats[p.id].blocks;
   home.push(states[g.home].score);away.push(states[g.away].score);
   if(scenario){scenario.count++;const h=states[g.home].score,a=states[g.away].score;for(const [k,v] of [['margin',h-a],['total',h+a]])scenario.scoreBins[k][v]=(scenario.scoreBins[k][v]||0)+1;}
  for(let i=0;i<players.length;i++){const p=players[i],x=stats[p.id],sum=sums[p.id];if(playerOutcomes){const samples=playerOutcomes[p.id];for(const k of playerFields[i])samples[k][run]=x[k];}for(const k of ['points','rebounds','assists','threes','steals','blocks','stocks','minutes'])sum[k]+=x[k];if(x.minutes>0)sum.played++;}
  const won=legs.map((leg,i)=>{const p=legPlayers[i],x=stats[p.id],fields=LEG_FIELDS[norm(leg.market)],value=x&&fields?fields.reduce((s,k)=>s+x[k],0):null;const win=value!==null&&x.minutes>0&&(String(leg.side).toLowerCase()==='under'?value<Number(leg.line):value>Number(leg.line));if(win)legWins[i]++;return win;});
  if(won.length&&won.every(Boolean))allWin++;for(let i=0;i<won.length;i++)for(let j=0;j<won.length;j++)if(won[i]&&won[j])pairWins[i][j]++;
 }
 return {...(reboundAudit?{reboundAudit:Object.fromEntries(Object.entries(reboundAudit).map(([team,counts])=>[team,Object.fromEntries(Object.entries(counts).map(([key,value])=>[key,value/count]))]))}:{}),availabilityScenarios:scenarioCount?{version:'balanced-availability-v1',players:pending.map(p=>({id:String(p.id),name:p.name,team:p.team,status:p.status})),rows:scenarioRows}:null,playerOutcomes,home,away,players:players.map(p=>({id:p.id,player:p.name,team:p.team,status:p.status,regulationMinutes:regulationSums[p.id]/count,overtimeMinutes:(sums[p.id].minutes-regulationSums[p.id])/count,...Object.fromEntries(Object.entries(sums[p.id]).map(([k,v])=>[k,(!collectDefense||k==='steals'&&p.stl===null||k==='blocks'&&p.blk===null||k==='stocks'&&(p.stl===null||p.blk===null))&&['steals','blocks','stocks'].includes(k)?null:v/count]))})),overtimeRate:overtime/count,overtimePeriods:overtimePeriods/count,blowoutRate:blowouts/count,legs:legs.map((l,i)=>({...l,hitRate:legWins[i]/count})),jointHitRate:legs.length?allWin/count:null,pairHitRates:pairWins.map(r=>r.map(n=>n/count)),model:varyWorkload?VERSION+'-workload-v1':VERSION,runCount:count};
}
// Paired counterfactual sensitivity: identical seeds, only availability changes.
// Diagnostic, not evidence that the estimated injury impact is historically accurate.
function injurySensitivity(model,team,playerId,{count=1000,seed=6472026}={}){
 if(!model?.teams?.[team])throw Error('Unknown team for injury sensitivity');
 const id=String(playerId),baseTeam=model.teams[team],target=baseTeam.players.find(p=>String(p.id)===id);
 if(!target)throw Error('Player is not in the projected active rotation');
 const originalMinutes=baseTeam.minutes[id]||0;
 if(originalMinutes<1)throw Error('Player has no projected minutes to remove');
 const altered=JSON.parse(JSON.stringify(model)),t=altered.teams[team];
 t.players=t.players.filter(p=>String(p.id)!==id);
 if(t.players.length<6)throw Error('Insufficient replacement rotation players for counterfactual');
 const weights=Object.fromEntries(t.players.map(p=>[p.id,Math.max(.01,t.minutes[p.id]||p.weight||1)]));
 const minutes=allocate(weights,240,playerLimits(t.players));
 if(!minutes)throw Error('Cannot allocate replacement minutes safely');
 t.minutes=minutes;t.absent=[...(t.absent||[]),target.name];
 const baseline=draws(model,count,seed),without=draws(altered,count,seed);
 const avg=a=>mean(a);
 const before=avg(team===model.game.home?baseline.home:baseline.away);
 const after=avg(team===model.game.home?without.home:without.away);
 const oppBefore=avg(team===model.game.home?baseline.away:baseline.home);
 const oppAfter=avg(team===model.game.home?without.away:without.home);
 const replacementMinutes=t.players.map(p=>({player:p.name,before:baseTeam.minutes[p.id]||0,after:t.minutes[p.id]||0,delta:(t.minutes[p.id]||0)-(baseTeam.minutes[p.id]||0)})).filter(p=>p.delta>0.1).sort((a,b)=>b.delta-a.delta);
 const totalMinutes=Object.values(t.minutes).reduce((a,b)=>a+b,0);
 if(Math.abs(totalMinutes-240)>1e-5)throw Error('Replacement rotation minute budget failed');
 return {team,player:target.name,removedMinutes:originalMinutes,baselinePoints:before,withoutPoints:after,teamPointDelta:after-before,opponentPointDelta:oppAfter-oppBefore,replacementMinutes,draws:count,method:'Seed-paired simulated removal with reallocated rotation minutes; not a causal injury estimate or validated betting edge.',historicallyValidated:false};
}
return {VERSION,zoneCentered,offensiveReboundProbability,propRate,box,allocate,historicalGameDuration,regulationMinutes,starterMinuteEvidence,starterFirstMinutes,playerLimits,confirmedLimit,recentAbsenceFactor,records,build,draws,injurySensitivity};
});

