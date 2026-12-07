'use strict';
function holdoutModule(){
 const DAY=86400000,WINDOW_DAYS=180,GRADING_DAYS=7,stamp=x=>typeof x==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN;
 const validKey=k=>{try{const a=JSON.parse(k);return Array.isArray(a)&&a.length===6&&['NBA','NFL'].includes(a[0])&&a[5]?.length>0&&a[5].every(d=>d===100000)}catch{return false}};
 function update(previous,discovery,tickets,summarize,now){
  const locked=new Map((previous?.cohorts||[]).map(c=>[c.key,c]));
  for(const g of discovery.groups||[]){
   if(!validKey(g.key)||locked.has(g.key)||g.releaseGate?.status!=='ELIGIBLE_FOR_INDEPENDENT_HOLDOUT')continue;
   // First qualification fixes the exact model/arm/mode/count/draw cohort and window.
   locked.set(g.key,{key:g.key,lockedAt:new Date(now).toISOString(),endsAt:new Date(now+WINDOW_DAYS*DAY).toISOString(),evaluateAfter:new Date(now+(WINDOW_DAYS+GRADING_DAYS)*DAY).toISOString(),discovery:{settledPairs:g.settledPairs,days:g.days,changedTickets:g.changedTickets,control:g.control,challenger:g.challenger}});
  }
  const cohorts=[...locked.values()],reports=[];
  for(const c of cohorts){
   const start=stamp(c.lockedAt),end=stamp(c.endsAt),evaluate=stamp(c.evaluateAfter);
   if(!validKey(c.key)||!(start<=now&&end===start+WINDOW_DAYS*DAY&&evaluate===end+GRADING_DAYS*DAY)){reports.push({key:c.key,status:'INVALID_LOCK',promotionAllowed:false});continue;}
   // No games/forecasts seen before the lock, and no optional early stopping.
   const fresh=tickets.filter(t=>stamp(t.capturedAt)>start&&stamp(t.capturedAt)<end&&stamp(t.startsAt)>stamp(t.capturedAt)&&stamp(t.startsAt)<end&&Array.isArray(t.legs)&&t.legs.length>0&&t.legs.every(l=>stamp(l.startsAt)>stamp(t.capturedAt)&&stamp(l.startsAt)<end));
   const group=summarize(fresh,now).groups.find(g=>g.key===c.key)||null;
   const passed=group?.releaseGate?.status==='ELIGIBLE_FOR_INDEPENDENT_HOLDOUT';
   const status=now<evaluate?'COLLECTING_HOLDOUT':passed?'INDEPENDENT_REVIEW_REQUIRED':'HOLDOUT_NOT_QUALIFIED';
   reports.push({key:c.key,lockedAt:c.lockedAt,endsAt:c.endsAt,evaluateAfter:c.evaluateAfter,status,metrics:group,promotionAllowed:false});
  }
  return {state:{schema:1,cohorts},report:{schema:1,generatedAt:new Date(now).toISOString(),mode:'SHADOW_ONLY',windowDays:WINDOW_DAYS,gradingDays:GRADING_DAYS,automaticPromotion:false,cohorts:reports,limits:['Each exact cohort locks only once following discovery qualification. Only newly captured pregame tickets inside its fixed window are evaluated.','No early success decision. Existing statistical gates apply to independent evidence; approval is always manual.','The 180-day window is a conservative research policy, not a guarantee enough events will occur. A failed or underpowered cohort cannot automatically restart.']}};
 }
 return {update,WINDOW_DAYS,GRADING_DAYS};
}
module.exports=holdoutModule();
