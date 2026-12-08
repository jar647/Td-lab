'use strict';
function ticketModule(){
 const finite=x=>typeof x==='number'&&Number.isFinite(x),prob=x=>finite(x)&&x>=0&&x<=1;
 const mean=x=>x.length?x.reduce((a,b)=>a+b,0)/x.length:null;
 const day=t=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));
 const stamp=x=>typeof x==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN;
 const market=x=>({pr:'points_rebounds',pa:'points_assists',ra:'rebounds_assists','Points + Rebounds':'points_rebounds','Points + Assists':'points_assists','Rebounds + Assists':'rebounds_assists','Steals + Blocks':'stocks',PRA:'pra'}[x]||x);
 function freeze({sport,mode,scope,version,legs,groups,weights,now}){
  if(!['NBA','NFL'].includes(sport)||!version||!mode||!scope||!finite(now)||!Array.isArray(legs)||legs.length<2||legs.length>5||!Array.isArray(groups)||!groups.length)return null;
  const normalized=legs.map(l=>({...l,gameId:String(l.gameId||''),playerId:String(l.playerId||''),market:market(l.market)}));
  const keys=normalized.map(l=>JSON.stringify([l.gameId,l.playerId,l.market,l.side,l.line]));
  if(new Set(keys).size!==keys.length||normalized.some(l=>!l.gameId||!l.playerId||!l.team||!l.market||!finite(l.line)||!['at_least','over','under'].includes(l.side)||!prob(l.probability)||!(stamp(l.startsAt)>now)))return null;
  const byGame=new Map();for(const l of normalized){if(!byGame.has(l.gameId))byGame.set(l.gameId,[]);byGame.get(l.gameId).push(l);}
  if(groups.length!==byGame.size||new Set(groups.map(g=>String(g.gameId))).size!==groups.length||groups.some(g=>!byGame.has(String(g.gameId))||g.legs!==byGame.get(String(g.gameId)).length||!Number.isInteger(g.count)||g.count<1000||g.count>100000||!Number.isInteger(g.allWinCount)||g.allWinCount<0||g.allWinCount>g.count))return null;
  const joint=groups.reduce((p,g)=>p*g.allWinCount/g.count,1),independent=normalized.reduce((p,l)=>p*l.probability,1),start=Math.min(...normalized.map(l=>stamp(l.startsAt)));
  if(mode==='same'&&groups.length!==1||mode==='across'&&groups.length!==legs.length)return null;
  const id=JSON.stringify([sport,mode,scope,version,legs.length,groups.map(g=>g.count).sort((a,b)=>a-b)]);
  return {id,sport,mode,scope,version,day:day(start),capturedAt:new Date(now).toISOString(),startsAt:new Date(start).toISOString(),legCount:legs.length,legs:normalized,groups:groups.map(g=>({...g,gameId:String(g.gameId)})),jointProbability:joint,independentProbability:independent,weights:weights||null,assumesIndependentGames:groups.length>1,outcome:{status:'pending'}};
 }
 function nbaDraft(draft,{scope,mode,version,now}){
  if(!draft?.available||draft.shortfall||!Array.isArray(draft.legs))return null;
  const legs=draft.legs.map(l=>({gameId:l.gameId,playerId:l.playerId,player:l.name,team:l.team,market:l.market,side:l.side,line:l.line,score:l.score,probability:l.probability,startsAt:l.game?.date,outcomeSetId:l.outcomeSetId}));
  const groups=(draft.gameGroups||[]).map(g=>({gameId:g.gameId,legs:g.legs,count:g.sampleCount,allWinCount:g.allWinCount,outcomeSetId:g.outcomeSetId}));
  return freeze({sport:'NBA',mode,scope,version,legs,groups,weights:draft.objective?.weights,now});
 }
 function nflDraft(draft,simulations,{scope,mode,version,now}){
  if(draft?.shortfall||!Array.isArray(draft?.legs)||draft.legs.length<2)return null;
  const legs=[],groups=[];
  const byGame=new Map();for(const c of draft.legs){const gameId=String(c.fixture?.game_id??c.fixture?.id??'');if(!byGame.has(gameId))byGame.set(gameId,[]);byGame.get(gameId).push(c);}
  for(const [gameId,cs] of byGame){
   const sim=simulations.get(gameId),count=sim?.count;if(!Number.isInteger(count)||count<1000||!sim.outcomeSetId||!Array.isArray(sim.playerOutcomes))return null;
   const samples=[];
   for(const c of cs){
    const playerId=String(c.p?.player_id??''),matches=sim.playerOutcomes.filter(r=>String(r.id)===playerId&&r.market===c.market&&r.outcomeSetId===sim.outcomeSetId);
    if(!['at_least','under'].includes(c.side)||!(c.side==='under'?Number.isInteger(c.line*2):Number.isInteger(c.line))||matches.length!==1||!Array.isArray(matches[0].values)||matches[0].values.length!==count||matches[0].values.some(x=>!finite(x)))return null;
    const values=matches[0].values,rate=values.reduce((n,v)=>n+Number(c.side==='under'?Math.floor(v)<c.line:v>=c.line),0)/count;
    if(!prob(c.scenarioRate)||Math.abs(rate-c.scenarioRate)>.000051)return null; // identical seed/model/line required
    samples.push({values,line:c.line,side:c.side});
    legs.push({gameId,playerId,player:c.p.player,team:c.p.team,market:c.market,side:c.side,line:c.line,score:c.researchScore,probability:rate,startsAt:c.fixture.kickoff_at,outcomeSetId:sim.outcomeSetId});
   }
   let wins=0;for(let i=0;i<count;i++)if(samples.every(s=>s.side==='under'?Math.floor(s.values[i])<s.line:s.values[i]>=s.line))wins++;
   groups.push({gameId,legs:cs.length,count,allWinCount:wins,outcomeSetId:sim.outcomeSetId});
  }
  return freeze({sport:'NFL',mode,scope,version,legs,groups,weights:draft.weights||null,now});
 }
 function update(previous,incoming,data,gradeOne,now){
  const prior=previous?.tickets||[],seen=new Map(prior.map(t=>[t.id,t]));
  if(seen.size!==prior.length)throw Error('Duplicate frozen ticket');
  for(const t of incoming||[]){if(t&&!seen.has(t.id)&&stamp(t.capturedAt)<=now&&stamp(t.capturedAt)<stamp(t.startsAt)&&stamp(t.startsAt)>now)seen.set(t.id,t);}
  const terminal=new Set(['win','loss','push','void']);
  return {schema:1,tickets:[...seen.values()].map(t=>{
   const legs=t.legs.map((l,i)=>{
    if(stamp(l.startsAt)>now)return {...l,outcome:{status:'pending'}};
    const outcome=gradeOne({...l,sport:t.sport,board:'Scheduled ticket research',modelVersion:t.version,capturedAt:t.capturedAt,label:(l.player||l.playerId)+' '+l.market},data,now);
    const old=l.outcome,settled=terminal.has(outcome.status);
    return {...l,outcome:!settled&&terminal.has(old?.status)?old:{...outcome,checkedAt:new Date(now).toISOString()}};
   });
   const statuses=legs.map(l=>l.outcome.status);
   // All-win event, not payout. Voids exclude the ticket; pushes are non-wins.
   const status=statuses.includes('void')?'void':statuses.every(s=>terminal.has(s))?(statuses.includes('loss')?'loss':statuses.includes('push')?'push':'win'):'pending';
   return {...t,legs,outcome:{status,checkedAt:new Date(now).toISOString()}};
  })};
 }
 function summarize(state,coverage,now){
  const tickets=state.tickets||[],groups=new Map();
  for(const t of tickets){const key=JSON.stringify([t.sport,t.mode,t.version,t.legCount,t.groups.map(g=>g.count).sort((a,b)=>a-b)]);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(t);}
  const loss=(p,y)=>-(y*Math.log(Math.max(.001,Math.min(.999,p)))+(1-y)*Math.log(1-Math.max(.001,Math.min(.999,p))));
  const metrics=(rows,field)=>({meanProbability:mean(rows.map(r=>r[field])),brier:mean(rows.map(r=>(r[field]-Number(r.outcome.status==='win'))**2)),logLoss:mean(rows.map(r=>loss(r[field],Number(r.outcome.status==='win'))))});
  return {schema:1,generatedAt:new Date(now).toISOString(),mode:'RESEARCH_ONLY',tracked:tickets.length,settled:tickets.filter(t=>['win','loss','push'].includes(t.outcome.status)).length,coverage,groups:[...groups].map(([key,list])=>{
   const settled=list.filter(t=>['win','loss','push'].includes(t.outcome.status));
   const bins=Array.from({length:10},(_,b)=>{const v=settled.filter(t=>Math.min(9,Math.floor(t.jointProbability*10))===b);return {bucket:b,n:v.length,meanProbability:mean(v.map(t=>t.jointProbability)),actual:mean(v.map(t=>Number(t.outcome.status==='win')))};}).filter(x=>x.n);
   return {key,tracked:list.length,settled:settled.length,voids:list.filter(t=>t.outcome.status==='void').length,distinctSlates:new Set(settled.map(t=>t.day)).size,distinctGames:new Set(settled.flatMap(t=>t.legs.map(l=>l.gameId))).size,observedAllWin:mean(settled.map(t=>Number(t.outcome.status==='win'))),joint:metrics(settled,'jointProbability'),independent:metrics(settled,'independentProbability'),bins,status:'DESCRIPTIVE_ONLY'};
  }),limits:['First complete scheduled research draft per slot, not a user-created wager. NBA and NFL standard yardage/reception research only; no TD joint modeling.','Same-game joint wins counted from aligned outcome samples; separate games assumed independent. No odds used.','All-win event: pushes count as non-wins; void tickets excluded; unresolved tickets are not scored. This is not payout or profit.','Draw counts are explicit; standard scheduled research uses 1,000 NBA and 10,000 NFL draws; dedicated 100,000-draw research is tracked separately, not user interactive forecasts.','Tickets may overlap players, games and slates. Results are descriptive; no promotion or change to live generator.']};
 }
 return {freeze,nbaDraft,nflDraft,update,summarize};
}
module.exports=ticketModule();
