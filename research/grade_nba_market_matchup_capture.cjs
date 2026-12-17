'use strict';
// Grade an immutable artifact against a separately pinned completed-games revision.
// This CLI writes new records to stdout and never edits the forecast file.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {verifyCapture,gradeCapture}=require('./nba_market_capture.cjs');
const [file,ref]=process.argv.slice(2);assert(file&&/^[a-f0-9]{40}$/.test(ref||''),'Usage: node research/grade_nba_market_matchup_capture.cjs <capture.jsonl> <pinned final commit>');
const root=path.resolve(__dirname,'..'),git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:128*1024*1024}).trim();
const data=JSON.parse(git('show',ref+':data/nba_games.json')),blob=git('rev-parse',ref+':data/nba_games.json');
const captures=fs.readFileSync(file,'utf8').split(/\r?\n/).filter(x=>x.startsWith('MARKET_MECHANISM ')).map(x=>JSON.parse(x.slice('MARKET_MECHANISM '.length)));
assert(captures.length,'No forecast records');
for(const c of captures){verifyCapture(c);const finals=data.games.filter(g=>String(g.id)===c.gameId&&g.status==='STATUS_FINAL');assert(finals.length<=1,'Duplicate completed fixture');const result=gradeCapture(c,finals[0]||null);
 console.log('MARKET_MECHANISM_GRADED '+JSON.stringify({...result,gradeFinalRef:ref,gradeFinalBlob:blob,gradedAt:new Date().toISOString()}));}
