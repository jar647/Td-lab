'use strict';
function fullScaleModule(){
 const COUNT=100000;
 function options(sport){if(!['NBA','NFL'].includes(sport))throw Error('Full-scale research requires NBA or NFL');return {onlySport:sport,fullScaleResearch:true};}
 function capture(captureSources,clock=Date.now){
  const tickets=[],coverage=[],candidateRows=[],candidateCoverage=[],candidateApi=require('./full_scale_candidate_learning');
  for(const sport of ['NBA','NFL']){
   const now=clock();
   try{
    const result=captureSources(now,options(sport));
    for(const t of result.ticketRows||[]){
     if(t.sport!==sport||!Array.isArray(t.groups)||!t.groups.length||t.groups.some(g=>g.count!==COUNT)){coverage.push({sport,error:'Unexpected research draw count or sport'});continue;}
     if(Date.parse(t.startsAt)<=clock()){coverage.push({sport,scope:t.scope,error:'Capture completed after first event started'});continue;}
     tickets.push(t);
    }
    for(const row of [...(result.researchRows||[]),...(result.nflResearchRows||[])]){
     const candidate=candidateApi.normalize(row,sport,clock());if(candidate)candidateRows.push(candidate);else candidateCoverage.push({sport,gameId:row?.gameId,error:'Invalid or late full-scale candidate'});
    }
    candidateCoverage.push(...[...(result.researchCoverage||[]),...(result.nflResearchCoverage||[])].map(c=>({...c,sport,researchDraws:COUNT})));
    coverage.push(...(result.ticketCoverage||[]).map(c=>({...c,researchDraws:COUNT})));
    coverage.push(...(result.coverage||[]).filter(c=>['error','stale','partial','withheld'].includes(c.status)).map(c=>({...c,researchDraws:COUNT})));
   }catch(e){coverage.push({sport,error:e.message,researchDraws:COUNT});}
  }
  return {tickets,coverage,candidateRows,candidateCoverage};
 }
 return {COUNT,options,capture};
}
module.exports=fullScaleModule();
