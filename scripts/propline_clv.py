"""Aggregate-only comparison of frozen entry quotes with archived Hard Rock closes.
No provider requests, no model adjustments, no wagers and no raw quote logging.
"""
import collections
import datetime as dt
import math
import random
import urllib.parse

from scripts.propline_game_benchmark import implied, main_pair, team, valid_forecast
from scripts.propline_price_benchmark import SPORT, market_identity, player_name
from scripts.propline_provider import stamp, valid_price
from scripts.propline_forward_entries import read_pages
from scripts.propline_store import StoreUnavailable


def mean(values):
    return sum(values) / len(values) if values else None


def fresh_close(q, entry, event):
    close = stamp(q.get("closing_at"))
    seen = stamp(q.get("closing_last_seen_at")) or close
    start = min(stamp(entry["tipoff"]), stamp(event["commence_time"]))
    observed = stamp(entry.get("last_observed_at") or entry["observed_at"])
    # A documented pregame price may have a last-seen marker at kickoff.
    # Reject a new price at/after kickoff or any last-seen marker after kickoff.
    return (q.get("is_stale") is False and valid_price(q.get("price")) and
            close and seen and observed and close < start and close <= seen <= start and
            observed < seen and start - seen <= dt.timedelta(minutes=30))


def prop_close(entry, event, side):
    target = (entry["market"], player_name(entry["player_name"]), side, entry["line"])
    # Do not substitute an alternate/milestone quote for a main entry (or vice versa).
    prices = {q["price"] for q in event.get("closing", [])
              if q.get("line_type") == entry["quote_line_type"] and
              q.get("market") == entry["provider_market"] and
              market_identity(q, event["sport"]) == target and fresh_close(q, entry, event)}
    return next(iter(prices)) if len(prices) == 1 else None


def decimal(price):
    return 1 + (price / 100 if price > 0 else 100 / -price)


def prop_selection(entries):
    # Fixed selection policy: first frozen entry per player/market/game/version.
    # Prefer main over alternate over milestone only for simultaneous observations;
    # use immutable entry key to break ties, not final outcomes or CLV.
    chosen = {}
    ranks = {"main": 0, "alternate": 1, "milestone": 2}
    for e in entries:
        if not stamp(e.get("observed_at")) or not stamp(e.get("forecast_at")):
            continue
        k = (e["sport"], e["game_id"], e["model_version"], e["player_id"], e["market"])
        rank = (stamp(e.get("recorded_at")) or stamp(e["observed_at"]),
                stamp(e["forecast_at"]), stamp(e["observed_at"]),
                ranks.get(e["quote_line_type"], 9), e["entry_key"])
        if k not in chosen or rank < chosen[k][0]:
            chosen[k] = (rank, e)
    return [e for _, e in chosen.values()]


def cluster_interval(rows, field, seed=6472026):
    """Separate cluster-resampling diagnostics, not independent-prop confidence."""
    clusters = collections.defaultdict(list)
    for game, player, value in rows:
        clusters[game if field == "game" else player].append(value)
    blocks = [(sum(v), len(v)) for _, v in sorted(clusters.items())]
    if len(blocks) < 20:
        return {"clusters": len(blocks), "interval_95": None}
    rng = random.Random(seed)
    estimates = []
    for _ in range(2000):
        selected = rng.choices(blocks, k=len(blocks))
        estimates.append(sum(x[0] for x in selected) / sum(x[1] for x in selected))
    estimates.sort()
    return {"clusters": len(blocks), "interval_95": [estimates[50], estimates[1949]]}


def clustered_evidence(rows):
    return {field: cluster_interval(rows, field) for field in ("game", "player")}


def paired_entry_fair(entry):
    # An opposite quote is admissible only when observed contemporaneously,
    # after the forecast and strictly before the stored kickoff.
    a, b, forecast, board, start = map(stamp, (entry.get("observed_at"), entry.get("opposite_observed_at"),
                                              entry.get("forecast_at"), entry.get("board_fetched_at"), entry.get("tipoff")))
    if (not all((a,b,forecast,board,start)) or not forecast <= min(a,b) <= max(a,b) <= board < start
            or abs(a-b) > dt.timedelta(minutes=2)
            or not valid_price(entry.get("american_odds")) or not valid_price(entry.get("opposite_american_odds"))):
        return None
    own, opp = implied(entry["american_odds"]), implied(entry["opposite_american_odds"])
    return own/(own+opp)


def evaluate_props(entries, grades, events):
    groups = collections.defaultdict(lambda: {"entries": 0, "games": set(), "prices": [], "fair": [], "fair_move": [], "paired_calibration": [],
                                                "profits": [], "calibration": [], "game_profits": collections.defaultdict(list),
                                                "roi_clusters": [], "clv_clusters": [], "paired_brier_clusters": []})
    for e in prop_selection(entries):
        g = groups[(e["sport"], e["model_version"])]
        g["entries"] += 1
        g["games"].add(e["game_id"])
        grade = grades.get(e["entry_key"])
        entry_fair = paired_entry_fair(e)
        game, player = e["game_id"], e["player_id"]
        if grade in ("won", "lost", "push") and valid_price(e["american_odds"]):
            profit = decimal(e["american_odds"])-1 if grade == "won" else -1 if grade == "lost" else 0
            g["profits"].append(profit)
            g["roi_clusters"].append((game,player,profit))
            g["game_profits"][e["game_id"]].append(profit)
            push = e["push_probability"]
            if grade != "push" and 0 <= push < 1 and 0 <= e["win_probability"] <= 1-push+1e-9:
                g["calibration"].append((min(1, e["win_probability"]/(1-push)), int(grade == "won")))
                if entry_fair is not None:
                    p, y = min(1,e["win_probability"]/(1-push)), int(grade=="won")
                    g["paired_calibration"].append((p,entry_fair,y))
                    g["paired_brier_clusters"].append((game,player,(entry_fair-y)**2-(p-y)**2))
        event = events.get((SPORT[e["sport"]], str(e["provider_event_id"])))
        if not event or not stamp(event.get("commence_time")) or abs(stamp(event["commence_time"])-stamp(e["tipoff"])) > dt.timedelta(minutes=30):
            continue
        p = prop_close(e, event, e["side"])
        if p is None or not valid_price(e["american_odds"]):
            continue
        g["prices"].append(implied(p)-implied(e["american_odds"]))
        g["clv_clusters"].append((game,player,100*(implied(p)-implied(e["american_odds"]))))
        opposite = prop_close(e, event, "under" if e["side"] == "over" else "over")
        if opposite is not None:
            fair = implied(p)/(implied(p)+implied(opposite))
            g["fair"].append(fair-implied(e["american_odds"]))
            if entry_fair is not None:g["fair_move"].append(fair-entry_fair)
    report = []
    for (sport, version), g in sorted(groups.items()):
        bins = []
        for k in range(10):
            xs = [(p,y) for p,y in g["calibration"] if min(9,int(p*10)) == k]
            if xs:
                bins.append({"bin": k, "n": len(xs), "predicted": mean([p for p,y in xs]), "observed": mean([y for p,y in xs])})
        cal = g["calibration"]
        report.append({"sport":sport,"model_version":version,"entries":g["entries"],"games":len(g["games"]),
                       "graded":len(g["profits"]),"hypothetical_flat_stake_roi_at_entry":mean(g["profits"]),
                       "game_balanced_roi":mean([mean(v) for v in g["game_profits"].values()]),
                       "roi_cluster_diagnostics":clustered_evidence(g["roi_clusters"]),
                       "price_clv_pp_cluster_diagnostics":clustered_evidence(g["clv_clusters"]),
                       "paired_brier_improvement_cluster_diagnostics":clustered_evidence(g["paired_brier_clusters"]),
                       "conditional_brier":mean([(p-y)**2 for p,y in cal]),
                       "conditional_log_loss":mean([-math.log(max(1e-6,p if y else 1-p)) for p,y in cal]),
                       "calibration":bins,"same_line_price_clv_n":len(g["prices"]),
                       "mean_price_clv_probability_points":None if not g["prices"] else 100*mean(g["prices"]),
                       "no_vig_close_n":len(g["fair"]),
                       "mean_no_vig_close_minus_entry_break_even_pp":None if not g["fair"] else 100*mean(g["fair"]),
                       "paired_no_vig_entry_graded":len(g["paired_calibration"]),
                       "paired_model_brier":mean([(p-y)**2 for p,m,y in g["paired_calibration"]]),
                       "paired_entry_market_brier":mean([(m-y)**2 for p,m,y in g["paired_calibration"]]),
                       "no_vig_entry_to_close_n":len(g["fair_move"]),
                       "mean_no_vig_entry_to_close_pp":None if not g["fair_move"] else 100*mean(g["fair_move"])})
    return report


def evaluate_games(entries, rows, events):
    refs = {(r["sport"],r["cohort"],str(r.get("forecast_ref") or r.get("key"))):r for r in rows}
    groups = collections.defaultdict(lambda: {"entries":0,"closes":0,"points":[],"prices":[],"errors":[],"assisted_margin":[],"assisted_cover":[],"assisted_cover_close":[]})
    for e in entries:
        r = refs.get((e["sport"],e["cohort"],e["forecast_ref"]))
        signature = str((r or {}).get("engine_version") or e["model_version"])
        g = groups[(e["sport"], e["cohort"], e["model_version"], signature, e["market"])]
        g["entries"] += 1
        event = events.get((SPORT[e["sport"]],str(e["provider_event_id"])))
        if not r or not event or not valid_forecast(r) or str(r["game_id"]) != e["game_id"] or r["model_version"] != e["model_version"] or stamp(r["captured_at"]) != stamp(e["forecast_at"]) or stamp(r["starts_at"]) != stamp(e["forecast_start"]):
            continue
        if (not stamp(event.get("commence_time")) or abs(stamp(event["commence_time"])-stamp(e["tipoff"]))>dt.timedelta(minutes=30)
            or any(team(e["sport"],r[k]) != team(e["sport"],event[k]) for k in ("home","away"))):
            continue
        close = main_pair(r, {**event, "closing":[q for q in event["closing"] if fresh_close(q,e,event)]}, e["market"])
        if not close:
            continue
        a,b = close
        market = e["market"]
        mv, ev = e["model_value"], e["market_value"]
        close_value = implied(a[1])/(implied(a[1])+implied(b[1])) if market == "h2h" else -a[0] if market=="spreads" else a[0]
        h,aw = r["actual_home"],r["actual_away"]
        if market=="h2h" and h==aw:
            continue
        actual = float(h>aw) if market=="h2h" else h-aw if market=="spreads" else h+aw
        loss = (lambda x:(x-actual)**2) if market=="h2h" else (lambda x:abs(x-actual))
        g["closes"] += 1
        g["errors"].append([loss(v) for v in (mv,ev,close_value)])
        assisted=e.get("odds_assisted")
        if market=="spreads" and isinstance(assisted,dict) and assisted.get("source")=={
            "interactive":"VERIFIED_FORECAST_FORWARD_EXACT_QUOTE",
            "scheduled_primary":"SCHEDULED_FULL_SCALE_FORECAST_FORWARD_EXACT_QUOTE",
        }.get(e["cohort"]) and e["cohort"] in ("interactive","scheduled_primary"):
            g["assisted_margin"].append([loss(v) for v in (mv,assisted["margin"],ev,close_value)])
            settle=actual+e["first_line"]
            if settle != 0:
                outcome=int(settle>0)
                p=assisted["homeCover"]; entry_fair=implied(e["first_price"])/(implied(e["first_price"])+implied(e["second_price"]))
                g["assisted_cover"].append((p,entry_fair,outcome))
                if a[0]==e["first_line"]:
                    close_fair=implied(a[1])/(implied(a[1])+implied(b[1]))
                    g["assisted_cover_close"].append((p,entry_fair,close_fair,outcome))
        direction = (mv>ev)-(mv<ev)
        if not direction:
            continue
        if market!="h2h":
            g["points"].append(direction*(close_value-ev))
        if market=="h2h" or a[0]==e["first_line"]:
            p = a[1] if direction>0 else b[1]
            entry = e["first_price"] if direction>0 else e["second_price"]
            g["prices"].append(implied(p)-implied(entry))
    return [{"sport":k[0],"cohort":k[1],"model_version":k[2],"engine_signature":k[3],"market":k[4],"entries":g["entries"],
             "matched_graded_closes":g["closes"],"metric":"conditional_brier" if k[4]=="h2h" else "mae",
             "matched_errors":{key:mean([v[i] for v in g["errors"]]) for i,key in enumerate(("independent","entry_market","closing_market"))},
             "directional_point_clv_n":len(g["points"]),"mean_directional_point_clv":mean(g["points"]),
             "same_line_price_clv_n":len(g["prices"]),"mean_price_clv_probability_points":None if not g["prices"] else 100*mean(g["prices"]),
             "assisted_matched_margin_games":len(g["assisted_margin"]),
             "assisted_matched_margin_mae":{key:mean([v[i] for v in g["assisted_margin"]]) for i,key in enumerate(("independent","assisted","entry_market","closing_market"))},
             "assisted_entry_cover_games":len(g["assisted_cover"]),
             "assisted_entry_cover_brier":{key:mean([(v[i]-v[-1])**2 for v in g["assisted_cover"]]) for i,key in enumerate(("assisted","entry_no_vig"))},
             "assisted_exact_close_cover_games":len(g["assisted_cover_close"]),
             "assisted_exact_close_cover_brier":{key:mean([(v[i]-v[-1])**2 for v in g["assisted_cover_close"]]) for i,key in enumerate(("assisted","entry_no_vig","close_no_vig"))}}
            for k,g in sorted(groups.items())]


def run(store, game_entries, rows):
    props = list(read_pages(store,"prop_shop_odds_forward_entries",{"select":"*","order":"entry_key.asc"}))
    grades = {g["entry_key"]:g["grade"] for g in read_pages(store,"prop_shop_odds_forward_grades",{"select":"entry_key,grade","order":"entry_key.asc"})}
    keys = {(SPORT[e["sport"]],str(e["provider_event_id"])) for e in [*game_entries,*props]}
    events = {}
    for e in read_pages(store,"prop_shop_odds_history_events",{"select":"sport,provider_event_id,commence_time,home,away","order":"sport.asc,provider_event_id.asc"}):
        k = (e["sport"],str(e["provider_event_id"]))
        if k not in keys:
            continue
        q = urllib.parse.urlencode({"select":"closing","sport":"eq."+k[0],"provider_event_id":"eq."+k[1]})
        result = store._request("prop_shop_odds_history_events?"+q)
        if not isinstance(result,list) or len(result)!=1 or not isinstance(result[0].get("closing"),list):
            raise StoreUnavailable("Invalid closing history")
        events[k] = {**e,"closing":result[0]["closing"]}
    return {"status":"RESEARCH_ONLY","provider_requests":0,"props":evaluate_props(props,grades,events),
            "games":evaluate_games(game_entries,rows,events),
            "limits":["Frozen pregame entries only; missing, stale, ambiguous, or changed-line quotes not substituted.",
                      "Price CLV is change in implied probability at the same line, not a guaranteed profit; point CLV separate.",
                      "One prop per player/game/market/version; separate game and player bootstrap diagnostics require 20 clusters each; they are not a joint confidence interval or proof of edge. No executed wagers.",
                      "Game selection uses model disagreement at entry; independent vs entry vs close errors on identical graded fixtures. Trusted forward invocation of the deployed NFL ATS function only; not a recorded UI display. Independent ATS probability is not archived, so margin comparison is separate from cover Brier."]}


