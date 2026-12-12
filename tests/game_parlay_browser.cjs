'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

function nbaFixtures(root,now){
 const read=file=>JSON.parse(fs.readFileSync(path.join(root,'data',file+'.json'),'utf8'));
 const games=read('nba_games'),injuries=read('nba_injuries'),rosters=read('nba_rosters');
 const original=Date.parse(games.generated_at), shift=now-original;
 if(!Number.isFinite(shift))throw Error('NBA fixture timestamp unavailable');
 games.generated_at=injuries.generated_at=rosters.generated_at=new Date(now-60000).toISOString();
 for(const g of games.games){
  const date=Date.parse(g.date);
  if(Number.isFinite(date))g.date=new Date(date+shift).toISOString();
 }
 const engine=require('../game_odds_engine');
 // Pick the first scheduled fixture with a supported shared possession model.
 // Date shifting keeps the checked-in game history usable on later CI runs.
 const scheduled=games.games.filter(g=>g.status==='STATUS_SCHEDULED');
 const finished=games.games.filter(g=>g.status==='STATUS_FINAL').slice().sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
 const rematches=finished.slice(0,8).map((g,i)=>({id:'browser-nba-'+i,home:g.home,away:g.away,season_type:2,
  status:'STATUS_SCHEDULED',date:new Date(now+4*3600000).toISOString()}));
 const target=[...scheduled,...rematches].find(g=>{
  const tip=Date.parse(g.date);
  if(g.status!=='STATUS_SCHEDULED'||tip<=now+60000||tip>now+72*3600000)return false;
  try{
   const model=engine.nbaGame(g,games,{injuries,rosters,now,integrateStrength:true});
   return !!model.possessionModel?.strengthAnchor&&!model.rotationFallback;
  }catch{return false;}
 });
 assert.ok(target,'No supported NBA game in the checked-in fixture');
 games.games=[...finished,target];
 return {target,games,injuries,rosters};
}

(async()=>{
 const root=path.resolve(__dirname,'..');
 const now=Date.now();
 const games=Array.from({length:4},(_,i)=>({
  game_id:'2026_14_A'+i+'_H'+i,home:'Home '+i,away:'Away '+i,
  kickoff_at:new Date(now+(i+1)*3600000).toISOString(),
  projected_home_points:27+i,projected_away_points:18,
  model_inputs:{home:{games:12},away:{games:12}}
 }));
 const fixtures={
  'game_picks.json':{season:2026,week:14,generated_at:new Date(now-3600000).toISOString(),games},
  'game_picks_backtest.json':{records:Array.from({length:45},(_,i)=>({
   season:2025,week:9,projected_home:24,projected_away:20,actual_home:20+i%9,actual_away:17+i%7
  }))},
  'game_score_results.json':{generated_at:new Date(now-3600000).toISOString(),games:{}}
 };
 const nba=nbaFixtures(root,now);
 fixtures['nba_games.json']=nba.games;
 fixtures['nba_injuries.json']=nba.injuries;
 fixtures['nba_rosters.json']=nba.rosters;
 const browser=await chromium.launch({headless:true,executablePath:process.env.PARLAY_CHROMIUM_PATH||undefined});
 try{
  const context=await browser.newContext({serviceWorkers:'block'});
  const issued=[],errors=[];
  const origin='https://parlay.test';
  await context.route(origin+'/**',async route=>{
   const pathname=new URL(route.request().url()).pathname.slice(1);
   if(pathname.startsWith('data/')){
    const fixture=fixtures[pathname.slice(5)];
    return fixture?route.fulfill({json:fixture}):route.fulfill({status:404});
   }
   if(!/^[a-z0-9_-]+\.(html|js)$/i.test(pathname))return route.fulfill({status:404});
   const full=path.join(root,pathname);
   return fs.existsSync(full)?route.fulfill({path:full,contentType:pathname.endsWith('.js')?'application/javascript':'text/html'}):route.fulfill({status:404});
  });
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.message));
  // Observe actual messages to the worker without replacing its implementation.
  await page.exposeFunction('recordParlayWorker',message=>issued.push(message));
  await page.addInitScript(()=>{
   const send=Worker.prototype.postMessage;
   Worker.prototype.postMessage=function(message,...rest){
    if(message.parlaySource)window.recordParlayWorker({id:message.requestId,paired:message.captureJointScores});
    return send.call(this,message,...rest);
   };
  });
  await page.goto(origin+'/game-odds.html?sport=NBA');
  await page.waitForFunction(()=>document.getElementById('gameParlayLink')?.href.endsWith('?sport=NBA'));
  await page.locator('#sportNFL').click();
  assert.match(await page.locator('#gameParlayLink').getAttribute('href'),/game-parlay.html\?sport=NFL$/);
  errors.length=0;
  await page.locator('#gameParlayLink').click();
  await page.waitForFunction(()=>!document.getElementById('generate').disabled);
  assert.equal(await page.locator('#price-source').inputValue(),'simulation');
  assert.equal(await page.locator('#manual-entries').isVisible(),false);
  await page.locator('#mode').selectOption('custom');
  const gamesList=page.locator('#custom input');
  await gamesList.nth(1).check();
  await gamesList.nth(3).check();
  await page.locator('#size').selectOption('2');
  await page.locator('#markets input[value=ATS]').uncheck();
  await page.locator('#markets input[value=TOTAL]').uncheck();
  await page.locator('#generate').click();
  await page.locator('#result h2').waitFor();
  assert.equal(await page.locator('#result h2').textContent(),'Unpriced research');
  assert.match(await page.locator('#result').textContent(),/Ticket simulation confidence/);
  assert.deepEqual(issued,[{id:games[1].game_id,paired:true},{id:games[3].game_id,paired:true}]);
  const records=await page.evaluate(()=>JSON.parse(localStorage.getItem('prop-shop-game-parlay-v1')));
  assert.equal(records.length,1);
  assert.equal(records[0].bookPrice,null);
  assert.deepEqual(records[0].legs.map(l=>l.gameId).sort(), [games[1].game_id,games[3].game_id]);
  assert.ok(records[0].legs.every(l=>l.market==='ML'&&l.win>0&&records[0].createdAt<Date.parse(l.kickoff)));
  await page.locator('#mode').selectOption('same');
  await page.locator('#generate').click();
  await page.waitForFunction(()=>document.getElementById('status').textContent.includes('No compatible ticket'));
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('prop-shop-game-parlay-v1')).length),1);
  assert.deepEqual(errors,[]);
  issued.length=0;
  await page.goto(origin+'/game-parlay.html?sport=NBA');
  await page.waitForFunction(()=>!document.getElementById('generate').disabled);
  assert.equal(await page.locator('#simulator-link').getAttribute('href'),'./game-odds.html?sport=NBA');
  await page.locator('#mode').selectOption('same');
  await page.locator('#generate').click();
  await page.locator('#result h2').waitFor({timeout:240000});
  assert.equal(await page.locator('#result h2').textContent(),'Unpriced research');
  assert.match(await page.locator('#result').textContent(),/Ticket simulation confidence/);
  const allRecords=await page.evaluate(()=>JSON.parse(localStorage.getItem('prop-shop-game-parlay-v1')));
  const nbaRecords=allRecords.filter(r=>r.sport==='NBA');
  assert.equal(nbaRecords.length,1);
  assert.deepEqual(issued,[{id:String(nba.target.id),paired:true}]);
  assert.equal(nbaRecords[0].legs.length,2);
  assert.ok(nbaRecords[0].legs.some(l=>l.market==='TOTAL'));
  assert.ok(nbaRecords[0].legs.every(l=>l.gameId===String(nba.target.id)&&nbaRecords[0].createdAt<Date.parse(l.kickoff)));
  assert.match(nbaRecords[0].models[0].v,/possession/i);
  assert.deepEqual(errors,[]);
  nba.injuries.generated_at=new Date(now-13*3600000).toISOString();
  await page.reload();
  await page.waitForFunction(()=>!document.getElementById('generate').disabled);
  await page.locator('#mode').selectOption('same');
  await page.locator('#generate').click();
  await page.waitForFunction(()=>/Fresh game|stale/i.test(document.getElementById('status').textContent));
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('prop-shop-game-parlay-v1')).length),2);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
 console.log('Browser: NFL and NBA odds-free 100k workers, saved tickets, custom filters and stale-input pass');
})().catch(error=>{console.error(error);process.exitCode=1;});
