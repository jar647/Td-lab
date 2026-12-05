'use strict';
// Compare exact shared player-game keys, not matching aggregate counts.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {index}=require('./audit_leakline_paired');
const FIELDS=['minutes','points','rebounds','assists'];
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const metrics=a=>({n:a.length,bias:mean(a),mae:mean(a.map(Math.abs)),rmse:a.length?Math.sqrt(mean(a.map(x=>x*x))):null});
function combine(main,draft,challenger=null){
 assert.equal(main.meta.feed_sha256,draft.meta.feed_sha256,'Feed hash differs');
 assert.deepEqual(main.meta.game_ids,draft.meta.game_ids,'Game IDs differ');
 assert.equal(main.meta.seed,draft.meta.seed,'Seed differs');
 assert.equal(main.meta.draws,draft.meta.draws,'Draw count differs');
 assert.equal(main.meta.failures.length,0,'Main replay failures');
 assert.equal(draft.meta.failures.length,0,'Draft replay failures');
 const a=index(main.predictions),b=index(draft.predictions);
 const la=index(main.labels.filter(r=>r.state==='played')),lb=index(draft.labels.filter(r=>r.state==='played'));
 assert.deepEqual([...la.keys()].sort(),[...lb.keys()].sort(),'Actual appearance cohorts differ');
 const c=challenger?index(challenger):null;
 const rows=[],excluded={missingMain:0,missingDraft:0,missingLast10:0,missingChallenger:0,teamMismatch:0,invalidValues:0};
 for(const [k,l] of la){
  const otherLabel=lb.get(k);
  assert.equal(l.team,otherLabel.team,'Observed team differs '+k);
  assert.deepEqual(l.actual,otherLabel.actual,'Observed values differ '+k);
  assert.equal(l.actual_starter,otherLabel.actual_starter,'Observed role differs '+k);
  const p=a.get(k),q=b.get(k),r=c?.get(k);
  if(!p?.engine){excluded.missingMain++;continue;}
  if(!q?.engine){excluded.missingDraft++;continue;}
  if(!p.last10||!q.last10){excluded.missingLast10++;continue;}
  if(c&&!r){excluded.missingChallenger++;continue;}
  if(p.team!==l.team||q.team!==l.team||c&&r.team!==l.team){excluded.teamMismatch++;continue;}
  assert.deepEqual(p.last10,q.last10,'Last-10 baseline differs '+k);
  if(FIELDS.some(f=>![p.engine[f],q.engine[f],p.last10[f],l.actual[f]].every(Number.isFinite))||c&&!Number.isFinite(r.projected_minutes)){excluded.invalidValues++;continue;}
  rows.push({k,l,p,q,r});
 }
 const segment=rs=>Object.fromEntries(FIELDS.map(f=>[f,{main:metrics(rs.map(x=>x.p.engine[f]-x.l.actual[f])),draft:metrics(rs.map(x=>x.q.engine[f]-x.l.actual[f])),last10:metrics(rs.map(x=>x.p.last10[f]-x.l.actual[f])),...(c&&f==='minutes'?{challenger:metrics(rs.map(x=>x.r.projected_minutes-x.l.actual.minutes))}:{})}]));
 return {status:'DEVELOPMENT_ONLY',pairedCount:rows.length,pairedKeys:rows.map(x=>x.k).sort(),excluded,all:segment(rows),starters:segment(rows.filter(x=>x.l.actual_starter)),bench:segment(rows.filter(x=>!x.l.actual_starter))};
}
function selfTest(){
 const v={minutes:20,points:10,rebounds:5,assists:3},meta={feed_sha256:'fixture',game_ids:['1'],seed:1,draws:1000,failures:[]};
 const l={game_id:'1',player_id:'1',team:'A',state:'played',actual:v,actual_starter:true};
 const p={game_id:'1',player_id:'1',team:'A',engine:v,last10:v};
 const main={meta,predictions:[p],labels:[l]},draft={meta,predictions:[p],labels:[l]};
 assert.equal(combine(main,draft).pairedCount,1);
 assert.equal(combine(main,{...draft,predictions:[{...p,player_id:'2'}]}).pairedCount,0);
 assert.throws(()=>combine(main,{...draft,labels:[{...l,player_id:'2'}]}),/cohorts differ/);
 assert.throws(()=>combine(main,{...draft,meta:{...meta,feed_sha256:'other'}}),/hash differs/);
 assert.equal(combine(main,draft,[{game_id:'1',player_id:'1',team:'A',projected_minutes:22}]).all.minutes.challenger.mae,2);
 console.log('5 cross-engine pairing fixtures passed');
}
function load(dir){return Object.fromEntries(['meta','predictions','labels'].map(k=>[k,JSON.parse(fs.readFileSync(path.join(dir,k+'.json'),'utf8'))]));}
module.exports={combine,selfTest};
if(require.main===module){
 if(process.argv[2]==='--self-test'){selfTest();process.exit(0);}
 const [main,draft,output,challengerPath]=process.argv.slice(2);
 if(!main||!draft||!output)throw Error('Usage: compare_leakline_paired.js MAIN_DIR DRAFT_DIR OUTPUT_JSON [CHALLENGER_JSON]');
 const result=combine(load(main),load(draft),challengerPath?JSON.parse(fs.readFileSync(challengerPath,'utf8')):null);
 fs.writeFileSync(output,JSON.stringify(result,null,2));
 const {pairedKeys,...summary}=result;
 console.log(JSON.stringify(summary,null,2));
 if(!result.pairedCount)process.exitCode=1;
}
