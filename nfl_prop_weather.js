/* Kickoff forecast context for NFL player props. */
(function (root) {
  'use strict';
  const finite = Number.isFinite;
  function describe(game, market, now = Date.now()) {
    const kickoff = Date.parse(game?.kickoff_at);
    if (!finite(kickoff) || now >= kickoff) return '';
    const context = game.model_inputs?.research_context;
    if (['dome', 'closed'].includes(String(context?.venue?.roof).toLowerCase())) {
      return 'Kickoff weather · Indoor venue';
    }
    const weather = context?.weather;
    const updated = Date.parse(weather?.updated_at);
    const forecastHour = Date.parse(weather?.forecast_time);
    if (weather?.available !== true || weather.source !== 'National Weather Service hourly forecast' ||
        !finite(updated) || updated >= kickoff || updated > now + 300000 ||
        now - updated > 12 * 3600000 || !finite(forecastHour) ||
        forecastHour > kickoff || kickoff - forecastHour >= 3600000) {
      return 'Kickoff weather · Verified forecast unavailable';
    }
    const facts = [];
    if (finite(weather.temperature_f)) facts.push(weather.temperature_f + '°F');
    if (finite(weather.wind_mph) && weather.wind_mph >= 0) facts.push('Wind ' + weather.wind_mph + ' mph');
    if (finite(weather.precipitation_probability) && weather.precipitation_probability >= 0 &&
        weather.precipitation_probability <= 100) facts.push(weather.precipitation_probability + '% precipitation');
    const condition = typeof weather.condition === 'string' ? weather.condition.trim() : '';
    if (condition) facts.push(condition);
    if (!facts.length) return 'Kickoff weather · Verified forecast unavailable';

    const windy = weather.wind_mph >= 15;
    const wet = /rain|snow|sleet|freezing drizzle|thunderstorm/i.test(condition) &&
      weather.precipitation_probability >= 50;
    const passing = ['passYards', 'recYards', 'receptions'].includes(market);
    let note = '';
    if (windy || wet) {
      if (passing) note = ' · Review passing volume and downfield efficiency.';
      else if (market === 'rushYards') note = ' · Review rushing workload and game script.';
      else if (market === 'anytime_td') note = ' · Review team scoring outlook and goal-line role.';
    }
    return 'Kickoff weather (NWS) · ' + facts.join(' · ') + note;
  }
  const api = { describe };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.PropShopNFLPropWeather = api;
})(typeof globalThis === 'undefined' ? this : globalThis);
