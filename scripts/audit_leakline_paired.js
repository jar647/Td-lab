'use strict';
// Research only. All offsets on this frozen feed are development, not holdout.
const fs=require('node:fs'),crypto=require('node:crypto');
const defaultEngine=require('../nba_possession_engine');
const FIELDS=['minutes','points','rebounds','assists'];
const SEED=6472026;
const num=x=>x==null||x===''||!Number.isFinite(Number(x))?null:Number(x);
function minutes(row){const x=row?.stats?.MIN;if(x==null||x===''||x==='--')return null;const p=String(x).split(':').map(Number);return p.length===2?p[0]+p[1]/60:num(x);}
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const metrics=a=>({n:a.length,bias:mean(a),mae:mean(a.map(Math.abs)),rmse:a.length?Math.sqrt(mean(a.map(x=>x*x))):null});
const key=(g,p)=>JSON.stringify([String(g),String(p)]);
function actual(row){
 if(!row)return {state:'missing_row',values:null};
 const m=minutes(row);
 if(row.didNotPlay===true||m===0)return {state:'recorded_nonparticipant',values:Object.fromEntries(FIELDS.map(k=>[k,0]))};
 if(!(m>0))return {state:'unknown_minutes',values:null};
 const values={minutes:m,points:num(row.stats?.PTS),rebounds:num(row.stats?.REB),assists:num(row.stats?.AST)};
 return {state:'played',values};
}
function baseline(prior,teams){
 const histories=new Map(),seen=new Set();
 for(const g of [...prior].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)||String(a.id).localeCompare(String(b.id)))){
  for(const row of g.players||[]){
   const id=String(row.id),k=key(g.id,id),a=actual(row);
   if(seen.has(k)||a.state!=='played'||FIELDS.some(f=>a.values[f]===null))continue;
   seen.add(k);
   const h=histories.get(id)||[];
   if(h.length<10)h.push({team:row.team,...a.values});
   histories.set(id,h);
  }
 }
 return new Map([...histories].filter(([,h])=>h.length===10&&teams.includes(h[0].team)).map(([id,h])=>[id,{team:h[0].team,...Object.fromEntries(FIELDS.map(f=>[f,mean(h.map(x=>x[f]))]))}]));
}
function index(rows){
 const map=new Map();
 for(const r of rows){const k=key(r.game_id,r.player_id);if(map.has(k))throw Error('Duplicate player-game: '+k);map.set(k,r);}
 return map;
}
function compare(predictions,labels,challenger=null){
 const pred=index(predictions),obs=index(labels),other=challenger?index(challenger):null;
 const paired=[],unmatched={engine:0,last10:0,challenger:0,invalid:0,teamMismatch:0};
 for(const [k,l] of obs){
  if(l.state!=='played')continue;
  const p=pred.get(k),c=other?.get(k);
  if(!p?.engine){unmatched.engine++;continue;}
  if(p.team!==l.team){unmatched.teamMismatch++;continue;}
  if(!p.last10){unmatched.last10++;continue;}
  if(other&&!c){unmatched.challenger++;continue;}
  if(other&&c.team!==l.team)throw Error('Challenger team mismatch: '+k);
  if(FIELDS.some(f=>!Number.isFinite(l.actual?.[f])||!Number.isFinite(p.engine[f])||!Number.isFinite(p.last10[f]))||other&&!Number.isFinite(c.projected_minutes)){unmatched.invalid++;continue;}
  paired.push({p,l,c,k});
 }
 const segment=rows=>Object.fromEntries(FIELDS.map(f=>[f,{engine:metrics(rows.map(({p,l})=>p.engine[f]-l.actual[f])),last10:metrics(rows.map(({p,l})=>p.last10[f]-l.actual[f])),...(other&&f==='minutes'?{challenger:metrics(rows.map(({c,l})=>c.projected_minutes-l.actual.minutes))}:{})}]));
 return {pairedCount:paired.length,pairedKeys:paired.map(x=>x.k).sort(),unmatched,all:segment(paired),starters:segment(paired.filter(x=>x.l.actual_starter)),bench:segment(paired.filter(x=>!x.l.actual_starter))};
}
function audit(feed,{offset=0,games=64,draws=1000,seed=SEED,targetIds=null}={},api=defaultEngine){
 const cutoff=Date.parse(feed.generated_at);
 if(!Number.isFinite(cutoff))throw Error('Invalid frozen feed');
 const available=defaultEngine.records(feed,cutoff);
 const selected=targetIds?available.filter(g=>targetIds.has(String(g.id))).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||String(a.id).localeCompare(String(b.id))):available.slice(offset,offset+games);
 if(targetIds&&selected.length!==targetIds.size)throw Error('Forward target cohort is incomplete');
 const predictions=[],labels=[],teamAudit=[],failures=[];
 for(const g of selected){
  const now=Date.parse(g.date)-1;
  const prior={...feed,games:feed.games.filter(x=>x.status==='STATUS_FINAL'&&Date.parse(x.date)+4*3600000<=now)};
  const teams=[g.home,g.away];
  try{
   const model=api.build({id:g.id,date:g.date,home:g.home,away:g.away,season_type:g.season_type,status:'STATUS_SCHEDULED'},prior,{injuries:[]},{},now,{historical:true,propRecentRates:true,rotationAbsenceSensitivity:false});
   const sim=api.draws(model,draws,seed,{playerWorkloadVariation:true});
   const rolling=baseline(prior.games,teams);
   const projected=new Map(sim.players.map(p=>[String(p.id),p]));
   const byId=new Map(g.players.map(p=>[String(p.id),p]));
   const gamePred=[],gameLabels=[],gameTeam=[];
   const modelOwners=new Map();
   for(const team of teams)for(const p of model.teams[team].players){const id=String(p.id);if(modelOwners.has(id))throw Error('Ambiguous projected team: '+id);modelOwners.set(id,team);}
   for(const team of teams){
    const t=model.teams[team],members=t.players;
    const ids=new Set([...members.map(p=>String(p.id)),...[...rolling].filter(([id,p])=>p.team===team&&!modelOwners.has(id)).map(([id])=>id)]);
    const sums={played_minutes:0,recorded_nonparticipant_minutes:0,missing_row_minutes:0,unknown_minutes:0,omitted_actual_minutes:0};
    for(const id of ids){
     const row=byId.get(id);
     const p=members.find(x=>String(x.id)===id),s=projected.get(id),l=actual(row?.team===team?row:undefined),base=rolling.get(id);
     if(p||base)gamePred.push({game_id:String(g.id),player_id:id,team,tipoff:g.date,cutoff:new Date(now).toISOString(),engine:s?Object.fromEntries(FIELDS.map(f=>[f,s[f]])):null,last10:base?Object.fromEntries(FIELDS.map(f=>[f,base[f]])):null,projected_minutes:s?.minutes??null,raw_weight:p?.weight??null,prior_appearance_minutes:p?.baseline??null,rotation_share:p?.rotationShare??null,stable_starter:p?.stableStarter??null,allocated_minutes:t.minutes[id]??null,sim_minus_allocated:s&&t.minutes[id]!=null?s.minutes-t.minutes[id]:null});
     if(l.state==='played'){sums.played_minutes+=s?.minutes||0;if(!s)sums.omitted_actual_minutes+=l.values.minutes;}
     else if(l.state==='recorded_nonparticipant')sums.recorded_nonparticipant_minutes+=s?.minutes||0;
     else if(l.state==='missing_row')sums.missing_row_minutes+=s?.minutes||0;
     else sums.unknown_minutes+=s?.minutes||0;
    }
    for(const row of g.players.filter(p=>p.team===team&&!ids.has(String(p.id)))){const l=actual(row);if(l.state==='played')sums.omitted_actual_minutes+=l.values.minutes;}
    const total=members.reduce((s,p)=>s+(projected.get(String(p.id))?.minutes||0),0);
    const budget=total-(240+25*sim.overtimePeriods);
    if(Math.abs(budget)>1e-6)throw Error('Minute budget failure: '+team);
    gameTeam.push({game_id:String(g.id),team,...sums,total_simulated_minutes:total,budget_error:budget});
   }
   for(const row of g.players){const l=actual(row);gameLabels.push({game_id:String(g.id),player_id:String(row.id),team:row.team,state:l.state,actual:l.values,actual_starter:row.starter===true});}
   for(const p of gamePred)if(!byId.has(p.player_id))gameLabels.push({game_id:p.game_id,player_id:p.player_id,team:p.team,state:'missing_row',actual:null,actual_starter:false});
   index(gamePred);index(gameLabels);
   predictions.push(...gamePred);labels.push(...gameLabels);teamAudit.push(...gameTeam);
  }catch(e){failures.push({game_id:String(g.id),error:String(e.message||e)});}
 }
 const pairing=compare(predictions,labels);
 return {status:'DEVELOPMENT_ONLY',sourceGeneratedAt:feed.generated_at,seed,draws,game_ids:selected.map(g=>String(g.id)),failures,predictions,labels,teamAudit,pairing,limitations:['No archived pregame availability snapshots in this replay','Recorded DNP and missing row are separate; neither proves pregame known absence','Prediction universe uses model and historical baseline; postgame-only players appear only in labels','Existing engine historical mode is not a full live-path replay','Last-10 baseline conditional on positive-minute appearances','Frozen development games must never be used as final holdout']};
}
function selfTest(){
 const assert=require('node:assert/strict');
 const values={minutes:20,points:10,rebounds:5,assists:3};
 const p=[{game_id:'1',player_id:'2',team:'A',engine:values,last10:values}];
 const l=[{game_id:'1',player_id:'2',team:'A',state:'played',actual:values}];
 assert.equal(compare(p,l).pairedCount,1);
 assert.equal(compare(p,l).all.minutes.engine.mae,0);
 assert.throws(()=>index([...p,...p]),/Duplicate/);
 assert.equal(compare(p,[{...l[0],player_id:'3'}]).pairedCount,0);
 assert.equal(actual(undefined).state,'missing_row');
 assert.equal(actual({didNotPlay:true}).state,'recorded_nonparticipant');
 assert.equal(actual({stats:{MIN:'--'}}).state,'unknown_minutes');
 assert.equal(actual({stats:{MIN:'12:30',PTS:4,REB:2,AST:1}}).values.minutes,12.5);
 assert.throws(()=>compare(p,l,[{game_id:'1',player_id:'2',team:'B',projected_minutes:20}]),/team mismatch/);
 assert.equal(compare(p,l,[{game_id:'1',player_id:'2',team:'A',projected_minutes:18}]).all.minutes.challenger.mae,2);
 console.log('10 pairing and availability fixtures passed');
}
module.exports={audit,compare,actual,index,selfTest,baseline};
if(require.main===module){
 if(process.argv[2]==='--self-test'){selfTest();process.exit(0);}
 const [file,out,enginePath,drawArg]=process.argv.slice(2);
 if(!file||!out)throw Error('Usage: node audit_leakline_paired.js FEED OUTPUT_DIR [ENGINE_PATH] [DRAWS]');
 const bytes=fs.readFileSync(file),feed=JSON.parse(bytes);
 const api=enginePath?require(require('node:path').resolve(enginePath)):defaultEngine;
 const result=audit(feed,{draws:Number(drawArg||1000)},api);
 fs.mkdirSync(out,{recursive:true});
 const {predictions,labels,teamAudit,pairing,...meta}=result;
 meta.feed_sha256=crypto.createHash('sha256').update(bytes).digest('hex');
 for(const [name,value] of Object.entries({predictions,labels,teamAudit,pairing,meta}))fs.writeFileSync(out+'/'+name+'.json',JSON.stringify(value,null,2));
 console.log(JSON.stringify({...meta,pairedCount:pairing.pairedCount,all:pairing.all,teamMeans:Object.fromEntries(['recorded_nonparticipant_minutes','missing_row_minutes','unknown_minutes','omitted_actual_minutes'].map(k=>[k,mean(teamAudit.map(t=>t[k]))]))},null,2));
 if(result.failures.length||!pairing.pairedCount)process.exitCode=1;
}
