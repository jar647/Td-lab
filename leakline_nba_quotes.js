(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LeakLineQuotes=api;})(globalThis,function(){
'use strict';
const markets=new Set(['PTS','REB','AST','3PM','PRA']);
const key=p=>JSON.stringify([String(p.gameId),String(p.playerId),p.market]);
const timestamp=s=>Date.parse(s);
function validIdentity(p){return !!(p?.gameId&&p?.playerId&&markets.has(p.market)&&Number.isFinite(timestamp(p.tipoff)));}
function manual(candidate,{line,odds,book='Hard Rock Bet',now=new Date().toISOString()}={}){
 if(!validIdentity(candidate)||candidate.verified!==true||!Number.isFinite(timestamp(now))||timestamp(now)>=timestamp(candidate.tipoff))throw Error('Verified upcoming player and market required');
 if(typeof line!=='number'||!Number.isFinite(line)||line<=0||!Number.isInteger(line*2))throw Error('Enter a valid positive half-point or whole-number line');
 if(typeof odds!=='number'||!Number.isInteger(odds)||Math.abs(odds)<100)throw Error('Enter American odds, e.g. -110');
 if(typeof book!=='string'||!book.trim()||book.length>80)throw Error('Sportsbook name required');
 return {gameId:String(candidate.gameId),playerId:String(candidate.playerId),market:candidate.market,side:'OVER',line,odds,book:book.trim(),asOf:now,source:'User-entered sportsbook quote (not independently verified)'};
}
function apply(snapshot,quotes,{now=new Date().toISOString(),maxAgeMs=15*60000}={}){
 if(!snapshot||!Array.isArray(snapshot.candidates)||!Array.isArray(quotes)||!Number.isFinite(timestamp(now))||!Number.isFinite(maxAgeMs)||maxAgeMs<=0)throw Error('Invalid quote overlay');
 const current=timestamp(now),byKey=new Map();
 for(const q of quotes){
 if(!q||q.side!=='OVER'||!q.gameId||!q.playerId||!markets.has(q.market)||!Number.isFinite(timestamp(q.asOf)))continue;
 const age=current-timestamp(q.asOf);
 if(age<0||age>maxAgeMs)continue;
 const k=key(q),previous=byKey.get(k);
 if(!previous||timestamp(q.asOf)>=timestamp(previous.asOf))byKey.set(k,q);
 }
 return {...snapshot,candidates:snapshot.candidates.map(p=>{
 if(!validIdentity(p))return p;
 const q=byKey.get(key(p));
 if(!q||current>=timestamp(p.tipoff))return p;
 try{const v=manual(p,{line:q.line,odds:q.odds,book:q.book,now:q.asOf});
 return {...p,line:v.line,odds:v.odds,quoteSource:v.source,quoteBook:v.book,quoteAsOf:v.asOf,quoteManual:true};
 }catch{return p;}
 })};
}
return {manual,apply,key,validIdentity};
});