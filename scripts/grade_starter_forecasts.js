'use strict';
// Grade archived, pre-tip forecasts only. No re-simulation or retroactive line changes.
const fs=require('node:fs'),assert=require('node:assert/strict'),{actual}=require('./audit_leakline_paired');
const fields=['points','rebounds','assists'],finite=Number.isFinite;
const avg=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const metric=e=>({n:e.length,mae:avg(e.map(Math.abs)),bias:avg(e),rmse:e.length?Math.sqrt(avg(e.map(x=>x*x))):null});
function grade(snapshot,feed,now=Date.now()){
 assert.equal(snapshot.version,1);assert.equal(snapshot.draws,100000);assert.equal(snapshot.seed,6472026);
 const rows=[],seen=new Set(),gameIds=new Set(),counts={pending:0,missing:0,nonparticipant:0,invalid:0,graded:0};
 for(const g of snapshot.entries){
  assert(!gameIds.has(g.gameId),'Duplicate game snapshot');gameIds.add(g.gameId);
  const lock=Date.parse(g.lockedAt),tip=Date.parse(g.tipoff);
  assert(finite(lock)&&finite(tip)&&lock<tip&&lock<=now,'Invalid pregame lock');
  assert(Object.values(g.sourceTimes).every(t=>finite(Date.parse(t))&&Date.parse(t)<=lock),'Invalid source chronology');
  const matches=feed.games.filter(x=>String(x.id)===String(g.gameId));
  assert(matches.length<=1,'Duplicate outcome game');
  const final=matches[0];
  if(final){assert.equal(final.home,g.home);assert.equal(final.away,g.away);assert.equal(Date.parse(final.date),tip);}
  for(const r of g.rows){
   const key=[g.gameId,r.playerId,r.market].join('|');
   assert(!seen.has(key),'Duplicate player-market');seen.add(key);
   assert(fields.includes(r.market)&&finite(r.forecast)&&r.forecast>=0);
   const row={key,gameId:g.gameId,playerId:r.playerId,name:r.name,market:r.market,forecast:r.forecast,last10:r.last10,actual:null,result:'PENDING',line:r.line,probability:r.probability};
   rows.push(row);
   if(!final||final.status!=='STATUS_FINAL'||tip+4*3600000>now){counts.pending++;continue;}
   const players=(final.players||[]).filter(p=>String(p.id)===r.playerId&&p.team===r.team);
   assert(players.length<=1,'Duplicate outcome player');
   const a=actual(players[0]);
   if(a.state==='recorded_nonparticipant'){row.result='VOID_DNP';counts.nonparticipant++;continue;}
   if(a.state!=='played'){row.result='UNRESOLVED';counts.missing++;continue;}
   const value=a.values[r.market];
   if(!finite(value)||value<0){row.result='INVALID';counts.invalid++;continue;}
   row.actual=value;row.result='GRADED';row.error=r.forecast-value;counts.graded++;
   if(finite(r.line)&&r.eligible===true){row.settlement=value>r.line?'HIT':value===r.line?'PUSH':'MISS';}
  }
 }
 const metrics=Object.fromEntries(fields.map(k=>{
  const group=rows.filter(r=>r.market===k&&r.result==='GRADED'),paired=group.filter(r=>finite(r.last10));
  const priced=group.filter(r=>r.settlement&&r.settlement!=='PUSH'&&finite(r.probability)&&r.probability>=0&&r.probability<=1);
  const hits=group.filter(r=>r.settlement==='HIT').length,misses=group.filter(r=>r.settlement==='MISS').length,pushes=group.filter(r=>r.settlement==='PUSH').length;
  return [k,{all:metric(group.map(r=>r.error)),pairedEngine:metric(paired.map(r=>r.error)),pairedLast10:metric(paired.map(r=>r.last10-r.actual)),hits,misses,pushes,brier:avg(priced.map(r=>(r.probability-(r.settlement==='HIT'?1:0))**2)),brierN:priced.length}];
 }));
 return {status:counts.graded?'GRADED':'NO_SETTLED_FORECASTS',captureRun:snapshot.runId,commit:snapshot.commit,gradedAt:new Date(now).toISOString(),feedGeneratedAt:feed.generated_at,counts,metrics,rows,limitations:'Unpriced threshold outcomes, not profitability. Missing rows unresolved; DNP excluded; no automatic promotion.'};
}
function selfTest(){
 const tip='2026-12-01T00:00:00Z',lock='2026-11-30T23:00:00Z',now=Date.parse('2026-12-01T05:00:00Z');
 const snap={version:1,draws:100000,seed:6472026,entries:[{gameId:'1',home:'A',away:'B',tipoff:tip,lockedAt:lock,sourceTimes:{feed:lock},rows:[{playerId:'2',team:'A',market:'assists',forecast:7,last10:6,line:6,eligible:true,probability:.7},{playerId:'3',team:'A',market:'points',forecast:10,last10:11,line:9,eligible:true}]}]};
 const feed={games:[{id:'1',home:'A',away:'B',date:tip,status:'STATUS_FINAL',players:[{id:'2',team:'A',stats:{MIN:30,AST:6}},{id:'3',team:'A',didNotPlay:true,stats:{MIN:0}}]}]};
 const r=grade(snap,feed,now);assert.equal(r.counts.graded,1);assert.equal(r.counts.nonparticipant,1);assert.equal(r.rows[0].settlement,'PUSH');assert.equal(r.metrics.assists.pairedEngine.mae,1);assert.equal(r.metrics.assists.pairedLast10.mae,0);
 assert.equal(grade(snap,feed,Date.parse('2026-12-01T01:00Z')).counts.pending,2);
 assert.throws(()=>grade({...snap,entries:[{...snap.entries[0],lockedAt:tip}]},feed,now),/pregame lock/);
 assert.throws(()=>grade({...snap,entries:[...snap.entries,...snap.entries]},feed,now),/Duplicate game/);
 console.log('Forecast grading fixtures passed');
}
if(require.main===module){selfTest();if(process.argv[2]!=='--self-test'){const [snapshot,feed,out]=process.argv.slice(2),read=x=>JSON.parse(fs.readFileSync(x));const r=grade(read(snapshot),read(feed));fs.writeFileSync(out,JSON.stringify(r,null,2));const {rows,...summary}=r;console.log(JSON.stringify(summary,null,2));}}
module.exports={grade,selfTest};
