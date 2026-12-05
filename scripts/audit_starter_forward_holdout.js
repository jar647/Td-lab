'use strict';
// Forward cohort must be strictly newer than all frozen development games.
// A retrospective chronological replay is not a prospectively recorded forecast.
const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const engine=require('../nba_possession_engine'),{compare}=require('./audit_starter_matchup_effect');
const [frozenPath,currentPath,outPath]=process.argv.slice(2);
const frozenBytes=fs.readFileSync(frozenPath),currentBytes=fs.readFileSync(currentPath);
assert.equal(crypto.createHash('sha256').update(frozenBytes).digest('hex'),'2b6a277ababe7418f3c5e93b345619a6aa85c5b8cce925b8f8d1b3d5a61af338');
const frozen=JSON.parse(frozenBytes),current=JSON.parse(currentBytes);
const final=frozen.games.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2),known=new Set(final.map(g=>String(g.id)));
const cutoff=Math.max(...final.map(g=>Date.parse(g.date)));
assert(Number.isFinite(cutoff));
const eligible=engine.records(current,Date.parse(current.generated_at)).filter(g=>Date.parse(g.date)>cutoff&&!known.has(String(g.id)));
const selected=eligible.sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||String(a.id).localeCompare(String(b.id))).slice(0,64);
const provenance={frozenLastTip:new Date(cutoff).toISOString(),currentFeedStamp:current.generated_at,currentSha256:crypto.createHash('sha256').update(currentBytes).digest('hex'),eligibleGames:eligible.length,selectedGames:selected.length,minimumGames:64};
let report={status:'INSUFFICIENT_NEW_GAMES',provenance,gameIds:selected.map(g=>String(g.id))};
if(selected.length===64){
 const result=compare(current,{targetIds:new Set(selected.map(g=>String(g.id)))});
 assert.equal(result.games,64);assert(result.rows.length>0);
 report={...result,provenance,limitations:['Chronological retrospective replay, not archived pre-tipoff predictions','Historical G/F/C only','No odds or profitability evaluation']};
}
fs.writeFileSync(outPath,JSON.stringify(report,null,2));
const {rows,...summary}=report;console.log(JSON.stringify(summary,null,2));
