"""Private historical closing/settlement capture for walk-forward research.
Never reconstructs a pregame model forecast from a result or closing quote.
"""
import argparse
import datetime as dt
import gzip
import io
import json
import os
import urllib.error
import urllib.parse
import urllib.request
from scripts.propline_provider import MARKETS, GAME_MARKETS, ProviderUnavailable, stamp, valid_price, quota_headers, reserve_reached
from scripts.propline_store import PrivateStore, StoreUnavailable, UTC


class HistoryAPI:
    def __init__(self, key, call_cap, opener=None):
        if not key:
            raise ProviderUnavailable("Missing PROPLINE_API_KEY")
        self.key, self.call_cap, self.calls = key, call_cap, 0
        self.quota = {}
        self.opener = opener or urllib.request.urlopen

    def get(self, path, **params):
        if self.calls >= self.call_cap or reserve_reached(self.quota, dt.datetime.now(UTC)):
            raise ProviderUnavailable("Historical request budget reached")
        self.calls += 1
        url = "https://api.prop-line.com/v1" + path + "?" + urllib.parse.urlencode(params)
        req = urllib.request.Request(url, headers={"X-API-Key":self.key,"Accept-Encoding":"gzip"})
        try:
            with self.opener(req, timeout=45) as res:
                self.quota = quota_headers(res.headers)
                raw = res.read(30_000_001)
                if len(raw)>30_000_000: raise ProviderUnavailable("History response too large")
                if res.headers.get("Content-Encoding","").lower()=="gzip":
                    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream: raw=stream.read(80_000_001)
                if len(raw)>80_000_000: raise ProviderUnavailable("History response too large")
                return json.loads(raw)
        except urllib.error.HTTPError as exc:
            raise ProviderUnavailable("History provider HTTP "+str(exc.code)) from None
        except (OSError, ValueError, EOFError, TimeoutError):
            raise ProviderUnavailable("History provider unavailable") from None


def outcomes(data):
    if not isinstance(data, dict):
        raise ProviderUnavailable("Malformed event history")
    for b in data.get("bookmakers", []):
        if b.get("key")!="hardrock": continue
        for m in b.get("markets", []):
            if m.get("period") or m.get("team"): continue
            for o in m.get("outcomes", []):
                yield m,o


def closing_rows(sport,data,kickoff):
    rows=[]
    for m,o in outcomes(data):
        if m.get("key") not in (*GAME_MARKETS,*MARKETS[sport]): continue
        closed=stamp(o.get("closing_at"))
        if not closed or closed>kickoff or not valid_price(o.get("price")): continue
        opened=stamp(o.get("opening_at"))
        # Opening prices are stored only when their documented timestamp
        # precedes kickoff. Closing quotes are not evidence of earlier offers.
        opening_ok=opened and opened<=closed and valid_price(o.get("opening_price"))
        last_seen=stamp(o.get("closing_last_seen_at"))
        rows.append({"market":m["key"],"player":o.get("description"),"side":o.get("name"),
          "line":o.get("point"),"line_type":o.get("line_type") or m.get("line_type"),
          "price":o["price"],"closing_at":closed.isoformat(),
          "closing_last_seen_at":last_seen.isoformat() if last_seen and last_seen<=kickoff else None,
          "is_stale":o.get("is_stale"),"opening_price":o.get("opening_price") if opening_ok else None,
          "opening_line":o.get("opening_point") if opening_ok else None,
          "opening_at":opened.isoformat() if opening_ok else None})
    return rows


def grade_rows(sport,data,kickoff):
    if data.get("status")!="final": return []
    rows=[]
    for m,o in outcomes(data):
        if m.get("key") not in MARKETS[sport] or o.get("resolution") not in ("won","lost","push","void"): continue
        resolved=stamp(o.get("resolved_at"))
        if not resolved or resolved<kickoff: continue
        rows.append({"market":m["key"],"player":o.get("description"),"side":o.get("name"),"line":o.get("point"),
                     "line_type":o.get("line_type") or m.get("line_type"),
                     "grade":o["resolution"],"actual":o.get("actual_value"),"resolved_at":resolved.isoformat()})
    return rows


def choose_events(rows, known, now, limit):
    valid={}
    for event in rows:
        eid=str(event.get("id","")); start=stamp(event.get("commence_time"))
        if eid.isdigit() and eid not in known and event.get("status")=="final" and start and now-dt.timedelta(days=30)<start<now:
            valid[eid]=event
    ordered=sorted(valid.values(),key=lambda e:e["commence_time"])
    # Save expiring history first, but also capture recent results without
    # waiting for the entire backlog.
    output=[]
    while ordered and len(output)<limit:
        output.append(ordered.pop(0))
        if ordered and len(output)<limit: output.append(ordered.pop())
    return output


def collect(store,api,per_sport=2,now=None):
    now=now or dt.datetime.now(UTC)
    cutoff=(now-dt.timedelta(days=30)).isoformat()
    known=store._request("prop_shop_odds_history_events?select=sport,provider_event_id&commence_time=gte."+urllib.parse.quote(cutoff,safe="")+"&limit=1000")
    if not isinstance(known,list): raise StoreUnavailable("History metadata unavailable")
    report=[]
    for sport in MARKETS:
        scores=api.get("/sports/"+sport+"/scores",days_from=30)
        if not isinstance(scores,list): raise ProviderUnavailable("Malformed score history")
        ids={str(x["provider_event_id"]) for x in known if x["sport"]==sport}
        new=choose_events(scores,ids,now,per_sport)
        saved=skipped=quotes=grades=0
        for event in new:
            eid=str(event["id"]); start=stamp(event["commence_time"])
            path="/sports/"+sport+"/events/"+eid
            closing=closing_rows(sport,api.get(path+"/odds/closing",bookmakers="hardrock",
                markets=",".join([*GAME_MARKETS,*MARKETS[sport]])),start)
            actual=grade_rows(sport,api.get(path+"/results",bookmakers="hardrock",
                markets=",".join(MARKETS[sport])),start)
            if not closing or not actual:
                skipped+=1
                continue
            store._request("prop_shop_odds_history_events?on_conflict=sport,provider_event_id",{
                "sport":sport,"provider_event_id":eid,"commence_time":start.isoformat(),
                "home":event["home_team"],"away":event["away_team"],
                "retrieved_at":dt.datetime.now(UTC).isoformat(),
                "closing_quote_count":len(closing),"graded_outcome_count":len(actual),
                "closing":closing,"grades":actual},upsert=True)
            saved+=1;quotes+=len(closing);grades+=len(actual)
        report.append({"sport":sport,"events_saved":saved,"events_skipped":skipped,
                       "closing_quotes":quotes,"graded_outcomes":grades})
    return report


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--per-sport",type=int,default=2,choices=range(1,17))
    args=parser.parse_args()
    store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY"))
    api=HistoryAPI(os.environ.get("PROPLINE_API_KEY"),2+4*args.per_sport)
    report=collect(store,api,args.per_sport)
    print("PRIVATE_HISTORY_SUMMARY:",json.dumps({"report":report,"provider_requests":api.calls,"quota":api.quota}))


if __name__=="__main__":
    try: main()
    except (ProviderUnavailable,StoreUnavailable) as exc: raise SystemExit(str(exc)) from None
