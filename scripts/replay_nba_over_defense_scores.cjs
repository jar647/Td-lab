'use strict';
// Read-only research; frozen pregame inputs, fixed simulation seed, separate final outcomes.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),gf=require('../nba_game_first'),policy=require('../nba_prop_lines');
const specs=process.argv.slice(2);if(!specs.length)specs.push('b8c316b9a08cec9d2d59bbcfc35c890aedbb4191,2026-12-06T00:57:38Z,401909453');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:128*1024*1024}).trim();
const finals=JSON.parse(fs.readFileSync(path.join(root,'data/nba_games.json'),'utf8'));
const finalBlob=git('rev-parse','HEAD:data/nba_games.json');
const actual=(gameId,c)=>{
 const g=finals.games.find(g=>String(g.id)===String(gameId)&&g.status==='STATUS_FINAL');
 const p=g?.players?.find(p=>String(p.id)===String(c.playerId)&&p.team===c.team);
 if(!p||p.didNotPlay||!p.stats||!(parseFloat(p.stats.MIN)>0))return null;
 const fields={points:['PTS'],rebounds:['REB'],assists:['AST'],pr:['PTS','REB'],pa:['PTS','AST'],ra:['REB','AST'],pra:['PTS','REB','AST'],steals:['STL'],blocks:['BLK'],stocks:['STL','BLK']}[policy.canonical(c.market)];
 if(!fields||!fields.every(k=>p.stats[k]!=null&&String(p.stats[k]).trim()!==''&&Number.isFinite(Number(p.stats[k]))))return null;
 const value=fields.reduce((n,k)=>n+Number(p.stats[k]),0);
 return {actual:value,settlement:value===c.line?'push':(c.side==='under'?value<c.line:value>c.line)?'win':'loss'};
};
const identity=c=>[String(c.gameId),String(c.playerId),policy.canonical(c.market),c.side].join('|');
for(const spec of specs){
 const [snapshot,at,gameId]=spec.split(','),now=Date.parse(at);
 assert(Number.isFinite(now)&&snapshot&&gameId);
 const load=n=>JSON.parse(git('show',snapshot+':data/'+n+'.json'));
 const feed=load('nba_games'),rosters=load('nba_rosters'),injuries=load('nba_injuries'),context=load('nba_game_context');
 const games=feed.games.filter(g=>g.status==='STATUS_SCHEDULED'&&Date.parse(g.date)>now&&Date.parse(g.date)-now<=24*3600000&&(gameId==='ALL'||gameId==='MIA_MEM'&&[g.home,g.away].some(t=>/miami|^mia$/i.test(t))&&[g.home,g.away].some(t=>/memphis|^mem$/i.test(t))||String(g.id)===gameId));
 assert(games.length,'Must have frozen pregame fixture');
 for(const game of games){
 const fixtureId=String(game.id);
 const run=variant=>{
  const audit=[],result=gf.analyze(game,feed,injuries,rosters,context,now,{count:gf.BOARD_RUNS||2000,recommendationRowsOnly:true,overScoreResearch:variant,onOverScoreAudit:r=>audit.push(r)});
  assert(!result.reason,result.reason);
  const candidates=result.rows.map(r=>gf.candidate(r)).filter(Boolean).filter(r=>!policy.researchLineIssue(r.market,r.line,r.probability));
  const picks=candidates.map(c=>({key:identity(c),name:c.name,market:c.market,side:c.side,score:c.score,line:c.line,frequency:c.probability,actual:actual(fixtureId,c)}));
  return {audit,picks,rows:result.rows};
 };
 const before=run(undefined),after=run('defense_first_v3');
 const under=r=>r.picks.filter(p=>p.side==='under');
 assert.deepEqual(under(after),under(before),'UNDER selection must be unchanged');
 const beforeRows=new Map(before.rows.map(r=>[identity(r),r]));
 for(const r of after.rows){const p=beforeRows.get(identity(r));if(p){assert.deepEqual(r.samples,p.samples,'Simulation draws changed');}}
 const a=new Map(before.picks.map(p=>[p.key,p])),b=new Map(after.picks.map(p=>[p.key,p]));
 const kept=before.picks.filter(p=>b.has(p.key)).map(p=>({before:p,after:b.get(p.key)})),removed=before.picks.filter(p=>!b.has(p.key)),added=after.picks.filter(p=>!a.has(p.key));
 const grade=picks=>Object.fromEntries(['win','loss','push','ungraded'].map(k=>[k,picks.filter(p=>(p.actual?.settlement||'ungraded')===k).length]));
 console.log('DEFENSE_REPLAY '+JSON.stringify({snapshot,at,gameId:fixtureId,home:game.home,away:game.away,finalBlob,before:grade(before.picks),after:grade(after.picks),kept,removed,added,legacyAudit:before.audit,proposedAudit:after.audit}));
}
}
