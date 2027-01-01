'use strict';
// Workflow glue: no odds calls or writes to production.
const fs=require('node:fs');
const {slate}=require('./game_nba_slate_receipt');
const {verifySidecar}=require('./game_nba_prospective_learning');
const read=p=>p===null?null:JSON.parse(fs.readFileSync(p,'utf8'));
if(require.main===module){try{
 const [mode,...args]=process.argv.slice(2);
 if(mode==='preflight'){
  const upcoming=slate(read(args[0]),Date.now(),args[1]).length;
  fs.appendFileSync(process.env.GITHUB_OUTPUT,'upcoming='+upcoming+'\n');
  console.log('NBA_LEARNING_CAPTURE_PREFLIGHT',JSON.stringify({upcoming,status:upcoming?'READY':'NO_UPCOMING_FIXTURES',provider_requests:0,db_requests:0}));
 }else if(mode==='verify'||mode==='verify-archive'){
  const [o,r,a,c,target,historyMeta,sidecar,published,out]=mode==='verify-archive'?[args[0],null,null,null,...args.slice(1)]:args;
  const result=verifySidecar(read(o),read(r),read(a),read(c),read(target),read(historyMeta),read(sidecar),read(published));
  fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  console.log('NBA_LEARNING_PUBLICATION',JSON.stringify(result));
 }else throw Error('Invalid workflow mode');
}catch(e){console.log('NBA_LEARNING_CAPTURE_HELD',JSON.stringify({reason:e.message,promotion:false}));process.exitCode=1;}}
