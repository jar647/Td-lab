'use strict';
// Research only. Preserve the released engine and identical simulation seeds.
const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {audit}=require('./audit_leakline_paired'),{combine}=require('./compare_leakline_paired'),challenger=require('./challenger_starter_average');
const [file,out,mode]=process.argv.slice(2);
const bytes=fs.readFileSync(file),hash=crypto.createHash('sha256').update(bytes).digest('hex');
assert.equal(hash,'2b6a277ababe7418f3c5e93b345619a6aa85c5b8cce925b8f8d1b3d5a61af338');
assert(['control','conversion','opponent'].includes(mode));
const feed=JSON.parse(bytes),api=require('../scripts/starter_matchup_replay_engine');
const wrapper={...api,build(game,prior,inj,roster,now,opts){
 const m=api.build(game,prior,inj,roster,now,opts);
 if(mode==='opponent'){
  const records=api.records(prior,now);
  const all=records.flatMap(g=>[g.h,g.a]),ratio=rows=>rows.reduce((s,x)=>s+x.ast,0)/Math.max(1,rows.reduce((s,x)=>s+x.fgm,0));
  const league=ratio(all);
  for(const [team,t] of Object.entries(m.teams)){
   const opponent=team===game.home?game.away:game.home;
   const games=records.filter(g=>g.home===opponent||g.away===opponent).slice(0,12);
   if(games.length<5)continue;
   const allowed=ratio(games.map(g=>g.home===opponent?g.a:g.h));
   const weight=.5*games.length/(games.length+12);
   // Defense adjusts assisted-make fraction, not the player's raw assist rate.
   t.assist=Math.max(.2,Math.min(.85,t.assist+weight*(allowed-league)));
  }
 }
 return m;
}};
const result=audit(feed,{games:64,draws:1000,seed:6472026},wrapper);
assert.equal(result.failures.length,0);fs.mkdirSync(out,{recursive:true});
const {predictions,labels,game_ids,seed,draws,failures}=result;
fs.writeFileSync(out+'/report.json',JSON.stringify({predictions,labels,meta:{feed_sha256:hash,game_ids,seed,draws,failures}},null,2));
console.log(mode+' completed '+game_ids.length+' games');
