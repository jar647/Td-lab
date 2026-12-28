/* Optional published point-forecast centering for NFL drive-score draws.
 * Keeps the calibrated drive shape and every player-prop draw at its original
 * index, and shifts the final team-score arrays so each team's average equals
 * the published pregame point forecast. Research only.
 */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory();
 if(common)module.exports=api;
 root.PropShopNFLScoreCentering=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const CENTERED_MODEL_VERSION='game-first-volume-v9-centered-drive-score-model';
 const finite=value=>value===null||value===undefined||value===''?null:(Number.isFinite(Number(value))?Number(value):null);
 function baselineContext(baseline){
  if(!baseline||typeof baseline!=='object'||Array.isArray(baseline))return null;
  let home=finite(baseline.home??baseline.projectedHome??baseline.projected_home_points);
  let away=finite(baseline.away??baseline.projectedAway??baseline.projected_away_points);
  const margin=finite(baseline.margin??baseline.projected_margin_home);
  const total=finite(baseline.total??baseline.projected_total);
  if((home===null||away===null)&&margin!==null&&total!==null){home=(total+margin)/2;away=(total-margin)/2;}
  if(![home,away].every(value=>value!==null&&Number.isFinite(value)&&value>=0&&value<=100))return null;
  if(margin!==null&&Math.abs(margin-(home-away))>.2)return null;
  if(total!==null&&Math.abs(total-(home+away))>.2)return null;
  return {method:'published-point-forecast-centering-v1',home,away,margin:home-away,total:home+away,
   sourceModel:typeof baseline.model_version==='string'?baseline.model_version:null};
 }
 function centeredIntegerDraws(values,targetSum){
  const n=values.length;
  if(!n)return values;
  const rawSum=values.reduce((sum,x)=>sum+x,0);
  const shift=targetSum/n-rawSum/n;
  const rows=values.map((value,index)=>{
   const desired=Math.max(0,value+shift),base=Math.floor(desired);
   return {index,base,frac:desired-base};
  });
  const out=rows.map(row=>row.base);
  let remaining=Math.round(targetSum-out.reduce((sum,x)=>sum+x,0));
  const order=rows.map(row=>row.index).sort((a,b)=>rows[b].frac-rows[a].frac||a-b);
  while(remaining>0){
   for(const index of order){
    if(remaining<=0)break;
    out[index]++;remaining--;
   }
  }
  while(remaining<0){
   let changed=false;
   for(let i=order.length-1;i>=0&&remaining<0;i--){
    const index=order[i];
    if(out[index]>0){out[index]--;remaining++;changed=true;}
   }
   if(!changed)break;
  }
  return out;
 }
 function fnv(text){
  let hash=2166136261;
  for(let i=0;i<text.length;i++)hash=Math.imul(hash^text.charCodeAt(i),16777619);
  return (hash>>>0).toString(16);
 }
 function apply(result,baseline){
  const context=baselineContext(baseline);
  if(!context||!result||!result.finalScores)return result;
  const finalScores=result.finalScores,count=finalScores.count;
  if(!Number.isInteger(count)||!Array.isArray(finalScores.home)||!Array.isArray(finalScores.away)||
     finalScores.home.length!==count||finalScores.away.length!==count)return result;
  const homeTeam=finalScores.homeTeam,awayTeam=finalScores.awayTeam;
  if(!homeTeam||!awayTeam||homeTeam===awayTeam)return result;
  const home=centeredIntegerDraws(finalScores.home,Math.round(context.home*count));
  const away=centeredIntegerDraws(finalScores.away,Math.round(context.away*count));
  const homeMean=home.reduce((sum,x)=>sum+x,0)/count,awayMean=away.reduce((sum,x)=>sum+x,0)/count;
  const oldId=String(result.outcomeSetId||'');
  const version=String(result.modelVersion||'').replace('game-first-volume-v8-calibrated-drive-score-model',CENTERED_MODEL_VERSION)
   .replace('game-first-volume-v4-depth-chart-qb-passing-td',CENTERED_MODEL_VERSION);
  const modelVersion=version===CENTERED_MODEL_VERSION||version.startsWith(CENTERED_MODEL_VERSION)?version:CENTERED_MODEL_VERSION;
  const outcomeSetId=[modelVersion,oldId,fnv(JSON.stringify(context)+'|'+oldId)].join('|');
  const rooms=Array.isArray(result.teams)?result.teams.map(team=>team&&team.team===homeTeam?{...team,scenarioAvgPoints:Math.round(homeMean*10)/10}:
   team&&team.team===awayTeam?{...team,scenarioAvgPoints:Math.round(awayMean*10)/10}:team):result.teams;
  return {...result,modelVersion,outcomeSetId,scoreBaseline:context,
   teams:rooms,
   audit:{...result.audit,pointForecastCentering:true},
   finalScores:{...finalScores,home,away,outcomeSetId},
   ...(Array.isArray(result.playerOutcomes)?{playerOutcomes:result.playerOutcomes.map(row=>({...row,outcomeSetId}))}:{}),
   assumptions:[...(Array.isArray(result.assumptions)?result.assumptions:[]),
    'Final team score draws are centered on the published pregame point forecast for each team; draw order and player-prop outcomes are unchanged']};
 }
 return {CENTERED_MODEL_VERSION,baselineContext,centeredIntegerDraws,apply};
});
