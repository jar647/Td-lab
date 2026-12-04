(function(root,factory){const common=typeof module==='object'&&module.exports;const api=factory(common?require('./leakline_nba_engine'):root.LeakLineNBA);if(common)module.exports=api;else root.LeakLineCards=api;})(globalThis,function(engine){
'use strict';
const esc=v=>String(v??'Unavailable').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=(v,d=1)=>Number.isFinite(v)?v.toFixed(d):'Unavailable';
const pct=v=>Number.isFinite(v)?(v>=0?'+':'')+(100*v).toFixed(1)+'%':'Unavailable';
function render(input){const r=engine.evaluate(input);if(r.score<60)return '';
const log=r.recent;
return '<article class="leakline-card"><header><h3>'+esc(input.name)+' · '+esc(input.team)+' · '+esc(input.position)+'</h3><p>'+esc(input.matchup)+'</p><strong>OVER '+esc(input.line)+' '+esc(input.market)+'</strong><p>'+r.score+'/100 · '+esc(r.tier)+'</p></header>'+
'<section><h4>Opponent leak</h4><p>'+num(input.allowed)+' vs '+num(input.league)+' league per 100 possessions · '+pct(r.leak)+' · rank '+esc(input.rank)+'/30</p><p>'+esc(input.blendNote)+' · '+esc(input.lineupNote)+'</p></section>'+
'<section><h4>Workload & projection</h4><p>'+num(r.projectedMinutes)+' Proj MIN · '+num(input.last5Minutes)+' L5 MIN · '+num(input.per36)+' '+esc(input.market)+'/36</p><p>Projected '+num(r.projection)+' vs '+num(input.line)+' · '+pct(r.edge)+' projection edge · odds '+esc(input.odds)+'</p><p>'+esc(input.quoteBook||input.quoteSource)+' · '+esc(input.quoteAsOf||'Quote timestamp unavailable')+(input.quoteManual?' · User-entered, not independently verified':'')+'</p></section>'+
'<section><h4>Recent log (descriptive only)</h4>'+(log?'<p>'+log.values.map(v=>esc(v)).join(' · ')+'</p><p>Mean '+num(log.mean)+' · Median '+num(log.median)+'</p>':'<p>Verified game log unavailable</p>')+'</section>'+
'<section><h4>Why it works / why it could fail</h4><ul><li>'+esc(input.edgeReason)+'</li><li>'+esc(input.riskReason)+'</li></ul></section><footer>Research rating, not a win probability.</footer></article>';}
function shortlist(inputs){return inputs.map(input=>({input,result:engine.evaluate(input)})).filter(x=>x.result.eligible).sort((a,b)=>b.result.score-a.result.score);}
return {render,shortlist};
});