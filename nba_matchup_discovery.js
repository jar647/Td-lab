/* Observed NBA matchups with shared rotation evidence. Prices never enter ratings. */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory(common?require('./nba_possession_engine'):root.CookNBAPossessions,
  common?require('./nba_prop_evidence'):root.CookNBAPropEvidence,
  common?require('./nba_prop_lines'):root.CookNBAPropLines);
 if(common)module.exports=api;root.CookNBAMatchups=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(boxes,roleAPI,lineAPI){
'use strict';
const positions=['PG','SG','SF','PF','C'];
const components={points:['points'],rebounds:['rebounds'],assists:['assists'],threes:['threes'],pr:['points','rebounds'],pa:['points','assists'],ra:['rebounds','assists'],pra:['points','rebounds','assists'],steals:['steals'],blocks:['blocks'],stocks:['steals','blocks']};
const markets=Object.keys(components),labels={points:'points',rebounds:'rebounds',assists:'assists',threes:'three-pointers',pr:'points + rebounds',pa:'points + assists',ra:'rebounds + assists',pra:'points + rebounds + assists',steals:'steals',blocks:'blocks',stocks:'steals + blocks'};
const total=(row,market)=>components[market].every(k=>Number.isFinite(row[k]))?components[market].reduce((n,k)=>n+row[k],0):null;
const avg=values=>{const known=values.filter(Number.isFinite);return known.length?known.reduce((s,x)=>s+x,0)/known.length:null};
// Use the same 70/30 long/recent per-minute blend as the prop simulator.
function productionProjection(rows,market,projectedMinutes,recentRows=rows){
 const known=rows.filter(r=>Number.isFinite(r.minutes)&&r.minutes>0&&total(r,market)!==null);
 if(known.length<5||!Number.isFinite(projectedMinutes)||projectedMinutes<=0)return null;
 const perMinute=rs=>rs.reduce((sum,r)=>sum+total(r,market),0)/rs.reduce((sum,r)=>sum+r.minutes,0);
 const recentKnown=recentRows.filter(r=>Number.isFinite(r.minutes)&&r.minutes>0&&total(r,market)!==null).slice(0,5);
 const long=perMinute(known),recent=recentKnown.length?perMinute(recentKnown):long;
 return projectedMinutes*(known.length>=6?.7*long+.3*recent:long);
}
// Research point estimate only. Apply a single conservative positional
// allowance adjustment to starter-conditioned production, not to simulation
// draws which already model the opposing team.
function matchupProjection(base,allowed,reference){
 if(!Number.isFinite(base)||base<0||!Number.isFinite(allowed)||allowed<0||!(reference>0))return null;
 const ratio=allowed/reference,adjustment=Math.max(-.10,Math.min(.10,.25*(ratio-1)));
 return {baseline:base,projected:base*(1+adjustment),ratio,adjustment,method:'starter_rate_with_shrunk_positional_allowance_v1',validated:false};
}
const norm=x=>String(x||'').toLowerCase().replace(/[^a-z0-9]/g,'');
const clamp=(value,low=0,high=1)=>Math.max(low,Math.min(high,value));
// Experimental dual-path score; weights require forward validation.
function dualScore({defense,opportunity,form,stability,coverage}){
 const opponent=Math.round(30*clamp(defense/1.5));
 const player=Math.round(20*clamp(opportunity))+Math.round(15*clamp(form))+Math.round(20*clamp(stability))+Math.round(15*clamp(coverage));
 const matchup=player+opponent;
 const opportunityPath=Math.round(player*100/70)-Math.round(15*clamp(-defense/1.5));
 return {score:clamp(Math.max(matchup,opportunityPath),0,100),matchup,opportunityPath:clamp(opportunityPath,0,100),path:matchup>=opportunityPath?'opponent':'player'};
}
// NFL-style 50/50 research rating. Relative caps are provisional, not calibrated probabilities.
function nflStyleScore({production,opportunity,allowance,exposure,trend,minutes}){
 const inputs=[production,opportunity,allowance,exposure,trend,minutes];
 if(inputs.some(v=>!Number.isFinite(v)||v<0))return null;
 const cap=v=>clamp(v/1.25);
 const factors=[
  {label:'Player production relative to position peers',points:30*cap(production),max:30},
  {label:'Player opportunity relative to position peers',points:20*cap(opportunity),max:20},
  {label:'Opponent adjusted production allowed',points:30*cap(allowance),max:30},
  {label:'Opponent positional possession exposure (proxy)',points:20*cap(exposure),max:20}
 ];
 const trendAdjustment=clamp((trend-1)*20,-6,6);
 const roleAdjustment=clamp((minutes-28)/4,-3,3);
 return {score:Math.round(clamp(factors.reduce((sum,f)=>sum+f.points,0)+trendAdjustment+roleAdjustment,0,100)),factors,trendAdjustment,roleAdjustment,method:'nfl_style_v1'};
}
// Provisional research score, not a calibrated probability. No line or hit-rate inputs.
// Direction-specific UNDER research. No odds, line, or historical clears enter this rating.
// Require supported defensive suppression; compare workload to the player's own role.
function underMatchupScore({allowance,advantage,rank,production,opportunity,minutesRatio,scenarioSpread,paceRatio}){
 const inputs=[allowance,advantage,production,opportunity,minutesRatio,scenarioSpread,paceRatio];
 if(inputs.some(v=>!Number.isFinite(v)||v<0)||allowance>=1||advantage<.5||!Number.isInteger(rank?.rank)||rank.rank<1||rank.rank>rank.total||rank.total!==30||rank.rank>15)return null;
 const fit=(v,scale)=>clamp(.5+(1-v)/scale);
 const defenseFit=.55*clamp(advantage/1.5)+.45*(1-(rank.rank-1)/29);
 const factors=[
  {label:'Opponent positional suppression and league rank',points:35*defenseFit,max:35},
  {label:'Player production relative to supported personal baseline',points:30*fit(production,.35),max:30},
  {label:'Opportunity and minutes relative to usual role',points:20*(.7*fit(opportunity,.35)+.3*fit(minutesRatio,.25)),max:20},
  {label:'Pace and supported rotation uncertainty',points:15*(.65*fit(paceRatio,.18)+.35*clamp(1-scenarioSpread/12)),max:15}
 ];
 return {score:Math.round(factors.reduce((n,f)=>n+f.points,0)),factors,trendAdjustment:0,roleAdjustment:0,method:'matchup_first_under_v1'};
}
function matchupFirstScore({production,opportunity,allowance,advantage,minutes,scenarioSpread,paceEstimate,restDays}){
 if([production,opportunity,allowance,advantage,minutes,scenarioSpread,paceEstimate,restDays].some(v=>!Number.isFinite(v)))return null;
 if(allowance<=1||advantage<0.5||production<0.8||opportunity<0.8||minutes<20)return null;
 const factors=[
 {label:'Opponent weakness',points:35*clamp(advantage/1.5),max:35},
 {label:'Player exploitation ability',points:30*clamp(production/1.25),max:30},
 {label:'Minutes and opportunities',points:20*(0.6*clamp(opportunity/1.25)+0.4*clamp(minutes/32)),max:20},
 {label:'Game context',points:15*(0.5*clamp(1-scenarioSpread/20)+0.25*clamp(paceEstimate/100)+0.25*(restDays===0?0.7:1)),max:15}
 ];
 return {score:Math.round(factors.reduce((n,f)=>n+f.points,0)),factors,trendAdjustment:0,roleAdjustment:0,method:'matchup_first_v2'};
}
// OVERs must begin with a supported opponent weakness. Raw rank is a
// conservative consistency check, not an extra bonus or a source of simulated odds.
// Partial rankings are relative to covered teams and cannot override the
// normalized, schedule-adjusted above-average allowance requirement.
function overMatchupScore({rank,rawAllowance,...inputs}){
 const validRank=Number.isInteger(rank?.rank)&&Number.isInteger(rank?.total)&&rank.total>=2&&rank.total<=30&&rank.rank>=1&&rank.rank<=rank.total&&Number.isInteger(rank.tied)&&rank.tied>=1&&rank.rank+rank.tied-1<=rank.total&&Number.isInteger(rank.games)&&rank.games>=5;
 if(!validRank||!Number.isFinite(rawAllowance)||rawAllowance<=1||rank.rank+(rank.tied-1)/2<=(rank.total+1)/2)return null;
 const rating=matchupFirstScore(inputs);
 return rating?{...rating,method:'matchup_first_over_v3'}:null;
}
const COMPLETION_BUFFER_MS=4*3600000;
function attempts(raw){const match=/^(\d+)-(\d+)$/.exec(String(raw||''));return match&&Number(match[1])<=Number(match[2])?Number(match[2]):null;}
function position(raw){const x=typeof raw==='object'?raw?.abbreviation||raw?.displayName||raw?.name:raw;return {POINTGUARD:'PG',SHOOTINGGUARD:'SG',SMALLFORWARD:'SF',POWERFORWARD:'PF',CENTER:'C',PG:'PG',SG:'SG',SF:'SF',PF:'PF',C:'C'}[String(x||'').toUpperCase().replace(/[^A-Z]/g,'')]||null;}
function minutes(raw){if(raw===null||raw===undefined||raw==='')return null;if(String(raw).includes(':')){const [m,s]=String(raw).split(':').map(Number);return Number.isFinite(m)&&Number.isFinite(s)?m+s/60:null}const n=Number(raw);return Number.isFinite(n)?n:null;}
// Missing made-three evidence stays unknown; a recorded zero is an observation.
function madeThrees(stats={}){if(!stats||typeof stats!=='object'||Array.isArray(stats))return null;const values=[];for(const key of ['3PM','3PTM'])if(Object.hasOwn(stats,key)){const raw=stats[key],n=Number(raw);if(!['number','string'].includes(typeof raw)||String(raw).trim()===''||!Number.isInteger(n)||n<0)return null;values.push(n)}if(Object.hasOwn(stats,'3PT')){const pair=/^(\d+)-(\d+)$/.exec(String(stats['3PT']).trim());if(!pair||Number(pair[1])>Number(pair[2]))return null;values.push(Number(pair[1]))}return values.length&&values.every(n=>n===values[0])?values[0]:null;}
function defensiveStat(stats,key){const value=stats?.[key];return value!==null&&value!==undefined&&String(value).trim()!==''&&Number.isInteger(Number(value))&&Number(value)>=0?Number(value):null;}
function recorded(p){const min=minutes(p.stats?.MIN);if(p.didNotPlay||!(min>0))return null;const values={minutes:min,threes:madeThrees(p.stats),points:Number(p.stats?.PTS),rebounds:Number(p.stats?.REB),assists:Number(p.stats?.AST),steals:defensiveStat(p.stats,'STL'),blocks:defensiveStat(p.stats,'BLK'),fga:attempts(p.stats?.FG),threeAttempts:attempts(p.stats?.['3PT']),freeThrows:attempts(p.stats?.FT)};return ['points','rebounds','assists'].every(k=>p.stats?.[{points:'PTS',rebounds:'REB',assists:'AST'}[k]]!==undefined&&Number.isFinite(values[k])&&values[k]>=0)?values:null;}
function minimumScore(market,side='over'){return lineAPI.minimumScore(market,side);}
function qualifies(row){return !!row&&(row.mainResearch?lineAPI.mainResearchSupported(row):lineAPI.recommendationSupported(row))&&lineAPI.qualifiesScore(row.researchScore,row.market,row.side||'over');}
function rate(history,threshold,n,side='over'){const rows=history.slice(0,n),hits=rows.filter(v=>side==='under'?v<threshold:v>=threshold).length;return {hits,games:rows.length,rate:rows.length?hits/rows.length:null};}
function thresholds(history,market){const max=Math.max(...history,1),limit=Math.min({points:70,rebounds:35,assists:25,threes:15,steals:10,blocks:10,stocks:15,pr:100,pa:95,ra:60,pra:120}[market],Math.ceil(max)+3);return Array.from({length:limit},(_,i)=>i+1);}
// Compatibility for historical cards only. New selections use the common line policy.
function baseline(history,market,side='over'){if(side==='under')return thresholds(history,market).map(n=>n+.5).find(t=>rate(history,t,5,side).rate>=.8&&rate(history,t,10,side).rate>=.7)??null;const steps={points:[5,10,15,20,25,30,35,40,45,50],rebounds:[2,4,6,8,10,12,15,18,20],assists:[2,3,4,5,6,7,8,10,12,15],threes:[1,2,3,4,5,6,7,8],steals:[1,2,3,4,5,6],blocks:[1,2,3,4,5,6],stocks:[1,2,3,4,5,6,7,8],pr:[10,15,20,25,30,35,40,45,50,55,60],pa:[10,15,20,25,30,35,40,45,50,55,60],ra:[5,8,10,12,15,18,20,25,30],pra:[15,20,25,30,35,40,45,50,55,60,65,70]}[market];return steps.filter(t=>rate(history,t,5).rate>=.8&&rate(history,t,10).rate>=.7).at(-1)||null;}

function defensiveEvidence(records,metadata={}){
 const samples=[],coverage={games:0,omittedTeamGames:0};
 const pos=p=>position(p.position)||position(metadata[String(p.id)]?.position);
 // boxes.records parses FG/FT attempt pairs, validates complete boxes, and
 // exposes regulation-length pace. No nonexistent FGA/FTA source fields.
 for(const game of records){
  if(!(Number.isFinite(game.poss)&&game.poss>0))continue;
  for(const attacking of [game.home,game.away]){
   const team=attacking===game.home?game.away:game.home;
   const observed=(game.players||[]).filter(p=>p.team===attacking&&!p.didNotPlay)
    .map(p=>({stats:recorded(p),position:pos(p)})).filter(x=>x.stats);
   const totalMinutes=observed.reduce((s,x)=>s+x.stats.minutes,0);
   const known=observed.filter(x=>x.position).reduce((s,x)=>s+x.stats.minutes,0);
   if(!(totalMinutes>0)||known/totalMinutes<.98){coverage.omittedTeamGames++;continue}
   const values=Object.fromEntries(positions.map(p=>[p,Object.fromEntries(markets.map(k=>[k,0]))]));
   const positionMinutes=Object.fromEntries(positions.map(p=>[p,0]));
   for(const observation of observed){if(!observation.position)continue;positionMinutes[observation.position]+=observation.stats.minutes;
    for(const market of markets){const value=total(observation.stats,market);values[observation.position][market]=value===null||values[observation.position][market]===null?null:values[observation.position][market]+value;}}
   const normalized=Object.fromEntries(positions.map(p=>[p,Object.fromEntries(markets.map(m=>[m,
    positionMinutes[p]>0&&Number.isFinite(values[p][m])?values[p][m]*4800/(positionMinutes[p]*game.poss):null]))]));
   samples.push({game:String(game.id),date:game.date,team,attacking,values,normalized,positionMinutes,pace:game.poss,duration:game.duration});
   coverage.games++;
  }
 }
 samples.sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)||a.game.localeCompare(b.game)||a.team.localeCompare(b.team));
 // Opponent-strength offsets see only observations before each historical tip.
 // A future/target game cannot improve its own opponent's comparison baseline.
 // Accumulate strictly earlier completed samples in chronological order.
 // This avoids rescanning the entire season for every position and market.
 const chronological=[...samples].reverse(),leagueTotals=new Map(),teamTotals=new Map();
 let cursor=0;
 function addObserved(map,key,value){
  if(!Number.isFinite(value))return;
  const stat=map.get(key)||{sum:0,count:0};stat.sum+=value;stat.count++;map.set(key,stat);
 }
 for(const sample of chronological){
  sample.scheduleAdjusted={};sample.opponentStrength={};
  while(cursor<chronological.length&&Date.parse(chronological[cursor].date)+COMPLETION_BUFFER_MS<=Date.parse(sample.date)){
   const prior=chronological[cursor++];
   for(const p of positions)for(const market of markets){
    const key=p+'|'+market,value=prior.normalized[p][market];
    addObserved(leagueTotals,key,value);addObserved(teamTotals,prior.attacking+'|'+key,value);
   }
  }
  for(const p of positions){sample.scheduleAdjusted[p]={};sample.opponentStrength[p]={};
   for(const market of markets){
    const key=p+'|'+market,prior=teamTotals.get(sample.attacking+'|'+key),reference=leagueTotals.get(key);
    const priorGames=prior?.count||0,priorLeagueGames=reference?.count||0;
    const available=priorGames>=3&&priorLeagueGames>=30;
    const league=available?reference.sum/priorLeagueGames:null,opponent=available?prior.sum/priorGames:null;
    const reliability=available?priorGames/(priorGames+5):0;
    const adjustment=available&&league>0?clamp(opponent-league,-league*.5,league*.5)*reliability:0;
    const observed=sample.normalized[p][market];
    sample.scheduleAdjusted[p][market]=Number.isFinite(observed)?Math.max(0,observed-adjustment):null;
    sample.opponentStrength[p][market]={available:available&&league>0,priorGames,priorLeagueGames,opponentRate:opponent,leagueRate:league,adjustment,reliability};
   }
  }
 }
 // Full-season defense sample: keep every completed regular-season game before
 // tipoff for each team. Player form/history windows remain separate above.
 const defense=new Map();for(const sample of samples){const rows=defense.get(sample.team)||[];rows.push(sample);defense.set(sample.team,rows)}
 return {defense,coverage,samples};
}

// Raw positional allowance rank, using the full-season completed-game sample shown on cards.
function defenseRank(defense,team,position,market){
 const values=[];
 for(const [name,rows] of defense){
  const supported=rows.filter(r=>Number.isFinite(r.scheduleAdjusted?.[position]?.[market])&&Number.isFinite(r.values?.[position]?.[market]));
  if(supported.length<5)continue;
  values.push({team:name,value:avg(supported.map(r=>r.values[position][market])),games:supported.length});
 }
 const own=values.find(r=>r.team===team);
 if(!own||values.length<2)return null;
 return {rank:1+values.filter(r=>r.value<own.value).length,total:values.length,tied:values.filter(r=>r.value===own.value).length,games:own.games};
}
function opportunityMetric(role,market){
 if(!role)return null;
 if(market==='points')return Number.isFinite(role.attempts?.fga)&&Number.isFinite(role.attempts?.freeThrows)?role.attempts.fga+.44*role.attempts.freeThrows:null;
 if(market==='threes')return Number.isFinite(role.attempts?.threeAttempts)?role.attempts.threeAttempts:null;
 // Potential assists and rebound chances must not be inferred from boxes.
 // These are explicitly labeled observed production-per-minute role proxies.
 const values=role.selectionSamples?.[market];return Array.isArray(values)?avg(values):null;
}

const preparedHistory=new WeakMap();
function history(feed,cutoff,seasonStart,rosters,reuse){
 const metadata=rosters?.players||{};
 if(reuse&&feed&&typeof feed==='object'){
  const old=preparedHistory.get(feed);
  if(old&&old.cutoff===cutoff&&old.seasonStart===seasonStart&&old.metadata===metadata&&old.rosterStamp===rosters?.generated_at)return old;
 }
 const recent=boxes.records(feed,cutoff).filter(g=>Date.parse(g.date)>=seasonStart);
 const evidence=defensiveEvidence(recent,metadata);
 const value={recent,evidence,cutoff,seasonStart,metadata,rosterStamp:rosters?.generated_at};
 if(reuse&&feed&&typeof feed==='object')preparedHistory.set(feed,value);
 return value;
}
function analyze(game,feed,rosters,injuries,now=Date.now(),options={}){
 const cutoff=Math.min(Date.parse(game.date),now)-COMPLETION_BUFFER_MS,year=new Date(game.date).getUTCFullYear()-(new Date(game.date).getUTCMonth()<9),seasonStart=Date.UTC(year,9,1);
 const prepared=history(feed,cutoff,seasonStart,rosters,options.reuseHistory===true),recent=prepared.recent,members=rosters?.teams||{},metadata=rosters?.players||{};
 const pos=p=>position(p.position)||position(metadata[String(p.id)]?.position);
 const profiles=new Map(),teamHistory=new Map(),seasonRowsById=new Map(),currentTeamsById=new Map();
 // Stable ID, not historical team/name, owns a season's production. Current
 // roster and current-team rows still determine role, position and eligibility.
 for(const [team,ids] of Object.entries(members))if(Array.isArray(ids))for(const raw of ids){
  const id=String(raw);if(!id)continue;
  const teams=currentTeamsById.get(id)||new Set();teams.add(team);currentTeamsById.set(id,teams);
 }
 for(const prior of recent){
  for(const team of [prior.home,prior.away]){if(!teamHistory.has(team))teamHistory.set(team,[]);teamHistory.get(team).push(prior)}
  const ids=new Map();
  for(const p of prior.players||[]){const id=String(p.id??'');if(id)ids.set(id,(ids.get(id)||0)+1)}
  for(const p of prior.players||[]){
   const id=String(p.id??''),stats=recorded(p),primary=pos(p),current=currentTeamsById.get(id);
   if(!id||!stats||!current||current.size!==1||ids.get(id)!==1||![prior.home,prior.away].includes(p.team))continue;
   const entry={...stats,starter:p.starter===true,date:prior.date,home:p.team===prior.home,team:p.team,gameId:String(prior.id)};
   if(!seasonRowsById.has(id))seasonRowsById.set(id,[]);seasonRowsById.get(id).push(entry);
   if(!primary||!current.has(p.team))continue;
   if(!profiles.has(id))profiles.set(id,{id,name:p.name,team:p.team,position:primary,rows:[]});
   profiles.get(id).rows.push(entry);
  }
 }
 const {evidence}=prepared,{defense,coverage}=evidence;
 const roleEvidence=roleAPI&&typeof roleAPI.analyze==='function'?roleAPI.analyze(game,feed,rosters,injuries,now,options):{ready:false,reason:'Supported rotation evidence is unavailable.',players:{}};
 const roles=roleEvidence.players||{};
 const peerProfiles=[...profiles.values()].filter(p=>p.rows.length>=5&&avg(p.rows.slice(0,5).map(r=>r.minutes))>=20);
 const allDefense=[...defense.values()].flat();
 const weaknesses=[],candidates=[];
 const injuryAt=Date.parse(roleEvidence.inputTimes?.injuries||injuries?.generated_at),rosterAt=Date.parse(rosters?.generated_at),feedAt=Date.parse(feed?.generated_at),pregame=game.status==='STATUS_SCHEDULED'&&Date.parse(game.date)>now;
 const fresh=(stamp,h)=>Number.isFinite(stamp)&&stamp<=now+300000&&now-stamp<=h*3600000;
 const inputsFresh=fresh(feedAt,12)&&fresh(rosterAt,72)&&fresh(injuryAt,12)&&(roleEvidence.ready===true||Array.isArray(injuries?.injuries)&&(!injuries.status||injuries.status==='ok'));
 for(const attacking of [game.away,game.home]){
  const opponent=attacking===game.home?game.away:game.home,sample=defense.get(opponent)||[];
  if(sample.length<5||coverage.games<30)continue;
  for(const primary of positions)for(const market of markets){
   const marketSample=sample.filter(r=>Number.isFinite(r.scheduleAdjusted[primary][market]));
   const leagueSample=allDefense.filter(r=>Number.isFinite(r.scheduleAdjusted[primary][market]));
   if(marketSample.length<5||leagueSample.length<30)continue;
   const allowed=avg(marketSample.map(r=>r.values[primary][market]));
   const reference=avg(leagueSample.map(r=>r.values[primary][market]));
   const normalizedAllowed=avg(marketSample.map(r=>r.normalized[primary][market]));
   const normalizedReference=avg(leagueSample.map(r=>r.normalized[primary][market]));
   const adjusted=avg(marketSample.map(r=>r.scheduleAdjusted[primary][market]));
   const adjustedReference=avg(leagueSample.map(r=>r.scheduleAdjusted[primary][market]));
   if(!(adjustedReference>0))continue;
   const shrinkage=marketSample.length/(marketSample.length+8);
   const shrunk=adjustedReference+(adjusted-adjustedReference)*shrinkage;
   const leagueNoise=Math.sqrt(avg(leagueSample.map(r=>(r.scheduleAdjusted[primary][market]-adjustedReference)**2)));
   // Compare opponent deviation against historical game-to-game noise for
   // THIS market; percentages alone overrate sparse counts such as blocks.
   const matchupError=Math.max(leagueNoise/Math.sqrt(marketSample.length),adjustedReference*.02,.05);
   const standardizedAdvantage=Math.abs(shrunk-adjustedReference)/matchupError;
   
   const defensiveSide=shrunk<adjustedReference?'under':'over';
   const strengthRows=marketSample.filter(r=>r.opponentStrength[primary][market].available);
   const weakness={team:opponent,attacking,position:primary,market,allowed,leagueAverage:reference,games:marketSample.length,side:defensiveSide,defenseRank:defenseRank(defense,opponent,primary,market),
    normalizedAllowed,normalizedLeagueAverage:normalizedReference,scheduleAdjustedAllowed:adjusted,scheduleAdjustedLeagueAverage:adjustedReference,
    shrunkNormalizedAllowed:shrunk,shrinkage,priorGames:8,sampleBasis:'season_to_date',allowanceBasis:'per_100_possessions_per_48_position_minutes',
    opponentStrengthAdjustedGames:strengthRows.length,opponentStrengthAdjustment:normalizedAllowed-adjusted,
    opponentStrengthMethod:'Earlier offensive position rates only with a four-hour completion buffer; at least three prior games and thirty earlier league samples. Missing schedule evidence applies no guessed correction.',
    excess:Math.abs(shrunk/adjustedReference-1),standardizedAdvantage,matchupError};
   if(Math.abs(shrunk-adjustedReference)>=1e-12)weaknesses.push(weakness);if(!pregame||!inputsFresh||roleEvidence.ready!==true)continue;
   const marketRows=p=>p.rows.filter(r=>total(r,market)!==null);
   const seasonMarketRows=p=>(seasonRowsById.get(p.id)||[]).filter(r=>total(r,market)!==null);
   const peers=peerProfiles.filter(p=>p.position===primary&&marketRows(p).length>=5);
   const peerMinutes=avg(peers.map(p=>avg(marketRows(p).map(r=>r.minutes))));
   const peerAverage=avg(peers.map(p=>avg(seasonMarketRows(p).map(r=>total(r,market)))));
   const peerProduction=avg(peers.map(p=>{const rows=marketRows(p);return productionProjection(seasonMarketRows(p),market,avg(rows.map(r=>r.minutes)),rows);}));
   if(peers.length<3||!(peerAverage>0))continue;
   // Compare current supported opportunity to observed position-peer volumes,
   // never invent a present-day rotation for players in other fixtures.
   const observedMetric=(row,component)=>component==='points'?Number.isFinite(row.fga)&&Number.isFinite(row.freeThrows)?row.fga+.44*row.freeThrows:null:component==='threes'?row.threeAttempts:total(row,component);
   const peerMetrics=Object.fromEntries(components[market].map(k=>[k,avg(peers.map(p=>avg(p.rows.map(row=>observedMetric(row,k)))))]));
   for(const player of peerProfiles.filter(p=>p.team===attacking&&p.position===primary)){
    const observedRows=marketRows(player),role=roles[player.id];
    if(observedRows.length<5||observedRows[0].minutes<15||role?.eligible!==true||!Number.isFinite(role.projectedMinutes)||role.projectedMinutes<20)continue;
    const seasonRows=seasonMarketRows(player),history=seasonRows.map(r=>total(r,market)),playerAverage=avg(history),recentMinutes=avg(observedRows.slice(0,5).map(r=>r.minutes));
    const injury=(injuries?.injuries||[]).find(p=>String(p.player_id||p.id||'')===player.id||norm(p.player||p.name)===norm(player.name));
    const status=String(role.status||injury?.status||'NOT LISTED').toUpperCase();if(!['NOT LISTED','ACTIVE','AVAILABLE','PROBABLE'].includes(status))continue;
    const samples=role.selectionSamples?.[market];
    const ratios=components[market].map(k=>{const value=opportunityMetric(role,k),peer=peerMetrics[k];return Number.isFinite(value)&&peer>0?value/peer:null});
    if(ratios.some(x=>x===null))continue;
    const opportunityRatio=avg(ratios);
    const ownHistory=teamHistory.get(attacking)||[],opponentHistory=teamHistory.get(opponent)||[],lastTeam=ownHistory[0];
    const restDays=lastTeam?Math.max(0,Math.round((Date.parse(game.date)-Date.parse(lastTeam.date))/86400000)-1):null,backToBack=restDays===0;
    const venueRows=observedRows.filter(r=>r.home===(attacking===game.home)),venueAverage=venueRows.length>=3?avg(venueRows.map(r=>total(r,market))):null;
    const paceValues=[...ownHistory.slice(0,5),...opponentHistory.slice(0,5)].map(g=>g.poss).filter(x=>Number.isFinite(x)&&x>70&&x<140);
    const paceEstimate=paceValues.length>=6?Math.round(avg(paceValues)*10)/10:null;
    const minutesHistory=observedRows.slice(0,5).map(r=>r.minutes),minutesSpread=Math.max(...minutesHistory)-Math.min(...minutesHistory);
    const scenarioSpread=Number.isFinite(role.minutesLow)&&Number.isFinite(role.minutesHigh)?Math.max(0,role.minutesHigh-role.minutesLow):0;
    const starterRows=observedRows.filter(r=>r.starter===true);
    const productionRows=starterRows.length>=5?starterRows:observedRows;
    const seasonProductionRows=starterRows.length>=5?seasonRows.filter(r=>r.starter===true):seasonRows;
    const starterBaseline=productionProjection(seasonProductionRows,market,role.projectedMinutes,productionRows);
    const matchupEstimate=matchupProjection(starterBaseline,shrunk,adjustedReference);
    // Development tests did not justify applying a positional multiplier to the forecast.
    // Preserve the starter-rate baseline; retain the adjustment as shadow evidence only.
    const projectedProduction=starterBaseline;
    if(projectedProduction===null||!(peerProduction>0))continue;
    // OVERs require a real matchup weakness. Do not alter rotation or simulation safety.
    for(const side of options.includeUnderResearch===true&&defensiveSide==='under'?['over','under']:['over']){
     let rating;
     if(side==='over')rating=overMatchupScore({production:starterBaseline/peerProduction,opportunity:opportunityRatio,allowance:shrunk/adjustedReference,advantage:standardizedAdvantage,minutes:role.projectedMinutes,scenarioSpread,paceEstimate,restDays,rank:weakness.defenseRank,rawAllowance:reference>0?allowed/reference:NaN});
     else{
      // Keep recent and earlier samples disjoint. Missing evidence is a hold,
      // never a zero or a fabricated opportunity reduction.
      const prior=productionRows.slice(5),latest=productionRows.slice(0,5);
      if(prior.length<3||latest.length<5||starterRows.length<8)continue;
      const perMinute=rows=>rows.reduce((n,r)=>n+total(r,market),0)/rows.reduce((n,r)=>n+r.minutes,0);
      const earlierRate=perMinute(prior),usualMinutes=avg(prior.map(r=>r.minutes));
      const ownRatios=components[market].map(k=>{const previous=avg(prior.map(r=>observedMetric(r,k))),current=opportunityMetric(role,k);return previous>0&&Number.isFinite(current)?current/previous:null});
      const leaguePace=avg(allDefense.map(r=>r.pace));
      if(!(earlierRate>0)||!(usualMinutes>0)||!(leaguePace>0)||!Number.isFinite(paceEstimate)||ownRatios.some(x=>x===null)||!Number.isFinite(role.minutesLow)||!Number.isFinite(role.minutesHigh))continue;
      rating=underMatchupScore({allowance:shrunk/adjustedReference,advantage:standardizedAdvantage,rank:weakness.defenseRank,production:perMinute(latest)/earlierRate,opportunity:avg(ownRatios),minutesRatio:role.projectedMinutes/usualMinutes,scenarioSpread,paceRatio:paceEstimate/leaguePace});
     }
    if(!rating)continue;
    const researchScore=rating.score,matchupRating={side,...rating};
    const mainResearch=options.mainOnly===true;
    if(mainResearch&&(!Array.isArray(samples)||samples.length<lineAPI.MIN_SAMPLES||Array.from(samples).some(x=>!Number.isFinite(x)||x<0)))continue;
    const selected=mainResearch?null:lineAPI?.select?.({market,side,samples,sampleKind:role.sampleKind||'role_adjusted_history'});
    if(!mainResearch&&(!selected?.available||!Number.isFinite(selected.milestone)||!Number.isFinite(selected.line)))continue;
    const threshold=selected?.milestone??null;
    candidates.push({side,key:[game.id,player.id,market,...(side==='under'?['under']:[])].join('|'),game,playerId:player.id,name:player.name,team:attacking,opponent,position:primary,market,
     history,playerAverage,seasonGamesPlayed:seasonRows.length,currentTeamGamesPlayed:observedRows.length,seasonHistoryScope:'all_teams_verified_appearances',peerAverage,projectedProduction,starterBaseline,matchupEstimate:{...matchupEstimate,applied:false},starterHistoryGames:starterRows.length,peerProduction,productionBasis:'Full-season observed production per minute across teams, starter-conditioned when at least five current-team starts are available; recent role evidence remains current-team only. Opponent allowance is descriptive ranking evidence only; the experimental multiplier is not applied to this production estimate.',peerMinutes,peerPlayers:peers.length,recentMinutes,projectedMinutes:role.projectedMinutes,restDays,backToBack,venueAverage,venueGames:venueRows.length,paceEstimate,
     researchScore,matchupRating,status,...(mainResearch?{mainResearch:true}:{}),baseline:side==='under'?selected?.line??null:threshold,recommendedOverLine:selected?.line??null,linePolicy:selected?.policy,selectedLineEvidence:selected,roleEvidence:role,
     opportunityRelativeToPeers:opportunityRatio,opportunityBasis:'Observed shooting attempts; minutes-adjusted recorded assists, rebounds, steals and blocks are role proxies, not official tracking chances.',
     last5:mainResearch?null:rate(history,side==='under'?selected.line:threshold,5,side),last10:mainResearch?null:rate(history,side==='under'?selected.line:threshold,10,side),thresholds:mainResearch?[]:side==='under'?lineAPI.ladder({market,samples,side}).map(x=>x.line):[...new Set([...thresholds(history,market),threshold])].sort((a,b)=>a-b),
     weakness,priority:(side===defensiveSide?1:-1)*weakness.excess*opportunityRatio,eligible:true});
    }
   }
  }
 }
 candidates.sort((a,b)=>b.researchScore-a.researchScore||b.priority-a.priority||a.key.localeCompare(b.key));
 const scoreBands=Object.fromEntries(markets.map(m=>[m,{under60:0,from60to69:0,from70to79:0,atLeast80:0}]));
 for(const row of candidates){
  const band=row.researchScore>=80?'atLeast80':row.researchScore>=70?'from70to79':row.researchScore>=60?'from60to69':'under60';
  scoreBands[row.market][band]++;
 }
 const seen=new Set(),topThree=candidates.filter(p=>qualifies(p)&&!seen.has(p.playerId)&&seen.add(p.playerId)).slice(0,3);
 const ready=pregame&&inputsFresh&&roleEvidence.ready===true;
 const reason=!pregame?'Historical view: recommendations close at tipoff.':!inputsFresh?'Fresh game, injury and roster data are required for player recommendations.':roleEvidence.ready!==true?roleEvidence.reason||'Supported rotation and opportunity evidence is unavailable; player picks are withheld.':!weaknesses.length?'Position-level samples are incomplete or no above-average allowances qualify yet.':!topThree.length?'PASS · No supported OVER matchup meets 80/100.':null;
 return {game,weaknesses:weaknesses.sort((a,b)=>b.excess-a.excess),scoreBands,candidates:candidates.filter(qualifies),...(options.includeResearchCandidates===true?{researchCandidates:candidates}:{}),topThree,bestSingle:topThree[0]||null,coverage,ready,reason,
  roleSummary:{ready:roleEvidence.ready===true,reason:roleEvidence.reason||null,heldPlayers:Object.values(roles).filter(r=>r.eligible!==true).length},roleEvidence,
  method:'ESPN primary positions with verified box-score possessions and positional minutes. Defensive rates use all completed regular-season games before tipoff, normalized per 100 possessions and 48 positional minutes, adjusted for supported earlier opponent production and shrunk toward league average. Raw per-game totals remain descriptive. Shared rotation evidence supplies minutes and observed opportunity proxies; unknown official tracking is not invented. Recorded hit rates are historical; role-adjusted line samples are not observed hits or calibrated probabilities.'};
}
return {underMatchupScore,overMatchupScore,matchupFirstScore,nflStyleScore,productionProjection,matchupProjection,dualScore,minimumScore,qualifies,analyze,position,recorded,madeThrees,rate,baseline,thresholds,positions,markets,labels,defensiveEvidence,defenseRank};
});

