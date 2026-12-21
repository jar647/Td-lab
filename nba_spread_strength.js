/* Shared opponent-adjusted spread research. Continuous margins, not legal score outcomes. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;root.CookNBASpreadStrength=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
function fit(history,{ridge=8}={}){
 if(!Number.isFinite(ridge)||ridge<.5||ridge>32)throw Error('Unsupported strength shrinkage');
 const rows=history.map(g=>({h:g.home,a:g.away,y:g.h.pts-g.a.pts,
   venue:String(g.neutralSite)==='true'?0:1,w:1}));
 if(rows.length<40)throw Error('Insufficient historical team strength');
 const teams=[...new Set(rows.flatMap(r=>[r.h,r.a]))],rating=Object.fromEntries(teams.map(t=>[t,0]));
 let home=2;
 // Shrunk least squares on signed game margins, fitted jointly against opponents.
 for(let iter=0;iter<40;iter++){
  home=(rows.reduce((s,r)=>s+r.w*r.venue*(r.y-rating[r.h]+rating[r.a]),0)+12*2)/(rows.reduce((s,r)=>s+r.w*r.venue*r.venue,0)+12);
  for(const t of teams){
   const games=rows.filter(r=>r.h===t||r.a===t);
   rating[t]=games.reduce((s,r)=>s+r.w*(r.h===t?r.y-home*r.venue+rating[r.a]:-r.y+home*r.venue+rating[r.h]),0)/(games.reduce((s,r)=>s+r.w,0)+ridge);
  }
 }
 return {home,rating};
}

function prepare(game,feed,engine,now=Date.now(),options={}){
 const cutoff=now-86400000;
 const hist=engine.records(feed,cutoff),rating=fit(hist,options);
 if(!Number.isFinite(rating.rating[game.home])||!Number.isFinite(rating.rating[game.away]))throw Error('Team rating missing');
 return {version:'nba-possession-strength-prospective-v1',margin:rating.rating[game.home]-rating.rating[game.away]+(String(game.neutralSite)==='true'?0:rating.home),historyGames:hist.length,cutoff:new Date(cutoff).toISOString()};
}
function distribution(candidate,result){
 if(!candidate||!Number.isFinite(candidate.margin)||!result?.audit?.passed||!result.possession)return null;
 const bins=Object.entries(result.scoreBins?.margin||{}).map(([x,n])=>[Number(x),Number(n)]);
 if(!bins.length||bins.some(([x,n])=>!Number.isFinite(x)||!Number.isSafeInteger(n)||n<0))return null;
 const count=bins.reduce((s,[,n])=>s+n,0);
 if(count!==result.runCount)return null;
 const baseline=bins.reduce((s,[x,n])=>s+x*n,0)/count;
 return {...candidate,baseline,shift:candidate.margin-baseline,count,bins};
}
function cover(dist,homeSpread,home){
 if(!dist||!Number.isFinite(homeSpread)||Math.abs(homeSpread%1)!==.5)return null;
 let win=0,loss=0,push=0;
 for(const [x,n] of dist.bins){const v=x+dist.shift+homeSpread;if(v===0)push+=n;else if((v>0)===home)win+=n;else loss+=n;}
 return {win:win/dist.count,loss:loss/dist.count,push:push/dist.count};
}

// Anchor the current rotation forecast to the prior-only rating by comparing
// against a historical-availability reference. Preserve the current lineup's
// modeled difference instead of forcing an injury-blind team rating.
function anchor(game,feed,engine,current,pilot,now,options={}){
 const target=prepare(game,feed,engine,now,options);
 const reference=engine.build(game,feed,{injuries:[]},{},now,{historical:true});
 return anchorPrepared(game,engine,current,pilot,target,reference);
}
function anchorPrepared(game,engine,current,pilot,target,reference){
 // A 1,000-draw preview can misread the sign of a small scoring response.
 // Compare the baseline, reference and candidate with the same larger sample.
 const pilotRuns=5000,seed=6472026;
 if(pilot.home.length!==pilotRuns)pilot=engine.draws(current,pilotRuns,seed);
 const mean=x=>x.reduce((s,v)=>s+v,0)/x.length;
 const margin=x=>mean(x.home)-mean(x.away);
 const baseline=margin(pilot),referenceMargin=margin(engine.draws(reference,pilotRuns,seed));
 const correction=Math.max(-8,Math.min(8,target.margin-referenceMargin));
 // Approximate shot sensitivity; bound probability offsets to avoid extreme changes.
 const cap=v=>Math.max(-.025,Math.min(.025,v));
 const offset=cap(correction/(current.pace*4)),targetMargin=baseline+correction;
 const run=value=>{
  const model={...current,strengthAnchor:{version:'nba-possession-strength-events-v3',ratingMargin:target.margin,referenceMargin,originalMargin:baseline,targetMargin,historyGames:target.historyGames,shotOffsets:{[game.home]:value,[game.away]:-value}}};
  const revised=engine.draws(model,pilotRuns,seed);
  model.strengthAnchor.pilotMargin=margin(revised);
  return {model,pilot:revised};
 };
 const first=run(offset);
 const firstMargin=first.model.strengthAnchor.pilotMargin;
 // A noisy shot response can go in the opposite direction. Never prefer
 // an adjustment that is farther from the independent target than no change.
 const gap=x=>Math.abs(x.model.strengthAnchor.pilotMargin-targetMargin);
 const unchanged={model:{...current,strengthAnchor:{...first.model.strengthAnchor,shotOffsets:{[game.home]:0,[game.away]:0},pilotMargin:baseline}},pilot};
 const best=gap(first)<gap(unchanged)?first:unchanged;
 // Realized scoring sensitivity depends on possession mix, shot values,
 // rebounds and rotations. One bounded secant step uses the actual pilot
 // response rather than assuming the analytical approximation is exact.
 // Keep the closest supported trial, including the unadjusted baseline.
 const response=firstMargin-baseline;
 if(Math.abs(offset)<.0001||Math.abs(response)<.25||response*offset<=0||Math.abs(firstMargin-targetMargin)<=.25)return best;
 const next=cap(offset*correction/response);
 if(Math.abs(next-offset)<.0002)return best;
 const refined=run(next);
 if(gap(refined)<gap(best))return refined;
 return best;
}

return {fit,prepare,distribution,cover,anchor,anchorPrepared};
});


