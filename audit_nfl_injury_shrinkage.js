'use strict';
// Read-only sensitivity and limited chronological diagnostic; never writes production forecasts.
const fs=require('node:fs');
const path=require('node:path');
function audit(slate,history){
 const strengths=[8,16,32,64],mean=xs=>xs.reduce((s,x)=>s+x,0)/xs.length,shift=(raw,n,k)=>Math.max(-6,Math.min(6,raw*n/(n+k)));
 const map=new Map(history.records.map(r=>[r.game_id,r])),units=[],all=[],held={};
 for(const g of slate.games)for(const [team,inj] of Object.entries(g.model_inputs?.lineup_scenario?.injuries||{}))for(const u of inj.units){
  if(!u.applied){held[u.status]=(held[u.status]||0)+1;continue;}
  const records=[...u.absent_game_ids.map(id=>[id,true]),...u.present_game_ids.map(id=>[id,false])].flatMap(([id,absent])=>{const r=map.get(id);if(!r||![r.home,r.away].includes(team))return [];const affected=u.side==="offense"?team:r.home===team?r.away:r.home;const residual=affected===r.home?r.actual_home-r.candidate_home:r.actual_away-r.candidate_away;return Number.isFinite(residual)?[{id,absent,season:r.season,week:r.week,residual}]:[]}).sort((a,b)=>a.season-b.season||a.week-b.week);
  const tests=[];
  for(const r of records.filter(x=>x.absent)){
   const prior=records.filter(x=>x.season<r.season||x.season===r.season&&x.week<r.week),a=prior.filter(x=>x.absent),p=prior.filter(x=>!x.absent);
   if(Math.min(a.length,p.length)<3)continue;
   const raw=mean(a.map(x=>x.residual))-mean(p.map(x=>x.residual)),n=Math.min(a.length,p.length);
   const t={id:r.id,actualResidual:r.residual,priorAbsent:a.length,priorPresent:p.length,errors:{none:Math.abs(r.residual),...Object.fromEntries(strengths.map(k=>[k,Math.abs(r.residual-shift(raw,n,k))]))}};tests.push(t);all.push(t);
  }
  units.push({game:g.game_id,team,side:u.side,players:u.players,raw:u.raw_difference,absent:u.absent_games,present:u.present_games,current:u.shift,sensitivity:Object.fromEntries(strengths.map(k=>[k,Number(shift(u.raw_difference,Math.min(u.absent_games,u.present_games),k).toFixed(2))])),matchedAbsent:records.filter(x=>x.absent).length,matchedPresent:records.filter(x=>!x.absent).length,tests});
 }
 return {slateGames:slate.games.length,appliedUnits:units.length,held,units,replay:{n:all.length,mae:all.length?Object.fromEntries(["none",...strengths].map(k=>[k,mean(all.map(x=>x.errors[k]))])):null,status:"DIAGNOSTIC_ONLY_NOT_PROMOTION_ELIGIBLE"},limits:["Current cohorts selected retrospectively; realized absence is not archived pregame injury status.","Earlier chronological candidate score residuals exclude other injury effects; incomplete historical overlap.","Sensitivity grid is not a fitted or approved replacement. No production changes."]};
}
module.exports={audit};
if(require.main===module){const read=f=>JSON.parse(fs.readFileSync(path.join(__dirname,'data',f),'utf8'));console.log(JSON.stringify(audit(read('game_picks.json'),read('nfl_score_model_audit.json')),null,2));}
