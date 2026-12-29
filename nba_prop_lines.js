/* One NBA alternate-line policy. Sample frequencies are not calibrated odds. */
(function(root,factory){
 const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;
 root.CookNBAPropLines=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const POLICY='nba-balanced-alt-v1',MIN_SAMPLES=5,TARGET=.75;
 const GRIDS={
  points:[10,15,20,25,30,35,40,45,50,55,60,65,70,75,80],
  rebounds:[4,5,6,8,10,12,15,18,20,25,30],
  assists:[3,4,5,6,8,10,12,15,18,20],
  threes:[1,2,3,4,5,6,7,8,10,12],
  steals:[1,2,3,4,5,6,7,8],
  blocks:[1,2,3,4,5,6,7,8],
  stocks:[1,2,3,4,5,6,7,8,9,10],
  pr:[10,15,20,25,30,35,40,45,50,55,60,65,70,80,90,100],
  pa:[10,15,20,25,30,35,40,45,50,55,60,65,70,80,90,100],
  ra:[5,8,10,12,15,18,20,25,30,35,40,45,50],
  pra:[15,20,25,30,35,40,45,50,55,60,65,70,75,80,90,100,110,120]
 };
 const finite=value=>typeof value==='number'&&Number.isFinite(value);
 function validNumbers(values,min,max){
  if(!Array.isArray(values))return false;
  // Iteration visits sparse slots as undefined; Array.some/every skip them.
  for(const value of values)if(!finite(value)||value<min||value>max)return false;
  return true;
 }
 function canonical(market){
  const key=String(market??'').toLowerCase().replace(/[^a-z]/g,'');
  return ({points:'points',rebounds:'rebounds',assists:'assists',threes:'threes',threepointers:'threes',steals:'steals',blocks:'blocks',stocks:'stocks',stealsblocks:'stocks',blockssteals:'stocks',
   pr:'pr',pointsrebounds:'pr',pa:'pa',pointsassists:'pa',ra:'ra',reboundsassists:'ra',
   pra:'pra',pointsreboundsassists:'pra'})[key]||null;
 }
 const SELECTION_MARKETS=Object.freeze(['points','rebounds','assists','pr','pa','ra','pra']);
 function selectionMarket(market){return SELECTION_MARKETS.includes(canonical(market));}
 function recommendationAllowed(market,side='over'){return ['over','under'].includes(String(side).toLowerCase())&&selectionMarket(market);}
 function underMatchupEvidence(row){return row?.side==='under'&&row.matchupRating?.side==='under'&&row.matchupRating?.method==='matchup_first_under_v1'&&qualifiesScore(row.matchupRating.score,row.market,'under')&&row.matchupRating.score===(row.score??row.researchScore??row.matchupRating.score);}
 function underEvidence(row){return underMatchupEvidence(row)&&row.selectedLineEvidence?.side==='under'&&row.selectedLineEvidence?.available===true;}
 function mainResearchSupported(row){return row?.mainResearch===true&&recommendationAllowed(row.market,row.side)&&qualifiesScore(row.matchupRating?.score,row.market,row.side)&&(row.side!=='under'||underMatchupEvidence(row));}
 function recommendationSupported(row){return !!row&&recommendationAllowed(row.market,row.side)&& (row.side!=='under'||underEvidence(row));}
 function researchLineIssue(market,line,frequency){
  const floor=minimum(market);
  if(floor===null||!finite(line)||line<floor-.5)return 'Research line is below the conventional market floor.';
  if(!finite(frequency)||frequency<.5)return 'Research line is below the 50% simulated frequency floor.';
  return null;
 }
 function evaluateSide(samples,line,side='over'){
  if(!['over','under'].includes(side))return {available:false,reason:'Unsupported prop direction.',count:0,wins:0,pushes:0,losses:0,winFrequency:null,pushFrequency:null,lossFrequency:null};
  const empty=reason=>({available:false,reason,count:0,wins:0,pushes:0,losses:0,winFrequency:null,pushFrequency:null,lossFrequency:null});
  if(!validNumbers(samples,0,Infinity)||!samples.length)return empty('A complete finite, nonnegative outcome sample is required.');
  if(!finite(line)||line<.5||line>400)return empty('Enter a valid strict player-prop line from 0.5 to 400.');
  let wins=0,pushes=0;for(const value of samples){if(side==='under'?value<line:value>line)wins++;else if(value===line)pushes++;}
  const count=samples.length,losses=count-wins-pushes;
  return {available:true,reason:null,count,wins,pushes,losses,winFrequency:wins/count,pushFrequency:pushes/count,lossFrequency:losses/count};
 }
 function evaluate(samples,line){return evaluateSide(samples,line,'over');}
 function ladder({market,samples,offeredLines,sampleKind='role_adjusted_history',side='over'}={}){
  const key=canonical(market);
  if(!key||!['over','under'].includes(side)||!validNumbers(samples,0,Infinity)||samples.length<MIN_SAMPLES)return [];
  const offered=offeredLines!==undefined;
  if(offered&&!validNumbers(offeredLines,.5,400))return [];
  const lines=[...new Set(offered?offeredLines:GRIDS[key].map(value=>value-.5))].sort((a,b)=>a-b);
  return lines.map(line=>{
   const result=evaluateSide(samples,line,side),milestone=Number.isInteger(line+.5)?line+.5:null;
   return {available:true,reason:null,market:key,milestone,line,frequency:result.winFrequency,
    pushFrequency:result.pushFrequency,lossFrequency:result.lossFrequency,
    sampleCount:result.count,targetFrequency:TARGET,policy:POLICY,sampleKind,offered,
    settlement:side==='under'?'strict_under':'strict_over',side,calibrated:false};
  });
 }
 function select(options={}){
  const key=canonical(options.market),offered=options.offeredLines!==undefined,side=options.side||'over';
  const empty=reason=>({available:false,reason,market:key,milestone:null,line:null,frequency:null,
   policy:POLICY,sampleKind:options.sampleKind||'role_adjusted_history',offered,targetFrequency:TARGET,calibrated:false});
  if(!key||!['over','under'].includes(side))return empty('Unsupported NBA player-prop market or side.');
  const rows=ladder(options);
  if(!rows.length)return empty(offered?'No supported actual book lines and complete outcome sample were supplied.':'At least five complete supported outcomes are required for a research alternate line.');
  // A caller can inspect an exact harder book line using evaluate(). The
  // default recommendation never goes below the conventional market floor
  // merely to manufacture a high frequency.
  const supported=rows.filter(row=>row.frequency>=.5);
  if(!supported.length)return empty('No supported line reaches the minimum research frequency without lowering the market floor.');
  supported.sort((a,b)=>{const gap=Math.abs(a.frequency-TARGET)-Math.abs(b.frequency-TARGET);return Math.abs(gap)>1e-12?gap:(side==='under'?a.line-b.line:b.line-a.line)});
  return {...supported[0],reason:offered?'Closest supported supplied book line to the 75% planning target.':'Closest conventional research line to the 75% planning target; book availability is unverified.'};
 }
 const COMPETITIVE_POLICY='nba-competitive-alt-v1';
 function competitive({market,samples,side='over'}={}){
  const key=canonical(market);
  if(!key||!['over','under'].includes(side)||!validNumbers(samples,0,Infinity)||samples.length<1000)return null;
  const ordered=[...samples].sort((a,b)=>a-b),middle=Math.floor(ordered.length/2);
  const median=ordered.length%2?ordered[middle]:(ordered[middle-1]+ordered[middle])/2;
  const radius=Math.min(4,Math.max(1.5,median*.12));
  const first=Math.max(.5,Math.ceil(median-radius-.5)+.5);
  const eligible=[];
  for(let line=first;line<=Math.min(400,median+radius);line++){
   const result=evaluateSide(samples,line,side);
   if(result.winFrequency>=.55&&result.winFrequency<=.60)eligible.push({
    ...result,line,market:key,side,median,frequency:result.winFrequency,policy:COMPETITIVE_POLICY,
    sampleCount:result.count,sampleKind:'simulation_outcomes',calibrated:false,
    breakEvenAmerican:Math.round(-100*result.winFrequency/result.lossFrequency)
   });
  }
  return eligible.sort((a,b)=>Math.abs(a.line-median)-Math.abs(b.line-median)||Math.abs(a.frequency-.575)-Math.abs(b.frequency-.575))[0]||null;
 }
 function minimumScore(market,side='over'){if(!['over','under'].includes(side))return 101;return canonical(market)?80:101;}
 function qualifiesScore(score,market,side='over'){return Number.isFinite(score)&&score>=minimumScore(market,side)&&score<=100;}
 function minimum(market){const key=canonical(market);return key?GRIDS[key][0]:null;}
 return {minimumScore,qualifiesScore,POLICY,MIN_SAMPLES,TARGET,COMPETITIVE_POLICY,competitive,canonical,SELECTION_MARKETS,selectionMarket,recommendationAllowed,underEvidence,mainResearchSupported,recommendationSupported,researchLineIssue,minimum,select,ladder,evaluate,evaluateSide};
});

