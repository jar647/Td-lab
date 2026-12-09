'use strict';
const fs=require('node:fs'),path=require('node:path');
const {gradeCapture,reportCaptures}=require('./game_simulator_capture_grading');
async function run({url,key,feeds,fetchImpl=globalThis.fetch,now=Date.now()}){
 if(!url||!key)throw Error('Missing server storage configuration');
 const base=new URL(url);
 if(base.protocol!=='https:')throw Error('HTTPS required');
 const headers={apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'};
 async function request(table,query,options={}){
  const u=new URL('/rest/v1/'+table,base);u.search=query.toString();
  const r=await fetchImpl(u,{...options,headers:{...headers,...options.headers}});
  if(!r.ok)throw Error('Grading storage HTTP '+r.status);
  return r;
 }
 async function all(table,order){
  const rows=[];
  for(let offset=0;;offset+=200){
   const q=new URLSearchParams({select:'*',order,limit:'200',offset:String(offset)});
   const batch=await (await request(table,q)).json();
   if(!Array.isArray(batch)||batch.length>200)throw Error('Invalid storage page');
   rows.push(...batch);
   if(batch.length<200)return rows;
  }
 }
 const rows=await all('game_simulator_forecasts','id.asc'),grades=await all('game_simulator_grades','forecast_id.asc');
 const gradedIds=new Set(grades.map(g=>g.forecast_id));
 let inserted=0;
 for(const row of rows){
  if(gradedIds.has(row.id))continue;
  const g=gradeCapture(row,feeds,now);if(!g)continue;
  const r=await request('game_simulator_grades',new URLSearchParams({on_conflict:'forecast_id'}),{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=representation'},body:JSON.stringify(g)});
  const saved=await r.json();
  if(!Array.isArray(saved)||saved.length>1)throw Error('Invalid grade receipt');
  if(saved.length){grades.push(saved[0]);gradedIds.add(row.id);inserted++;}
 }
 // Reload grades so concurrent duplicate inserts cannot distort the report.
 const finalGrades=await all('game_simulator_grades','forecast_id.asc');
 return {captured:rows.length,graded:rows.filter(r=>finalGrades.some(g=>g.forecast_id===r.id)).length,inserted,groups:reportCaptures(rows,finalGrades)};
}
if(require.main===module){
 const read=name=>JSON.parse(fs.readFileSync(path.join(__dirname,'data',name),'utf8'));
 run({url:process.env.SUPABASE_URL,key:process.env.SUPABASE_SERVICE_ROLE_KEY,feeds:{nbaFeed:read('nba_games.json'),nflFinals:read('game_score_results.json')}}).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={run};
