'use strict';
function restore(captured,archive,now){
 const terminal=new Set(['win','loss','push','void']),valid=(o,l)=>terminal.has(o?.status)&&Number.isFinite(Date.parse(o.checkedAt))&&Date.parse(o.checkedAt)>=Date.parse(l.startsAt)&&Date.parse(o.checkedAt)<=now;
 const key=l=>JSON.stringify([l.gameId,l.playerId,l.team,l.market,l.side,l.line,l.startsAt,l.probability,l.outcomeSetId]);
 const old=new Map((archive?.tickets||[]).map(t=>[t.id,t]));
 return {schema:1,tickets:(captured?.tickets||[]).map(t=>{
  const prior=old.get(t.id);
  if(!prior||prior.capturedAt!==t.capturedAt||prior.version!==t.version||prior.jointProbability!==t.jointProbability||prior.legs.length!==t.legs.length||prior.legs.some((l,i)=>key(l)!==key(t.legs[i])))return t;
  return {...t,legs:t.legs.map((l,i)=>{const saved=prior.legs[i].outcome;if(valid(saved,l)&&(!valid(l.outcome,l)||Date.parse(saved.checkedAt)>Date.parse(l.outcome.checkedAt)))return {...l,outcome:saved};return l;})};
 })};
}
module.exports={restore};
