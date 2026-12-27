'use strict';
/* Shadow-only main-line forecast generation. No live selection or board writes. */
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const read = file => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));

function normalizeName(value) {
  return String(value || '').split(',').reverse().join(' ')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]/g, '');
}

const NBA_MARKETS = {
  'Steals + Blocks': 'stocks', PRA: 'pra',
  'Points + Rebounds': 'points_rebounds', 'Points + Assists': 'points_assists',
  'Rebounds + Assists': 'rebounds_assists',
};
const NFL_MARKETS = {
  passYards: 'pass_yds', passTDs: 'pass_tds', rushYards: 'rush_yds', recYards: 'rec_yds',
  rushRecYards: 'rush_rec_yds', receptions: 'receptions',
};
const canonicalNba = market => NBA_MARKETS[market] || market;
const canonicalNfl = market => NFL_MARKETS[market] || market;

function generateNba(targets, capturedAt, nowMs, counts) {
  const gf = require(path.join(ROOT, 'nba_game_first.js'));
  const feed = read('data/nba_games.json');
  const rosters = read('data/nba_rosters.json');
  const injuries = read('data/nba_injuries.json');
  const context = read('data/nba_game_context.json');
  const games = new Map((feed.games || []).map(g => [String(g.id), g]));
  const byGame = new Map();
  for (const target of targets) {
    const id = String(target.gameId);
    if (!byGame.has(id)) byGame.set(id, []);
    byGame.get(id).push(target);
  }
  const rows = [];
  for (const [gameId, gameTargets] of byGame) {
    const game = games.get(gameId);
    if (!game) { counts.nba_missing_game += gameTargets.length; continue; }
    const startsAt = Date.parse(game.date);
    if (!Number.isFinite(startsAt) || startsAt <= nowMs + 30000) { counts.nba_started_skipped += gameTargets.length; continue; }
    let analysis;
    try { analysis = gf.analyze(game, feed, injuries, rosters, context, nowMs); }
    catch (error) { counts.nba_analysis_error += gameTargets.length; counts.nba_error = error.message; continue; }
    if (analysis.reason) { counts.nba_analysis_withheld += gameTargets.length; continue; }
    for (const target of gameTargets) {
      counts.nba_targets++;
      const name = normalizeName(target.playerName);
      const market = canonicalNba(target.market);
      const matches = (analysis.rows || []).filter(row =>
        normalizeName(row.name) === name && canonicalNba(row.market) === market);
      if (!matches.length) counts.nba_no_model_row++;
      let generated = 0;
      for (const row of matches) {
        if (!Array.isArray(row.samples) || !row.samples.length) { counts.nba_no_samples++; continue; }
        if (row.matchupRating?.side && row.matchupRating.side !== row.side) { counts.nba_side_mismatch++; continue; }
        let candidate = null;
        try { candidate = gf.candidate(row, [], { [row.key]: Number(target.line) }, {}); }
        catch (error) { counts.nba_candidate_error++; continue; }
        if (!candidate) { counts.nba_candidate_null++; continue; }
        if (Number(candidate.line) !== Number(target.line)) { counts.nba_line_mismatch++; continue; }
        const line = Number(candidate.line);
        let pushes = 0;
        for (const value of row.samples) if (value === line) pushes++;
        rows.push({
          sport: 'NBA', gameId: gameId, provider_event_id: String(target.provider_event_id),
          playerId: String(candidate.playerId), player: candidate.name, team: candidate.team,
          market: market, side: candidate.side, line: line,
          probability: candidate.probability, pushProbability: pushes / row.samples.length,
          score: candidate.matchupQuality, eligible: candidate.eligible === true,
          reviewRequired: candidate.reviewRequired === true,
          projection: candidate.forecast,
          projectedMinutes: Number.isFinite(candidate.minutes) ? candidate.minutes : null,
          simulationDraws: row.samples.length, modelVersion: 'shadow-mainline-nba-v1',
          capturedAt: capturedAt, startsAt: game.date,
        });
        generated++;
        counts.generated_nba++;
        break;
      }
      if (!generated) counts.nba_no_mainline_candidate++;
    }
  }
  return rows;
}

function generateNfl(targets, capturedAt, nowMs, counts) {
  const engine = require(path.join(ROOT, 'nfl_game_engine.js'));
  const topPlays = require(path.join(ROOT, 'nfl_top_plays.js'));
  const board = require(path.join(ROOT, 'nfl_player_board.js'));
  const feed = read('data/matchups.json');
  const status = read('data/status.json');
  const games = read('data/game_picks.json');
  const defenseAudit = read('data/defense_stats_audit.json');
  const records = board.attachDefenseRanks(topPlays.mergeRecords(feed, status.rosterPlayers || []), defenseAudit, status);
  const gameMap = new Map((games.games || []).map(g => [String(g.game_id), g]));
  const byGame = new Map();
  for (const target of targets) {
    const id = String(target.gameId);
    if (!byGame.has(id)) byGame.set(id, []);
    byGame.get(id).push(target);
  }
  const rows = [];
  for (const [gameId, gameTargets] of byGame) {
    const game = gameMap.get(gameId);
    if (!game) { counts.nfl_missing_game += gameTargets.length; continue; }
    const startsAt = Date.parse(game.kickoff_at);
    if (!Number.isFinite(startsAt) || startsAt <= nowMs + 30000) { counts.nfl_started_skipped += gameTargets.length; continue; }
    const pool = records.filter(p => [game.home, game.away].includes(p.team) && [game.home, game.away].includes(p.opp));
    if (!pool.length) { counts.nfl_empty_pool += gameTargets.length; continue; }
    let sim, displayed;
    try {
      sim = engine.simulate(pool, 10000, 982451653, [], { collectSettlements: true, weatherFixture: game, weatherNow: nowMs });
      displayed = topPlays.build(records, game, sim, {
        now: nowMs, fixtures: games.games,
        feedGeneratedAt: status.generated_at, fixturesGeneratedAt: games.generated_at,
      });
    } catch (error) {
      counts.nfl_simulation_error += gameTargets.length;
      counts.nfl_error = error.message;
      continue;
    }
    const candidates = (displayed.parlayCandidates || []).filter(c => c.market !== 'anytime_td');
    for (const target of gameTargets) {
      const name = normalizeName(target.playerName);
      const market = canonicalNfl(target.market);
      const candidate = candidates.find(c =>
        normalizeName(c.p?.player) === name && canonicalNfl(c.market) === market);
      if (!candidate) { counts.nfl_no_mainline_candidate++; continue; }
      const playerId = String(candidate.p.player_id);
      const settlement = (sim.settlements || []).find(x =>
        String(x.id) === playerId && canonicalNfl(x.market) === market);
      if (!settlement || !Array.isArray(settlement.bins)) {
        counts.nfl_missing_settlement++;
        continue;
      }
      const line = Number(target.line);
      const side = candidate.side === 'under' ? 'under' : 'over';
      let wins = 0, pushes = 0;
      for (const [value, n] of settlement.bins) {
        if (Number(value) === line) pushes += Number(n);
        else if (side === 'under' ? Number(value) < line : Number(value) > line) wins += Number(n);
      }
      const count = Number(sim.count);
      if (!count) { counts.nfl_invalid_count++; continue; }
      rows.push({
        sport: 'NFL', gameId: gameId, provider_event_id: String(target.provider_event_id),
        playerId: playerId, player: candidate.p.player, team: candidate.p.team,
        market: market, side: side, line: line,
        probability: wins / count, pushProbability: pushes / count,
        score: candidate.researchScore, eligible: true, reviewRequired: false,
        projection: settlement.bins.reduce((sum, [value, n]) => sum + Number(value) * Number(n), 0) / count,
        projectedMinutes: null, simulationDraws: count,
        modelVersion: 'shadow-mainline-nfl-v1', capturedAt: capturedAt,
        startsAt: game.kickoff_at,
      });
      counts.generated_nfl++;
    }
  }
  return rows;
}

function main() {
  const [, , inputPath, outputPath] = process.argv;
  if (!inputPath || !outputPath) throw Error('Usage: shadow_mainline_forecasts.cjs TARGETS_JSON OUTPUT_JSON');
  const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const capturedAt = input.capturedAt || new Date().toISOString();
  const nowMs = Date.parse(capturedAt);
  if (!Number.isFinite(nowMs)) throw Error('Invalid capturedAt');
  const targets = input.targets || [];
  const counts = {
    targets: targets.length, generated_nba: 0, generated_nfl: 0,
    nba_targets: 0, nba_missing_game: 0, nba_started_skipped: 0, nba_analysis_error: 0, nba_analysis_withheld: 0, nba_no_mainline_candidate: 0,
    nba_no_model_row: 0, nba_no_samples: 0, nba_side_mismatch: 0, nba_candidate_error: 0, nba_candidate_null: 0, nba_line_mismatch: 0,
    nfl_missing_game: 0, nfl_started_skipped: 0, nfl_empty_pool: 0, nfl_simulation_error: 0,
    nfl_no_mainline_candidate: 0, nfl_missing_settlement: 0, nfl_invalid_count: 0,
  };
  const nba = generateNba(targets.filter(t => t.sport === 'NBA'), capturedAt, nowMs, counts);
  const nfl = generateNfl(targets.filter(t => t.sport === 'NFL'), capturedAt, nowMs, counts);
  const rows = [...nba, ...nfl];
  counts.generated = rows.length;
  fs.writeFileSync(outputPath, JSON.stringify({ capturedAt, rows, counts }, null, 2) + '\n');
  console.log('SHADOW_FORECAST_GEN', JSON.stringify(counts));
}

if (require.main === module) main();
module.exports = { normalizeName, canonicalNba, canonicalNfl, generateNba, generateNfl };
