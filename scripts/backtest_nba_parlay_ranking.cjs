'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {components, weightedScore, WEIGHTS} = require('../nba_parlay');
const {canonical, recommendationAllowed, researchLineIssue} = require('../nba_prop_lines');

const baseline = candidate => candidate.probability;
const weighted = candidate => weightedScore({simulation: candidate.probability, ...components(candidate)});
const stamp = value => Date.parse(value);
const identity = p => JSON.stringify([p.gameId, p.playerId, canonical(p.market)]);

function replay(ledger) {
 const firstByMarket = new Map();
 for (const record of [...ledger.picks].sort((a,b) => stamp(a.capturedAt) - stamp(b.capturedAt))) {
  const role = record.inputs?.selectionEvidence?.role;
  if (record.sport !== 'NBA' || record.board !== 'Game-first recommendations' ||
      !recommendationAllowed(record.market, record.side) || record.side !== 'over' ||
      !Number.isFinite(record.score) || record.score < 80 || record.score > 100 ||
      !Number.isFinite(record.probability) || record.probability < .5 || record.probability > 1 ||
      researchLineIssue(record.market, record.line, record.probability) || !(stamp(record.capturedAt) < stamp(record.startsAt)) ||
      role?.roleStatus !== 'SUPPORTED' || !Number.isFinite(role.minutesLow) ||
      !Number.isFinite(role.minutesHigh) || !Number.isInteger(role.historyGames) ||
      role.historyGames < 5 || role.minutesLow < 20 || role.minutesHigh > 48 ||
      role.minutesHigh < role.minutesLow || role.minutesHigh - role.minutesLow > 6) continue;
  const line = record.inputs.selectionEvidence.line;
  const candidate = {...record, roleEvidence: role, selectedLineEvidence: line};
  if (!firstByMarket.has(identity(candidate))) firstByMarket.set(identity(candidate), candidate);
 }
 const byDay = new Map(), byGame = new Map();
 const rows = [...firstByMarket.values()];
 for (const row of rows) {
  for (const [groups, key] of [[byGame, row.gameId], [byDay, row.day]]) {
   if (!groups.has(key)) groups.set(key, []);
   groups.get(key).push(row);
  }
 }
 function compare(groups, uniqueGame) {
  const report = {pairedTickets:0, changedTickets:0, baselineWins:0, weightedWins:0, unresolvedOrPush:0};
  for (const group of groups.values()) {
   const firstTip = Math.min(...group.map(row => stamp(row.startsAt)));
   const eligible = group.filter(row => stamp(row.capturedAt) < firstTip);
   const pick = rank => {
    const ordered = [...eligible].sort((a,b) => rank(b) - rank(a) || identity(a).localeCompare(identity(b)));
    const first = ordered[0];
    const second = first && ordered.find(row => row !== first && (!uniqueGame || row.gameId !== first.gameId && row.playerId !== first.playerId));
    return second ? [first, second] : [];
   };
   const original = pick(baseline), proposal = pick(weighted);
   if (!original.length || !proposal.length) continue;
   if ([...original, ...proposal].some(row => !['win','loss'].includes(row.outcome?.status))) {
    report.unresolvedOrPush++;
    continue;
   }
   report.pairedTickets++;
   if (original.map(identity).sort().join() !== proposal.map(identity).sort().join()) report.changedTickets++;
   if (original.every(row => row.outcome.status === 'win')) report.baselineWins++;
   if (proposal.every(row => row.outcome.status === 'win')) report.weightedWins++;
  }
  return report;
 }
 return {
  weights: WEIGHTS, frozenCandidates: rows.length,
  differentGames: compare(byDay, true), sameGame: compare(byGame, false),
  limitation: 'Two-leg marginal ranking replay on frozen issued recommendations. The ledger lacks aligned per-leg draws and complete historical candidate pools, so this does not validate the joint optimizer or sportsbook returns.'
 };
}

if (require.main === module) {
 const ledger = JSON.parse(fs.readFileSync(process.argv[2] || path.join(__dirname,'../data/recommendations/ledger.json'),'utf8'));
 console.log(JSON.stringify(replay(ledger), null, 2));
}
module.exports = {replay};
