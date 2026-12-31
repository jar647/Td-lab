'use strict';
// Independent NBA prospective evidence, separate from production and private
// market data. The only persisted artifact is score distributions and coverage.
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const engine=require('./game_odds_engine');
const {capture,RUNS,grade}=require('./game_simulator_learning');
const distribution=require('./game_nba_distribution_shadow');
const {testSameDraws}=require('./test_v2_nba_live_capture');
const VERSION='nba-prospective-slate-receipt-v1',BUFFER=20*60000;
const stamp=x=>Date.parse(x),iso=t=>new Date(t).toISOString();
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const day=t=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));
const hex=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
function fixture(g){return {game_id:String(g.id),starts_at:iso(stamp(g.date)),home_team:g.home,away_team:g.away};}
function slate(feed,now){
 const games=(feed.games||[]).filter(g=>g.status==='STATUS_SCHEDULED'&&Number(g.season_type)===2&&
   stamp(g.date)>now&&day(stamp(g.date))===day(now))
   .sort((a,b)=>stamp(a.date)-stamp(b.date)||String(a.id).localeCompare(String(b.id)));
 if(new Set(games.map(g=>String(g.id))).size!==games.length)throw Error('Ambiguous schedule');
 return games;
}
function privateFree(r){
 // Deliberate allowlist: no private odds, raw players, context payload,
 // branches' other model diagnostics, or current sportsbook quotes.
 const fields=['key','sport','mode','group','engine_version','model_version','game_id','starts_at','captured_at','home_team','away_team','draws','seed','nba_score_distribution'];
 const out=Object.fromEntries(fields.map(k=>[k,r[k]]));
 const f=r.forecast;
 out.forecast={basis:f.basis,home:f.home,away:f.away,margin:f.margin,total:f.total,
  probabilities:f.probabilities,margin_interval:f.margin_interval,total_interval:f.total_interval};
 out.grade=null;
 return out;
}
const validFixture=f=>typeof f?.game_id==='string'&&f.game_id&&typeof f?.home_team==='string'&&typeof f?.away_team==='string'&&f.home_team!==f.away_team&&Number.isFinite(stamp(f.starts_at));
const sameFixture=(a,b)=>['game_id','home_team','away_team'].every(k=>a[k]===b[k])&&stamp(a.starts_at)===stamp(b.starts_at);
function seal(meta,coverage,records,completedAt){
 if(!hex(meta.input_commit)||!hex(meta.engine_commit)||!Number.isFinite(stamp(meta.started_at))||
    !Number.isFinite(stamp(completedAt))||stamp(meta.started_at)>stamp(completedAt))throw Error('Invalid receipt provenance');
 const payload={schema:VERSION,status:'RESEARCH_ONLY',input_commit:meta.input_commit,engine_commit:meta.engine_commit,
  started_at:meta.started_at,completed_at:completedAt,coverage,records,provider_requests:0,db_requests:0,promotion:false};
 const receipt={...payload,digest:hash(payload)};
 if(!verify(receipt))throw Error('Invalid receipt');
 return receipt;
}
function verify(receipt){
 try{
  const {digest,...p}=receipt;
  if(p.schema!==VERSION||p.status!=='RESEARCH_ONLY'||p.promotion!==false||p.provider_requests!==0||p.db_requests!==0||
     !hex(p.input_commit)||!hex(p.engine_commit)||hash(p)!==digest||!Array.isArray(p.coverage)||!Array.isArray(p.records)||
     !Number.isFinite(stamp(p.started_at))||!Number.isFinite(stamp(p.completed_at))||stamp(p.started_at)>stamp(p.completed_at))return false;
  const ids=new Set(),records=new Map();
  for(const r of p.records){
   if(records.has(r.game_id)||!distribution.verified(r)||r.mode!=='ui-strength'||r.grade!==null||
      !validFixture(r)||stamp(r.captured_at)<stamp(p.started_at)||stamp(r.captured_at)>stamp(p.completed_at)||
      JSON.stringify(r)!==JSON.stringify(privateFree(r)))return false;
   records.set(r.game_id,r);
  }
  for(const c of p.coverage){
   if(!validFixture(c)||ids.has(c.game_id)||stamp(c.starts_at)<=stamp(p.started_at))return false;
   ids.add(c.game_id);const r=records.get(c.game_id);
   if(c.status==='CAPTURED'){
    if(!r||!sameFixture(c,r))return false;
    records.delete(c.game_id);
   }else if(r||!['TOO_CLOSE_TO_TIP','PREGAME_MODEL_HELD','FULL_SIMULATION_HELD','DISTRIBUTION_HELD'].includes(c.status))return false;
  }
  return records.size===0;
 }catch{return false;}
}
function gradeSlate(receipt,feed,asOf){
 if(!verify(receipt)||!Number.isFinite(asOf)||asOf<stamp(receipt.completed_at)||
    !Number.isFinite(stamp(feed.generated_at))||stamp(feed.generated_at)>asOf||stamp(feed.generated_at)<stamp(receipt.started_at))throw Error('Invalid grading input');
 const graded=[],coverage={awaiting_final:0,fixture_mismatch:0,invalid_final:0,graded:0};
 for(const r of receipt.records){
  const matches=(feed.games||[]).filter(g=>String(g.id)===r.game_id);
  if(matches.length!==1){coverage.fixture_mismatch++;continue;}
  const g=matches[0];
  if(!sameFixture(fixture(g),r)){coverage.fixture_mismatch++;continue;}
  if(g.status!=='STATUS_FINAL'){coverage.awaiting_final++;continue;}
  if(stamp(r.starts_at)>=asOf||stamp(feed.generated_at)<=stamp(r.starts_at)){coverage.invalid_final++;continue;}
  const actual=engine.gamePoints(g);
  if(!actual||actual.homePoints===actual.awayPoints){coverage.invalid_final++;continue;}
  const result=grade(r,{home:actual.homePoints,away:actual.awayPoints,source:'existing NBA final box-score feed'},asOf);
  if(!result.grade){coverage.invalid_final++;continue;}
  graded.push(result);coverage.graded++;
 }
 const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
 return {status:'RESEARCH_ONLY',receipt_digest:receipt.digest,coverage,graded,
  summary:{margin_mae:mean(graded.map(r=>Math.abs(r.grade.errors.margin))),total_mae:mean(graded.map(r=>Math.abs(r.grade.errors.total))),
   home_win_brier:mean(graded.map(r=>(r.forecast.probabilities.home-Number(r.grade.actual.home>r.grade.actual.away))**2))},promotion:false};
}
function version(){
 const files=['game_odds_engine.js','nba_possession_engine.js','nba_game_context.js','nba_spread_strength.js','nba_game_candidate.js'];
 return crypto.createHash('sha256').update(files.map(f=>f+'\n'+fs.readFileSync(path.join(__dirname,f),'utf8')).join('\n')).digest('hex');
}
function run(feedDir,inputCommit,engineCommit){
 const read=n=>JSON.parse(fs.readFileSync(path.join(feedDir,n),'utf8'));
 const feed=read('nba_games.json'),injuries=read('nba_injuries.json'),rosters=read('nba_rosters.json'),gameContext=read('nba_game_context.json');
 const now=Date.now(),games=slate(feed,now),meta={input_commit:inputCommit,engine_commit:engineCommit,started_at:iso(now)};
 const coverage=[],records=[],v=version();
 for(const g of games){
  const c=fixture(g);let model,sim,row;
  const hold=status=>coverage.push({...c,status});
  if(stamp(g.date)<=Date.now()+BUFFER){hold('TOO_CLOSE_TO_TIP');continue;}
  try{
   model=engine.nbaGame(g,feed,{injuries,rosters,gameContext,now:Date.now(),integrateStrength:true,allowScoreFallback:false});
   if(model.rotationFallback||model.strengthError||!model.possessionModel?.strengthAnchor)throw Error('Unavailable');
  }catch{hold('PREGAME_MODEL_HELD');continue;}
  try{
   row=capture([],{sport:'NBA',mode:'ui-strength',game_id:String(g.id),starts_at:g.date,model},v,Date.now(),
    {simulate(...args){sim=engine.simulate(...args);return sim;}});
  }catch{hold('FULL_SIMULATION_HELD');continue;}
  try{testSameDraws(row,sim);}catch{hold('DISTRIBUTION_HELD');continue;}
  const frozen=privateFree(row);
  records.push(frozen);coverage.push({...c,status:'CAPTURED'});
  console.log('NBA_SLATE_GAME_CAPTURED',{game:frozen.game_id,draws:RUNS,checks:9});
 }
 return seal(meta,coverage,records,iso(Date.now()));
}
if(require.main===module){
 try{
  const r=run(process.argv[2],process.argv[3],process.argv[4]);
  fs.writeFileSync(process.argv[5],JSON.stringify(r,null,2)+'\n',{flag:'wx'});
  console.log('NBA_SLATE_RECEIPT',JSON.stringify({status:r.records.length===r.coverage.length&&r.records.length?'COMPLETE':r.records.length?'PARTIAL':'HELD',
   scheduled:r.coverage.length,captured:r.records.length,held:r.coverage.filter(c=>c.status!=='CAPTURED').map(c=>c.status),
   draws:r.records.length*RUNS,digest:r.digest,provider_requests:0,db_requests:0,promotion:false}));
  if(!r.records.length)process.exitCode=1;
 }catch{console.log('NBA_SLATE_RECEIPT {"status":"UNAVAILABLE","provider_requests":0,"db_requests":0}');process.exitCode=1;}
}
module.exports={slate,privateFree,seal,verify,gradeSlate};
