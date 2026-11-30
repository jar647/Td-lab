/* Kickoff forecast context for NFL player props. */
(function (root) {
  'use strict';
  const finite = Number.isFinite;
  function forecast(game, now) {
    const kickoff = Date.parse(game?.kickoff_at);
    if (!finite(now) || !finite(kickoff) || now >= kickoff) return { status: 'closed' };
    const context = game.model_inputs?.research_context;
    if (['dome', 'closed'].includes(String(context?.venue?.roof).toLowerCase())) {
      return { status: 'indoor' };
    }
    const weather = context?.weather;
    const updated = Date.parse(weather?.updated_at);
    const forecastHour = Date.parse(weather?.forecast_time);
    if (weather?.available !== true || weather.source !== 'National Weather Service hourly forecast' ||
        !finite(updated) || updated >= kickoff || updated > now + 300000 ||
        now - updated > 12 * 3600000 || !finite(forecastHour) ||
        forecastHour > kickoff || kickoff - forecastHour >= 3600000) {
      return { status: 'unavailable' };
    }
    return { status: 'verified', weather };
  }

  const bounded = value => Math.max(0, Math.min(1, value));
  function effects(game, now = Date.now()) {
    const { weather } = forecast(game, now);
    if (!weather) return null;
    const wind = finite(weather.wind_mph) ? bounded((weather.wind_mph - 14) / 16) : 0;
    const chance = finite(weather.precipitation_probability) ? bounded(weather.precipitation_probability / 100) : 0;
    const condition = typeof weather.condition === 'string' ? weather.condition : '';
    const wet = /rain|snow|sleet|freezing drizzle|thunderstorm/i.test(condition) && chance >= .5 ? chance : 0;
    const cold = finite(weather.temperature_f) ? bounded((25 - weather.temperature_f) / 25) : 0;
    const severity = bounded(.65 * wind + .35 * wet + .15 * cold);
    if (!severity) return null;
    // Bounded research scenario coefficients. These have not been calibrated.
    return { passShareDelta: -.055 * severity, catchFactor: 1 - .065 * severity,
      receivingYardsFactor: 1 - .10 * severity, rushingYardsFactor: 1 - .04 * wet,
      rushingTDExposure: 1 - .025 * severity, receivingTDExposure: 1 - .12 * severity };
  }

  function tdExposure(player, adjustment) {
    if (!adjustment) return 1;
    const rz = player.playerRz, targets = player.playerRzTargets;
    const share = player.pos === 'QB' ? 0 : finite(rz) && rz > 0 && finite(targets)
      ? bounded(targets / rz) : ['WR', 'TE'].includes(player.pos) ? 1 : .25;
    return (1 - share) * adjustment.rushingTDExposure + share * adjustment.receivingTDExposure;
  }

  function describe(game, market, now = Date.now()) {
    const {status, weather} = forecast(game, now);
    if (status === 'closed') return '';
    if (status === 'indoor') return 'Kickoff weather · Indoor venue';
    if (!weather) return 'Kickoff weather · Verified forecast unavailable';
    const facts = [];
    if (finite(weather.temperature_f)) facts.push(weather.temperature_f + '°F');
    if (finite(weather.wind_mph) && weather.wind_mph >= 0) facts.push('Wind ' + weather.wind_mph + ' mph');
    if (finite(weather.precipitation_probability) && weather.precipitation_probability >= 0 &&
        weather.precipitation_probability <= 100) facts.push(weather.precipitation_probability + '% precipitation');
    const condition = typeof weather.condition === 'string' ? weather.condition.trim() : '';
    if (condition) facts.push(condition);
    if (!facts.length) return 'Kickoff weather · Verified forecast unavailable';

    const adjusted = effects(game, now);
    const passing = ['passYards', 'recYards', 'receptions'].includes(market);
    let note = '';
    if (adjusted) {
      if (passing) note = ' · Passing volume and efficiency adjusted in simulation.';
      else if (market === 'rushYards' || market === 'rushRecYards') note = ' · Rushing workload and efficiency considered in simulation.';
      else if (market === 'anytime_td') note = ' · Weather-adjusted TD ordering.';
    }
    return 'Kickoff weather (NWS) · ' + facts.join(' · ') + note + (adjusted ? ' Research assumptions.' : '');
  }
  const api = { describe, effects, tdExposure, tdRank: (score, player, adjustment) => score * tdExposure(player, adjustment) };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.PropShopNFLPropWeather = api;
})(typeof globalThis === 'undefined' ? this : globalThis);
