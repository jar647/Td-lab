/* THE PROP VAULT game-first research simulator.
   Generative team plays -> pass/rush attempts -> allocated targets/carries ->
   catches, receiving/pass/rush yards, passing/rushing touchdowns, field goals,
   extra points, turnovers and a simple drive/clock ledger. Final team scores
   come from those same draws. Never a calibrated sportsbook model.
   UMD export for browser worker and Node test runner. No external dependencies.
*/
(function(root){
"use strict";
const propWeather=typeof module==='object'&&module.exports?require('./nfl_prop_weather.js'):root.PropShopNFLPropWeather;
const calibration=typeof module==='object'&&module.exports?require('./nfl_score_calibration.js'):root.PropShopNFLScoreCalibration;
const LEGACY_MODEL_VERSION='game-first-volume-v4-depth-chart-qb-passing-td';
const MODEL_VERSION='game-first-volume-v8-calibrated-drive-score-model';
const DEFAULT_EFFICIENCY_PROFILE='sample_counts';
const MARKETS={
 rushYards:[25,40,50,60,70,80,100],
 rushRecYards:[50,60,70,80,90,100,110,125,150],
 recYards:[20,25,30,40,50,60,70,80,100],
 receptions:[2,3,4,5,6,7,8],
 passYards:[150,175,200,225,250,275,300],
 passTDs:[1,2,3]
};
const finite=v=>v===null||v===undefined||v===''?null:(Number.isFinite(Number(v))?Number(v):null);
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
const mean=(arr,k)=>arr.length?arr.reduce((a,x)=>a+(finite(x[k])??0),0)/arr.length:0;
const rng=seed=>{let t=seed>>>0;return ()=>{t+=0x6D2B79F5;let x=t;x=Math.imul(x^x>>>15,x|1);x^=x+Math.imul(x^x>>>7,x|61);return ((x^x>>>14)>>>0)/4294967296;}};
function normal(random){const u=Math.max(1e-9,random()),v=random();return Math.sqrt(-2*Math.log(u))*Math.cos(2*Math.PI*v)}
function randCount(n,p,random){let x=0;for(let i=0;i<n;i++)if(random()<p)x++;return x;}
function weighted(items,sum,random){let u=random()*sum;for(let i=0;i<items.length;i++){u-=items[i].weight;if(u<0)return items[i]}return items[items.length-1]}
function blocked(p){
 if(p.qbRole==='BACKUP')return true;
 const report=String(p.injuryReportStatus||'').toUpperCase();
 const roster=String(p.availability||'').toUpperCase();
 return /^(OUT|INACTIVE|SUSPENDED|IR|PUP|RES|DEV|CUT|RET|EXE|TRD|TRT)$/.test(report)||
        /^(OUT|INACTIVE|SUSPENDED|IR|PUP|RES|DEV|CUT|RET|EXE|TRD|TRT)$/.test(roster);
}
const HTTPS_SOURCE=/^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d+)?(?:[/?#][^\s]*)?$/i;
const sourceURL=v=>typeof v==='string'&&HTTPS_SOURCE.test(v.trim());
const sourceNumber=v=>(typeof v==='number'||typeof v==='string'&&v.trim()!=='')&&Number.isFinite(Number(v))?Number(v):null;
function citedStarter(p){return p.qbRole==='EXPECTED_STARTER'&&sourceURL(p.starterContext?.source)&&typeof p.starterContext?.note==='string'&&p.starterContext.note.trim()!==''}
function firstUnitQuarterback(p,now){
 const d=p.depthChart;if(p.pos!=='QB'||!d||d.order!==1||d.unit!=='first'||d.position!=='QB'||d.sourceStatus!=='ok'||!sourceURL(d.source)||typeof d.observedAt!=='string')return false;
 const observed=Date.parse(d.observedAt),season=sourceNumber(d.season);
 if(!Number.isFinite(observed)||observed>now+300000||now-observed>72*3600000||!Number.isInteger(season)||season<1900)return false;
 return p.season===null||p.season===undefined||p.season===''||sourceNumber(p.season)===season;
}
const RECEIVER_POSITIONS=['TE','WR','RB'];
function receiverTargetBaseline(records,position='TE'){
 if(!RECEIVER_POSITIONS.includes(position))return null;
 const allowed=new Map(),conflicts=new Set();
 for(const row of records||[]){
  const value=sourceNumber(row?.defTargetsAllowed);
  if(row?.market!=='ATD'||row.pos!==position||!row.opp||value===null||value<0)continue;
  if(allowed.has(row.opp)&&allowed.get(row.opp)!==value)conflicts.add(row.opp);
  allowed.set(row.opp,value);
 }
 for(const team of conflicts)allowed.delete(team);
 const values=[...allowed.values()].sort((a,b)=>a-b);
 if(values.length<20)return null;
 return (values[Math.floor((values.length-1)/2)]+values[Math.floor(values.length/2)])/2;
}
function currentTeamHistory(player,history){
 if(player?.seasonHistoryScope!=='all_teams_verified_appearances')return history;
 if(!Array.isArray(history)||history.some(r=>!r||typeof r.team!=='string'||!r.team.trim()))return [];
 const current=history.filter(r=>r.team===player.team);
 return current.length===player.currentTeamGamesPlayed?current:[];
}
function receiverOpportunity(player,leagueTargets,now=Date.now()){
 const observed=Date.parse(player?.depthChart?.observedAt);
 if(!RECEIVER_POSITIONS.includes(player?.pos)||player.playerAppearancesVerified!==true||
    player.availability!=='ROSTER_ACTIVE'||!['ACTIVE','AVAILABLE','NOT_REPORTED'].includes(player.injuryReportStatus)||
    player.depthChart?.unit!=='first'||player.depthChart?.position!==player.pos||player.depthChart?.sourceStatus!=='ok'||
    /OUT|INACTIVE|DOUBTFUL|QUESTIONABLE|LIMITED|DNP/.test([player.gameDayAvailability,player.injuryPracticeStatus].join('|').toUpperCase())||
    !sourceURL(player.depthChart?.source)||!Number.isFinite(observed)||observed>now+300000||now-observed>72*3600000)return null;
 const rawSnap=sourceNumber(player.snapShare),snap=rawSnap>1?rawSnap/100:rawSnap;
 if(!(snap>=.5&&snap<=1))return null;
 const opportunity=quietReceiverTargets(currentTeamHistory(player,player.seasonGameStats),sourceNumber(player.defTargetsAllowed),leagueTargets,player.pos);
 return opportunity?{...opportunity,snapShare:snap}:null;
}
function quietReceiverTargets(history,allowed,leagueTargets,position='TE'){
 const minimum={TE:2.5,WR:3.5,RB:2}[position];
 if(!minimum)return null;
 if(!Number.isFinite(leagueTargets)||leagueTargets<=0||!Number.isFinite(allowed)||allowed<leagueTargets*1.15||
    !Array.isArray(history)||history.length<6||history.some(row=>!row||!Number.isInteger(row.week)||row.week<1||
    ['targets','receptions'].some(key=>sourceNumber(row[key])===null||sourceNumber(row[key])<0)))return null;
 const ordered=[...history].sort((a,b)=>a.week-b.week),recent=ordered.slice(-3),previous=ordered.slice(0,-3);
 if(new Set(ordered.map(row=>row.week)).size!==ordered.length)return null;
 const earlierTargets=mean(previous,'targets'),recentTargets=mean(recent,'targets'),catchRate=mean(previous,'receptions')/earlierTargets;
 if(earlierTargets<minimum||recentTargets>earlierTargets*.8||!Number.isFinite(catchRate)||catchRate<.5||catchRate>1)return null;
 const addedWeight=Math.min(.75,(earlierTargets-recentTargets)*.35,(allowed/leagueTargets-1)*2);
 return {earlierTargets,recentTargets,allowed,leagueTargets,addedWeight};
}
function playerParams(p,efficiencyProfile){
 const history=Array.isArray(p.seasonGameStats)?p.seasonGameStats:[];
 const fields=p.pos==='QB'?['passAttempts','rushAttempts','rushYards']:['targets','receptions','recYards','rushAttempts','rushYards'];
 if(history.some(r=>!r||fields.some(k=>finite(r[k])===null)))return null;
 const gameIds=history.map(r=>r.gameId).filter(Boolean);if(new Set(gameIds).size!==gameIds.length)return null;
 const currentHistory=currentTeamHistory(p,history);
 if(history.length<3||currentHistory.length<3||p.playerAppearancesVerified===false)return null;
 const key=String(p.player_id||p.team+'|'+p.player);
 const rec=mean(history,'receptions'),targets=mean(history,'targets'),carries=mean(history,'rushAttempts');
 const pass=mean(history,'passAttempts');
 const yardsPerCatch=clamp(efficiencyProfile==='sample_counts'?(history.reduce((s,r)=>s+(finite(r.recYards)??0),0)+35)/(history.reduce((s,r)=>s+(finite(r.receptions)??0),0)+3):(mean(history,'recYards')+35)/(rec+3),3,23);
 const rushPerCarry=clamp((mean(history,'rushYards')+18)/(carries+4),1.7,7);
 const catches=history.reduce((sum,r)=>sum+(finite(r.receptions)??0),0),targetCount=history.reduce((sum,r)=>sum+(finite(r.targets)??0),0);
 const targetRate=clamp(efficiencyProfile==='sample_counts'?(catches+3)/(targetCount+6):(rec+3)/(targets+6),.28,.88);
 const norm=currentHistory.slice(-5);
 const usage=(field)=>.65*mean(history,field)+.35*mean(norm,field);
 const ratios=p.defenseOpponentRatio||{};
 const passTdHistory=p.pos==='QB'?history.map(r=>finite(r.passTDs)):[];
 const totalHistoryPassAttempts=p.pos==='QB'?history.reduce((sum,r)=>sum+(finite(r.passAttempts)??0),0):0;
 const passTdEligible=p.pos==='QB'&&history.length>=3&&totalHistoryPassAttempts>0&&passTdHistory.every(v=>v!==null&&v>=0);
 const totalHistoryPassTds=passTdEligible?passTdHistory.reduce((sum,v)=>sum+v,0):null;
 // Per-attempt passing-TD rate from verified player-game history, lightly
 // shrunk toward a 0.5 TD / 10 attempt prior. Applied to the same sampled
 // pass attempts and passing matchup factor as the rest of the game draw.
 const passTdRate=passTdEligible?clamp((totalHistoryPassTds+.5)/(totalHistoryPassAttempts+10),.005,.20):null;
 return {id:key,name:String(p.player||key),team:String(p.team),pos:String(p.pos),
  qbRole:p.qbRole,starterContext:p.starterContext&&typeof p.starterContext==='object'?{...p.starterContext}:null,
  season:p.season===undefined||p.season===null||p.season===''?null:sourceNumber(p.season)??NaN,
  depthChart:p.depthChart&&typeof p.depthChart==='object'&&!Array.isArray(p.depthChart)?{...p.depthChart}:null,
  gameCount:history.length,currentTeamGameCount:currentHistory.length,history:history.map(r=>({...r})),sourceAvailability:{roster:p.availability||'UNVERIFIED',injury:p.injuryReportStatus||'UNVERIFIED',gameDay:p.gameDayAvailability||'UNVERIFIED'},historicalPassingYards:history.every(r=>finite(r.passYards)!==null)?mean(history,'passYards'):null,historicalPassAttempts:pass,questionable:/QUESTIONABLE|DOUBTFUL|UNVERIFIED|NOT_REPORTED|LIMITED|DNP_PRACTICE/.test(
   [p.injuryReportStatus,p.availability,p.injuryPracticeStatus].join('|').toUpperCase()),
  pass:usage('passAttempts'),targets:usage('targets'),carries:usage('rushAttempts'),
  verifiedTeamPass:finite(p.teamPassAttemptsPerGame),
  catchRate:targetRate,catchRateEvidence:{profile:efficiencyProfile,catches,targets:targetCount,priorCatches:3,priorTargets:6},ypc:yardsPerCatch,ypcarry:rushPerCarry,
  passMatch:clamp(finite(ratios.PASS)??1,.85,1.12),
  recMatch:clamp(finite(ratios.REC)??1,.85,1.12),
  rushMatch:clamp(finite(ratios.RUSH)??1,.85,1.12),
  passTdEligible,passTdRate,historicalPassTds:totalHistoryPassTds,
  output:{passYards:0,rushYards:0,recYards:0,receptions:0,passTDs:0}
 };
}
function build(records,options={}){
 if(!Array.isArray(records)||!records.length)throw Error('No matchup player records');
 if(!options||typeof options!=='object'||Array.isArray(options))throw Error('Simulation options must be an object');
 const efficiencyProfile=options.efficiencyProfile??DEFAULT_EFFICIENCY_PROFILE;
 if(!['legacy','sample_counts'].includes(efficiencyProfile))throw Error('Unsupported receiver efficiency profile');
 const quarterbackChoices=options.quarterbacks===undefined?{}:options.quarterbacks;
 if(!quarterbackChoices||typeof quarterbackChoices!=='object'||Array.isArray(quarterbackChoices))
  throw Error('Conditional quarterbacks must be an object mapping teams to player IDs');
 const entries=records.filter(p=>p&&p.team&&p.opp&&!blocked(p)).map(p=>playerParams(p,efficiencyProfile)).filter(Boolean);
 if(new Set(entries.map(p=>p.id)).size!==entries.length)throw Error('Duplicate player identity in matchup inputs');
 const teams=[...new Set(records.map(p=>String(p.team)))].sort();
 if(teams.length!==2)throw Error('Exactly two teams are required for one game');
 for(const team of Object.keys(quarterbackChoices))if(!teams.includes(team))
  throw Error('Conditional quarterback team '+team+' is not in this matchup');
 const sourceTime=Date.now();
 const league=teams.map(team=>{
  const roster=entries.filter(p=>p.team===team);
  const qbs=roster.filter(p=>p.pos==='QB').sort((a,b)=>Number(citedStarter(b))-Number(citedStarter(a))||Number(firstUnitQuarterback(b,sourceTime))-Number(firstUnitQuarterback(a,sourceTime))||b.pass-a.pass);
  const sourceQuarterbacks=records.filter(p=>p&&String(p.team)===team&&p.pos==='QB');
  const announced=sourceQuarterbacks.filter(citedStarter),charted=sourceQuarterbacks.filter(p=>firstUnitQuarterback(p,sourceTime));
  const preferred=announced.length?announced:charted;
  const conditional=Object.prototype.hasOwnProperty.call(quarterbackChoices,team);
  // A cited first-unit player with missing/blocked history cannot silently be
  // replaced by the quarterback with the largest earlier season workload.
  let chosenQuarterback=preferred.length===1?qbs.find(p=>p.id===String(preferred[0].player_id||preferred[0].team+'|'+preferred[0].player)):preferred.length>1?undefined:qbs[0];
  if(conditional){
   const choice=quarterbackChoices[team];
   if(!['string','number'].includes(typeof choice)||String(choice).trim()==='')
    throw Error(team+': conditional quarterback requires a player ID');
   const id=String(choice),source=records.find(p=>p&&String(p.player_id||p.team+'|'+p.player)===id);
   if(!source)throw Error(team+': conditional quarterback '+id+' is not in the matchup inputs');
   if(String(source.team)!==team)throw Error(team+': conditional quarterback '+id+' belongs to another team');
   if(source.pos!=='QB')throw Error(team+': conditional player '+id+' is not a quarterback');
   if(blocked(source))throw Error(team+': conditional quarterback '+id+' is blocked by roster, injury or backup status');
   chosenQuarterback=qbs.find(p=>p.id===id);
   if(!chosenQuarterback)throw Error(team+': conditional quarterback '+id+' requires at least three complete verified player-history games');
   if(chosenQuarterback.pass<12)throw Error(team+': conditional quarterback '+id+' has insufficient verified passing workload (minimum 12 attempts per game)');
  }
  const quarterbackVerified=!!chosenQuarterback&&chosenQuarterback.pass>=12;
  const candidates=roster.map(p=>p.verifiedTeamPass).filter(x=>x!==null&&x>=12&&x<=65);
  // If the QB's individual history is unavailable (injury, return, change of
  // starter), use verified historical TEAM passing attempts instead.
  // An internal anonymous passer enables receiver-target simulations, but
  // MUST NOT generate a named player/QB passing-yard market or imply a starter.
  const fallbackAttempts=candidates.length?candidates[0]:null;
  const fallbackWarning=preferred.length?'No supported individual scenario for the source-named quarterback'+(preferred.length>1?'s ':' ')+preferred.map(p=>String(p.player||p.player_id)).join(', ')+'. Team passing volume uses completed PBP. No QB props are projected.':'QB individual history is insufficient; team passing volume based on completed PBP. No QB props are projected.';
  if(!quarterbackVerified&&fallbackAttempts===null)
   throw Error(team+': no verified quarterback or historical team passing volume');
  const qb=quarterbackVerified?chosenQuarterback:{
   id:'UNVERIFIED_TEAM_QB_'+team,team,pos:'TEAM_PASSER_UNVERIFIED',
   pass:fallbackAttempts,passMatch:1,passTdEligible:false,passTdRate:null,historicalPassTds:null,
   output:{passYards:0,rushYards:0,recYards:0,receptions:0,passTDs:0}
  };
  const receivers=roster.filter(p=>['WR','TE','RB'].includes(p.pos)&&p.targets>=.25);
  const runners=roster.filter(p=>['RB','QB','WR'].includes(p.pos)&&p.carries>=.15&&
   (p.pos!=='QB'||quarterbackVerified&&p.id===qb.id));
  const passAttempts=clamp(qb.pass,20,48);
  const rushAttempts=clamp(runners.reduce((a,p)=>a+p.carries,0),12,44);
  const pace=clamp(passAttempts+rushAttempts,42,83);
  const passRate=clamp(passAttempts/pace,.36,.78);
  // Untracked backup players and receiving targets remain a real residual
  // category rather than inflating the known players to 100% of opportunities.
  function pool(known,total,minimum){
   const sum=known.reduce((a,p)=>a+Math.max(.05,p.weight),0);
   const other=Math.max(minimum,total-sum);
   return {items:[...known,{p:null,weight:other}],sum:sum+other};
  }
  const targetPool=pool(receivers.map(p=>({p,weight:p.targets})),passAttempts,2.5);
  const completionRate=clamp(targetPool.items.reduce((sum,item)=>sum+item.weight*(item.p?item.p.catchRate:.65),0)/targetPool.sum,.35,.85);
  const receiverMatchup=options.receiverMatchup;
  const selected=targetPool.items.find(item=>item.p&&String(receiverMatchup?.id)===item.p.id);
  const source=selected&&records.find(p=>p&&String(p.player_id||p.team+'|'+p.player)===selected.p.id);
  const opportunity=source&&receiverOpportunity(source,receiverMatchup.leagueTargets);
  if(opportunity){
   const otherWeight=targetPool.sum-selected.weight;
   const gain=Math.min(opportunity.addedWeight,otherWeight*.1);
   const baselineTargets=selected.weight/targetPool.sum*passAttempts;
   for(const item of targetPool.items)if(item!==selected)item.weight*=1-gain/otherWeight;
   selected.weight+=gain;
   selected.p.targetMatchup={...opportunity,baselineTargets,scenarioTargets:selected.weight/targetPool.sum*passAttempts};
  }
  const carryPool=pool(runners.map(p=>({p,weight:p.carries})),rushAttempts,1);
  const quarterbackSelection=conditional?'CONDITIONAL_PLAYER_SCENARIO':!quarterbackVerified?'TEAM_VOLUME_FALLBACK':
   citedStarter(qb)?'VERIFIED_EXPECTED_STARTER':firstUnitQuarterback(qb,sourceTime)?'SOURCED_DEPTH_CHART':'MODEL_INPUT_SELECTION';
  return {team,roster,qb,pace,passRate,targetPool,carryPool,completionRate,
   outlook:{team,quarterback:quarterbackVerified?qb.name:null,quarterbackId:quarterbackVerified?qb.id:null,quarterbackSelection,
    starterContext:qb.starterContext||null,depthChart:firstUnitQuarterback(qb,sourceTime)?{...qb.depthChart}:null,passVolumeSource:quarterbackVerified?'VERIFIED_QB_PLAYER_HISTORY':'VERIFIED_TEAM_PBP_NO_QB_PROPS',
    quarterbackPlayerPropsAvailable:quarterbackVerified,
    warning:conditional?'Conditional scenario: assumes '+qb.name+' starts at quarterback for '+team+'. Game-day starting status is not confirmed.':
     quarterbackSelection==='SOURCED_DEPTH_CHART'?'Depth-chart scenario: assumes '+qb.name+' starts at quarterback for '+team+'. Game-day starting status is not confirmed.':
     quarterbackVerified?null:fallbackWarning,
    estimatedPlays:Math.round(pace),estimatedPassAttempts:Math.round(passAttempts),
    estimatedRushAttempts:Math.round(rushAttempts),passingShare:Math.round(passRate*100),
    untrackedTargetShare:Math.round(targetPool.items[targetPool.items.length-1].weight/targetPool.sum*100),
    untrackedCarryShare:Math.round(carryPool.items[carryPool.items.length-1].weight/carryPool.sum*100)}
  };
 });
 if(league.some(t=>t.roster.length<(t.outlook.quarterbackPlayerPropsAvailable?4:3)))
  throw Error('Not enough position-verified offensive players for complete matchup');
 return {teams:league,players:entries,efficiencyProfile};
}
// Experimental score-conditioned workload model. Uses only pregame projected
// scores; the sampled score trajectory is a proxy, not a simulated final score.
function scoreScriptContext(fixture,teams){
 if(!fixture||typeof fixture.model_version!=='string'||!fixture.model_version.trim()||
    !Array.isArray(teams)||teams.length!==2||fixture.home===fixture.away||
    !teams.includes(fixture.home)||!teams.includes(fixture.away))return null;
 const home=fixture.projected_home_points,away=fixture.projected_away_points;
 if(![home,away].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=60)||home+away<10||home+away>100)return null;
 const margin=home-away,total=home+away;
 if(fixture.projected_margin_home!=null&&(!Number.isFinite(fixture.projected_margin_home)||Math.abs(fixture.projected_margin_home-margin)>.2))return null;
 if(fixture.projected_total!=null&&(!Number.isFinite(fixture.projected_total)||Math.abs(fixture.projected_total-total)>.2))return null;
 return {method:'score-conditioned-quarter-proxy-v1',home:fixture.home,away:fixture.away,projectedHome:home,projectedAway:away,margin,total,sourceModel:fixture.model_version,calibrated:false};
}
function scoreScriptMargins(context,random){
 const margins=[0];
 // Independent score-state RNG: collecting more player markets never changes draws.
 // Four-quarter proxy increments have uncertainty scaled by expected scoring.
 const spread=Math.sqrt(context.total)*.85;
 for(let q=1;q<4;q++)margins.push(margins[q-1]+context.margin/4+spread*normal(random));
 return margins;
}
function scoreScriptPassDelta(margin,quarter){
 if(quarter===0||margin===0)return 0;
 // Positive margin means leading. Modest adjustments increase late in games.
 return clamp(-margin*[0,.0025,.0045,.007][quarter],-.12,.12);
}
function simulate(records,count=10000,seed=1307,selected=[],options={}){
 if(!Number.isInteger(count)||count<1000||count>100000)throw Error('Simulation count must be 1,000 to 100,000');
 const model=build(records,options),random=rng(seed);
 const fixture=options.weatherFixture;
 const scoreScript=options.scoreScript===false?null:scoreScriptContext(fixture,model.teams.map(t=>t.team));
 const scriptRandom=scoreScript?rng((seed^0x51c0a7e9)>>>0):null;
 const weather=fixture&&model.teams.map(t=>t.team).sort().join('|')===[fixture.home,fixture.away].sort().join('|')
  ?propWeather?.effects(fixture,options.weatherNow??Date.now()):null;
 const {passShareDelta=0,catchFactor=1,receivingYardsFactor=1,rushingYardsFactor=1}=weather||{};
 const hits=new Map(),totals=new Map(),samples=new Map();
 if(!Array.isArray(selected))throw Error('Selected player props must be an array');
 const selections=selected.map(x=>({id:String(x?.id),market:String(x?.market),
  line:typeof x?.line==='number'||typeof x?.line==='string'?finite(x.line):null}));
 const byId=new Map(model.players.map(p=>[p.id,p]));
 const supportedMarkets=new Set(),unavailableMarkets=[];
 const settlementBins=options.collectSettlements===true?new Map():null;
 const teamsByName=new Map(model.teams.map(t=>[t.team,t]));
 const marketKey=(id,market)=>JSON.stringify([id,market]);
 const allStats={};
 for(const p of model.players){allStats[p.id]={rushYards:0,recYards:0,receptions:0,passYards:0,passTDs:0,...(p.pos==='RB'?{rushRecYards:0}:{})};}
 for(const p of model.players)for(const [market,lines] of Object.entries(MARKETS)){
  if(market==='rushRecYards'&&p.pos!=='RB')continue;
  if(market==='passYards'&&p.pos!=='QB')continue;
  if(market==='passTDs'&&p.pos!=='QB')continue;
  if(['recYards','receptions'].includes(market)&&!['RB','WR','TE'].includes(p.pos))continue;
  if(market==='rushYards'&&!['QB','RB','WR'].includes(p.pos))continue;
  const team=teamsByName.get(p.team);
  const selectedQuarterback=team.outlook.quarterbackPlayerPropsAvailable&&team.qb.id===p.id;
  let reason=null;
  if(p.pos==='QB'&&!selectedQuarterback)
   reason=p.name+' is not the modeled quarterback for '+p.team+'. Named QB passing and rushing scenarios are unavailable; game-day starting status is not confirmed.';
  else if(market==='passTDs'&&!p.passTdEligible)
   reason=p.name+' is missing verified passing-touchdown history or pass attempts. The passing-TD leg is blocked and no touchdown count is guessed.';
  else if(market==='rushRecYards'&&![...team.carryPool.items,...team.targetPool.items].some(x=>x.p?.id===p.id))
   reason='No supported rushing or receiving workload for '+p.name+'.';
  else if(market==='rushYards'&&!team.carryPool.items.some(x=>x.p?.id===p.id))
   reason='No supported rushing opportunity for '+p.name+' in the verified workload inputs. A rushing frequency is unavailable.';
  else if(['recYards','receptions'].includes(market)&&!team.targetPool.items.some(x=>x.p?.id===p.id))
   reason='No supported receiving opportunity for '+p.name+' in the verified workload inputs. A receiving frequency is unavailable.';
  if(reason){unavailableMarkets.push({id:p.id,market,reason});continue}
  supportedMarkets.add(marketKey(p.id,market));
  if(settlementBins)settlementBins.set(marketKey(p.id,market),new Map());
  for(const line of lines)hits.set(JSON.stringify([p.id,market,line]),0);
 }
 const outcomeRows=new Map();
 if(options.collectPlayerOutcomes!==undefined&&options.collectPlayerOutcomes!==false){
  const requested=options.collectPlayerOutcomes===true?[...supportedMarkets].map(key=>{const [id,market]=JSON.parse(key);return {id,market}}):options.collectPlayerOutcomes;
  if(!Array.isArray(requested)||requested.length>160)throw Error('Outcome collection requires at most 160 supported player markets');
  for(const row of requested){
   const key=marketKey(String(row?.id||''),row?.market);
   if(!supportedMarkets.has(key)){if(options.optionalPlayerOutcomes===true)continue;throw Error('Cannot collect an unsupported player market');}
   if(!outcomeRows.has(key))outcomeRows.set(key,[]);
  }
 }
 // Unsupported selections are missing model coverage, not zero-probability
 // outcomes. Custom positive thresholds remain valid for supported markets.
 for(const leg of selections){
  if(leg.line===null||leg.line<=0)throw Error('Cannot simulate '+leg.id+' '+leg.market+': the selected threshold must be a positive finite number');
  if(!byId.has(leg.id))throw Error('Cannot simulate '+leg.id+' '+leg.market+': player has no eligible verified history in this matchup');
  if(!supportedMarkets.has(marketKey(leg.id,leg.market))){
   const unavailable=unavailableMarkets.find(x=>x.id===leg.id&&x.market===leg.market);
   throw Error('Cannot simulate '+leg.id+' '+leg.market+': '+(unavailable?.reason||'This market is not supported for the selected player'));
  }
 }
 let parlayLegs=null;
 if(options.parlayLegs!==undefined){
  if(!Array.isArray(options.parlayLegs)||options.parlayLegs.length<1||options.parlayLegs.length>10)
   throw Error('Parlay legs must be an array of one to ten supported player props');
  const seen=new Set();parlayLegs=[];
  for(const leg of options.parlayLegs){
   if(!leg||typeof leg!=='object'||Array.isArray(leg))throw Error('Each parlay leg must be a player prop object');
   const id=typeof leg.id==='string'?leg.id.trim():typeof leg.id==='number'&&Number.isSafeInteger(leg.id)&&leg.id>=0?String(leg.id):null;
   const raw=leg.line;
   const numeric=typeof raw==='number'||typeof raw==='string'&&/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw.trim());
   const line=numeric?Number(raw):NaN;
   if(!id||typeof leg.market!=='string'||!Object.hasOwn(MARKETS,leg.market)||!['over','under','at_least'].includes(leg.side))
    throw Error('Parlay legs require an exact player identity, supported player market and over, under or at_least side');
   if(!Number.isFinite(line)||line<0||line>10000||!Number.isInteger(line*2)||leg.side==='at_least'&&line===0)
    throw Error('Parlay lines must be finite whole or half thresholds; at_least thresholds must be positive');
   const key=marketKey(id,leg.market);
   if(seen.has(key))throw Error('A parlay may contain only one line per player market');
   if(!byId.has(id))throw Error('Cannot simulate parlay '+id+': player has no eligible verified history in this matchup');
   if(!supportedMarkets.has(marketKey(id,leg.market)))
    throw Error('Cannot simulate parlay '+id+' '+leg.market+': this player market is unavailable');
   seen.add(key);parlayLegs.push({p:byId.get(id),market:leg.market,line,side:leg.side});
  }
 }
 let joint=0;
 let parlayAllWin=0,parlayNonLoss=0;
 const sumScores={};
 const teamsPresent=new Set(model.teams.map(t=>t.team));
 const homeTeam=fixture&&teamsPresent.has(fixture.home)&&teamsPresent.has(fixture.away)?fixture.home:
  options.homeTeam&&teamsPresent.has(options.homeTeam)?options.homeTeam:model.teams[0].team;
 const awayTeam=model.teams.find(t=>t.team!==homeTeam).team;
 const scoreTotals={};
 for(const t of model.teams)scoreTotals[t.team]={points:0,passingTds:0,rushingTds:0,otherTouchdowns:0,fieldGoalAttempts:0,fieldGoalsMade:0,extraPointAttempts:0,extraPointsMade:0,turnovers:0,drives:0,timeOfPossession:0};
 const finalHome=new Array(count),finalAway=new Array(count);
 // Separate deterministic stream for the small non-offensive score proxy.
 // The main stream keeps the exact call count used by player props.
 const scoreRandom=rng((seed^0x9e3779b9)>>>0);
 for(let trial=0;trial<count;trial++){
  for(const p of model.players){p.output.passYards=0;p.output.rushYards=0;p.output.recYards=0;p.output.receptions=0;p.output.passTDs=0;}
  const paceShock=normal(random)*.11;
  const scriptShock=normal(random);
  // Fixed number of clock shocks per trial keeps the random stream stable when
  // only a scoring probability changes (same draw contract as player props).
  const clockShocks=Array.from({length:32},()=>normal(random));
  const scoreMargins=scoreScript?scoreScriptMargins(scoreScript,scriptRandom):null;
  const teamScore={};
  for(let ti=0;ti<model.teams.length;ti++){
   const t=model.teams[ti];
   const plays=clamp(Math.round(t.pace*Math.exp(paceShock+normal(random)*.07)),35,90);
   const passRate=clamp(t.passRate+passShareDelta+(ti===0?1:-1)*scriptShock*.032+normal(random)*.043,.33,.84);
   let attempts=0;
   if(scoreMargins){
    const direction=t.team===scoreScript.home?1:-1;
    for(let q=0;q<4;q++){
     const quarterPlays=Math.floor(plays*(q+1)/4)-Math.floor(plays*q/4);
     attempts+=randCount(quarterPlays,clamp(passRate+scoreScriptPassDelta(direction*scoreMargins[q],q),.33,.84),random);
    }
   }else attempts=randCount(plays,passRate,random);
   const rushes=plays-attempts;
   let qbYards=0,knownReceiving=0,untrackedPassing=0,qbPassTds=0;
   const teamRecFactor=clamp(Math.exp(normal(random)*.12),.68,1.42);
   const teamRushFactor=clamp(Math.exp(normal(random)*.14),.65,1.47);
   // Passing TDs use the same sampled attempts and passing matchup factor as
   // this game draw. Missing verified TD history leaves the rate null (blocked).
   const passTdGivenCompletion=t.qb.passTdEligible&&t.qb.passTdRate!==null
    ?clamp(t.qb.passTdRate*(t.qb.passMatch??1)/t.completionRate,.001,.60):null;
   for(let a=0;a<attempts;a++){
    const to=weighted(t.targetPool.items,t.targetPool.sum,random);
    if(to.p){
     const p=to.p;
     if(random()<p.catchRate*catchFactor){
      const yards=clamp(p.ypc*p.recMatch*teamRecFactor*receivingYardsFactor*Math.exp(normal(random)*.55-.55*.55/2),0,85);
      p.output.receptions+=1;p.output.recYards+=yards;qbYards+=yards;knownReceiving+=yards;
      if(passTdGivenCompletion!==null&&random()<passTdGivenCompletion){t.qb.output.passTDs+=1;qbPassTds+=1;}
     }
    }else if(random()<.65*catchFactor){const yards=clamp(9.5*t.qb.passMatch*teamRecFactor*receivingYardsFactor*Math.exp(normal(random)*.55-.15),0,70);qbYards+=yards;untrackedPassing+=yards;
     if(passTdGivenCompletion!==null&&random()<passTdGivenCompletion){t.qb.output.passTDs+=1;qbPassTds+=1;}
    }
   }
   t.qb.output.passYards=qbYards;
   if(Math.abs(qbYards-knownReceiving-untrackedPassing)>1e-7)throw Error('Passing/receiving yard conservation failed');
   for(let c=0;c<rushes;c++){
    const to=weighted(t.carryPool.items,t.carryPool.sum,random);
    if(!to.p)continue;
    const p=to.p;
    const yards=clamp(p.ypcarry*p.rushMatch*teamRushFactor*rushingYardsFactor*Math.exp(normal(random)*.68-.68*.68/2),0,55);
    p.output.rushYards+=yards;
   }
   // Score events are drawn in the same game draw as plays, carries and
   // completions. Rates are calibrated once to measured league rates; the
   // random-call count and order stay fixed so player-prop outcomes do not move.
   const isHome=t.team===homeTeam;
   const venue=calibration.venueMultiplier(isHome);
   const rushTdRolls=Array.from({length:rushes},()=>random());
   const rushingTds=calibration.dampedCount(rushTdRolls,
    clamp(calibration.CALIBRATION.rushingTdPerRush*teamRushFactor*venue,.012,.16),
    calibration.CALIBRATION.rushingTdVarianceScale);
   const interceptions=randCount(attempts,clamp(.022*(1.15-.25*((t.qb.passMatch??1)-1)),.012,.045),random);
   const fumbles=randCount(rushes,.010,random);
   const turnovers=interceptions+fumbles;
   const fieldGoalAttemptRolls=Array.from({length:4},()=>random());
   const fieldGoalMakeRolls=Array.from({length:4},()=>random());
   const fieldGoals=calibration.fieldGoalAttemptAndMakes(fieldGoalAttemptRolls,fieldGoalMakeRolls,
    clamp(calibration.CALIBRATION.fieldGoalAttemptsPerTeam/4*venue,0,1),
    calibration.CALIBRATION.fieldGoalMakeRate);
   const fieldGoalAttempts=fieldGoals.attempts,fieldGoalsMade=fieldGoals.made;
   const extraPointAttempts=qbPassTds+rushingTds;
   const extraPointRolls=Array.from({length:14},()=>random());
   const extraPointsMade=calibration.extraPointsMade(extraPointRolls,extraPointAttempts,
    calibration.CALIBRATION.extraPointMakeRate);
   const otherTd=calibration.otherTouchdown(scoreRandom());
   const points=6*(qbPassTds+rushingTds+otherTd)+3*fieldGoalsMade+extraPointsMade;
   let drives=calibration.driveCount(plays,normal(random));
   drives=Math.max(drives,qbPassTds+rushingTds+otherTd+fieldGoalAttempts+turnovers+1);
   const punts=drives-(qbPassTds+rushingTds+otherTd+fieldGoalAttempts+turnovers);
   if(points!==6*(qbPassTds+rushingTds+otherTd)+3*fieldGoalsMade+extraPointsMade)throw Error('Final score conservation failed');
   teamScore[t.team]={points,passingTds:qbPassTds,rushingTds,otherTouchdowns:otherTd,fieldGoalAttempts,fieldGoalsMade,extraPointAttempts,extraPointsMade,turnovers,drives,punts};
   const scores=sumScores[t.team]||(sumScores[t.team]={plays:0,passes:0,rushes:0,passingYards:0,untrackedPassingYards:0,passingTds:0});
   scores.plays+=plays;scores.passes+=attempts;scores.rushes+=rushes;scores.passingYards+=qbYards;scores.untrackedPassingYards+=untrackedPassing;scores.passingTds+=qbPassTds;
  }
  // Simple alternating drive/clock ledger built from this draw's scoring and
  // turnover counts. Clock seconds are normalized to a 60-minute game.
  const driveQueues=model.teams.map(t=>{
   const s=teamScore[t.team],list=[];
   for(let i=0;i<s.passingTds;i++)list.push('pass_td');
   for(let i=0;i<s.rushingTds;i++)list.push('rush_td');
   for(let i=0;i<s.otherTouchdowns;i++)list.push('other_td');
   for(let i=0;i<s.fieldGoalAttempts;i++)list.push('field_goal');
   for(let i=0;i<s.turnovers;i++)list.push('turnover');
   for(let i=0;i<s.punts;i++)list.push('punt');
   return {team:t.team,list};
  });
  const driveOrder=[];let driveTurn=0;
  while(driveQueues[0].list.length||driveQueues[1].list.length){
   const q=driveQueues[driveTurn%2],team=q.list.length?q.team:(q===driveQueues[0]?driveQueues[1].team:driveQueues[0].team);
   const source=q.list.length?q:(q===driveQueues[0]?driveQueues[1]:driveQueues[0]);
   const outcome=source.list.shift()||'punt';
   const seconds=clamp(3600/Math.max(1,teamScore[driveQueues[0].team].drives+teamScore[driveQueues[1].team].drives)*(1+clockShocks[driveTurn%clockShocks.length]*.22),40,420);
   driveOrder.push({team,outcome,seconds});driveTurn++;
  }
  const secondsTotal=driveOrder.reduce((sum,d)=>sum+d.seconds,0)||1;
  let clock=3600;const possession={};
  for(const t of model.teams)possession[t.team]=0;
  for(const drive of driveOrder){
   const elapsed=drive===driveOrder[driveOrder.length-1]?clock:Math.min(clock,Math.round(3600*drive.seconds/secondsTotal));
   drive.startClock=clock;drive.endClock=clock-elapsed;possession[drive.team]+=elapsed;clock=drive.endClock;
  }
  if(clock!==0)throw Error('Drive clock conservation failed');
  for(const t of model.teams){
   const s=teamScore[t.team],totals=scoreTotals[t.team];
   totals.points+=s.points;totals.passingTds+=s.passingTds;totals.rushingTds+=s.rushingTds;totals.otherTouchdowns+=s.otherTouchdowns;
   totals.fieldGoalAttempts+=s.fieldGoalAttempts;totals.fieldGoalsMade+=s.fieldGoalsMade;
   totals.extraPointAttempts+=s.extraPointAttempts;totals.extraPointsMade+=s.extraPointsMade;
   totals.turnovers+=s.turnovers;totals.drives+=s.drives;totals.timeOfPossession+=possession[t.team];
  }
  finalHome[trial]=teamScore[homeTeam].points;finalAway[trial]=teamScore[awayTeam].points;
  for(const p of model.players){
   if(p.pos==='RB')p.output.rushRecYards=Math.floor(p.output.rushYards)+Math.floor(p.output.recYards);
   for(const [market,lines] of Object.entries(MARKETS)){
    const outcomes=outcomeRows.get(marketKey(p.id,market));
    if(outcomes)outcomes.push(Math.floor(p.output[market]));
    const bins=settlementBins?.get(marketKey(p.id,market));
    if(bins){
     // Whole-number settlement is a review convention. Flooring preserves
     // every existing integer alternate threshold without changing the draws.
     const wholeTotal=Math.floor(p.output[market]);
     bins.set(wholeTotal,(bins.get(wholeTotal)||0)+1);
    }
    for(const line of lines){
     const key=JSON.stringify([p.id,market,line]);
     if(!hits.has(key))continue;
     if(p.output[market]>=line)hits.set(key,hits.get(key)+1);
    }
   }
   for(const field of Object.keys(allStats[p.id]))allStats[p.id][field]+=p.output[field];
  }
  if(selections.length&&selections.every(x=>{
   const p=byId.get(x.id);return p&&MARKETS[x.market]&&p.output[x.market]>=x.line;
  }))joint++;
  if(parlayLegs){
   let allWin=true,nonLoss=true;
   for(const leg of parlayLegs){
    const value=Math.floor(leg.p.output[leg.market]);
    if(leg.side==='under'?value>leg.line:value<leg.line){allWin=false;nonLoss=false;break}
    if(leg.side!=='at_least'&&value===leg.line)allWin=false;
   }
   if(allWin)parlayAllWin++;
   if(nonLoss)parlayNonLoss++;
  }
 }
 const markets=[];
 for(const [key,n] of hits.entries()){
  const [id,market,line]=JSON.parse(key);
  const p=byId.get(id);
  if(!p)continue;
  const rate=n/count;
  // Wilson score interval describes Monte Carlo sampling noise ONLY.
  const z=1.96,den=1+z*z/count,mid=(rate+z*z/(2*count))/den;
  const err=z*Math.sqrt(rate*(1-rate)/count+z*z/(4*count*count))/den;
  markets.push({id,name:p.name,team:p.team,pos:p.pos,market,line:Number(line),hits:n,
   scenarioRate:Math.round(rate*10000)/10000,scenarioLow:Math.max(0,mid-err),
   scenarioHigh:Math.min(1,mid+err),questionable:p.questionable,
   modeledMean:Math.round(allStats[p.id][market]/count*10)/10});
 }
 const summary=model.teams.map(t=>({
  ...t.outlook,  scenarioAvgPassYards:sumScores[t.team].passingYards/count,scenarioAvgUntrackedReceivingYards:sumScores[t.team].untrackedPassingYards/count,scenarioAvgPassTds:Math.round(sumScores[t.team].passingTds/count*10)/10,scenarioAvgPlays:Math.round(sumScores[t.team].plays/count*10)/10,
  scenarioAvgPasses:Math.round(sumScores[t.team].passes/count*10)/10,
  scenarioAvgRushes:Math.round(sumScores[t.team].rushes/count*10)/10,
  scenarioAvgPoints:Math.round(scoreTotals[t.team].points/count*10)/10,
  scenarioAvgRushingTds:Math.round(scoreTotals[t.team].rushingTds/count*10)/10,
  scenarioAvgOtherTouchdowns:Math.round(scoreTotals[t.team].otherTouchdowns/count*10)/10,
  scenarioAvgFieldGoals:Math.round(scoreTotals[t.team].fieldGoalsMade/count*10)/10,
  scenarioAvgFieldGoalAttempts:Math.round(scoreTotals[t.team].fieldGoalAttempts/count*10)/10,
  scenarioAvgExtraPointAttempts:Math.round(scoreTotals[t.team].extraPointAttempts/count*10)/10,
  scenarioAvgExtraPoints:Math.round(scoreTotals[t.team].extraPointsMade/count*10)/10,
  scenarioAvgTurnovers:Math.round(scoreTotals[t.team].turnovers/count*10)/10,
  scenarioAvgDrives:Math.round(scoreTotals[t.team].drives/count*10)/10,
  scenarioAvgTimeOfPossession:Math.round(scoreTotals[t.team].timeOfPossession/count)
 }));
 const baseVersion=model.efficiencyProfile==='legacy'?LEGACY_MODEL_VERSION:MODEL_VERSION;
 const outputVersion=(model.players.some(p=>p.targetMatchup)?baseVersion+'-receiver-target-scenario-v2':baseVersion)+(weather?'-weather-v1':'')+(scoreScript?'-score-script-v1':'');
 let fingerprint=2166136261;
 const evidence=(weather?JSON.stringify(weather):'')+(scoreScript?JSON.stringify(scoreScript):'')+ JSON.stringify(model.players.map(p=>[p.id,p.team,p.pos,p.pass,p.targets,p.carries,p.catchRate,p.ypc,p.ypcarry,p.passMatch,p.recMatch,p.rushMatch,p.passTdEligible,p.passTdRate,p.sourceAvailability,...(p.targetMatchup?[p.targetMatchup]:[])]));
 for(let i=0;i<evidence.length;i++)fingerprint=Math.imul(fingerprint^evidence.charCodeAt(i),16777619);
 const outcomeSetId=[outputVersion,seed,count,(fingerprint>>>0).toString(16)].join('|');
   return {status:'RESEARCH_ONLY_UNCALIBRATED',modelVersion:outputVersion,...(scoreScript?{scoreScript}:{}),...(weather?{weatherEffects:weather}:{}),efficiencyProfile:model.efficiencyProfile,inputAudit:model.players.map(p=>({id:p.id,name:p.name,team:p.team,games:p.gameCount,currentTeamGames:p.currentTeamGameCount,history:p.history,sourceAvailability:p.sourceAvailability,catchRate:p.catchRate,catchRateEvidence:p.catchRateEvidence,historicalPassingYards:p.historicalPassingYards,historicalPassAttempts:p.historicalPassAttempts,historicalPassTds:p.historicalPassTds,passingTdRate:p.passTdRate,passingTdEligible:p.passTdEligible,modeledPassAttempts:p.pos==='QB'&&!supportedMarkets.has(marketKey(p.id,'passYards'))?null:p.pass,...(p.targetMatchup?{targetMatchup:p.targetMatchup}:{}),passingMatchupFactor:p.passMatch,receivingMatchupFactor:p.recMatch,rushingMatchupFactor:p.rushMatch,participationAssumption:p.pos==='QB'&&!supportedMarkets.has(marketKey(p.id,'passYards'))?'Not selected as the modeled quarterback; named QB passing and rushing scenarios are unavailable. Game-day starting status is not confirmed.':'Assumes listed eligible player participates; game-day active status is not confirmed'})),audit:{passingReceivingConservation:true,passingTouchdownOutcomes:true,rushingTouchdowns:true,otherTouchdowns:true,fieldGoals:true,extraPoints:true,turnovers:true,driveClockModel:true,finalScoreOutcomes:true,scoreCalibration:calibration.CALIBRATION.version},
  count,seed,outcomeSetId,teams:summary,markets,unavailableMarkets,
  finalScores:{count,home:finalHome,away:finalAway,homeTeam,awayTeam,outcomeSetId},
  ...(outcomeRows.size?{playerOutcomes:[...outcomeRows].map(([key,values])=>{const [id,market]=JSON.parse(key);return {id,market,values,outcomeSetId}})}:{}),
  ...(settlementBins?{settlements:[...settlementBins].map(([key,bins])=>{
   const [id,market]=JSON.parse(key);
   return {id,market,count,bins:[...bins].sort((a,b)=>a[0]-b[0])};
  })}:{}),
  joint:selections.length?{legs:selections.length,hits:joint,scenarioRate:joint/count}:null,
  ...(parlayLegs?{parlay:{count,legs:parlayLegs.length,
   allWinCount:parlayAllWin,nonLossCount:parlayNonLoss,
   // At least one push and no losing leg. Book-specific parlay repricing
   // determines payout; this category does not imply a full-stake refund.
   pushOnlyCount:parlayNonLoss-parlayAllWin,lossCount:count-parlayNonLoss,
   allWinRate:parlayAllWin/count,nonLossRate:parlayNonLoss/count,
   pushOnlyRate:(parlayNonLoss-parlayAllWin)/count,lossRate:(count-parlayNonLoss)/count}}:{}),
  assumptions:['Generative team play volume and pass/rush split','Player targets and carries compete for team opportunities',
   'Receptions require target and completion','Quarterback passing yards derive from completed receiver outcomes',
   'Passing touchdowns are drawn on completed passes from verified passing-TD history using the same game pass attempts and passing matchup factor',
   'Rushing touchdowns, field goals, extra points and turnovers are drawn in the same game draw',
   'Final team scores equal 6*(passing+rushing+non-offensive TDs)+3*field goals+made extra points from the draw',
   'A simple alternating drive and 60-minute clock ledger is built from each draw; time of possession is summary-only',
   'Pace/game script drive within-game dependencies',...(scoreScript?['Projected score conditions uncertain quarter-level lead/trail play-calling; final scores come from separate drive/clock draws']:[]),
   'Drive-score event rates are fitted once to measured league rates and mean total points; player-prop distributions and correlations are NOT calibrated']};
}
const api={build,simulate,scoreScriptContext,scoreScriptPassDelta,receiverTargetBaseline,receiverOpportunity,quietReceiverTargets,
 tightEndTargetBaseline:records=>receiverTargetBaseline(records,'TE'),
 tightEndOpportunity:(p,...args)=>p?.pos==='TE'?receiverOpportunity(p,...args):null,quietTightEndTargets:quietReceiverTargets,MARKETS,blocked,MODEL_VERSION};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
root.PropVaultGameEngine=api;
})(typeof self!=='undefined'?self:typeof globalThis!=='undefined'?globalThis:this);

