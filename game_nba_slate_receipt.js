'use strict';
// Independent NBA prospective evidence, separate from production and private
// market data. The only persisted artifact is score distributions and coverage.
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const engine=require('./game_odds_engine');
const {capture,RUNS,grade}=require('./game_simulator_learning');
const distribution=require('./game_nba_distribution_shadow');
const contextAPI=require('./nba_game_context');
const os=require('node:os'),{spawnSync}=require('node:child_process');
const {testSameDraws}=require('./test_v2_nba_live_capture');
const VERSION='nba-prospective-slate-receipt-v1',VERSION2='nba-prospective-slate-receipt-v2',MIN=60000,BUFFER=20*MIN;
const stamp=x=>Date.parse(x),iso=t=>new Date(t).toISOString();
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const day=t=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));
const hex=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const sha256=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function fixture(g){return {game_id:String(g.id),starts_at:iso(stamp(g.date)),home_team:g.home,away_team:g.away};}
function slate(feed,now,expectedDay){
 if(expectedDay!==undefined&&expectedDay!==day(now))throw Error('Requested basketball date is no longer current');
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
 const payload={schema:meta.availability_refresh?VERSION2:VERSION,status:'RESEARCH_ONLY',input_commit:meta.input_commit,engine_commit:meta.engine_commit,
  started_at:meta.started_at,completed_at:completedAt,coverage,records,provider_requests:0,db_requests:0,promotion:false};
 if(meta.availability_refresh)payload.availability_refresh=meta.availability_refresh;
 const receipt={...payload,digest:hash(payload)};
 if(!verify(receipt))throw Error('Invalid receipt');
 return receipt;
}
function verify(receipt){
 try{
  const {digest,...p}=receipt;
  if(![VERSION,VERSION2].includes(p.schema)||p.status!=='RESEARCH_ONLY'||p.promotion!==false||p.provider_requests!==0||p.db_requests!==0||
     !hex(p.input_commit)||!hex(p.engine_commit)||hash(p)!==digest||!Array.isArray(p.coverage)||!Array.isArray(p.records)||
     !Number.isFinite(stamp(p.started_at))||!Number.isFinite(stamp(p.completed_at))||stamp(p.started_at)>stamp(p.completed_at))return false;
  const v2=p.schema===VERSION2;
  if(v2&&!validRefresh(p.availability_refresh,stamp(p.started_at),stamp(p.completed_at)))return false;
  if(!v2&&Object.hasOwn(p,'availability_refresh'))return false;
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
    if(v2){
     const t=stamp(c.simulation_started_at),inj=stamp(c.availability_timestamp),tip=stamp(c.starts_at);
     if(!Number.isFinite(t)||t<stamp(p.started_at)||t>stamp(r.captured_at)||tip-t<=BUFFER||
        !Number.isFinite(inj)||inj>t||t-inj>12*60*MIN||tip-t<=90*MIN&&t-inj>15*MIN||
        !['PINNED_FEED','ESPN_REFRESH'].includes(c.availability_source))return false;
     if(c.availability_source==='ESPN_REFRESH'&&(p.availability_refresh.status!=='REFRESHED'||inj!==stamp(p.availability_refresh.retrieved_at)))return false;
    }
    records.delete(c.game_id);
   }else if(r||!['TOO_CLOSE_TO_TIP','PREGAME_MODEL_HELD','FULL_SIMULATION_HELD','DISTRIBUTION_HELD',...(v2?['STALE_AVAILABILITY_HELD','AVAILABILITY_REFRESH_FAILED']:[])].includes(c.status))return false;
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
function validRefresh(r,start,end){
 if(!r||typeof r!=='object')return false;
 if(r.status==='NOT_NEEDED'||r.status==='FAILED')return r.attempts===(r.status==='FAILED'?1:0)&&Object.keys(r).length===2;
 const t=stamp(r.retrieved_at);
 return r.status==='REFRESHED'&&r.attempts===1&&r.source==='ESPN'&&Number.isFinite(t)&&t>=start&&t<=end&&
  sha256(r.response_sha256)&&sha256(r.normalized_snapshot_sha256)&&Number.isInteger(r.records)&&r.records>=5&&Object.keys(r).length===7;
}
function validFresh(f,now){
 const t=stamp(f?.generated_at);
 return f?.status==='ok'&&f.source==='ESPN'&&sha256(f.response_sha256)&&Number.isFinite(t)&&t<=now&&now-t<=15*MIN&&
  Array.isArray(f.injuries)&&f.injuries.length>=5&&f.injuries.every(r=>typeof r.player==='string'&&r.player.trim()&&typeof r.status==='string'&&r.status.trim());
}
function freshForGame(timestamp,tip,now){
 const t=stamp(timestamp);
 return Number.isFinite(t)&&t<=now&&now-t<=12*60*MIN&&(tip-now>90*MIN||now-t<=15*MIN);
}
// Only one free availability refresh attempt per invocation. Reuse its result
// for subsequent fixtures while valid; never fall back to stale near-tip data.
function availabilityGate(data,loader,clock=Date.now){
 let snapshot=null,receipt={status:'NOT_NEEDED',attempts:0};
 function select(g){
  let now=clock(),tip=stamp(g.date);
  if(!Number.isFinite(tip)||tip<=now+BUFFER)return {status:'TOO_CLOSE_TO_TIP'};
  const otherFresh=(d,h)=>d&&(!d.status||d.status==='ok')&&Number.isFinite(stamp(d.generated_at))&&stamp(d.generated_at)<=now&&now-stamp(d.generated_at)<=h*60*MIN;
  if(!otherFresh(data.feed,12)||!otherFresh(data.rosters,72))return {status:'PREGAME_MODEL_HELD'};
  const choose=()=>{
   const injuries=snapshot&&validFresh(snapshot,now)?snapshot:data.injuries;
   const effective=contextAPI.availability(data.gameContext,g,injuries,now);
   return {injuries,effective,source:injuries===snapshot&&stamp(effective?.generated_at)===stamp(snapshot?.generated_at)?'ESPN_REFRESH':'PINNED_FEED'};
  };
  let chosen=choose();
  const usable=()=>Array.isArray(chosen.effective?.injuries)&&(!chosen.effective.status||chosen.effective.status==='ok')&&freshForGame(chosen.effective.generated_at,tip,now);
  if(usable())return {status:'READY',...chosen};
  if(tip-now>90*MIN)return {status:'STALE_AVAILABILITY_HELD'};
  if(receipt.attempts===0){
   receipt={status:'FAILED',attempts:1};
   try{
    const before=now;const f=loader(g);now=clock();
    if(!validFresh(f,now)||stamp(f.generated_at)<before)throw Error('Invalid refreshed availability');
    snapshot=f;receipt={status:'REFRESHED',attempts:1,source:'ESPN',retrieved_at:f.generated_at,response_sha256:f.response_sha256,
     normalized_snapshot_sha256:hash(f.injuries),records:f.injuries.length};
   }catch{return {status:'AVAILABILITY_REFRESH_FAILED'};}
  }
  now=clock();
  if(tip<=now+BUFFER)return {status:'TOO_CLOSE_TO_TIP'};
  chosen=choose();
  return usable()?{status:'READY',...chosen}:{status:receipt.status==='FAILED'?'AVAILABILITY_REFRESH_FAILED':'STALE_AVAILABILITY_HELD'};
 }
 return {select,evidence:()=>({...receipt})};
}
function loadFresh(g){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nba-availability-'));
 try{
  const input=path.join(dir,'request.json'),output=path.join(dir,'snapshot.json');
  fs.writeFileSync(input,JSON.stringify({status:'STALE_NEAR_TIP_REFRESH_REQUIRED',starts_at:g.date}),{flag:'wx'});
  const result=spawnSync(process.env.PYTHON||'python3',[path.join(__dirname,'scripts/v2_nba_refresh_availability.py'),input,output],{timeout:40000,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  if(result.error||result.status!==0)throw Error('Availability refresh unavailable');
  return JSON.parse(fs.readFileSync(output,'utf8'));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
function run(feedDir,inputCommit,engineCommit,expectedDay){
 const read=n=>JSON.parse(fs.readFileSync(path.join(feedDir,n),'utf8'));
 const data={feed:read('nba_games.json'),injuries:read('nba_injuries.json'),rosters:read('nba_rosters.json'),gameContext:read('nba_game_context.json')};
 return runData(data,inputCommit,engineCommit,{expectedDay});
}
// Dependency injection is limited to the research runner for offline regression tests.
// The CLI calls this with the real engine, clock and free-source loader.
function runData(data,inputCommit,engineCommit,{loader=loadFresh,api=engine,engineVersion=version(),expectedDay}={}){
 const now=Date.now(),games=slate(data.feed,now,expectedDay),meta={input_commit:inputCommit,engine_commit:engineCommit,started_at:iso(now)};
 const coverage=[],records=[],v=engineVersion,gate=availabilityGate(data,loader);
 for(const g of games){
  const c=fixture(g);let model,sim,row,choice,started,availability;
  const hold=status=>coverage.push({...c,status});
  try{
   // Re-evaluate after model build if the near-tip boundary was crossed.
   for(let attempt=0;attempt<2;attempt++){
    choice=gate.select(g);
    if(choice.status!=='READY')break;
    model=api.nbaGame(g,data.feed,{injuries:choice.injuries,rosters:data.rosters,gameContext:data.gameContext,now:Date.now(),integrateStrength:true,allowScoreFallback:false});
    if(model.rotationFallback||model.strengthError||!model.possessionModel?.strengthAnchor)throw Error('Unavailable');
    started=Date.now();availability=model.possessionModel.inputTimes.injuries;
    if(stamp(g.date)<=started+BUFFER){choice={status:'TOO_CLOSE_TO_TIP'};break;}
    if(stamp(availability)===stamp(choice.effective.generated_at)&&freshForGame(availability,stamp(g.date),started))break;
    if(attempt===1)choice={status:'STALE_AVAILABILITY_HELD'};
   }
  }catch{hold('PREGAME_MODEL_HELD');continue;}
  if(choice.status!=='READY'){hold(choice.status);continue;}
  try{
   row=capture([],{sport:'NBA',mode:'ui-strength',game_id:String(g.id),starts_at:g.date,model},v,started,
    {simulate(...args){sim=api.simulate(...args);return sim;}});
  }catch{hold('FULL_SIMULATION_HELD');continue;}
  try{testSameDraws(row,sim);}catch{hold('DISTRIBUTION_HELD');continue;}
  const frozen=privateFree(row);
  records.push(frozen);coverage.push({...c,status:'CAPTURED',availability_source:choice.source,availability_timestamp:availability,simulation_started_at:iso(started)});
  console.log('NBA_SLATE_GAME_CAPTURED',{game:frozen.game_id,draws:RUNS,checks:9,availability_source:choice.source});
 }
 return seal({...meta,availability_refresh:gate.evidence()},coverage,records,iso(Date.now()));
}
if(require.main===module){
 try{
  const r=run(process.argv[2],process.argv[3],process.argv[4],process.argv[6]);
  fs.writeFileSync(process.argv[5],JSON.stringify(r,null,2)+'\n',{flag:'wx'});
  console.log('NBA_SLATE_RECEIPT',JSON.stringify({status:r.records.length===r.coverage.length&&r.records.length?'COMPLETE':r.records.length?'PARTIAL':'HELD',
   scheduled:r.coverage.length,captured:r.records.length,held:r.coverage.filter(c=>c.status!=='CAPTURED').map(c=>c.status),
   draws:r.records.length*RUNS,digest:r.digest,availability_refresh:r.availability_refresh,provider_requests:0,db_requests:0,promotion:false}));
  if(!r.records.length)process.exitCode=1;
 }catch{console.log('NBA_SLATE_RECEIPT {"status":"UNAVAILABLE","provider_requests":0,"db_requests":0}');process.exitCode=1;}
}
module.exports={slate,privateFree,seal,verify,gradeSlate,availabilityGate,freshForGame,runData};
