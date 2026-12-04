# LeakLine NBA data sources

Routine CI uses the NBA CDN schedule, scoreboard, completed box scores and play-by-play. It does not call stats.nba.com. The core evidence artifact is diagnostic, not a published recommendation snapshot.

## Local optional tracking sync
On a trusted machine with permitted NBA API access and Node 22 / Python 3:
```sh
python -m pip install curl_cffi==0.13.0
node scripts/leakline_fetch_nba.mjs --advanced
```
On success, this creates data/leakline_tracking_cache.json. Review the source, season, coverage and timestamp before committing it to the rebuild branch; alternatively set LEAKLINE_TRACKING_CACHE to a local path. Schedule this command on that machine if desired. No remote runner, local scheduler, or automated push is provisioned by this repository change. CI reads the cache locally when present; the seven-day maximum age is provisional. Tracking is optional, and no failed refresh should overwrite a successful cache.

## Position attribution
The CDN may only identify generic G/F/C roles or omit bench positions. Do not infer PG/SG or SF/PF from these labels. Supply a reviewed game-specific JSON mapping through LEAKLINE_POSITION_MAP:
```json
{"GAME_ID":{"PLAYER_ID":{"gameId":"GAME_ID","position":"PG","verified":true,"source":"verified game-specific position evidence URL"}}}
```
Unresolved position assignments prevent a complete team-game positional record. The mapping needs a real evidence source; it is not generated yet.

## Estimates and limits
Possessions use FGA + 0.44 FTA - OREB + TOV. REB% and AST% estimate on-court opportunities using minutes and full-game totals. Shot distance is a location proxy, not play type, and is only exposed when shot totals reconcile with box scores. Missed field goals are not rebound chances. No proxy is automatically promoted to verified tracking or archetype evidence. The two-game CI probe is not a season database.

Next: acquire reliable five-position assignments and a season cache; connect actual injury status and user-entered or verified book quotes, add pre-tip refresh, then validate real games. No legacy NBA or NFL changes.
