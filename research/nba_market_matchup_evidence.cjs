'use strict';
// Research only. Analytical regulation opportunity expectations using the
// existing possession model, conserved rotation budgets, and fixed league controls.
// Does not read a prop line, rating, hit percentage, final score or actual minutes.
const possessions=require('../nba_possession_engine');
const VERSION='market_mechanism_shadow_v1';
const clamp=(x,lo,hi)=>Math.min(hi,Math.max(lo,x));
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const valid=(x,lo=0,hi=Infinity)=>finite(x)&&x>=lo&&x<=hi;
function requireFields(obj,fields){for(const k of fields)if(!finite(obj?.[k]))throw Error('Unavailable mechanism input: '+k);}
const sum=(xs,fn)=>xs.reduce((s,x)=>s+fn(x),0);
const ratio=(a,b)=>b>0?a/b:null;
function leagueControl(feed,asOf){
 // The same completion buffer as positional research; all boxes were already
 // final in the immutable pregame snapshot. Use per-possession denominators.
 const rows=possessions.records(feed,asOf-4*3600000);
 if(rows.length<30)throw Error('Fewer than 30 earlier complete games for league control');
 const boxes=rows.flatMap(g=>[g.home,g.away].map((_,i)=>({...(i===0?g.h:g.a),pos:g.poss*g.duration/48})));
 const t=k=>sum(boxes,b=>b[k]);
 const two=ratio(t('fgm')-t('tpm'),t('fga')-t('tpa')),three=ratio(t('tpm'),t('tpa')),ft=ratio(t('ftm'),t('fta')),
  orb=ratio(t('orb'),t('orb')+t('drb')),live=ratio(t('orb')+t('drb'),t('fga')-t('fgm')+.5*(t('fta')-t('ftm'))),
  turnover=ratio(t('to'),t('pos')),ftTrips=ratio(.5*t('fta'),t('pos'));
 if(![two,three,ft,orb,live,turnover,ftTrips].every(x=>valid(x,0,1)))throw Error('League event denominators unavailable');
 return {two,three,ft,orb,live:clamp(live,.5,1),turnover:clamp(turnover,.05,.25),ftTrips:clamp(ftTrips,.04,.3),games:rows.length};
}
function neutralDefense(l,observed={}){return {twoDefense:0,threeDefense:0,rimDefense:finite(observed.rimDefense)?0:null,midDefense:finite(observed.midDefense)?0:null,forceTurnover:l.turnover,allowFT:l.ftTrips,allowOrb:l.orb,allowLiveRebound:l.live};}
function rotation(team,minutes){
 if(!team||!minutes)throw Error('Missing supported rotation scenario');
 const ps=team.players.filter(p=>valid(minutes[p.id],0,48)&&minutes[p.id]>0).map(p=>({...p,minutes:minutes[p.id]}));
 if(ps.length<6||Math.abs(sum(ps,p=>p.minutes)-240)>1e-5||new Set(ps.map(p=>String(p.id))).size!==ps.length)throw Error('Unsupported 240-minute rotation');
 for(const p of ps){requireFields(p,['fga','tpa','fta','to','orb','drb','ast','two','three','ft']);if(![p.fga,p.tpa,p.fta,p.to,p.orb,p.drb,p.ast].every(x=>valid(x))||p.tpa>p.fga+1e-9||![p.two,p.three,p.ft].every(x=>valid(x,0,1)))throw Error('Invalid observed player action rates');}
 return ps;
}
function offense(team,def,players,pace,league,{home=false,neutralShooting=false}={}){
 requireFields(team,['turnover','ftTrips','orb','assist','historicalOrb','historicalAst','pace','liveRebound','rest','venueShift','strength']);
 requireFields(def,['twoDefense','threeDefense','forceTurnover','allowFT','allowOrb','allowLiveRebound']);
 if(!(team.pace>0&&pace>0))throw Error('Unavailable possession estimate');
 if(![team.orb,team.assist,team.liveRebound,def.allowOrb,def.allowLiveRebound,def.forceTurnover,def.allowFT].every(x=>valid(x,0,1)))throw Error('Invalid team event probability');
 const weight=k=>sum(players,p=>p.minutes*p[k]);const fgaW=weight('fga'),ftaW=weight('fta'),astW=weight('ast');
 if(!(fgaW>0&&ftaW>0))throw Error('Missing projected shooting event shares');
 const turn=(clamp((team.turnover+weight('to')/team.pace)/2,.05,.25)+def.forceTurnover)/2,
  ftTrip=(clamp((team.ftTrips+.5*ftaW/team.pace)/2,.04,.3)+def.allowFT)/2,
  attackOrb=clamp(team.orb*weight('orb')/Math.max(1,team.historicalOrb),.08,.4),orb=(attackOrb+def.allowOrb)/2,
  live=(team.liveRebound+def.allowLiveRebound)/2,
  assist=clamp(team.assist*astW/Math.max(1,team.historicalAst),.2,.85),
  context=clamp(team.venueShift*.25+team.strength+(home?.004:-.004)-(team.rest<1.3?.005+(team.venueChanged?.0025:0):0),-.025,.025);
 if(turn+ftTrip>1)throw Error('Impossible possession event probabilities');
 const rows=players.map(p=>{
  const fgaShare=p.minutes*p.fga/fgaW,ftaShare=p.minutes*p.fta/ftaW,threeShare=p.fga>0?p.tpa/p.fga:0;
  const twoBase=neutralShooting?league.two:p.two,threeBase=neutralShooting?league.three:p.three,ft=neutralShooting?league.ft:p.ft;
  const zone=!neutralShooting&&valid(p.rimShare,0,1)&&[p.rimFG,p.midFG,def.rimDefense,def.midDefense].every(finite);
  // Center the location contrast on the validated aggregate two-point rate.
  // Individual defender tracking intentionally excluded in both arms.
  const two=zone?p.rimShare*clamp(possessions.zoneCentered(twoBase,p.rimFG,p.midFG,p.rimShare,'rim')+possessions.zoneCentered(def.twoDefense,def.rimDefense,def.midDefense,p.rimShare,'rim')+context,.12,.85)+(1-p.rimShare)*clamp(possessions.zoneCentered(twoBase,p.rimFG,p.midFG,p.rimShare,'mid')+possessions.zoneCentered(def.twoDefense,def.rimDefense,def.midDefense,p.rimShare,'mid')+context,.12,.85):clamp(twoBase+def.twoDefense+context,.12,.85);
  const three=clamp(threeBase+def.threeDefense+context,.12,.85);
  return {id:String(p.id),fgaShare,ftaShare,threeShare,two,three,ft,astWeight:p.minutes*p.ast};
 });
 const miss=1-sum(rows,p=>p.fgaShare*((1-p.threeShare)*p.two+p.threeShare*p.three));
 const ftMiss=1-sum(rows,p=>p.ftaShare*p.ft);
 // Expected attempts in the existing five-attempt possession loop; retained
 // final missed free throw may start the same loop. No extra possessions.
 const continuation=miss*live*orb,attemptsPerLoop=Array.from({length:5},(_,i)=>continuation**i).reduce((a,b)=>a+b,0);
 const fga=pace*(1-turn-ftTrip+ftTrip*ftMiss*live*orb)*attemptsPerLoop,fta=pace*ftTrip*2,
  missedFields=fga*miss,missedFinalFT=pace*ftTrip*ftMiss,liveMisses=(missedFields+missedFinalFT)*live;
 const perPlayer={};for(const p of rows){const f=p.fgaShare*fga,free=p.ftaShare*fta,m2=f*(1-p.threeShare)*p.two,m3=f*p.threeShare*p.three;
  perPlayer[p.id]={fga:f,fta:free,madeFG:m2+m3,points:2*m2+3*m3+free*p.ft,assists:0};}
 for(const shooter of rows){const made=perPlayer[shooter.id].madeFG,den=astW-shooter.astWeight;
  if(den>0)for(const creator of rows)if(creator.id!==shooter.id)perPlayer[creator.id].assists+=made*assist*creator.astWeight/den;}
 return {fga,fta,madeFG:sum(Object.values(perPlayer),p=>p.madeFG),missedFields,missedFinalFT,liveMisses,orb:liveMisses*orb,drb:liveMisses*(1-orb),perPlayer};
}
function playerRebounds(p,rotation,own,opponent){const orb=sum(rotation,r=>r.minutes*r.orb),drb=sum(rotation,r=>r.minutes*r.drb);if(!(orb>0&&drb>0))throw Error('Rebound allocation has no observed share');return own.orb*p.minutes*p.orb/orb+opponent.drb*p.minutes*p.drb/drb;}
function oneScenario(model,league,scenarios,key){
 const result={};for(const teamName of [model.game.home,model.game.away]){
  const oppName=teamName===model.game.home?model.game.away:model.game.home,t=model.teams[teamName],o=model.teams[oppName],own=rotation(t,scenarios[teamName]?.[key]),opp=rotation(o,scenarios[oppName]?.[key]),home=teamName===model.game.home;
  // Points and creation: same players, attempt shares, pace and minutes,
  // replacing only opposing defense with league event/efficiency controls.
  const a=offense(t,o,own,model.pace,league,{home}),n=offense(t,neutralDefense(league,o),own,model.pace,league,{home});
  // Defensive rebounds: opponent shooting conversion versus league, holding
  // opposing shot mix, action roles, volume-rate inputs and our defense fixed.
  const incoming=offense(o,t,opp,model.pace,league,{home:!home}),neutralIncoming=offense(o,t,opp,model.pace,league,{home:!home,neutralShooting:true});
  for(const p of own){const id=String(p.id);if(!p.starting||p.pending||p.minutes<20)continue;
   for(const market of ['points','assists','rebounds']){
    const actual=market==='rebounds'?playerRebounds(p,own,a,incoming):a.perPlayer[id][market],neutral=market==='rebounds'?playerRebounds(p,own,n,neutralIncoming):n.perPlayer[id][market];
    result[id+'|'+market]={playerId:id,team:teamName,market,minutes:p.minutes,profileExpected:actual,neutralExpected:neutral,ratio:neutral>.01?actual/neutral:null,
     opportunities:market==='points'?{fieldGoalAttempts:a.perPlayer[id].fga,neutralFieldGoalAttempts:n.perPlayer[id].fga,freeThrowAttempts:a.perPlayer[id].fta,neutralFreeThrowAttempts:n.perPlayer[id].fta}:market==='assists'?{teammateMadeFG:a.madeFG-a.perPlayer[id].madeFG,neutralTeammateMadeFG:n.madeFG-n.perPlayer[id].madeFG}: {ownOffensiveBoards:a.orb,neutralOwnOffensiveBoards:n.orb,availableDefensiveBoards:incoming.drb,neutralAvailableDefensiveBoards:neutralIncoming.drb}};
   }
  }
 }return result;
}
function consensus(included,excluded){
 if(!valid(included)||!valid(excluded))return {state:'unavailable',ratio:null};
 const a=included-1,b=excluded-1;if(Math.abs(a)<1e-9||Math.abs(b)<1e-9||a*b<0)return {state:'neutral_or_scenario_conflict',ratio:1};
 return {state:a>0?'favorable':'suppressive',ratio:1+Math.sign(a)*Math.min(Math.abs(a),Math.abs(b))};
}
function assess(model,league,roleEvidence){
 if(!roleEvidence?.ready)return {version:VERSION,ready:false,reason:roleEvidence?.reason||'Role evidence unavailable',rows:[]};
 try{const included=oneScenario(model,league,roleEvidence.teamScenarios,'included'),excluded=oneScenario(model,league,roleEvidence.teamScenarios,'excluded'),rows=[];
 for(const [key,a] of Object.entries(included)){const b=excluded[key],role=roleEvidence.players?.[a.playerId];if(!role?.eligible||!b||role.team!==a.team)continue;
  const c=consensus(a.ratio,b.ratio);rows.push({key,...c,playerId:a.playerId,team:a.team,market:a.market,included:a,excluded:b});}
 return {version:VERSION,ready:true,rows};}catch(error){return {version:VERSION,ready:false,reason:error.message,rows:[]};}
}
module.exports={VERSION,leagueControl,neutralDefense,rotation,offense,playerRebounds,oneScenario,consensus,assess};
