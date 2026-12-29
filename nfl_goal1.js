/* THE PROP VAULT: game-first research decision layer.
   NO claimed sportsbook edge or validated probabilities.
   Browser + Node compatible; no external services.
*/
(function(root){
'use strict';
const MIN_ALT={rushYards:40,rushRecYards:50,recYards:30,receptions:3,passYards:200,passTDs:1};
const LABEL={rushYards:'rushing yards',rushRecYards:'rushing + receiving yards',recYards:'receiving yards',receptions:'receptions',passYards:'passing yards',passTDs:'passing touchdowns'};
const MIN_SCORE=60;
// The same bounded matchup rating used by the main NFL prop board. The
// analyst's line-selection utility remains a separate, unbounded raw rank.
const SPECS={
 PTD:{pos:['QB'],def:'defPassTDsAllowed',volume:'defPassAttemptsAllowed',player:'playerPassTDs',usage:'playerPassAttempts',defCap:3,volumeCap:40,playerCap:3,usageCap:40,unit:'passing touchdowns'},
 PASS:{pos:['QB'],def:'defPassYardsAllowed',volume:'defPassAttemptsAllowed',player:'playerPassYards',usage:'playerPassAttempts',defCap:300,volumeCap:40,playerCap:300,usageCap:40,unit:'passing yards'},
 RUSH:{pos:['QB','RB','WR','TE'],def:'defRushYardsAllowed',volume:'defRushAttemptsAllowed',player:'playerRushYards',usage:'playerCarries',defCap:100,volumeCap:20,playerCap:100,usageCap:20,unit:'rushing yards'},
 REC:{pos:['RB','WR','TE'],def:'defRecYardsAllowed',volume:'defTargetsAllowed',player:'playerRecYards',usage:'playerTargets',defCap:130,volumeCap:13,playerCap:100,usageCap:10,unit:'receiving yards'},
 RUSHREC:{pos:['RB'],def:'defRushRecYardsAllowed',volume:'defRushRecOpportunitiesAllowed',player:'playerRushRecYards',usage:'playerRushRecOpportunities',defCap:150,volumeCap:30,playerCap:145,usageCap:26,unit:'rushing + receiving yards'},
 CATCH:{pos:['RB','WR','TE'],def:'defReceptionsAllowed',volume:'defTargetsAllowed',player:'playerReceptions',usage:'playerTargets',defCap:9,volumeCap:13,playerCap:8,usageCap:10,unit:'receptions'}
};
function finite(value){
 if(value===null||value===undefined||value==='')return null;
 const n=Number(value);return Number.isFinite(n)?n:null;
}
function qualifies(score){
 if(typeof score!=='number'&&typeof score!=='string')return false;
 const value=finite(score);
 return value!==null&&value>=MIN_SCORE&&value<=100;
}
const MATCHUP_SCORE_VERSION='nfl-matchup-first-v2';
const MATCHUP_WEIGHTS=Object.freeze({defense:35,ability:30,workload:20,context:15});
const bounded=x=>Math.max(0,Math.min(1,x));
function matchupRating(r,category,context={}){
 const cfg=SPECS[category];
 if(!r||!cfg||[cfg.def,cfg.volume,cfg.player,cfg.usage].some(key=>finite(r[key])===null||Number(r[key])<0))return null;
 const cap=(v,m)=>bounded(Number(v)/m);
 const rank=r.defenseLeagueRanks?.[category],ratio=finite(r.defenseOpponentRatio?.[category]);
 const fullRank=rank?.scope==='full_season'&&rank?.total===32&&Number.isInteger(rank.rank)&&rank.rank>=1&&rank.rank<=32&&Number.isInteger(rank.tied)&&rank.tied>=1&&rank.rank+rank.tied<=33&&Number.isInteger(rank.games)&&rank.games>=1&&Number.isInteger(rank.lookback)&&rank.lookback>=rank.games&&finite(rank.value)!==null&&Math.abs(rank.value-Number(r[cfg.def]))<=.05;
 const adjusted=ratio!==null&&ratio>=0?bounded((ratio-.8)/.4):null;
 // Rank 1 is toughest. Mid-rank handles ties. Short samples shrink toward neutral.
 const percentile=fullRank?(rank.rank-1+(rank.tied-1)/2)/31:null;
 const sampleWeight=fullRank?rank.games/(rank.games+2):0;
 const relative=fullRank?.5+(percentile-.5)*sampleWeight:null;
 // A missing league rank cannot manufacture an elite matchup. Absolute
 // allowances are retained only as a conservative, explicitly labeled fallback.
 const absolute=.6*cap(r[cfg.def],cfg.defCap)+.4*cap(r[cfg.volume],cfg.volumeCap);
 const defense=fullRank?(adjusted===null?relative:.75*relative+.25*adjusted):Math.min(.65,.6*absolute+.4*(adjusted??.5));
 const base=Number(r[cfg.usage]),production=Number(r[cfg.player]);
 const efficiency=base>0?production/base:0;
 const ability=.65*cap(efficiency,cfg.playerCap/cfg.usageCap)+.35*cap(production,cfg.playerCap);
 const trendKey={PTD:'recent3PassAttempts',PASS:'recent3PassAttempts',RUSH:'recent3Carries',RUSHREC:'recent3RushRecOpportunities',REC:'recent3Targets',CATCH:'recent3Targets'}[category];
 const recent=finite(r[trendKey]),recentUsage=recent!==null&&recent>=0?recent:base;
 const trendRatio=base>0&&recent!==null&&recent>=0?recent/base:null;
 const workload=.7*cap(base,cfg.usageCap)+.3*cap(recentUsage,cfg.usageCap);
 // Pregame context is independent of chosen lines, clears and simulated outcomes.
 const f=context.fixture,now=context.now??Date.now(),kickoff=Date.parse(f?.kickoff_at);
 const matched=!!f&&f.home!==f.away&&((r.team===f.home&&r.opp===f.away)||(r.team===f.away&&r.opp===f.home))&&Number.isFinite(kickoff)&&kickoff>now;
 const h=matched&&typeof f.projected_home_points==='number'?f.projected_home_points:NaN,a=matched&&typeof f.projected_away_points==='number'?f.projected_away_points:NaN;
 const scoreSupported=matched&&typeof f.model_version==='string'&&f.model_version.length>0&&[h,a].every(x=>Number.isFinite(x)&&x>=0&&x<=60)&&h+a>=10&&h+a<=100;
 const margin=scoreSupported?(r.team===f.home?h-a:a-h):null;
 const passing=['PASS','PTD','REC','CATCH'].includes(category);
 const script=margin===null?0:Math.max(-.25,Math.min(.25,(passing?-margin:category==='RUSH'?margin:0)/40));
 const weather=matched?(typeof module==='object'&&module.exports?require('./nfl_prop_weather.js'):root.PropShopNFLPropWeather)?.effects(f,now):null;
 const weatherPenalty=weather?(passing?Math.max(0,1-weather.receivingYardsFactor)*1.5:Math.max(0,1-weather.rushingYardsFactor)):0;
 const status=[r.availability,r.injuryReportStatus,r.injuryPracticeStatus].join(' ').toUpperCase();
 const injuryPenalty=/OUT|DOUBTFUL|INACTIVE|SUSPENDED/.test(status)?.5:/QUESTIONABLE|DNP|LIMITED/.test(status)?.2:0;
 const contextFit=bounded(.5+script-weatherPenalty-injuryPenalty);
 const points={defense:35*defense,ability:30*ability,workload:20*workload,context:15*contextFit};
 const score=Math.round(Object.values(points).reduce((x,y)=>x+y,0));
 const label=score>=80&&defense>=.6?'🔥 PRIME MATCHUP':score>=70&&defense>=.45?'STRONG MATCHUP':score>=MIN_SCORE?'LEAN':'LOW PRIORITY';
 return {score,version:MATCHUP_SCORE_VERSION,trendRatio,defense,offense:ability,opponentScore:Math.round(100*defense),performanceScore:Math.round(100*ability),points,weights:MATCHUP_WEIGHTS,rankBasis:fullRank?'full-season league positional rank + supported opponent adjustment':'limited defensive evidence; no full league rank',defensiveRank:fullRank?rank.rank:null,rankSampleGames:fullRank?rank.games:null,opponentRatio:adjusted===null?null:ratio,contextEvidence:{scoreSupported,margin,weatherApplied:!!weather,injuryPenalty},label};
}
// UNDER research uses the player's own established role, not a low absolute
// production total or an inverted OVER score. Injury uncertainty is not upside.
function underMatchupRating(r,category,context={}){
 const cfg=SPECS[category],over=matchupRating(r,category,context);
 if(!cfg||!over||over.defensiveRank===null||over.defensiveRank>16||over.rankSampleGames<3||over.opponentRatio===null||over.opponentRatio>=1||!over.contextEvidence.scoreSupported)return null;
 const status=[r.availability,r.injuryReportStatus,r.injuryPracticeStatus].join(' ').toUpperCase();
 if(String(r.availability).toUpperCase()!=='ROSTER_ACTIVE'||/OUT|DOUBTFUL|QUESTIONABLE|INACTIVE|SUSPENDED|DNP|LIMITED/.test(status))return null;
 const recentKey={PTD:'recent3PassTDs',PASS:'recent3PassYards',RUSH:'recent3RushYards',RUSHREC:'recent3RushRecYards',REC:'recent3RecYards',CATCH:'recent3Receptions'}[category];
 const base=finite(r[cfg.player]),recent=finite(r[recentKey]),usageRatio=over.trendRatio;
 if(base===null||base<=0||recent===null||recent<0||!Number.isFinite(usageRatio)||usageRatio<=0||!Number.isFinite(Number(r.currentTeamGamesPlayed??r.seasonGamesPlayed??r.games))||Number(r.currentTeamGamesPlayed??r.seasonGamesPlayed??r.games)<3)return null;
 const efficiencyRatio=(recent/base)/usageRatio;
 const fit=(v,scale)=>bounded(.5+(1-v)/scale);
 const passing=['PASS','PTD','REC','CATCH'].includes(category);
 const margin=over.contextEvidence.margin;
 const script=Math.max(-.25,Math.min(.25,(passing?margin:category==='RUSH'?-margin:0)/40));
 const weather=(typeof module==='object'&&module.exports?require('./nfl_prop_weather.js'):root.PropShopNFLPropWeather)?.effects(context.fixture,context.now??Date.now());
 const weatherFit=weather?(passing?Math.max(0,1-weather.receivingYardsFactor)*1.5:Math.max(0,1-weather.rushingYardsFactor)):0;
 const defense=1-over.defense,ability=fit(efficiencyRatio,.5),workload=fit(usageRatio,.5),contextFit=bounded(.5+script+weatherFit);
 const points={defense:35*defense,ability:30*ability,workload:20*workload,context:15*contextFit};
 const score=Math.round(Object.values(points).reduce((x,y)=>x+y,0));
 return {...over,side:'under',score,version:'nfl-matchup-under-v1',defense,offense:ability,opponentScore:Math.round(100*defense),performanceScore:Math.round(100*ability),points,rankBasis:'Verified full-season league positional rank and opponent suppression; own role and efficiency',label:score>=80?'PRIME UNDER MATCHUP':score>=70?'STRONG UNDER MATCHUP':score>=MIN_SCORE?'UNDER LEAN':'LOW PRIORITY'};
}
function propProjection(record,category){
 const cfg=SPECS[category];
 if(!cfg||!record||record.playerAppearancesVerified!==true)return null;
 const average=finite(record[cfg.player]);
 if(average===null||average<0)return null;
 const recentField={PTD:'recent3PassTDs',PASS:'recent3PassYards',RUSH:'recent3RushYards',RUSHREC:'recent3RushRecYards',REC:'recent3RecYards',CATCH:'recent3Receptions'}[category];
 const recent=Number(record.games)>=3?finite(record[recentField]):null;
 const blend=recent!==null&&recent>=0?.7*average+.3*recent:average;
 const ratio=finite(record.defenseOpponentRatio?.[category]);
 // Allowance divided by opponents' usual production uses the same position and units.
 const matchup=ratio!==null&&ratio>=0?Math.max(.85,Math.min(1.15,ratio)):1;
 return blend*(.75+.25*matchup);
}
function matchupScore(r,category,context){return matchupRating(r,category,context)?.score??null}
function eligibleCandidate(c){return !!c&&qualifies(c.researchScore)}
function identity(c){return String(c.p.player_id||c.p.team+'|'+c.p.player)}
function marketId(c){return identity(c)+'|'+c.d.key}
function rankPlayers(candidates,max=3){
 const ordered=candidates.filter(eligibleCandidate).sort((a,b)=>b.researchScore-a.researchScore||String(marketId(a)).localeCompare(String(marketId(b))));
 const seen=new Set(),result=[];
 for(const c of ordered){
  const id=identity(c);
  if(!seen.has(id)){seen.add(id);result.push(c);if(result.length===max)break}
 }
 return result;
}
function buildTicket(candidates,count=4){
 const maximum=Math.max(1,Math.min(10,Math.trunc(count)||4));
 // One threshold per player/market; duplicate feed rows must not fill a ticket.
 const seenMarkets=new Set();
 const pool=candidates.filter(eligibleCandidate).sort((a,b)=>b.researchScore-a.researchScore||String(marketId(a)).localeCompare(String(marketId(b)))).filter(c=>{
  const key=marketId(c);
  if(seenMarkets.has(key))return false;
  seenMarkets.add(key);return true;
 });
 const chosen=[];
 while(pool.length&&chosen.length<maximum){
  let bestAt=0,bestScore=-Infinity;
  for(let i=0;i<pool.length;i++){
   const c=pool[i];
   const samePlayer=chosen.filter(x=>identity(x)===identity(c)).length;
   const passExposure=chosen.filter(x=>x.p.team===c.p.team&&
    ['passYards','recYards','receptions'].includes(x.d.key)).length;
   const sameMarket=chosen.filter(x=>x.d.key===c.d.key).length;
   // Prefer different players, but keep correlated exposure possible when
   // there aren't enough supported alternatives. No invented filler legs.
   const value=c.researchScore-samePlayer*22-passExposure*3-sameMarket*1.5;
   if(value>bestScore){bestAt=i;bestScore=value}
  }
  chosen.push(pool.splice(bestAt,1)[0]);
 }
 return chosen;
}
function alternatives(c,sim){
 const id=identity(c),kind=c.d.key;
 const floor=MIN_ALT[kind]||0;
 return sim.markets.filter(x=>x.id===id&&x.market===kind&&
   (x.line>=floor||Number(x.line)===Number(c.line))&&x.scenarioRate>=.12&&x.scenarioRate<=.95)
   .sort((a,b)=>a.line-b.line);
}
function script(sim,score){
 if(!sim||!Array.isArray(sim.teams)||sim.teams.length!==2)return {lines:['Game pace unavailable.'],score:null};
 const order=[...sim.teams].sort((a,b)=>a.team.localeCompare(b.team));
 const lines=order.map(t=>{
  const conditioned=!!sim.scoreScript;
  const pass=finite(conditioned?t.scenarioAvgPasses:t.estimatedPassAttempts),run=finite(conditioned?t.scenarioAvgRushes:t.estimatedRushAttempts);
  const share=conditioned&&pass!==null&&run!==null&&pass+run>0?100*pass/(pass+run):finite(t.passingShare);
  const style=share===null?'unknown pace':share>=58?'pass-leaning':share<=48?'run-leaning':'balanced';
  return t.team+': ~'+(conditioned?t.scenarioAvgPlays:t.estimatedPlays)+' offensive plays, '+pass+' pass attempts and '+run+
   ' rush attempts ('+style+').';
 });
 const byTeam=Object.fromEntries(order.map(t=>[t.team,t]));
 if(score&&Number.isFinite(Number(score.projected_home_points))&&
    Number.isFinite(Number(score.projected_away_points))){
  const h=Number(score.projected_home_points),a=Number(score.projected_away_points);
  lines.unshift('Unvalidated score baseline: '+score.away+' '+a.toFixed(1)+' at '+score.home+
   ' '+h.toFixed(1)+'. Projected total '+(h+a).toFixed(1)+
   ', margin '+score.home+' '+(h-a>=0?'+':'')+(h-a).toFixed(1)+'.');
 }
 if(sim.scoreScript)lines.push('Score-conditioned simulation: projected scoring sets uncertain lead/trail situations by quarter. Trailing teams pass more; leading teams run more. These are experimental workload adjustments, not simulated final scores.');
 else lines.push('No verified score conditioning used for these player outcomes; workload-only simulation.');
 for(const t of order)if(t.warning)lines.push(t.team+' model warning: '+t.warning);
 lines.push('Targets and carries compete within each offense; quarterback passing yards follow completed receiver outcomes. These assumptions are not calibrated.');
 return {lines,score:score||null,teams:byTeam};
}
function applyAlternative(c,line,sim){
 const val=finite(line);
 if(val===null)return false;
 const option=alternatives(c,sim).find(x=>x.line===val);
 if(!option)return false;
 c.line=val;c.scenarioRate=option.scenarioRate;
 const games=Array.isArray(c.p.last5GameStats)?c.p.last5GameStats:[];
 const values=games.map(g=>finite(g[c.d.key])).filter(v=>v!==null);
 c.hits=values.filter(v=>v>=val).length;
 if(Array.isArray(c.reasons)){
  c.reasons[0]='Game-first scenario frequency: '+(option.scenarioRate*100).toFixed(1)+
   '% at this selected threshold (UNCALIBRATED).';
  c.reasons[2]='Cleared '+val+'+ in '+c.hits+' of the last '+values.length+' recorded games.';
 }
 return true;
}
function americanDecimal(raw){
 if(raw===null||raw===undefined)return null;
 const value=String(raw).trim();
 if(!/^[+-]?\d+(?:\.\d+)?$/.test(value))return null;
 const num=Number(value);
 if(!Number.isFinite(num)||Math.abs(num)<100)return null;
 return num>0?1+num/100:1+100/Math.abs(num);
}
function singlePrice(raw,scenarioRate){
 const decimal=americanDecimal(raw);
 if(decimal===null)return {valid:false};
 const implied=1/decimal;
 return {valid:true,decimal,implied,scenarioRate:finite(scenarioRate),
  impliedLabel:(100*implied).toFixed(1)+'%',
  note:'Research scenario comparison only. No validated edge or value recommendation.'};
}
function priceReview(fullOdds,reducedOdds,scenarioRate,verified,gameLeg){
 const full=americanDecimal(fullOdds);
 if(full===null)return {ok:false,text:'Enter actual full-ticket American odds (for example +313 or -110).'};
 const r=reducedOdds===null||String(reducedOdds).trim()===''?null:americanDecimal(reducedOdds);
 if(reducedOdds!==null&&String(reducedOdds).trim()!==''&&r===null)
  return {ok:false,text:'The optional reduced-ticket quote is invalid American odds.'};
 if(r!==null&&full<=r)return {ok:false,text:'The full-ticket decimal payout must exceed the reduced-ticket payout.'};
 let output='Full SGP quoted break-even: '+(100/full).toFixed(1)+'%. ';
 if(r!==null)output+='Removing one leg changes the decimal payout by '+((full/r-1)*100).toFixed(1)+
  '%; incremental leg break-even '+(100*r/full).toFixed(1)+'%. ';
 if(gameLeg)output+='Full SGP scenario frequency is unavailable because the game-market leg is not jointly simulated. ';
 else if(finite(scenarioRate)!==null)
  output+='Correlated player-prop scenario frequency: '+(100*scenarioRate).toFixed(1)+'% (UNCALIBRATED). ';
 else output+='Correlated full-ticket scenario frequency unavailable. ';
 const gates=verified?.gates||{};
 const eligible=verified?.bet_recommendations_enabled===true&&
  Object.keys(gates).length>0&&Object.values(gates).every(Boolean);
 if(!eligible){
  const missing=Object.entries(gates).filter(([k,passed])=>!passed).map(([k])=>k.replace(/_/g,' '));
  output+='NO BET: '+(missing.length?missing.join(', ')+' not verified':'model/odds/active-list verification unavailable')+
   '. A numerical scenario edge is not a validated betting edge.';
 }else output+='All configured verification gates report ready. Independently confirm the exact market and offered price.';
 return {ok:true,text:output,implied:1/full,betReady:eligible};
}
function gameMarketDraft(type,side,line,odds,game){
 const kind=String(type||'NONE').toUpperCase(),direction=String(side||'').toUpperCase();
 if(kind==='NONE')return {ok:true,leg:null};
 if(!game||!game.home||!game.away)return {ok:false,error:'A verified game fixture is required.'};
 const sides=(kind==='TOTAL'?['OVER','UNDER']:['HOME','AWAY']);
 if(!['ML','ATS','TOTAL'].includes(kind)||!sides.includes(direction))
  return {ok:false,error:'Choose a supported market and matching side.'};
 const numeric=finite(line);
 if(kind!=='ML'&&(numeric===null||Math.abs(numeric)>120))
  return {ok:false,error:'Spread or total requires an actual numeric sportsbook line.'};
 if(kind==='TOTAL'&&numeric<=0)return {ok:false,error:'Total must be positive.'};
 if(kind==='ML'&&String(line||'').trim()!=='')
  return {ok:false,error:'Moneyline does not require a points line.'};
 const parsedOdds=String(odds||'').trim()===''?null:americanDecimal(odds);
 if(String(odds||'').trim()!==''&&parsedOdds===null)
  return {ok:false,error:'Use valid American odds, or leave the quote blank.'};
 const team=direction==='HOME'?game.home:direction==='AWAY'?game.away:null;
 const name=kind==='TOTAL'?'Total '+(direction==='OVER'?'Over ':'Under ')+numeric:
  kind==='ML'?team+' moneyline':team+' spread '+(numeric>=0?'+':'')+numeric;
 return {ok:true,leg:{type:kind,side:direction,line:kind==='ML'?null:numeric,odds:String(odds||'').trim(),
  name,team,source:'USER_ENTERED_NOT_MODELED'}};
}
const api={MIN_ALT,LABEL,MIN_SCORE,SPECS,MATCHUP_SCORE_VERSION,MATCHUP_WEIGHTS,propProjection,matchupRating,underMatchupRating,matchupScore,qualifies,eligibleCandidate,rankPlayers,buildTicket,alternatives,applyAlternative,script,americanDecimal,singlePrice,priceReview,gameMarketDraft,marketId,identity};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
root.PropVaultGoal1=api;
})(typeof self!=='undefined'?self:typeof globalThis!=='undefined'?globalThis:this);
