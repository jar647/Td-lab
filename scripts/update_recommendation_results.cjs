'use strict';
const fs=require('node:fs'),path=require('node:path');const root=path.resolve(__dirname,'..'),dir=path.join(root,'data/recommendations'),api=require('../recommendation_ledger'),sources=require('./recommendation_sources.cjs');
fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'ledger.json'),previous=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{schema:1,picks:[]};
const previousReportFile=path.join(dir,'report.json'),previousReport=fs.existsSync(previousReportFile)?JSON.parse(fs.readFileSync(previousReportFile,'utf8')):{};
const now=Date.now(),{picks,coverage,researchRows,researchCoverage,nflResearchRows,nflResearchCoverage,ticketRows,ticketCoverage}=sources.captureSources(now),captureTime=Date.now(),result=api.capture(previous,picks,captureTime);
const resultData=sources.resultSources(),closingApi=require('../closing_price_value'),closingSnapshots=require('./closing_price_snapshots.cjs').loadSnapshots(root);let ledger=api.grade(result.ledger,resultData,captureTime);ledger={...ledger,picks:closingApi.attach(ledger.picks,closingSnapshots)};const tracked=api.activePicks(ledger.picks),nbaDays=[...new Set([...(previousReport.dailyCoverage||[]).map(c=>c.day),...tracked.filter(p=>p.sport==='NBA').map(p=>p.day),new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(captureTime))])],dailyCoverage=nbaDays.map(day=>api.captureCoverage(tracked,[...(previousReport.dailyCoverage||[]).flatMap(c=>c.fixtures||[]),...(resultData.nba?.games||[])],day)),report={...api.summarize({schema:1,picks:tracked},captureTime),coverage,dailyCoverage,method:'Forward-only: one actual issued NBA player prop and default line per fixture/player/market. Best Props or visible game-first best/top-three/ticket. NBA First Basket and unselected automatic alternate thresholds are not tracked. Older raw captures remain archived but excluded from results. NFL/UFC original recommendations remain tracked. No retrospective reconstruction.',limits:['Hit rates exclude pushes, voids and unresolved outcomes. Related picks share players/games and are not independent.','Scores are rankings, not win probabilities. Compare the same sport, market, direction and model version.','ROI uses only captured real prices, one unit per priced selection; no -110 defaults or inferred payouts.','Unrecorded historical recommendations cannot be recreated honestly. Tracking starts with actual pregame captures.','NBA First Basket and option-only alternate lines are excluded from published performance statistics.','Public default recommendations are captured automatically; private manual lines, exclusions and bet execution are not recorded.']};
for(const [name,value] of [['ledger.json',ledger],['report.json',report]]){const target=path.join(dir,name),tmp=target+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n');fs.renameSync(tmp,target);}
console.log(JSON.stringify({added:result.added,rejected:result.rejected,total:ledger.picks.length,summary:report.overall,coverage}));

const candidateLearning=require('../nba_candidate_learning'),researchFile=path.join(dir,'nba_candidate_learning.json');
const researchState=candidateLearning.update(fs.existsSync(researchFile)?JSON.parse(fs.readFileSync(researchFile,'utf8')):null,researchRows,resultData,api.gradeOne,captureTime);
for(const [name,value] of [['nba_candidate_learning.json',researchState],['nba_candidate_report.json',candidateLearning.summarize(researchState,researchCoverage,captureTime)]]){const target=path.join(dir,name),tmp=target+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n');fs.renameSync(tmp,target);}

const ticketLearning=require('../parlay_ticket_learning'),ticketFile=path.join(dir,'parlay_ticket_learning.json');
const ticketState=ticketLearning.update(fs.existsSync(ticketFile)?JSON.parse(fs.readFileSync(ticketFile,'utf8')):null,ticketRows,resultData,api.gradeOne,captureTime);
const fullScaleFile=path.join(dir,'full_scale_ticket_learning.json'),fullScaleCapture=path.join(dir,'full_scale_ticket_capture.json');
const fullScaleArchive=path.join(dir,'full_scale_ticket_settlements.json');
const fullScaleRaw=fs.existsSync(fullScaleFile)?JSON.parse(fs.readFileSync(fullScaleFile,'utf8')):{tickets:[]};
const restored=require('../research_settlement_archive').restore(fullScaleRaw,fs.existsSync(fullScaleArchive)?JSON.parse(fs.readFileSync(fullScaleArchive,'utf8')):null,captureTime);
const fullScaleState=ticketLearning.update(restored,[],resultData,api.gradeOne,captureTime);
if(fs.existsSync(fullScaleFile)){fs.writeFileSync(fullScaleArchive+'.tmp',JSON.stringify(fullScaleState,null,2)+'\n');fs.renameSync(fullScaleArchive+'.tmp',fullScaleArchive);}
const fullScaleCoverage=fs.existsSync(fullScaleCapture)?JSON.parse(fs.readFileSync(fullScaleCapture,'utf8')).coverage||[]:[];
const combinedTickets={schema:1,tickets:[...ticketState.tickets,...fullScaleState.tickets]};
for(const [name,value] of [['parlay_ticket_learning.json',ticketState],['parlay_ticket_report.json',ticketLearning.summarize(combinedTickets,[...ticketCoverage,...fullScaleCoverage],captureTime)]]){const target=path.join(dir,name),tmp=target+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n');fs.renameSync(tmp,target);}

const experimentReport=require('../parlay_weight_experiments').summarize(combinedTickets.tickets,captureTime);
const experimentTarget=path.join(dir,'parlay_experiment_report.json');fs.writeFileSync(experimentTarget+'.tmp',JSON.stringify(experimentReport,null,2)+'\n');fs.renameSync(experimentTarget+'.tmp',experimentTarget);

const nflResearchFile=path.join(dir,'nfl_candidate_learning.json'),nflResearchState=candidateLearning.update(fs.existsSync(nflResearchFile)?JSON.parse(fs.readFileSync(nflResearchFile,'utf8')):null,nflResearchRows,resultData,api.gradeOne,captureTime);
for(const [name,value] of [['nfl_candidate_learning.json',nflResearchState],['nfl_candidate_report.json',require('../nfl_candidate_learning').summarize(nflResearchState,nflResearchCoverage,captureTime)]]){const target=path.join(dir,name),tmp=target+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n');fs.renameSync(tmp,target);}

const fullCandidateRaw=path.join(dir,'full_scale_candidate_learning.json'),fullCandidateArchive=path.join(dir,'full_scale_candidate_settlements.json');
if(fs.existsSync(fullCandidateRaw)){
 const fullCandidateApi=require('../full_scale_candidate_learning'),restoredCandidates=fullCandidateApi.restore(JSON.parse(fs.readFileSync(fullCandidateRaw,'utf8')),fs.existsSync(fullCandidateArchive)?JSON.parse(fs.readFileSync(fullCandidateArchive,'utf8')):null,captureTime),fullCandidateState=candidateLearning.update(restoredCandidates,[],resultData,api.gradeOne,captureTime);
 for(const [name,value] of [['full_scale_candidate_settlements.json',fullCandidateState],['full_scale_candidate_report.json',fullCandidateApi.summarize(fullCandidateState,captureTime)]]){const target=path.join(dir,name),tmp=target+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n');fs.renameSync(tmp,target);}
}

const holdoutApi=require('../parlay_prospective_holdout'),holdoutFile=path.join(dir,'parlay_holdout_state.json');
const holdout=holdoutApi.update(fs.existsSync(holdoutFile)?JSON.parse(fs.readFileSync(holdoutFile,'utf8')):null,experimentReport,combinedTickets.tickets,require('../parlay_weight_experiments').summarize,captureTime);
for(const [name,value] of [['parlay_holdout_state.json',holdout.state],['parlay_holdout_report.json',holdout.report]]){const target=path.join(dir,name),tmp=target+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n');fs.renameSync(tmp,target);}
