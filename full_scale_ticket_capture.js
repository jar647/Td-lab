'use strict';
function fullScaleModule(){
 const COUNT=100000;
 function options(sport){if(!['NBA','NFL'].includes(sport))throw Error('Full-scale research requires NBA or NFL');return {onlySport:sport,fullScaleResearch:true};}
 function capture(captureSources,clock=Date.now){
  const tickets=[],coverage=[];
  for(const sport of ['NBA','NFL']){
   const now=clock();
   try{
    const result=captureSources(now,options(sport));
    for(const t of result.ticketRows||[]){
     if(t.sport!==sport||!Array.isArray(t.groups)||!t.groups.length||t.groups.some(g=>g.count!==COUNT)){coverage.push({sport,error:'Unexpected research draw count or sport'});continue;}
     if(Date.parse(t.startsAt)<=clock()){coverage.push({sport,scope:t.scope,error:'Capture completed after first event started'});continue;}
     tickets.push(t);
    }
    coverage.push(...(result.ticketCoverage||[]).map(c=>({...c,researchDraws:COUNT})));
    coverage.push(...(result.coverage||[]).filter(c=>['error','stale','partial','withheld'].includes(c.status)).map(c=>({...c,researchDraws:COUNT})));
   }catch(e){coverage.push({sport,error:e.message,researchDraws:COUNT});}
  }
  return {tickets,coverage};
 }
 return {COUNT,options,capture};
}
module.exports=fullScaleModule();
