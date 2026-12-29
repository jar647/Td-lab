"""Read-only, bounded PropLine Hard Rock board adapter.

Designed for a server-side scheduler. This module does not publish data, commit
snapshots, alter model ratings, calculate SGP prices, or fetch on page load.
"""
import datetime as dt
import gzip
import io
import json
import math
import re
import urllib.error
import urllib.parse
import urllib.request

UTC = dt.timezone.utc
MAX_AGE_SECONDS = 900
MAX_WIRE_BYTES = 35_000_000
MAX_DECODED_BYTES = 100_000_000
MARKETS = {
    "basketball_nba": {
        "player_points": "points", "player_rebounds": "rebounds",
        "player_assists": "assists", "player_points_rebounds_assists": "pra",
        "player_points_rebounds": "pr", "player_points_assists": "pa",
        "player_rebounds_assists": "ra",
        "player_threes": "threes", "player_steals": "steals",
        "player_blocks": "blocks", "player_blocks_steals": "stocks",
    },
    "football_nfl": {
        "player_pass_yds": "pass_yds", "player_pass_tds": "pass_tds",
        "player_rush_yds": "rush_yds",
        "player_reception_yds": "rec_yds", "player_receptions": "receptions",
        "player_anytime_td": "anytime_td", "player_1st_td": "first_td",
    },
}
GAME_MARKETS = ("h2h", "spreads", "totals")
MILESTONE = re.compile(r"^(\d+)\+\s*(?:points|rebounds|assists|threes|steals|blocks|receptions|receiving yards|rushing yards|passing yards|passing touchdowns)$", re.I)


class ProviderUnavailable(RuntimeError):
    """Safe message: never contains a key, provider payload, or query URL."""


def stamp(value):
    try:
        result = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return result.astimezone(UTC) if result.tzinfo is not None else None
    except (ValueError, TypeError, OverflowError):
        return None


def fresh(value, now):
    when = stamp(value)
    return when is not None and 0 <= (now - when).total_seconds() <= MAX_AGE_SECONDS


def finite_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def valid_price(value):
    return finite_number(value) and value == int(value) and 100 <= abs(value) <= 100_000


def quota_headers(headers):
    result = {}
    for name in ("limit", "used", "remaining", "reset"):
        value = headers.get("X-Daily-" + name.title(), "")
        if str(value).isdigit():
            result[name] = int(value)
    return result


def reserve_reached(quota, now, reserve_fraction=0.20):
    """Only a current UTC quota record may block a regular scheduled pull."""
    limit, remaining, reset = (quota or {}).get("limit"), (quota or {}).get("remaining"), (quota or {}).get("reset")
    if not all(isinstance(v, int) and not isinstance(v, bool) for v in (limit, remaining, reset)):
        return False
    return limit > 0 and reset > now.timestamp() and remaining <= math.ceil(limit * reserve_fraction)


def normalize(sport, events, now):
    """Preserve exact identities, original line types and provider freshness.

    A milestone is not presented as a quoted sportsbook Over line. A later
    comparison layer may use equivalent integer-stat thresholds explicitly.
    """
    if sport not in MARKETS or not isinstance(events, list) or now.tzinfo is None:
        raise ProviderUnavailable("Invalid board input")
    out = {}
    ambiguous = set()
    for event in events:
        if not isinstance(event, dict) or event.get("sport_key") != sport:
            continue
        kickoff = stamp(event.get("commence_time"))
        event_id = str(event.get("id") or "")
        home, away = event.get("home_team"), event.get("away_team")
        if (not kickoff or kickoff <= now or kickoff > now + dt.timedelta(days=7)
                or not event_id or not isinstance(home, str) or not isinstance(away, str) or not home or home == away):
            continue
        for book in event.get("bookmakers", []):
            if not isinstance(book, dict) or book.get("key") != "hardrock":
                continue
            for market in book.get("markets", []):
                if not isinstance(market, dict) or market.get("suspended_at") or market.get("period") or market.get("team"):
                    continue
                code = market.get("key")
                if code not in GAME_MARKETS and code not in MARKETS[sport]:
                    continue
                observed = market.get("last_update") or book.get("last_update")
                # Do not substitute fetch time for a provider quote time.
                if not fresh(observed, now):
                    continue
                for o in market.get("outcomes", []):
                    if not isinstance(o, dict) or o.get("suspended_at") or not valid_price(o.get("price")):
                        continue
                    line_type = o.get("line_type") or market.get("line_type")
                    if line_type not in ("main", "alternate", "milestone"):
                        continue
                    side, player, line = o.get("name"), o.get("description"), o.get("point")
                    if not isinstance(side, str):
                        continue
                    subject = None
                    threshold = None
                    if code in GAME_MARKETS:
                        if line_type == "milestone":
                            continue
                        if code in ("h2h", "spreads") and side not in (home, away):
                            continue
                        if code == "totals" and side not in ("Over", "Under"):
                            continue
                        if code == "h2h":
                            line = None
                        elif not finite_number(line):
                            continue
                    elif code in ("player_anytime_td", "player_1st_td"):
                        # Explicit named Yes selections or a named scorer.
                        if side in ("No", "Under", "Over"):
                            continue
                        subject = player if isinstance(player, str) and player.strip() else side
                        if not subject.strip() or subject.lower() in ("yes", "no", "none", "no touchdown", "no scorer"):
                            continue
                        if side != "Yes" and player and side.casefold() != player.casefold():
                            continue
                        side, line = "Yes", None
                    else:
                        if not isinstance(player, str) or not player.strip():
                            continue
                        subject = player.strip()
                        if line_type == "milestone":
                            match = MILESTONE.fullmatch(side.strip())
                            if not match:
                                continue
                            threshold, line = int(match.group(1)), None
                        elif side not in ("Over", "Under") or not finite_number(line) or line < 0:
                            continue
                    row = {
                        "sport": sport, "provider": "PropLine", "bookmaker": "hardrockbet",
                        "provider_event_id": event_id, "home": home, "away": away,
                        "commence_time": kickoff.isoformat(), "market": MARKETS[sport].get(code, code),
                        "provider_market": code, "player_name": subject, "side": side,
                        "line": line, "threshold": threshold, "line_type": line_type,
                        "american_odds": int(o["price"]), "observed_at": stamp(observed).isoformat(),
                    }
                    identity = (event_id, code, subject, side, line, threshold, line_type)
                    previous = out.get(identity)
                    if identity in ambiguous:
                        continue
                    if previous is None or row["observed_at"] > previous["observed_at"]:
                        out[identity] = row
                    elif row["observed_at"] == previous["observed_at"] and row["american_odds"] != previous["american_odds"]:
                        # Conflicting same-time duplicates are not reliable quotes.
                        out.pop(identity, None)
                        ambiguous.add(identity)
    return list(out.values())


def fetch_board(sport, api_key, *, last_quota=None, opener=None, clock=None):
    """Use ONE hardrock-only request; no retries, raw-file writes or fake timestamps.

    The scheduler must persist returned quota metadata and serialize sport reads.
    """
    if sport not in MARKETS:
        raise ProviderUnavailable("Unsupported sport")
    if not isinstance(api_key, str) or not api_key.strip():
        raise ProviderUnavailable("Missing PROPLINE_API_KEY")
    clock = clock or (lambda: dt.datetime.now(UTC))
    now = clock()
    if reserve_reached(last_quota, now):
        raise ProviderUnavailable("Daily quota reserve reached")
    query = urllib.parse.urlencode({
        "bookmakers": "hardrock",
        "markets": ",".join([*GAME_MARKETS, *MARKETS[sport]]),
        "max_age": MAX_AGE_SECONDS,
    })
    req = urllib.request.Request(
        "https://api.prop-line.com/v1/sports/" + sport + "/odds?" + query,
        headers={"X-API-Key": api_key.strip(), "Accept": "application/json",
                 "Accept-Encoding": "gzip", "User-Agent": "PropShop/1.0"}
    )
    try:
        with (opener or urllib.request.urlopen)(req, timeout=40) as response:
            quota = quota_headers(response.headers)
            raw = response.read(MAX_WIRE_BYTES + 1)
            if len(raw) > MAX_WIRE_BYTES:
                raise ProviderUnavailable("Provider response exceeded size limit")
            if response.headers.get("Content-Encoding", "").lower() == "gzip":
                with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
                    raw = stream.read(MAX_DECODED_BYTES + 1)
            if len(raw) > MAX_DECODED_BYTES:
                raise ProviderUnavailable("Expanded provider response exceeded size limit")
            data = json.loads(raw)
    except urllib.error.HTTPError as exc:
        # Never retry a rate limit or leak exception URLs.
        raise ProviderUnavailable("Provider HTTP " + str(exc.code)) from None
    except (urllib.error.URLError, OSError, EOFError, ValueError, TimeoutError):
        raise ProviderUnavailable("Provider transport or response error") from None
    finished = clock()
    rows = normalize(sport, data, finished)
    if not rows:
        raise ProviderUnavailable("No fresh supported Hard Rock quotes")
    return {"sport": sport, "fetched_at": finished.isoformat(), "quota": quota, "markets": rows}
