/* CoOk It Up: game-only NFL/NBA score bootstrap.
 * 100,000 reproducible draws from historical PAIRED score residuals.
 * Sportsbook prices are only evaluated after score generation.
 * Research estimates are UNCALIBRATED and never automatically authorize a bet.
 */
(function(root,factory){
 'use strict';
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 root.CookGameOdds=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const finite=v=>v===null||v===undefined||v===''?null:(Number.isFinite(Number(v))?Number(v):null);
 const clamp=(v,low,high)=>Math.max(low,Math.min(high,v));
 const mean=vals=>vals.length?vals.reduce((a,b)=>a+b,0)/vals.length:0;
 const round=v=>Math.round(v*10)/10;
 const dateTime=v=>{const t=Date.parse(String(v||''));return Number.isFinite(t)?t:null};
 const rng=seed=>{let a=seed>>>0;return ()=>{a+=0x6D2B79F5;let t=a;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296;}};
 const percent=(x,n)=>n?x/n:null;
 function quote(v){
  if(v===undefined||v===null||String(v).trim()==='')return null;
  const s=String(v).trim();
  if(!/^[+-]?\d+$/.test(s))return null;
  const n=Number(s);
  if(!Number.isSafeInteger(n)||Math.abs(n)<100||Math.abs(n)>100000)return null;
  const decimal=n>0?1+n/100:1+100/(-n);
  return {american:n,decimal,implied:1/decimal};
 }
 function pairedResiduals(raw){
  const rows=raw.filter(r=>Number.isFinite(r.homeError)&&Number.isFinite(r.awayError));
  if(!rows.length)throw Error('No valid historical paired score errors');
  const homeMean=mean(rows.map(r=>r.homeError)),awayMean=mean(rows.map(r=>r.awayError));
  return rows.map(r=>({homeError:r.homeError-homeMean,awayError:r.awayError-awayMean}));
 }
 function contextualResiduals(records,target){
  const keys=['home_rest','away_rest','travel_miles'];
  if(!target)return {records,used:false,weatherUsed:false,reason:'Pregame context is missing; using all earlier score residuals.'};
  const restReady=keys.every(k=>Number.isFinite(finite(target[k])));
  const restMatches=restReady?records.filter(r=>keys.every(k=>Number.isFinite(finite(r[k])))&&
   Math.abs(Number(r.home_rest)-Number(target.home_rest))<=2&&
   Math.abs(Number(r.away_rest)-Number(target.away_rest))<=2&&
   Math.abs(Number(r.travel_miles)-Number(target.travel_miles))<=750):[];
  const weatherReady=String(target.roof||'').length>0&&
   (Number.isFinite(finite(target.temperature_f))||Number.isFinite(finite(target.wind_mph)));
  const weatherMatches=weatherReady?records.filter(r=>{
   if(String(r.roof||'').toLowerCase()!==String(target.roof).toLowerCase())return false;
   if(Number.isFinite(finite(target.temperature_f))&&(!Number.isFinite(finite(r.temperature_f))||Math.abs(Number(r.temperature_f)-Number(target.temperature_f))>20))return false;
   if(Number.isFinite(finite(target.wind_mph))&&(!Number.isFinite(finite(r.wind_mph))||Math.abs(Number(r.wind_mph)-Number(target.wind_mph))>8))return false;
   return true;
  }):[];
  const combined=restReady&&weatherReady?weatherMatches.filter(r=>restMatches.includes(r)):[];
  if(combined.length>=30)return {records:combined,used:true,weatherUsed:true,
   reason:'Residuals matched on roof/weather (within 20°F and 8 mph) plus rest/travel context; '+combined.length+' comparable games.'};
  if(weatherMatches.length>=40)return {records:weatherMatches,used:true,weatherUsed:true,
   reason:'Residuals matched on roof/weather (within 20°F and 8 mph); rest/travel match was too sparse.'};
  if(restMatches.length>=40)return {records:restMatches,used:true,weatherUsed:false,
   reason:'Residuals matched on rest/travel; weather-matched history was too sparse.'};
  return {records,used:false,weatherUsed:false,
   reason:'Fewer than 30 weather-plus-context or 40 single-context games matched; using all earlier score residuals.'};
 }
 // QB-independent opponent scoring for the unsupported-lineup fallback.
 // Fixed parameters were selected on 2022, then evaluated on 2023–26.
 // The historical pool uses exactly this scoring transform and never a target result.
 const fallbackVersion='nfl-opponent-fallback-v2';
 const fallbackHistoryCache=new WeakMap();
 function opponentScoreFit(rows,season,week){
  const past=rows.filter(r=>r.season===season-1||r.season===season&&r.week<week);
  if(past.length<40)return null;
  const teams=[...new Set(past.flatMap(r=>[r.home,r.away]))].sort(),index=new Map(teams.map((t,i)=>[t,i])),n=teams.length,d=2*n+2;
  const A=Array.from({length:d},()=>new Float64Array(d+1));
  for(let i=0;i<d;i++)A[i][i]=i===0?1e-6:i===1?8:2;
  A[1][d]=12;
  for(const r of past){
   const w=r.season<season?.25:.92**(week-1-r.week);
   for(const [off,def,score,venue] of [[r.home,r.away,r.actual_home,.5],[r.away,r.home,r.actual_away,-.5]]){
    const f=[[0,1],[1,venue],[2+index.get(off),1],[2+n+index.get(def),1]];
    for(const [i,x] of f){A[i][d]+=w*x*score;for(const [j,y] of f)A[i][j]+=w*x*y;}
   }
  }
  // Ridge makes this normal matrix positive definite. Pivot to guard numerical failures.
  for(let i=0;i<d;i++){
   let p=i;for(let j=i+1;j<d;j++)if(Math.abs(A[j][i])>Math.abs(A[p][i]))p=j;
   if(Math.abs(A[p][i])<1e-10)return null;
   [A[i],A[p]]=[A[p],A[i]];
   for(let j=i+1;j<d;j++){const v=A[j][i]/A[i][i];if(!v)continue;for(let k=i+1;k<=d;k++)A[j][k]-=v*A[i][k];A[j][i]=0;}
  }
  const beta=new Float64Array(d);
  for(let i=d-1;i>=0;i--){let y=A[i][d];for(let j=i+1;j<d;j++)y-=A[i][j]*beta[j];beta[i]=y/A[i][i];}
  return {trainingGames:past.length,margin:(home,away)=>{
   const h=index.get(home),a=index.get(away);
   if(h===undefined||a===undefined)return null;
   return beta[1]+beta[2+h]+beta[2+n+a]-beta[2+a]-beta[2+n+h];
  }};
 }
 function fallbackProjected(fit,home,away,h,a){
  const m=fit?.margin(home,away);
  if(!Number.isFinite(m)||!Number.isFinite(h)||!Number.isFinite(a)||h<0||a<0)return null;
  // The scoring baseline averages offense and opponent defense, which
  // halves the team-strength differential. Restore that differential once
  // before blending with the opponent rating; keep the 1.5-point venue term
  // from game_picks.py once and preserve the original projected total.
  const venue=1.5,baselineMargin=2*(h-a-venue)+venue;
  const total=h+a,margin=clamp(.5*baselineMargin+.5*m,-total,total);
  return {home:(total+margin)/2,away:(total-margin)/2,margin,trainingGames:fit.trainingGames};
 }
 function opponentFallback(audit,season,week,home,away,h,a){
  if(audit?.model_version!=='opponent-score-ridge-v1'||!Array.isArray(audit.records))return null;
  // Only completed historical scores and original baseline forecasts are used.
  const rows=audit.records.filter(r=>Number.isInteger(r.season)&&Number.isInteger(r.week)&&r.week>0&&r.game_id&&
   r.home&&r.away&&r.home!==r.away&&[r.actual_home,r.actual_away].every(v=>Number.isInteger(v)&&v>=0)&&
   [r.baseline_home,r.baseline_away].every(v=>Number.isFinite(v)&&v>=0));
  if(rows.length!==audit.records.length||new Set(rows.map(r=>r.game_id)).size!==rows.length)return null;
  let cache=fallbackHistoryCache.get(audit);
  if(!cache){cache={fits:new Map(),residuals:new Map()};fallbackHistoryCache.set(audit,cache);}
  const fit=(yr,wk)=>{const key=yr+'_'+wk;if(!cache.fits.has(key))cache.fits.set(key,opponentScoreFit(rows,yr,wk));return cache.fits.get(key);};
  const projection=fallbackProjected(fit(season,week),home,away,h,a);
  if(!projection)return null;
  const earlier=rows.filter(r=>r.season<season||r.season===season&&r.week<week);
  const records=earlier.flatMap(r=>{
   if(!cache.residuals.has(r.game_id)){
    const x=fallbackProjected(fit(r.season,r.week),r.home,r.away,r.baseline_home,r.baseline_away);
    cache.residuals.set(r.game_id,x?{...r,fallback_home:x.home,fallback_away:x.away}:null);
   }
   const x=cache.residuals.get(r.game_id);return x?[x]:[];
  });
  return records.length>=40?{...projection,version:fallbackVersion,records}:null;
 }
 function nflGame(game,backtest,meta={}){
  if(!game||!game.home||!game.away)throw Error('Selected NFL matchup is unavailable');
  const sourceMode=meta.modelMode||'baseline';
  if(!['baseline','lineup','matchup','matchup-lineup'].includes(sourceMode))throw Error('Unknown NFL simulation source mode');
  const scenario=['lineup','matchup-lineup'].includes(sourceMode)?game.model_inputs?.lineup_scenario:null;
  const usingMatchup=['matchup','matchup-lineup'].includes(sourceMode);
  const matchupAPI=usingMatchup?(typeof module==='object'&&module.exports?require('./nfl_matchup_scenario.js'):globalThis.CookNFLMatchupScenario):null;
  if(usingMatchup&&(!matchupAPI||typeof matchupAPI.evaluate!=='function'))throw Error('NFL pass/rush matchup scenario module unavailable');
  if(['lineup','matchup-lineup'].includes(meta.modelMode)&&(!scenario?.available||!scenario.quarterbacks||!scenario.version))throw Error('Supported QB/lineup scenario unavailable; choose the historical baseline explicitly');
  if(scenario&&meta.lineupHistory?.model_version!==scenario.base_version)throw Error('Matching chronological QB-model residual history is unavailable');
  if(scenario&&[game.home,game.away].some(t=>!scenario.quarterbacks[t]?.player_id||!scenario.quarterbacks[t]?.effect_available))throw Error('Supported quarterback identities are required for a lineup scenario');
  const home=finite(scenario?scenario.home:game.projected_home_points),away=finite(scenario?scenario.away:game.projected_away_points);
  if(meta.live&&!Number.isFinite(Date.parse(game.kickoff_at)))throw Error('Verified NFL kickoff time is required for live simulation');
  const hGames=finite(game.model_inputs?.home?.games),aGames=finite(game.model_inputs?.away?.games);
  if(home===null||away===null||home<0||away<0)throw Error('NFL projection unavailable');
  if(hGames===null||aGames===null||hGames<2||aGames<2)throw Error('Insufficient earlier NFL team games');
  const season=Number(meta.season)||Number(String(game.game_id||'').split('_')[0])||2026;
  const week=Number(meta.week)||Number(String(game.game_id||'').split('_')[1])||0;
  const matchupScenario=usingMatchup?matchupAPI.evaluate(game.model_inputs?.matchup_research,game.home,game.away,week):null;
  // Keep the explicit historical baseline and supported QB/lineup modes intact.
  // Automatic matchup fallback receives the opponent score correction only
  // if the matching prior-only residual history is available.
  const fallback=sourceMode==='matchup'&&game.model_inputs?.trust?.projection_basis==='SCORING_BASELINE'?
   opponentFallback(meta.lineupHistory,season,week,game.home,game.away,home,away):null;
  const projectedHome=(fallback?.home??home)+(matchupScenario?.home.pointsShift||0),projectedAway=(fallback?.away??away)+(matchupScenario?.away.pointsShift||0);
  if(projectedHome<0||projectedAway<0)throw Error('Invalid matchup-adjusted NFL score projection');
  if(scenario&&scenario.through_week!==undefined&&Number(scenario.through_week)!==week-1)throw Error('Lineup scenario is for a different source week');
  if(scenario){const ids=meta.lineupHistory.records.map(r=>r.game_id);if(ids.some(id=>!id)||new Set(ids).size!==ids.length)throw Error('Duplicate or missing chronological residual game identities');}
  const baselineResiduals=!scenario&&game.model_inputs?.trust?.projection_basis==='SCORING_BASELINE';
  const historyHome=fallback?'fallback_home':scenario?'candidate_home':baselineResiduals?'baseline_home':'projected_home',historyAway=fallback?'fallback_away':scenario?'candidate_away':baselineResiduals?'baseline_away':'projected_away';
  const physicalContexts=new Map(scenario||fallback?(backtest?.records||[]).filter(x=>x.game_id).map(x=>[x.game_id,x]):[]);
  const records=(fallback?.records||(scenario?meta.lineupHistory:backtest)?.records||[]).filter(x=>{
   const yr=Number(x.season),wk=Number(x.week);
   return (yr<season||(yr===season&&wk<week))&&Number.isFinite(finite(x.actual_home))&&Number.isFinite(finite(x.actual_away))
    &&Number.isFinite(finite(x[historyHome]))&&Number.isFinite(finite(x[historyAway]));
  }).map(raw=>{const x={...physicalContexts.get(raw.game_id),...raw};return {homeError:Number(x.actual_home)-Number(x[historyHome]),awayError:Number(x.actual_away)-Number(x[historyAway]),
   home_rest:finite(x.home_rest),away_rest:finite(x.away_rest),travel_miles:finite(x.travel_miles),
   roof:x.roof,temperature_f:finite(x.temperature_f),wind_mph:finite(x.wind_mph)};});
  if(records.length<40)throw Error('Insufficient earlier NFL score residuals');
  const conditional=contextualResiduals(records,game.model_inputs?.residual_context);
  const simulationRecords=conditional.records;
  return {sport:'NFL',id:String(game.game_id||game.away+'-'+game.home),date:String(game.kickoff_at||game.gameday||''),pregameOnly:meta.live===true,home:String(game.home),away:String(game.away),
   modelVersion:matchupScenario?(scenario?scenario.version:fallback?fallback.version:game.model_version)+'+'+matchupScenario.version:scenario?scenario.version:game.model_version,projectedHome,projectedAway,residuals:pairedResiduals(simulationRecords),sample:{homeGames:hGames,awayGames:aGames,residualGames:simulationRecords.length,
    residualContextUsed:conditional.used,residualWeatherUsed:conditional.weatherUsed,residualContextReason:conditional.reason},
   scoreSourceCheck:game.model_inputs?.lineup_scenario?.score_source_check||null,historicalBaseline:{home:finite(game.projected_home_points),away:finite(game.projected_away_points)},lineupScenario:scenario||null,trust:scenario?{...game.model_inputs?.trust,projection_basis:'QB_LINEUP_SCENARIO',calibration_status:'NOT_CALIBRATED'}:game.model_inputs?.trust||null,feedGeneratedAt:meta.generatedAt||null,
   scoreCandidate:game.model_inputs?.score_candidate||null,opponentFallback:fallback?{version:fallback.version,trainingGames:fallback.trainingGames,home:fallback.home,away:fallback.away,margin:fallback.margin}:null,
   matchupScenario,
   residualBasis:fallback?'OPPONENT_FALLBACK_CHRONOLOGICAL_ERRORS':scenario?'OPPONENT_QB_CHRONOLOGICAL_ERRORS':baselineResiduals?'SCORING_BASELINE':'MATCHUP_ADJUSTED',
   matchupAnalysis:game.model_inputs?.matchup||null,
   matchupResearch:game.model_inputs?.matchup_research||null,
   pregameContext:game.model_inputs?.research_context||null,
   method:(fallback?'QB-independent opponent scoring, blended equally with the league-centered team scoring differential; matched prior-only residuals':scenario?'Opponent-adjusted scoring with explicit QB and observed joint absence scenarios; matching chronological opponent/QB residuals':baselineResiduals?'Historical scoring baseline. Experimental EPA point corrections disabled; residuals use the same baseline':game.model_version==='score-baseline-pbp-v2'?'Pregame scoring baseline with shrunk home/road scoring splits and season/recent EPA-success offense-vs-defense adjustment':'Pregame score baseline')+(matchupScenario?' + capped offense-vs-opponent-defense run/pass EPA interaction (research scenario only)':'')+', plus '+conditional.reason+' Paired historical score residual simulation.',
   homeOffense:finite(game.model_inputs?.home?.offense),awayOffense:finite(game.model_inputs?.away?.offense),
   homeAllowed:finite(game.model_inputs?.home?.defense_allowed),awayAllowed:finite(game.model_inputs?.away?.defense_allowed),
   warning:'Experimental NFL score model. Historical team performance includes prior player/coaching effects; only confirmed current game information should alter projections. Weather conditions residual sampling only when enough matched history exists. '+(matchupScenario?'Pass/rush EPA signals and supported play-level success, explosives, sacks, turnovers, third downs and red-zone rates share a bounded heuristic scoring adjustment. Game pace and source-backed event risk alter score variation, and same-game pass/rush net-yard draws produce modest score perturbations. ':'')+'Unverified injury/lineup effects are not assigned guessed point values. Probabilities are uncalibrated.'};
 }
 function gamePoints(game){
  if(!game||game.status!=='STATUS_FINAL'||Number(game.season_type)!==2)return null;
  const value=team=>{
   const players=(game.players||[]).filter(p=>p.team===team&&!p.didNotPlay&&p.stats&&Number.isFinite(finite(p.stats.PTS)));
   const points=players.reduce((sum,p)=>sum+Number(p.stats.PTS),0);
   return players.length>=7&&points>=75&&points<=170?points:null;
  };
  const h=value(game.home),a=value(game.away);
  return h===null||a===null?null:{home:String(game.home),away:String(game.away),homePoints:h,awayPoints:a,date:String(game.date||''),time:dateTime(game.date)};
 }
 function nbaGame(game,all,context=null){
  if(!game||!game.home||!game.away)throw Error('Selected NBA matchup is unavailable');
  const tip=dateTime(game.date);
  if(tip===null)throw Error('NBA tipoff time is missing');
  const hist=(all?.games||[]).filter(g=>dateTime(g.date)!==null&&dateTime(g.date)<tip).map(gamePoints).filter(Boolean).sort((a,b)=>b.time-a.time);
  if(hist.length<8)throw Error('Insufficient earlier completed NBA regular-season games');
  const teamGames=team=>hist.filter(x=>x.home===team||x.away===team).slice(0,12).map(x=>({
   forPoints:x.home===team?x.homePoints:x.awayPoints,
   againstPoints:x.home===team?x.awayPoints:x.homePoints
  }));
  const homeRecent=teamGames(game.home),awayRecent=teamGames(game.away);
  // Limited team history falls back to the observed league scoring prior and remains PASS-only.
  const leagueHome=mean(hist.map(x=>x.homePoints)),leagueAway=mean(hist.map(x=>x.awayPoints));
  const homeOff=mean(homeRecent.map(x=>x.forPoints)),awayOff=mean(awayRecent.map(x=>x.forPoints));
  const homeAllowed=mean(homeRecent.map(x=>x.againstPoints)),awayAllowed=mean(awayRecent.map(x=>x.againstPoints));
  const strength=clamp(Math.min(homeRecent.length,awayRecent.length)/12,0,.7);
  const projectedHome=round(leagueHome*(1-strength)+((homeOff+awayAllowed)/2)*strength);
  const projectedAway=round(leagueAway*(1-strength)+((awayOff+homeAllowed)/2)*strength);
  const residuals=pairedResiduals(hist.map(x=>({homeError:x.homePoints-leagueHome,awayError:x.awayPoints-leagueAway})));
  const baseline={sport:'NBA',id:String(game.id||game.away+'-'+game.home),date:String(game.date),home:String(game.home),away:String(game.away),
   projectedHome,projectedAway,residuals,sample:{homeGames:homeRecent.length,awayGames:awayRecent.length,residualGames:hist.length},feedGeneratedAt:all?.generated_at||null,
   method:'Prior regular-season team scoring/allowance, shrunk toward league average, plus paired historical NBA scoring residual bootstrap.',
   homeOffense:round(homeOff),awayOffense:round(awayOff),homeAllowed:round(homeAllowed),awayAllowed:round(awayAllowed),
   warning:'NBA injury/rotation status, projected minutes and confirmed starting fives are not incorporated into this game-score baseline.'};
  if(context){const engine=typeof module==='object'&&module.exports?require('./nba_possession_engine.js'):globalThis.CookNBAPossessions;if(!engine)throw Error('Possession engine unavailable');
   let possessionModel=engine.build(game,all,context.injuries,context.rosters,context.now??Date.now(),{historical:!!context.historical,context:context.gameContext});
   const unsupported=possessionModel.historical?[]:Object.entries(possessionModel.teams).map(([team,t])=>({team,availablePlayers:t.players.filter(p=>!p.pending).length,uncertainPlayers:t.players.filter(p=>p.pending).map(p=>p.name)})).filter(t=>t.availablePlayers<6);
   if(unsupported.length){const reason=unsupported.map(t=>t.team+': only '+t.availablePlayers+' supported players without uncertain availability; an all-out scenario needs at least six. Uncertain: '+t.uncertainPlayers.join(', ')).join('; ');
    if(context.allowScoreFallback!==true)throw Error('Rotation availability cannot be simulated: '+reason+' Refresh availability or explicitly choose the team-score baseline.');
    return {...baseline,strengthRequired:!!context.integrateStrength,rotationFallback:{reason,teams:unsupported},pregameInputTimes:{...possessionModel.inputTimes},method:'Team-score baseline · player rotation scenarios unavailable. '+baseline.method,warning:'Team-score baseline only. '+reason+' Player availability, minutes and player props are not modeled. Game percentages are uncalibrated; all markets remain PASS.'};
   }
   if(context.deferPilot===true&&context.integrateStrength&&!context.integrateGameCandidate){
    // Only trusted, compact current/reference inputs are constructed on Edge.
    // The browser and replay runner execute identical deterministic pilots.
    let target=null,reference=null,strengthError=null;
    try{const api=typeof module==='object'&&module.exports?require('./nba_spread_strength.js'):globalThis.CookNBASpreadStrength;
     target=api.prepare(game,all,engine,context.now??Date.now());
     reference=engine.build(game,all,{injuries:[]},{},context.now??Date.now(),{historical:true});
    }catch(e){target=null;reference=null;strengthError=String(e.message||e);}
    return {sport:'NBA',id:String(game.id),date:game.date,home:game.home,away:game.away,possessionModel,gameCandidate:null,strengthRequired:true,strengthError,
     baseline:{home:projectedHome,away:projectedAway},sample:{homeGames:possessionModel.teams[game.home].games,awayGames:possessionModel.teams[game.away].games,residualGames:hist.length},
     warning:possessionModel.limits,atsBacktestVerified:false,deferredPilot:{version:1,target,reference}};
   }
   let pilot=engine.draws(possessionModel,1000,6472026),strengthError=null,gameCandidate=null;
   if(context.integrateGameCandidate===true){
    const api=typeof module==='object'&&module.exports?require('./nba_game_candidate.js'):globalThis.CookNBAGameCandidate;
    if(!api)throw Error('NBA game candidate module unavailable');
    const prepared=api.prepare(game,all,engine,possessionModel,context.now??Date.now());
    possessionModel=prepared.model;gameCandidate=prepared.diagnostics;
    pilot=engine.draws(possessionModel,1000,6472026);
   }else if(context.integrateStrength){try{const api=typeof module==='object'&&module.exports?require('./nba_spread_strength.js'):globalThis.CookNBASpreadStrength;if(!api)throw Error('Team strength module unavailable');const anchored=api.anchor(game,all,engine,possessionModel,pilot,context.now??Date.now());possessionModel=anchored.model;pilot=anchored.pilot;}catch(e){strengthError=String(e.message||e);}}

   return {sport:'NBA',id:String(game.id),date:game.date,home:game.home,away:game.away,projectedHome:round(mean(pilot.home)),projectedAway:round(mean(pilot.away)),possessionModel,gameCandidate,strengthRequired:!!context.integrateStrength||!!context.integrateGameCandidate,strengthError,baseline:{home:projectedHome,away:projectedAway},sample:{homeGames:possessionModel.teams[game.home].games,awayGames:possessionModel.teams[game.away].games,residualGames:hist.length},method:(possessionModel.strengthAnchor?'Opponent-adjusted team strength applied to scoring events. ':'')+'Injury-adjusted rotations and shared box-score-estimated possessions; two/three-point shooting, free throws, turnovers, offensive rebounds, assists, rest and home/road context. '+engine.VERSION,warning:possessionModel.limits,atsBacktestVerified:false};
  }
  return baseline;
 }
 function completeNBA(model){
  if(!model?.deferredPilot)return model;
  if(model.sport!=='NBA'||model.deferredPilot.version!==1||!model.possessionModel)throw Error('Unsupported trusted pilot snapshot');
  const {deferredPilot,...finished}=model,engine=typeof module==='object'&&module.exports?require('./nba_possession_engine.js'):globalThis.CookNBAPossessions;
  let possessionModel=finished.possessionModel,pilot=engine.draws(possessionModel,1000,6472026),strengthError=finished.strengthError;
  if(deferredPilot.target&&deferredPilot.reference){try{
   const api=typeof module==='object'&&module.exports?require('./nba_spread_strength.js'):globalThis.CookNBASpreadStrength;
   const anchored=api.anchorPrepared({home:finished.home,away:finished.away},engine,possessionModel,pilot,deferredPilot.target,deferredPilot.reference);
   possessionModel=anchored.model;pilot=anchored.pilot;
  }catch(e){strengthError=String(e.message||e);}}
  return {...finished,possessionModel,strengthError,projectedHome:round(mean(pilot.home)),projectedAway:round(mean(pilot.away)),
   method:(possessionModel.strengthAnchor?'Opponent-adjusted team strength applied to scoring events. ':'')+'Injury-adjusted rotations and shared box-score-estimated possessions; two/three-point shooting, free throws, turnovers, offensive rebounds, assists, rest and home/road context. '+engine.VERSION};
 }
 function marketInput(raw={}){
  const spread=finite(raw.homeSpread),total=finite(raw.total);
  const supplied=v=>v!==null&&v!==undefined&&String(v).trim()!=='';
  const validSpread=!supplied(raw.homeSpread)||(spread!==null&&Math.abs(spread)<=60);
  const validTotal=!supplied(raw.total)||(total!==null&&total>0&&total<=400);
  if(!validSpread)throw Error('Enter a valid home-team spread from -60 to +60');
  if(!validTotal)throw Error('Enter a valid full-game total');
  const keys=['homeML','awayML','homeATS','awayATS','over','under'];
  const prices={};
  for(const key of keys){
   const rawOdds=raw[key],p=quote(rawOdds);
   if(supplied(rawOdds)&&!p)throw Error('Invalid American odds for '+key+'. Use -110 or +125.');
   prices[key]=p;
  }
  if(spread===null&&(prices.homeATS||prices.awayATS))throw Error('Enter the home-team spread for ATS pricing');
  if(total===null&&(prices.over||prices.under))throw Error('Enter the total points line for Over/Under pricing');
  return {homeSpread:spread,total,prices};
 }
 function quantile(sorted,p){if(!sorted.length)return null;const i=(sorted.length-1)*p,lo=Math.floor(i),hi=Math.ceil(i);return round(sorted[lo]+(sorted[hi]-sorted[lo])*(i-lo));}
 function fairAmerican(win,lose){
  if(!win||!lose)return null;
  const decimal=(win+lose)/win;
  return Math.round(decimal>=2?100*(decimal-1):-100/(decimal-1));
 }
 function simulate(game,rawMarket={},count=100000,seed=6472026,options={}){
  if(game?.deferredPilot)throw Error('Trusted NBA pilot must be completed before simulation');
  if(!game||!game.possessionModel&&(!Array.isArray(game.residuals)||game.residuals.length<8))throw Error('Historical score distribution unavailable');
  if(!Number.isInteger(count)||count<1000||count>100000)throw Error('Simulation count must be between 1,000 and 100,000');
  if(game.possessionModel&&!game.possessionModel.historical){const m=game.possessionModel,now=Date.now();if(now>=Date.parse(game.date)||[['games',12],['injuries',12],['rosters',72]].some(([key,hours])=>!Number.isFinite(Date.parse(m.inputTimes[key]))||Date.parse(m.inputTimes[key])>now+300000||now-Date.parse(m.inputTimes[key])>hours*3600000))throw Error('Pregame inputs are stale or the game has started; reload the feeds');if(Date.parse(game.date)-now<=90*60000&&now-Date.parse(m.inputTimes.injuries)>15*60000)throw Error('Inside 90 minutes of tipoff, availability must be refreshed within 15 minutes');}
  if(game.rotationFallback){const now=Date.now(),tip=Date.parse(game.date),times=game.pregameInputTimes||{};if(!Number.isFinite(tip)||now>=tip||[['games',12],['injuries',12],['rosters',72]].some(([key,hours])=>!Number.isFinite(Date.parse(times[key]))||Date.parse(times[key])>now+300000||now-Date.parse(times[key])>hours*3600000))throw Error('Pregame inputs are stale or the game has started; reload the feeds');if(tip-now<=90*60000&&now-Date.parse(times.injuries)>15*60000)throw Error('Inside 90 minutes of tipoff, availability must be refreshed within 15 minutes');}
  if(game.pregameOnly){const now=Date.now(),tip=Date.parse(game.date),generated=Date.parse(game.feedGeneratedAt);if(!Number.isFinite(tip)||now>=tip||!Number.isFinite(generated)||generated>now+300000||now-generated>24*3600000||game.lineupScenario&&(!Number.isFinite(Date.parse(game.lineupScenario.generated_at))||Date.parse(game.lineupScenario.generated_at)>now+300000||now-Date.parse(game.lineupScenario.generated_at)>24*3600000))throw Error('Fresh pregame NFL inputs and a future verified kickoff are required');}
  const market=marketInput(rawMarket);
  const engine=game.possessionModel?(typeof module==='object'&&module.exports?require('./nba_possession_engine.js'):globalThis.CookNBAPossessions):null;
  // Each requested NBA run is a full shared player/team outcome. Resampling
  // a capped pool overstated simulation precision and disconnected player means.
  const detailedCount=count;
  const possession=engine?engine.draws(game.possessionModel,count,seed,{legs:game.slipLegs||[],availabilityScenarios:!!game.possessionModel.strengthAnchor,onProgress:options.onProgress}):null;
  const random=rng(seed>>>0),residuals=game.residuals,homeScores=[],awayScores=[],margins=[],totals=[];
  // Compact, exact settlement frequencies for post-simulation manual odds comparisons.
  // These bins are captured from the SAME draws; repricing never reruns or influences games.
  const scoreBins={margin:Object.create(null),total:Object.create(null),homePoints:Object.create(null),awayPoints:Object.create(null),joint:Object.create(null)};
  // Independent random streams keep game outcomes reproducible and prices
  // out of the model. BOTH net passing and rushing yard draws occur within
  // the same game, and their deviations modestly influence final scores.
  const rushRandom=game.sport==='NFL'&&game.matchupScenario?rng((seed^0x9E3779B9)>>>0):null;
  const passRandom=rushRandom?rng((seed^0x85EBCA6B)>>>0):null;
  const gaussian=stream=>Math.sqrt(-2*Math.log(Math.max(1e-12,stream())))*Math.cos(2*Math.PI*stream());
  const rushSamples=rushRandom?{[game.home]:[],[game.away]:[]}:null;
  const passSamples=passRandom?{[game.home]:[],[game.away]:[]}:null;
  const keys=['homeML','awayML','homeATS','awayATS','over','under'];
  const counts={};for(const key of keys)counts[key]={win:0,loss:0,push:0};
  let homeWin=0,awayWin=0,ties=0,homePoints=0,awayPoints=0;
  for(let i=0;i<count;i++){
   const err=possession?null:residuals[Math.floor(random()*residuals.length)];
   const sampledIndex=i;
   const hScale=game.sport==='NFL'?game.matchupScenario?.home.varianceScale||1:1;
   const aScale=game.sport==='NFL'?game.matchupScenario?.away.varianceScale||1:1;
   let h=possession?possession.home[sampledIndex]:Math.max(0,Math.round(game.projectedHome+err.homeError*hScale));
   let a=possession?possession.away[sampledIndex]:Math.max(0,Math.round(game.projectedAway+err.awayError*aScale));
   if(game.sport==='NBA'&&h===a){if(random()<.5)h++;else a++;}
   if(rushSamples){
    // Game script starts with the independent baseline/residual scoreboard.
    // Small, MEAN-CENTERED yardage perturbations update the joint game score.
    // This is not a drive-by-drive or fitted points-per-yard scoring model.
    const provisionalMargin=h-a,scoreChanges={};
    for(const [team,side] of [[game.home,1],[game.away,-1]]){
     const ref=side===1?game.matchupScenario.home:game.matchupScenario.away;
     const v=ref.rushYards;
     if(!v||!Number.isFinite(v.matchupYpc)||!Number.isFinite(v.expectedAttempts)||v.matchupYpc<=0||v.expectedAttempts<=0)throw Error('Missing opponent-adjusted rushing matchup evidence');
     const script=clamp(1+.005*side*provisionalMargin,.8,1.2);
     const attempts=Math.max(0,Math.round(v.expectedAttempts*script*Math.exp(gaussian(rushRandom)*.17-.01445)));
     const yards=Math.max(0,Math.min(450,attempts*v.matchupYpc*Math.exp(gaussian(rushRandom)*.29-.04205)));
     rushSamples[team].push(yards);
     const rushingDiff=yards-v.expectedAttempts*script*v.matchupYpc;
     let scoreEffect=clamp(rushingDiff*.012,-1.4,1.4);
     const passing=ref.passYards;
     if(passing&&Number.isFinite(passing.matchupNetYpa)&&Number.isFinite(passing.expectedAttempts)&&passing.expectedAttempts>0&&passing.matchupNetYpa>0){
      // Trailing game scripts permit more pass volume; net passing yards
      // account for sacks in sourced play-by-play rather than QB box totals.
      const passScript=clamp(1-.004*side*provisionalMargin,.8,1.25);
      const passPlays=Math.max(0,Math.round(passing.expectedAttempts*passScript*Math.exp(gaussian(passRandom)*.15-.01125)));
      const passYards=Math.max(0,Math.min(650,passPlays*passing.matchupNetYpa*Math.exp(gaussian(passRandom)*.24-.0288)));
      passSamples[team].push(passYards);
      const passingDiff=passYards-passing.expectedAttempts*passScript*passing.matchupNetYpa;
      scoreEffect+=clamp(passingDiff*.009,-1.6,1.6);
     }
     scoreChanges[team]=clamp(scoreEffect,-2.2,2.2);
    }
    h=Math.max(0,Math.round(h+scoreChanges[game.home]));
    a=Math.max(0,Math.round(a+scoreChanges[game.away]));
   }
   const margin=h-a,total=h+a;
   scoreBins.margin[margin]=(scoreBins.margin[margin]||0)+1;
   scoreBins.total[total]=(scoreBins.total[total]||0)+1;
   scoreBins.homePoints[h]=(scoreBins.homePoints[h]||0)+1;
   scoreBins.awayPoints[a]=(scoreBins.awayPoints[a]||0)+1;
   const jointKey=h+","+a;scoreBins.joint[jointKey]=(scoreBins.joint[jointKey]||0)+1;
   homeScores.push(h);awayScores.push(a);margins.push(margin);totals.push(total);
   homePoints+=h;awayPoints+=a;
   const ml=margin>0?1:margin<0?-1:0;
   if(ml>0)homeWin++;else if(ml<0)awayWin++;else ties++;
   const ats=market.homeSpread===null?null:Math.abs(margin+market.homeSpread)<1e-9?0:margin+market.homeSpread>0?1:-1;
   const totalsSide=market.total===null?null:total===market.total?0:total>market.total?1:-1;
   const val=(key,v)=>{if(v===0)counts[key].push++;else if(v>0)counts[key].win++;else counts[key].loss++;};
   val('homeML',ml);val('awayML',-ml);
   if(ats!==null){val('homeATS',ats);val('awayATS',-ats);}
   if(totalsSide!==null){val('over',totalsSide);val('under',-totalsSide);}
  }
  const rushing=rushSamples?Object.fromEntries(Object.entries(rushSamples).map(([team,rows])=>{
   rows.sort((a,b)=>a-b);
   const ref=team===game.home?game.matchupScenario.home:game.matchupScenario.away;
   return [team,{mean:round(mean(rows)),p10:quantile(rows,.1),median:quantile(rows,.5),p90:quantile(rows,.9),
    under100:rows.filter(v=>v<100).length/count,over150:rows.filter(v=>v>=150).length/count,
    baselineYards:ref.rushYards.baselineYards,expectedMatchupYards:ref.rushYards.matchupYards,
    estimatedAttempts:ref.rushYards.expectedAttempts,offenseYpc:ref.rushYards.offenseYpc,
    opponentAllowedYpc:ref.rushYards.opponentAllowedYpc}];
  })):null;
  const passing=passSamples?Object.fromEntries(Object.entries(passSamples).map(([team,rows])=>{
   if(!rows.length)return [team,null];
   rows.sort((a,b)=>a-b);
   const ref=team===game.home?game.matchupScenario.home:game.matchupScenario.away;
   return [team,{mean:round(mean(rows)),p10:quantile(rows,.1),median:quantile(rows,.5),p90:quantile(rows,.9),
    baselineYards:ref.passYards.baselineYards,expectedMatchupYards:ref.passYards.matchupYards,
    estimatedPassPlays:ref.passYards.expectedAttempts,offenseNetYpa:ref.passYards.offenseNetYpa,
    opponentAllowedNetYpa:ref.passYards.opponentAllowedNetYpa}];
  })):null;
  margins.sort((a,b)=>a-b);totals.sort((a,b)=>a-b);
  homeScores.sort((a,b)=>a-b);awayScores.sort((a,b)=>a-b);
  const noVig={};for(const [a,b] of [['homeML','awayML'],['homeATS','awayATS'],['over','under']]){
   const x=market.prices[a],y=market.prices[b];
   const sum=x&&y?x.implied+y.implied:0;
   if(sum){noVig[a]=x.implied/sum;noVig[b]=y.implied/sum;}
  }
  const simulationMethod=possession?`${count.toLocaleString('en-US')} complete possession and player-rotation simulations`:`${count.toLocaleString('en-US')} historical score bootstrap outcomes`;
  const markets=keys.filter(key=>(!key.endsWith('ATS')||market.homeSpread!==null)&&(!['over','under'].includes(key)||market.total!==null)).map(key=>{
   const c=counts[key],price=market.prices[key],win=c.win/count,loss=c.loss/count,push=c.push/count;
   const breakeven=price?price.implied*(1-push):null;
   const ev=price?win*(price.decimal-1)-loss:null;
   const fair=fairAmerican(win,loss);
   const modelEdge=breakeven===null?null:win-breakeven;
   const label=key==='homeML'?game.home+' moneyline':key==='awayML'?game.away+' moneyline':
    key==='homeATS'?game.home+' '+(market.homeSpread>0?'+':'')+market.homeSpread:
    key==='awayATS'?game.away+' '+(-market.homeSpread>0?'+':'')+(-market.homeSpread):
    key==='over'?'Over '+market.total:'Under '+market.total;
   const adequatelySampled=game.sample.homeGames>=5&&game.sample.awayGames>=5&&game.sample.residualGames>= (game.sport==='NFL'?100:35);
   // The current repository has no validated home-perspective ATS holdout
   // results (historical coverage is zero). Keep displaying the simulated
   // comparison, but never promote a spread side to a research lean from it.
   const atsBacktestVerified=game.atsBacktestVerified===true;
   const trustRequired=game.sport==='NFL';
   const sourceStale=trustRequired&&(!game.feedGeneratedAt||!Number.isFinite(Date.parse(game.feedGeneratedAt))||Date.now()-Date.parse(game.feedGeneratedAt)>24*3600000);
   const nbaReady=!game.rotationFallback&&(!game.possessionModel||!game.possessionModel.uncertain.length&&!game.possessionModel.warnings.length&&Date.now()-Date.parse(game.possessionModel.inputTimes.injuries)<=12*3600000);
   const sourceReady=(!trustRequired||game.trust?.source_status==='RECONCILED'&&!sourceStale)&&nbaReady;
   const lineupMismatch=trustRequired&&Object.values(game.trust?.qb_context||{}).some(x=>x.status==='RETURNING_STARTER_SAMPLE_MISMATCH');
   const calibrated=!game.rotationFallback&&(game.possessionModel?game.possessionModel.calibrationVerified===true:!trustRequired||game.trust?.calibration_status==='VERIFIED');
   const eligible=sourceReady&&!lineupMismatch&&calibrated&&adequatelySampled&&price&&price.american>=-200&&ev>=.05&&modelEdge>=.025&&
    (!key.endsWith('ATS')||atsBacktestVerified);
   const signal=game.rotationFallback?'PASS · TEAM-SCORE BASELINE ONLY':price===null?'NO ODDS ENTERED':
    game.possessionModel&&!calibrated?'PASS · CANDIDATE MODEL NOT VALIDATED':
    game.possessionModel&&!nbaReady?'PASS · ROTATION AVAILABILITY UNCERTAIN':
    key.endsWith('ATS')&&!atsBacktestVerified?'PASS · ATS NOT BACKTESTED':
    !sourceReady?'PASS · SOURCE UNVERIFIED OR STALE':
    lineupMismatch?'PASS · QB CHANGE NOT VALIDATED':
    price.american< -200?'PASS · PRICE WORSE THAN -200':
    !adequatelySampled?'PASS · LIMITED HISTORY':
    !calibrated?'PASS · MODEL NOT VALIDATED':
    eligible?'RESEARCH LEAN · UNVALIDATED':
    'PASS · NO CLEAR MODEL VALUE';
   return {key,label,win,loss,push,price:price?.american??null,implied:price?.implied??null,
    breakEven:breakeven,noVig:noVig[key]??null,modelEdge,ev,fair,signal,eligible};
  });
  // Every market must reconcile with the exact same score outcomes. Fail closed.
  const reconciles=(a,b)=>!counts[a].win&&!counts[a].loss&&!counts[a].push||
    counts[a].win===counts[b].loss&&counts[a].loss===counts[b].win&&counts[a].push===counts[b].push;
  const audit={
   draws:count,
   winLossConservation:homeWin+awayWin+ties===count,
   moneylineSymmetry:reconciles('homeML','awayML'),
   spreadSymmetry:market.homeSpread===null||reconciles('homeATS','awayATS'),
   totalSymmetry:market.total===null||reconciles('over','under'),
   finiteScores:Number.isFinite(homePoints)&&Number.isFinite(awayPoints),
   playerScoreConservation:!possession||[[game.home,homePoints/count],[game.away,awayPoints/count]].every(([team,score])=>Math.abs(possession.players.filter(p=>p.team===team).reduce((sum,p)=>sum+p.points,0)-score)<1e-7),
   playerMinuteConservation:!possession||[game.home,game.away].every(team=>Math.abs(possession.players.filter(p=>p.team===team).reduce((sum,p)=>sum+p.minutes,0)-(240+25*possession.overtimePeriods))<1e-6),
   calibrationVerified:!game.rotationFallback&&(game.possessionModel?game.possessionModel.calibrationVerified===true:game.trust?.calibration_status==='VERIFIED'),
   historicalValidationRequired:true
  };
  audit.passed=audit.winLossConservation&&audit.moneylineSymmetry&&audit.spreadSymmetry&&audit.totalSymmetry&&audit.finiteScores&&audit.playerScoreConservation&&audit.playerMinuteConservation;
  if(!audit.passed)throw Error('Simulation integrity check failed; predictions withheld');
  const candidates=markets.filter(m=>m.eligible).sort((a,b)=>b.ev-a.ev);
  return {scoreBins,gameCandidate:game.gameCandidate||null,rushing,passing,possession:possession?{context:game.possessionModel.context,strengthAnchor:game.possessionModel.strengthAnchor||null,availabilityScenarios:possession.availabilityScenarios||null,model:game.possessionModel.strengthAnchor?.version||possession.model,players:possession.players,overtimeRate:possession.overtimeRate,overtimePeriods:possession.overtimePeriods,blowoutRate:possession.blowoutRate,legs:possession.legs,jointHitRate:possession.jointHitRate,pairHitRates:possession.pairHitRates,pace:game.possessionModel.pace,uncertain:game.possessionModel.uncertain,rotation:game.possessionModel.teams,baseline:game.baseline}:null,rotationFallback:game.rotationFallback||null,sport:game.sport,home:game.home,away:game.away,runCount:count,detailedGameCount:detailedCount,simulationMethod,seed,modelStatus:'RESEARCH ONLY · NOT CALIBRATED',
   projection:{home:possession?round(homePoints/count):game.projectedHome,away:possession?round(awayPoints/count):game.projectedAway,margin:round(possession?(homePoints-awayPoints)/count:game.projectedHome-game.projectedAway),total:round(possession?(homePoints+awayPoints)/count:game.projectedHome+game.projectedAway)},
   simulated:{home:round(homePoints/count),away:round(awayPoints/count),homeWin:homeWin/count,awayWin:awayWin/count,tie:ties/count,
    margin:{p10:quantile(margins,.1),p25:quantile(margins,.25),median:quantile(margins,.5),p75:quantile(margins,.75),p90:quantile(margins,.9)},
    total:{p10:quantile(totals,.1),p25:quantile(totals,.25),median:quantile(totals,.5),p75:quantile(totals,.75),p90:quantile(totals,.9)},
    homePoints:{p10:quantile(homeScores,.1),p90:quantile(homeScores,.9)},
    awayPoints:{p10:quantile(awayScores,.1),p90:quantile(awayScores,.9)}},
   market:{homeSpread:market.homeSpread,total:market.total},
   markets,audit,candidates:candidates.map(x=>x.key),sample:game.sample,method:game.method,warning:game.warning,
   verification:'No bet is verified: model calibration, real execution prices, injuries and lineups are not independently confirmed. NFL matchup yardage/score coupling and event-rate weights are bounded research assumptions, not fitted drive-level coefficients. 100,000 draws reduce simulation noise, not underlying model error.'};
 }
 // Walk-forward evaluation: each historical prediction sees ONLY earlier games.
 // Baseline-only mode intentionally excludes unavailable historical injury snapshots.
 function backtestNBA(feed,{minHistory=40,maxGames=120,draws=1000}={}){
  const completed=(feed?.games||[]).map(g=>({raw:g,score:gamePoints(g)})).filter(x=>x.score).sort((a,b)=>a.score.time-b.score.time);
  const rows=[],skipped={insufficientHistory:0,other:0};
  for(let i=minHistory;i<completed.length;i++){
   const actual=completed[i].score,earlier=completed.slice(0,i).map(x=>x.raw);
   if(rows.length>=maxGames)break;
   try{
    const model=nbaGame({id:'walkforward-'+i,home:actual.home,away:actual.away,date:actual.date},{games:earlier});
    const result=simulate(model,{},draws,6472026+i);
    const outcome=actual.homePoints>actual.awayPoints?1:0,p=result.simulated.homeWin;
    // Benchmark: fixed 50% coin flip. Avoid claiming model skill without beating it.
    const benchmarkBrier=(.5-outcome)**2;
    rows.push({date:actual.date,home:actual.home,away:actual.away,probability:p,outcome,projectedHome:result.simulated.home,projectedAway:result.simulated.away,actualHome:actual.homePoints,actualAway:actual.awayPoints,brier:(p-outcome)**2,benchmarkBrier,scoreMAE:(Math.abs(result.simulated.home-actual.homePoints)+Math.abs(result.simulated.away-actual.awayPoints))/2});
   }catch(e){if(/Insufficient/.test(String(e.message)))skipped.insufficientHistory++;else skipped.other++;}
  }
  const bins=[{low:0,high:.2},{low:.2,high:.4},{low:.4,high:.6},{low:.6,high:.8},{low:.8,high:1.000001}].map(b=>{const sample=rows.filter(r=>r.probability>=b.low&&r.probability<b.high);return {range:[b.low,b.high>1?1:b.high],games:sample.length,predicted:sample.length?round(mean(sample.map(r=>r.probability))*100)/100:null,observed:sample.length?round(mean(sample.map(r=>r.outcome))*100)/100:null};});
  return {method:'Walk-forward NBA score baseline only; no historical injury snapshots or sportsbook prices. NOT a validated live possession model.',games:rows.length,brier:rows.length?mean(rows.map(r=>r.brier)):null,benchmarkBrier:rows.length?mean(rows.map(r=>r.benchmarkBrier)):null,beatsCoinFlip:rows.length>=50?mean(rows.map(r=>r.brier))<mean(rows.map(r=>r.benchmarkBrier)):null,scoreMAE:rows.length?mean(rows.map(r=>r.scoreMAE)):null,calibration:bins,skipped,rows};
 }
 return {opponentFallback,opponentScoreFit,fallbackProjected,quote,nflGame,nbaGame,completeNBA,gamePoints,marketInput,simulate,backtestNBA};
});





