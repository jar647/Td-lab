'use strict';
const assert = require('node:assert/strict');
const { describe } = require('./nfl_prop_weather.js');

const now = Date.parse('2026-11-29T17:00:00Z');
const kickoff_at = '2026-11-29T18:25:00Z';
const forecast = {
  available: true, source: 'National Weather Service hourly forecast',
  updated_at: '2026-11-29T15:00:00Z', forecast_time: '2026-11-29T18:00:00Z',
  temperature_f: 32, wind_mph: 18, precipitation_probability: 70, condition: 'Snow'
};
function game(weather = forecast, roof = 'outdoors') {
  return { kickoff_at, model_inputs: { research_context: { weather, venue: { roof } } } };
}
assert.match(describe(game(), 'passYards', now), /Wind 18 mph.*70% precipitation.*Snow.*downfield efficiency/);
assert.match(describe(game(), 'rushYards', now), /Review rushing workload/);
assert.match(describe(game(), 'anytime_td', now), /Review team scoring outlook and goal-line role/);
assert.match(describe(game(forecast, 'closed'), 'anytime_td', now), /Indoor venue$/);
assert.equal(describe(game(), 'anytime_td', Date.parse(kickoff_at)), '');
for (const override of [
  { available: false }, { updated_at: null }, { updated_at: '2026-11-28T15:00:00Z' },
  { updated_at: '2026-11-29T18:00:00Z' }, { source: 'Unverified mirror' },
  { forecast_time: '2026-11-29T17:00:00Z' }, { forecast_time: '2026-11-29T19:00:00Z' }
]) {
  assert.match(describe(game({ ...forecast, ...override }), 'anytime_td', now), /Verified forecast unavailable$/);
}
console.log('NFL prop weather: kickoff hour, age, source, indoor and market context checks passed');
