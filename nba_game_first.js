/* Shared-outcome NBA matchup research; prices never change the simulation. */
(function(root,factory){const api=factory(typeof module==='object'&&module.exports?require('./nba_possession_engine.js'):root.CookNBAPossessions,typeof module==='object'&&module.exports?require('./nba_matchup_discovery.js'):root.CookNBAMatchups,typeof module==='object'&&module.exports?require('./nba_prop_lines.js'):root.CookNBAPropLines);if(typeof module==='object'&&module.exports)module.exports=api;root.CookNBAGameFirst=api;})(typeof globalThis!=='undefined'?globalThis:this,function(possessions,matchups,propLines){
'use strict';
const BOARD_RUNS=2000;
const markets=['points','rebounds','assists','threes','steals','blocks','Steals + Blocks','Points + Rebounds','Points + Assists','Rebounds + Assists','PRA'];
const fields=m=>({'Points + Rebounds':['points','rebounds'],'Points + Assists':['points','assists'],'Rebounds + Assists':['rebounds','assists'],PRA:['points','rebounds','assists'],'Steals + Blocks':['steals','blocks']}[m]||[m]);
const canonical=m=>({'Points + Rebounds':'pr','Points + Assists':'pa','Rebounds + Assists':'ra',PRA:'pra','Steals + Blocks':'stocks'}[m]||m);
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x)),mean=a=>a.reduce((s,x)=>s+x,0)/Math.max(1,a.length);
const hits=(row,x,line)=>row.side==='under'?x<line:x>line;
function supportedRole(role,playerId,team){return !!role&&role.eligible===true&&role.roleStatus==='SUPPORTED'&&['NOT LISTED','ACTIVE','AVAILABLE','PROBABLE'].includes(String(role.status||'').toUpperCase())&&String(role.playerId)===String(playerId)&&role.team===team&&Number.isInteger(role.historyGames)&&role.historyGames>=5&&Number.isFinite(role.projectedMinutes)&&Number.isFinite(role.minutesLow)&&Number.isFinite(role.minutesHigh)&&role.minutesLow>=20&&role.minutesHigh<=48&&role.minutesHigh>=role.minutesLow&&role.minutesHigh-role.minutesLow<=6&&role.projectedMinutes>=role.minutesLow-.01&&role.projectedMinutes<=role.minutesHigh+.01&&Array.isArray(role.holdReasons)&&!role.holdReasons.length;}
// Exact order statistics from frequencies, preserving sample order for SGP
// correlations. NBA count outcomes have few unique values even at 100k draws.
function empiricalDistribution(values){
 const counts=new Map();
 for(const value of values)counts.set(value,(counts.get(value)||0)+1);
 const ordered=[...counts.keys()].sort((a,b)=>a-b);
 const at=rank=>{let cumulative=0;for(const value of ordered){cumulative+=counts.get(value);if(rank<cumulative)return value;}return ordered[ordered.length-1];};
 const quantile=q=>{const i=(values.length-1)*q,lo=Math.floor(i),hi=Math.ceil(i),lower=at(lo);return lower+(at(hi)-lower)*(i-lo);};
 return {median:quantile(.5),p10:quantile(.1),p90:quantile(.9),sampleCount:values.length};
}
function chance(row,line){if(!Number.isFinite(line)||line<.5||!row.samples?.length)return null;let wins=0;for(let i=0;i<row.samples.length;i++)if(i in row.samples&&hits(row,row.samples[i],line))wins++;return wins/row.samples.length;}
// Optional paired quotes for the identical line, book and observation.
 // Fair probability is conditional on settlement (pushes excluded).
 function marketValue(row,quote){
  if(!row?.riskEvidence||!quote||quote.line!==row.line||!quote.book||!Number.isFinite(Date.parse(quote.observedAt)))return null;
  const implied=x=>Number.isFinite(x)&&Math.abs(x)>=100?(x<0?-x/(-x+100):100/(x+100)):null;
  const over=implied(quote.over),under=implied(quote.under);
  if(over===null||under===null)return null;
  const {pushFrequency,lossFrequency}=row.riskEvidence,win=row.probability;
  if(![win,pushFrequency,lossFrequency].every(x=>Number.isFinite(x)&&x>=0&&x<=1)||Math.abs(win+pushFrequency+lossFrequency-1)>1e-8||win+lossFrequency<=0)return null;
  const fair=over/(over+under),conditionalWin=win/(win+lossFrequency),isUnder=row.side==='under',sideFair=isUnder?1-fair:fair,price=isUnder?quote.under:quote.over,profit=price<0?100/-price:price/100;
  return {book:quote.book,observedAt:quote.observedAt,line:quote.line,overOdds:quote.over,underOdds:quote.under,noVigOver:fair,noVigSide:sideFair,overround:over+under-1,conditionalWin,edge:conditionalWin-sideFair,expectedReturn:win*profit-lossFrequency};
 }
 // Compare observed quotes only for the same recommendation, book and line.
 // A change in the overround is distinct from a change in fair probability.
 function priceMovement(row,previous,current,asOf){
  if(!row?.key||!previous||!current||previous.key!==row.key||current.key!==row.key||
     previous.book!==current.book||!Number.isFinite(asOf))return null;
  const earlier=Date.parse(previous.observedAt),later=Date.parse(current.observedAt);
  if(!Number.isFinite(earlier)||!Number.isFinite(later)||earlier>=later||later>asOf)return null;
  const tip=Date.parse(row.game?.date);
  if(Number.isFinite(tip)&&later>=tip)return null;
  const before=marketValue(row,previous),after=marketValue(row,current);
  if(!before||!after)return null;
  return {key:row.key,book:after.book,line:row.line,from:before.observedAt,to:after.observedAt,
   elapsedMinutes:(later-earlier)/60000,overOddsBefore:before.overOdds,overOddsAfter:after.overOdds,
   underOddsBefore:before.underOdds,underOddsAfter:after.underOdds,
   overroundChange:after.overround-before.overround,noVigOverChange:after.noVigOver-before.noVigOver,
   currentQuoteAgeMinutes:(asOf-later)/60000};
 }
 function candidate(row,excluded=[],lines={},options={}){
 if(row)row={...row,side:String(row.side||'over').toLowerCase()};
 if(row?.matchupRating?.side&&row.matchupRating.side!==row.side)return null;
 if(!row||row.mainResearch===true&&options.mainOnly!==true)return null;
 // Reject unsupported scores before touching large outcome arrays.
 const matchupQuality=row.matchupRating?.score;if(!Number.isFinite(matchupQuality)||matchupQuality<propLines.minimumScore(row.market,row.side)||matchupQuality>100)return null;
 if(row?.roleEvidence&&!supportedRole(row.roleEvidence,row.playerId,row.team))return null;
 if(!row||!propLines.recommendationAllowed(row.market,row.side)||row.side==='under'&&(options.includeUnderResearch===false||!(options.mainOnly?propLines.mainResearchSupported(row):propLines.underEvidence(row)))||excluded.includes(row.market)||row.reviewRequired||row.eligible!==true||!(Number(row.matchupGames)>=3)||!Number.isFinite(row.forecast)||row.forecast<0||!Array.isArray(row.samples)||!row.samples.length||!row.samples.every(x=>Number.isFinite(x)&&x>=0)||!Number.isFinite(row.matchupBoost))return null;
 // A negative defensive/projection boost is already priced into the forecast; only non-finite boosts are invalid.
 const minimum=row.side==='under'?0:({points:8,rebounds:3,assists:3,threes:1,steals:.2,blocks:.2,stocks:.3,ra:5}[canonical(row.market)]??10);if(row.forecast<minimum)return null;
 const lineSamples=row.roleEvidence?.selectionSamples?.[canonical(row.market)]||row.selectionSamples||row.samples;
 if(options.mainOnly===true){
  if(!propLines.mainResearchSupported(row)||!supportedRole(row.roleEvidence,row.playerId,row.team)||!Array.isArray(lineSamples)||lineSamples.length<propLines.MIN_SAMPLES||Array.from(lineSamples).some(x=>!Number.isFinite(x)||x<0))return null;
  return {...row,line:null,probability:null,lineConfidence:null,score:matchupQuality,matchupQuality,researchOnly:true,selectedLineEvidence:null,defaultLineEvidence:null,riskEvidence:{}};
 }
 const target=row.selectedLineEvidence||propLines?.select?.({market:canonical(row.market),samples:lineSamples,sampleKind:row.roleEvidence?.sampleKind||'simulation_outcomes',side:row.side});
 const override=lines[row.key];if(target?.side&&target.side!==row.side)return null;if(override===undefined&&target?.available!==true)return null;
 // A history-selected default must also survive the independent game simulation.
 // Do not lower the conventional floor or manufacture a higher matchup score.
 let chosen=target;
 if(override===undefined&&row.roleEvidence&&chance(row,target.line)<.5){
  const historical=propLines.ladder({market:canonical(row.market),samples:lineSamples,sampleKind:row.roleEvidence.sampleKind,side:row.side});
  const supported=historical.filter(x=>(row.side==='under'?x.line>=target.line:x.line<=target.line)&&x.frequency>=.5).map(x=>({history:x,sim:propLines.evaluateSide(row.samples,x.line,row.side)})).filter(x=>x.sim.available&&x.sim.winFrequency>=.5);
  supported.sort((a,b)=>Math.abs(a.sim.winFrequency-propLines.TARGET)-Math.abs(b.sim.winFrequency-propLines.TARGET)||(row.side==='under'?a.history.line-b.history.line:b.history.line-a.history.line));
  if(!supported.length)return null;
  const best=supported[0];
  chosen={...best.history,reason:'Conventional alternate supported by both role history and independent simulated outcomes; book availability unverified.',simulationFrequency:best.sim.winFrequency,simulationSampleCount:best.sim.count,originalHistoryLine:target.line};
 }
 const line=override===undefined?chosen.line:override;
 const probability=chance(row,line);if(probability===null||probability===0)return null;

 const lineConfidence=Math.round(clamp(probability*100,0,100));
 const score=matchupQuality; // Matchup-only research rank: never use odds, value, or chosen line.
 const settlement=override===undefined?null:propLines.evaluateSide(row.samples,line,row.side);if(settlement&&!settlement.available)return null;
 const exact=override===undefined?chosen:{...settlement,market:canonical(row.market),line,milestone:Number.isInteger(line+.5)?line+.5:null,frequency:probability,sampleCount:row.samples.length,sampleKind:'simulation_outcomes',policy:row.side==='under'?'manual-exact-under-v1':'manual-exact-over-v1',settlement:row.side==='under'?'strict_under':'strict_over',side:row.side,offered:false,calibrated:false};
 const pushFrequency=row.samples.reduce((n,x)=>n+Number(x===line),0)/row.samples.length;
 const riskEvidence={overFrequency:probability,pushFrequency,lossFrequency:Math.max(0,1-probability-pushFrequency),nonWinFrequency:1-probability,medianMargin:Number.isFinite(row.median)?(row.side==='under'?line-row.median:row.median-line):null,lowerTailMargin:row.side==='under'?(Number.isFinite(row.distribution?.p90)?line-row.distribution.p90:null):(Number.isFinite(row.distribution?.p10)?row.distribution.p10-line:null),minutesCV:row.volumeEvidence?.minutesCV??null,reviewReasons:row.reviewReasons||[],pricingVerified:false};
 // Descriptive risk flags are not calibrated trap predictions or rating bonuses.
 const trapFlags=[];
 const belowReference=Number.isFinite(target?.line)&&line<target.line;
 const easierReference=Number.isFinite(target?.line)&&(row.side==='under'?line>target.line:belowReference);
 if(easierReference)trapFlags.push({code:row.side==='under'?'HIGHER_THAN_RESEARCH_LINE':'LOWER_THAN_RESEARCH_LINE',detail:'Selected line is easier than the independently selected research line; higher frequency alone does not establish value.'});
 if(Number.isFinite(riskEvidence.lowerTailMargin)&&riskEvidence.lowerTailMargin<=0)trapFlags.push({code:'DOWNSIDE_EXPOSURE',detail:'The simulated '+(row.side==='under'?'90th':'10th')+' percentile does not clear this line.'});
 if(Number.isFinite(riskEvidence.minutesCV)&&riskEvidence.minutesCV>=.20)trapFlags.push({code:'VARIABLE_MINUTES',detail:'Recent minutes standard deviation is at least 20% of the mean.'});
 if(row.roleEvidence&&Number.isFinite(row.roleEvidence.minutesHigh)&&Number.isFinite(row.roleEvidence.minutesLow)&&row.roleEvidence.minutesHigh-row.roleEvidence.minutesLow>=4)trapFlags.push({code:'ROLE_RANGE',detail:'Supported rotation scenarios span at least four minutes.'});
 if(easierReference&&probability>=.8)trapFlags.push({code:'HIGH_FREQUENCY_UNPRICED',detail:'Easier alternate has high simulated frequency, but its actual price and edge remain unknown.'});
 const trapEvidence={flags:trapFlags,referenceLine:Number.isFinite(target?.line)?target.line:null,belowReference,easierReference,pricingStatus:'UNPRICED',calibrated:false};
 const overCase=[row.reason, 'Simulated strict-'+row.side+' frequency: '+(100*probability).toFixed(1)+'%.'].filter(Boolean);
 const split=row.teammateSplit;
 if(split)overCase.push('Projection conditions opportunity rates on '+split.name+' being '+split.state+' ('+split.presentGames+' observed present / '+split.absentGames+' absent games in comparable roles); historical split is blended with the baseline, not assumed to be causal.');
 const underRisks=['Simulated loss frequency: '+(100*riskEvidence.lossFrequency).toFixed(1)+'%.'];
 if(pushFrequency>0)underRisks.push('Push frequency: '+(100*pushFrequency).toFixed(1)+'%.');
 if(riskEvidence.medianMargin!==null&&riskEvidence.medianMargin<=0)underRisks.push('Median outcome does not clear the selected line.');
 if(riskEvidence.lowerTailMargin!==null&&riskEvidence.lowerTailMargin<=0)underRisks.push((row.side==='under'?'Upper':'Lower')+'-tail simulated outcome does not clear the selected line.');
 if(riskEvidence.minutesCV!==null)underRisks.push('Observed minutes coefficient of variation: '+(100*riskEvidence.minutesCV).toFixed(1)+'%.');
 if(split)underRisks.push('Teammate-specific split has limited observations and may reflect other lineup or opponent changes.');
 underRisks.push(...riskEvidence.reviewReasons,'Sportsbook price not verified; matchup rating alone does not establish value.');
 return {...row,overCase,underRisks,riskEvidence,trapEvidence,line,side:row.side||'over',probability,researchOnly:true,matchupQuality,lineConfidence,score,linePolicy:exact.policy,selectedLineEvidence:exact,defaultLineEvidence:target};
}
function build(rows,options={}){
 const excluded=options.excludedMarkets||[],max=clamp(Math.trunc(Number(options.maxLegs)||5),1,5);
 const minScore=Number.isFinite(Number(options.minScore))?clamp(Number(options.minScore),80,100):80;
 const rank=(a,b)=>b.score-a.score||b.matchupBoost-a.matchupBoost||a.key.localeCompare(b.key);
 const ranked=(rows||[]).map(raw=>{
  const original=candidate(raw,excluded,options.lines||{},options);
  if(!original||options.mainOnly||!options.competitivePrimary)return original;
  if(Object.prototype.hasOwnProperty.call(options.lines||{},raw.key))return {...original,primaryLineKind:'manual'};
  const competitive=propLines.competitive(original);
  if(!competitive||competitive.line<propLines.minimum(original.market)-.5)return {...original,primaryLineKind:'alternate_only'};
  const primary=candidate(raw,excluded,{[raw.key]:competitive.line},options);
  if(!primary)return {...original,primaryLineKind:'alternate_only'};
  return {...primary,primaryLineKind:'competitive',linePolicy:competitive.policy,selectedLineEvidence:{...competitive,available:true,offered:false},saferAlternate:(original.side==='under'?original.line>primary.line:original.line<primary.line)&&original.probability>primary.probability?{line:original.line,frequency:original.probability}:null};
 }).filter(r=>r&&r.score>=minScore).sort(rank);
 // A conservative milestone is not a competitive primary recommendation.
 // Keep it visible for explicit research; never silently promote it.
 if(options.mainOnly)return {picks:[],qualifying:ranked,bestSingle:null,topThree:[],minScore,correlations:[],jointHitRate:null,excludedMarkets:excluded,disclaimer:'Matchup research only until the exact Hard Rock main quote is evaluated.'};
 const primaryRanked=options.competitivePrimary?ranked.filter(r=>r.primaryLineKind==='competitive'):ranked;
 const picks=[],seen=new Set(),correlations=[],acceptedMasks=[];let wins=null;
 for(const row of primaryRanked){
  if(seen.has(String(row.playerId)))continue;
  if(picks.length&&row.gameId!==picks[0].gameId)continue;
  if(picks.length&&(row.outcomeSetId||picks[0].outcomeSetId)&&row.outcomeSetId!==picks[0].outcomeSetId)continue;
  // One compact mask per accepted leg, preserving the same draw indices.
  if(wins&&row.samples.length!==wins.length)continue;
  const hit=Uint8Array.from(row.samples,x=>Number(hits(row,x,row.line)));
  let conflicts=false;const pairs=[];
  for(let j=0;j<picks.length;j++){
   const prior=picks[j],mask=acceptedMasks[j];let count=0;
   for(let i=0;i<hit.length;i++)count+=hit[i]&mask[i];
   const joint=count/hit.length,ratio=joint/Math.max(.001,row.probability*prior.probability);
   if(ratio<.8){conflicts=true;break}
   pairs.push({a:prior.key,b:row.key,joint});
  }
  if(conflicts)continue;
  correlations.push(...pairs);
  if(wins){for(let i=0;i<wins.length;i++)wins[i]&=hit[i];}
  else wins=hit.slice();
  acceptedMasks.push(hit);seen.add(String(row.playerId));picks.push(row);if(picks.length>=max)break;
 }
 const unique=new Set(),topThree=primaryRanked.filter(r=>!unique.has(r.playerId)&&unique.add(r.playerId)).slice(0,3);
 return {picks,qualifying:ranked,bestSingle:primaryRanked[0]||null,topThree,minScore,correlations,jointHitRate:wins?mean(wins):null,excludedMarkets:excluded,disclaimer:'Experimental simulation frequencies, not calibrated win probabilities or verified sportsbook edges. Ticket frequency is counted from shared game outcomes, never multiplied from individual percentages. Fewer legs are shown when evidence or compatibility is insufficient.'};
}
function analyze(game,feed,injuries,rosters,context,now=Date.now(),options={}){
 try{
  const model=possessions.build(game,feed,injuries,rosters,now,{context,propRecentRates:true,propLongRunRates:true,propRecentWorkloadWithAbsences:true});
  const simulation=possessions.draws(model,options.count||1000,6472026,{collectPlayerOutcomes:true,collectPlayerMinutes:options.includeAlignedParticipation===true,playerWorkloadVariation:true,onProgress:options.onProgress});
  const outcomeSetId=[simulation.model,game.id,now,options.count||1000,6472026,JSON.stringify(model.inputTimes),context?.generated_at||''].join('|');
  const positional=matchups.analyze(game,feed,rosters,injuries,now,{model,simulation,context,reuseHistory:true,includeResearchCandidates:true,mainOnly:options.mainOnly===true,includeUnderResearch:options.includeUnderResearch!==false});
  const ratings=new Map((positional.researchCandidates||positional.candidates).map(r=>[r.playerId+'|'+r.market+'|'+(r.side||'over'),r]));
  const rows=[],playerReviews=new Map();
  for(const team of [game.away,game.home]){
   const own=model.teams[team],opponent=team===game.home?game.away:game.home,def=model.teams[opponent];
   for(const player of own.players){
    if(player.starting!==true||own.starterFirst!==true||player.pending||player.sample<3||own.minutes[player.id]<20)continue;
    const projected=simulation.players.find(p=>p.id===player.id),samples=simulation.playerOutcomes[player.id];
    const historical=player.statHistory||[],minuteSample=historical.slice(0,5).map(x=>x.minutes).sort((a,b)=>a-b),minuteUpper=minuteSample.length?Math.max(player.baseline+2,minuteSample[Math.floor((minuteSample.length-1)*.9)]+1):player.baseline;
    const minuteReview=own.minutes[player.id]>minuteUpper&&player.sample<10;
    const shotShare=own.minutes[player.id]*player.fga/Math.max(.001,own.players.reduce((s,p)=>s+own.minutes[p.id]*p.fga,0));
    const paceBoost=model.pace/model.league.pace-1,minuteBoost=own.minutes[player.id]/Math.max(1,player.baseline)-1;
    const shooting=(1-player.tpa/Math.max(.001,player.fga))*def.twoDefense+player.tpa/Math.max(.001,player.fga)*def.threeDefense;
    const reboundBoost=(model.league.orb-def.orb)*.25,assistBoost=shooting;
    const boosts={points:shooting*2,rebounds:reboundBoost,assists:assistBoost,threes:def.threeDefense*2,steals:(def.turnover-.13)*.25,blocks:0};
    // Describe observed workload separately from scoring efficiency; no rating bonus.
    const workload=historical.slice(0,10).map(x=>x.minutes).filter(x=>Number.isFinite(x)&&x>0);
    const workloadMean=workload.length?mean(workload):null;
    const workloadSD=workload.length>=3?Math.sqrt(mean(workload.map(x=>(x-workloadMean)**2))):null;
    const volumeEvidence={games:workload.length,longRunRateGames:player.longRunRateGames??null,longRunRateScope:player.longRunRateScope??null,meanMinutes:workloadMean,minutesSD:workloadSD,minutesCV:workloadSD!==null&&workloadMean>0?workloadSD/workloadMean:null,starterMinutesEvidence:possessions.starterMinuteEvidence(player.starterMinuteHistory||historical),plannedMinutes:own.minutes[player.id],confirmedMinutesCap:player.minutesLimit??null,projectedMinutes:projected?.minutes??null,regulationMinutes:projected?.regulationMinutes??null,overtimeMinutes:projected?.overtimeMinutes??null,fieldGoalAttemptsPer36:player.fga*36,freeThrowAttemptsPer36:player.fta*36,assistsPer36:player.ast*36,offensiveReboundsPer36:player.orb*36,defensiveReboundsPer36:player.drb*36};
    const efficiencyEvidence={twoPointRate:player.two,threePointRate:player.three,freeThrowRate:player.ft,basis:'Historical shooting efficiency with league shrinkage; not a projected hit rate'};
    const marketOutcomes=new Map(),marketDistributions=new Map();
    // Each component is immutable within this analysis. Validate it once,
    // rather than re-scanning 100k draws for every combination and direction.
    const validComponents=new Set();
    if(projected&&samples)for(const k of new Set(markets.flatMap(fields))){
     if(Number.isFinite(projected[k])&&Array.isArray(samples[k])&&samples[k].length>0&&samples[k].every(Number.isFinite))validComponents.add(k);
    }
    for(const market of markets)for(const side of ['over','under']){
     // Deep user-facing prop scans may omit non-recommendable rows. The
     // default remains the full diagnostic view, including both directions.
     // Simulation and matchup discovery above are identical in either mode.
     if(options.recommendationRowsOnly===true&&!propLines.recommendationAllowed(market,side)&&!(options.includeUnderResearch===true&&side==='under'&&propLines.selectionMarket(market)))continue;
     const ks=fields(market);if(!ks.every(k=>validComponents.has(k)&&samples[k].length===samples[ks[0]].length))continue;const forecast=ks.reduce((s,k)=>s+projected[k],0),defense=mean(ks.map(k=>boosts[k]));
     const boost=(side==='under'?-defense:defense)+.35*paceBoost+.35*clamp(minuteBoost,-.2,.2);
     const recorded=historical.filter(x=>ks.every(k=>Number.isFinite(x[k]))).map(x=>ks.reduce((s,k)=>s+x[k],0)),baseline=mean(recorded),observedMax=recorded.length?Math.max(...recorded):null;
     const reviewReasons=[];if(minuteReview)reviewReasons.push('Rotation estimate '+own.minutes[player.id].toFixed(1)+' MIN exceeds the recent workload bound '+minuteUpper.toFixed(1)+' MIN in a limited '+player.sample+'-game sample');if(observedMax!==null&&forecast>observedMax&&player.sample<10)reviewReasons.push('Forecast exceeds every observed '+market+' result in the limited prior sample');
     if(minuteReview)playerReviews.set(player.id,[reviewReasons[0]]);
     // OVER and UNDER research share the identical outcome array. Keep one
     // combination per market; a direction never changes a simulated result.
     if(!marketOutcomes.has(market))marketOutcomes.set(market,ks.length===1?samples[ks[0]]:samples[ks[0]].map((_,i)=>ks.reduce((s,k)=>s+samples[k][i],0)));
     const values=marketOutcomes.get(market);
     // Cache empirical quantiles per market; both directions use the same draws.
     if(!marketDistributions.has(market)){
      marketDistributions.set(market,empiricalDistribution(values));
     }
     const distribution=marketDistributions.get(market);
     const reason='Prior sample average '+baseline.toFixed(1)+' '+market+' ('+recorded.length+' games); simulated '+forecast.toFixed(1)+'. '+player.name+' vs '+opponent+': '+projected.minutes.toFixed(1)+' simulated minutes on average ('+player.baseline.toFixed(1)+' recent baseline), '+(100*shotShare).toFixed(1)+'% of projected team field-goal attempts. '+
      ks.map(k=>k==='threes'?'Three-point opportunity: '+(player.tpa*36).toFixed(1)+' attempts per 36 observed minutes; opponent three-point defense delta '+(100*def.threeDefense).toFixed(1)+' percentage points. ':k==='rebounds'?'Rebound role: '+(player.orb*36).toFixed(1)+' offensive / '+(player.drb*36).toFixed(1)+' defensive boards per 36 observed minutes; opponent offensive-rebound rate '+(100*def.orb).toFixed(1)+'%. ':k==='steals'?'Steal activity: '+(Number(player.stl)*36).toFixed(1)+' recorded steals per 36 minutes when available; opponent turnover context is descriptive. ':k==='blocks'?'Block activity: '+(Number(player.blk)*36).toFixed(1)+' recorded blocks per 36 minutes when available; player shots contested are not verified. ':k==='assists'?'Creation role: '+(player.ast*36).toFixed(1)+' assists per 36 observed minutes; teammate shooting and opponent defense share the same simulation. ':'Player shooting mix: '+(100*(1-player.tpa/Math.max(.001,player.fga))).toFixed(0)+'% two-point attempts; opponent two-point defense delta '+(100*def.twoDefense).toFixed(1)+' percentage points. ').join('')+
      'Pace '+model.pace.toFixed(1)+' vs '+model.league.pace.toFixed(1)+' league sample possessions; '+player.sample+' player games / '+def.games+' opponent games.'+(own.absent.length?' Rotation redistributed with '+own.absent.join(', ')+' absent.':'')+' '+(100*simulation.blowoutRate).toFixed(1)+'% simulated blowouts; '+(own.starterFirst?'starter-first workload is preserved rather than automatically cut.':'late-game minutes adjust in those outcomes.');
     const positionRows=ks.map(k=>ratings.get(player.id+'|'+k+'|'+side));
     const direct=ratings.get(player.id+'|'+canonical(market)+'|'+side);
     const roleEvidence=positional.roleEvidence?.players?.[String(player.id)]||direct?.roleEvidence||positionRows.find(r=>r?.roleEvidence)?.roleEvidence;
     const roleSupported=supportedRole(roleEvidence,player.id,team);
     const evidenceRows=ks.length>1?(direct?[direct]:[]):positionRows;
     const supported=evidenceRows.length>0&&evidenceRows.every(Boolean)&&roleSupported;
     if(!roleSupported)reviewReasons.push(...(roleEvidence?.holdReasons?.length?roleEvidence.holdReasons:['Supported rotation and opportunity evidence is unavailable for this player.']));
     if(!evidenceRows.length||!evidenceRows.every(Boolean))reviewReasons.push('No supported positional matchup candidate for this market; check position coverage, peer history and role-adjusted line availability.');
     // Combined props use their independently scored combined-market matchup and
     // same-draw summed outcomes. Individual components need not separately
     // pass 80 when the combined market itself has supported 80+ evidence.
     const limiting=supported?evidenceRows.reduce((lowest,r)=>r.researchScore<lowest.researchScore?r:lowest):null;
     const matchupRating=limiting?{side,score:limiting.researchScore,factors:limiting.matchupRating.factors,dual:limiting.matchupRating.dual??null,method:limiting.matchupRating.method,trendAdjustment:limiting.matchupRating.trendAdjustment,roleAdjustment:limiting.matchupRating.roleAdjustment,limitingMarket:limiting.market}:null;
     // Only real observed position allowances and player histories enter the
     // evidence card. Never substitute simulated frequencies for observed hits.
     const matchupEvidence=supported?evidenceRows.map(r=>({
      market:r.market,position:r.position,opponent:r.opponent,componentScore:r.researchScore,
      allowed:r.weakness.allowed,leagueAverage:r.weakness.leagueAverage,defenseRank:r.weakness.defenseRank,
      opponentGames:r.weakness.games,playerAverage:r.playerAverage,
      peerAverage:r.peerAverage,projectedProduction:r.projectedProduction,matchupEstimateApplied:false,peerProduction:r.peerProduction,productionBasis:r.productionBasis,playerGames:r.history.length,baseline:r.baseline,
      last5:r.last5,last10:r.last10,normalizedAllowed:r.weakness.normalizedAllowed,normalizedLeagueAverage:r.weakness.normalizedLeagueAverage,
      scheduleAdjustedAllowed:r.weakness.scheduleAdjustedAllowed,scheduleAdjustedLeagueAverage:r.weakness.scheduleAdjustedLeagueAverage,
      shrunkNormalizedAllowed:r.weakness.shrunkNormalizedAllowed,standardizedAdvantage:r.weakness.standardizedAdvantage,
      opponentStrengthAdjustedGames:r.weakness.opponentStrengthAdjustedGames,allowanceBasis:r.weakness.allowanceBasis,shrinkage:r.weakness.shrinkage
     })):[];
     const selectedLineEvidence=options.mainOnly?null:direct?.selectedLineEvidence||(roleEvidence?propLines?.select?.({market:canonical(market),samples:roleEvidence.selectionSamples?.[canonical(market)],sampleKind:roleEvidence.sampleKind,side}):null);
     rows.push({side,...(options.mainOnly&&direct?.mainResearch?{mainResearch:true}:{}),matchupRating,matchupEvidence,weakness:limiting?.weakness,roleEvidence,selectedLineEvidence,linePolicy:selectedLineEvidence?.policy,
      inputTimes:{...model.inputTimes},outcomeSetId,
      availabilitySensitivity:model.uncertain?.length?{type:'equal_weight_in_out',players:model.uncertain.slice(),probabilityValidated:false}:null,
      position:supported?limiting.position:null,key:[game.id,player.id,market,...(side==='under'?['under']:[])].join('|'),gameId:String(game.id),game,playerId:player.id,name:player.name,team,opponent,market,forecast,median:distribution.median,distribution,volumeEvidence,efficiencyEvidence,teammateSplit:player.teammateSplit??null,baseline,observedMax,reviewRequired:reviewReasons.length>0,reviewReasons,minutes:projected.minutes,matchupGames:def.games,matchupBoost:boost,samples:values,reason:reason+' '+(model.context?.tracking==='fresh'&&Object.keys(player.defenderExposure||{}).length?'Fresh defender tracking incorporated; historical exposure '+Number(player.matchupSample||0).toFixed(0)+' possessions, not a confirmed assignment.':'Individual defender tracking unavailable or stale; that adjustment is omitted.'),eligible:supported});
    }
   }
  }
  return {rows,scoreBands:positional.scoreBands||{},underWeaknesses:(positional.weaknesses||[]).filter(w=>w.side==='under'),players:simulation.players.map(p=>({...p,reviewReasons:playerReviews.get(p.id)||[]})),reviewedMarkets:rows.filter(r=>r.reviewRequired).length,model: simulation.model,generatedAt:new Date(now).toISOString(),inputTimes:model.inputTimes,context:model.context,warnings:model.warnings,pace:model.pace,blowoutRate:simulation.blowoutRate,reason:null,
   ...(options.includeAlignedParticipation===true?{playerMinutes:Object.fromEntries(Object.entries(simulation.playerOutcomes).map(([id,p])=>[id,p.minutes]))}:{}),
   ...(options.includeGameOutcomes===false?{}:{gameOutcomes:{gameId:String(game.id),outcomeSetId,home:simulation.home,away:simulation.away,homeTeam:game.home,awayTeam:game.away,date:game.date,status:game.status,inputTimes:{...model.inputTimes}}})};
 }catch(e){return {rows:[],reason:e.message,warnings:[]};}
}
// Optional usage sensitivity. Same team possessions and rotation budget;
 // only the selected player's share of supported scoring events changes.
function opportunityEvidence(row){
 const market=canonical(row?.market),role=row?.roleEvidence,weakness=row?.weakness;
 const field={points:'points',threes:'threes',rebounds:'rebounds',assists:'assists'}[market];
 if(!field||row.side!=='over'||row.eligible!==true||row.reviewRequired||
  !['PG','SG','SF','PF','C'].includes(row.position)||!supportedRole(role,row.playerId,row.team)||
  !(weakness?.games>=5)||!(weakness.standardizedAdvantage>=.8)||weakness.side!=='over')return null;
 const history=role.observedHistory||[];
 if(history.length<6||history.some(x=>!Number.isFinite(x.minutes)||x.minutes<=0||!Number.isFinite(x[field])||x[field]<0))return null;
 const recent=mean(history.slice(0,3).map(x=>x[field]/x.minutes));
 const earlier=mean(history.slice(3).map(x=>x[field]/x.minutes));
 if(earlier<=0||recent>earlier*.8)return null;
 const increase=Math.min(.2,(1-recent/earlier)*.4,weakness.standardizedAdvantage*.1);
 return {market,increase,priorPer36:36*earlier,recentPer36:36*recent};
}
function expandedOpportunity(row,line,feed,injuries,rosters,context,now){
 const evidence=opportunityEvidence(row);
 if(!evidence||!Number.isFinite(line)||line<.5||line>400)throw Error('This prop does not support an expanded-opportunity scenario.');
 const model=possessions.build(row.game,feed,injuries,rosters,now,{context,propRecentRates:true,propLongRunRates:true,propRecentWorkloadWithAbsences:true});
 if(Object.keys(model.inputTimes).some(key=>model.inputTimes[key]!==row.inputTimes?.[key]))throw Error('NBA inputs changed. Refresh the slate.');
 const player=model.teams[row.team]?.players.find(p=>String(p.id)===String(row.playerId));
 if(!player||player.pending)throw Error('The player’s active rotation is unavailable.');
 const weights={points:['fga','tpa'],threes:['fga','tpa'],assists:['ast'],rebounds:['orb','drb']}[evidence.market];
 for(const key of weights)player[key]*=1+evidence.increase;
 const draws=possessions.draws(model,row.samples.length,6472026,{collectPlayerOutcomes:true,playerWorkloadVariation:true});
 const values=draws.playerOutcomes[row.playerId]?.[evidence.market];
 if(!values||values.length!==row.samples.length)throw Error('The expanded simulation is unavailable.');
 return {line,baseline:chance(row,line),expanded:chance({...row,samples:values},line),baselineMean:mean(row.samples),expandedMean:mean(values)};
}
return {BOARD_RUNS,minimumScore:propLines.minimumScore,chance,marketValue,priceMovement,candidate,build,analyze,opportunityEvidence,expandedOpportunity,markets};
});

