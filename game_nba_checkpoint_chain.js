'use strict';
// Replay every advancing checkpoint from the pinned original report before
// any results retrieval. No-op runs leave the head unchanged; the chain is
// bounded by the number of immutable games, not by the number of attempts.
const fs=require('node:fs'),crypto=require('node:crypto');
const {verifyCohort}=require('./game_nba_cohort_grading');
const {validate,combine,PIN}=require('./game_nba_incremental_grade');
const {run}=require('./game_nba_final_recovery');
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const BOOTSTRAP='b365b215466d78a066e9612abd56f669ee7e4fa6e68b78877135206da488490f';
function seal(anchor,steps,head){
 const p={schema:'nba-cohort-checkpoint-chain-v1',anchor_digest:anchor,steps,head_digest:head};
 return {...p,digest:hash(p)};
}
function replay(anchor,chain,all,orig,rec,pin=PIN){
 if(anchor.digest!==pin||anchor.schema!=='nba-cohort-grading-v2')throw Error('Anchor pin mismatch');
 validate(anchor,all,orig,rec);
 const {digest,...p}=chain;
 if(hash(p)!==digest||p.schema!=='nba-cohort-checkpoint-chain-v1'||p.anchor_digest!==pin||
 !Array.isArray(p.steps)||p.steps.length>all.length||Object.keys(p).length!==4)throw Error('Invalid grading chain');
 let head=anchor;
 for(const step of p.steps){
  if(Object.keys(step).length!==2)throw Error('Unexpected chain step');
  const next=combine(head,step.attempt,all,orig,rec,head.digest);
  if(next.coverage.newly_graded<1||!equal(next,step.checkpoint))throw Error('Invalid checkpoint advance');
  head=next;
 }
 if(head.digest!==p.head_digest)throw Error('Chain head mismatch');
 return head;
}
function advance(anchor,chain,attempt,all,orig,rec,pin=PIN){
 const head=replay(anchor,chain,all,orig,rec,pin);
 const report=combine(head,attempt,all,orig,rec,head.digest);
 const next=report.coverage.newly_graded?seal(pin,[...chain.steps,{attempt,checkpoint:report}],report.digest):chain;
 replay(anchor,next,all,orig,rec,pin);
 return {chain:next,report};
}
function verifyPredecessor(anchor,chain,attempt,report,all,orig,rec,pin=PIN){
 const head=replay(anchor,chain,all,orig,rec,pin);
 // The artifact must contain a consistent last attempt as well as a valid chain.
 // A run with new results must be the nonempty head; a no-op must recompute.
 if(report.coverage?.newly_graded>0){
  const last=chain.steps.at(-1);
  if(!last||!equal(last.attempt,attempt)||!equal(head,report))throw Error('Predecessor advance mismatch');
 }else{
  const calculated=combine(head,attempt,all,orig,rec,head.digest);
  if(calculated.coverage.newly_graded!==0||!equal(calculated,report))throw Error('Predecessor no-op mismatch');
 }
 return head;
}
async function execute(original,recovery,anchor,chain,feed,commit,opts={}){
 const all=verifyCohort(original,recovery),orig=original.digest,rec=recovery.digest;
 const head=replay(anchor,chain,all,orig,rec);
 const retained=validate(head,all,orig,rec);
 const attempt=await run(original,recovery,feed,commit,{...opts,retained});
 return {attempt,...advance(anchor,chain,attempt,all,orig,rec)};
}
function bootstrap(anchor,attempt,report,all,orig,rec){
 const verified=combine(anchor,attempt,all,orig,rec,PIN);
 if(verified.digest!==BOOTSTRAP||!equal(verified,report)||verified.coverage.newly_graded!==0)throw Error('Bootstrap evidence mismatch');
 return seal(PIN,[],PIN);
}
if(require.main===module)(async()=>{try{
 const [first,second,anchorPath,previousDir,previousRun,feed,commit,out]=process.argv.slice(2),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
 const original=read(first),recovery=read(second),anchor=read(anchorPath),all=verifyCohort(original,recovery);
 const previousAttempt=read(previousDir+'/attempt.json'),previousReport=read(previousDir+'/incremental.json');
 const chain=previousRun==='53077036134'?bootstrap(anchor,previousAttempt,previousReport,all,original.digest,recovery.digest):read(previousDir+'/chain.json');
 if(previousRun!=='53077036134')verifyPredecessor(anchor,chain,previousAttempt,previousReport,all,original.digest,recovery.digest);
 if(Date.now()<Date.parse(previousReport.graded_as_of))throw Error('Clock predates predecessor');
 const {attempt,report,chain:next}=await execute(original,recovery,anchor,chain,read(feed),commit);
 for(const [name,value] of Object.entries({'attempt.json':attempt,'incremental.json':report,'chain.json':next}))fs.writeFileSync(out+'/'+name,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
 console.log('NBA_CHECKPOINT_CHAIN',JSON.stringify({prior_run:previousRun,prior_head:chain.head_digest,head:next.head_digest,chain_steps:next.steps.length,advanced:next.head_digest!==chain.head_digest,coverage:report.coverage,summary:report.summary,summary_requests:attempt.result_recovery?.requests??0,scoreboard_requests:attempt.scoreboard.requests,provider_requests:0,db_requests:0,promotion:false}));
}catch(e){console.log('NBA_CHECKPOINT_HELD',JSON.stringify({reason:e.message,promotion:false}));process.exitCode=1;}})();
module.exports={seal,replay,advance,execute,bootstrap,verifyPredecessor};
