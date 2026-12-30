"""NBA-only market-residual research. Aggregate results; no live promotion.

Use opening pairs from the private archive, finalized regular-season box
scores, and provider event identities. All features are computed at the
UTC-day boundary before the first quote. Outcome-dependent training waits
for both the recorded grade and the historical box-score availability proxy.
"""
from __future__ import annotations
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import json
import math
import random
from scripts import prop_archive_walk_forward as w
from scripts import prop_nba_season_baseline as season

MIN_GAMES, MIN_ROWS = 20, 100
RIDGE, STEPS, RATE = .10, 70, .4
MARKETS = season.MARKETS
MODELS = {"market_calibrated":2,"plus_season":3,"plus_context":6}

def clip(x, low=-3, high=3):
    return max(low,min(high,x))

def logit(p):
    p=clip(p,1e-6,1-1e-6)
    return math.log(p/(1-p))

def sigmoid(z):
    return 1/(1+math.exp(-clip(z,-30,30)))

def day(t):
    return int(t//86400)*86400

def team(s):
    if not isinstance(s,str):
        return ""
    return "Los Angeles Clippers" if s=="LA Clippers" else s

def group(s):
    return {"G":"G","F":"F","C":"C","PF":"F"}.get(s)

def load_games(box, as_of):
    grouped=defaultdict(list)
    for g in box.get("games",[]):
        if g.get("status")=="STATUS_FINAL" and g.get("season_type")==2 and g.get("id"):
            grouped[str(g["id"])].append(g)
    games=[]
    for gameid,gs in grouped.items():
        if len(gs)!=1: continue
        g=gs[0]
        try: start=w.epoch(g["date"])
        except (ValueError,TypeError,KeyError): continue
        settled=start+43200
        if settled>=as_of: continue
        home,away=team(g.get("home")),team(g.get("away"))
        if not home or not away or home==away: continue
        ps=defaultdict(list)
        for p in g.get("players",[]):
            if p.get("id"): ps[str(p["id"])].append(p)
        appearances=[]
        for pid,pp in ps.items():
            if len(pp)!=1: continue
            p=pp[0]; stats=p.get("stats") or {}
            name=season.name_key(p.get("name")); t=team(p.get("team"))
            mins=season.minutes(stats.get("MIN")); pos=group(p.get("position"))
            if (p.get("didNotPlay") is not False or not name or not pos or t not in (home,away)
                    or mins is None or mins<=0): continue
            values={}
            for m,fields in MARKETS.items():
                v=[season.nonnegative(stats.get(k)) for k in fields]
                if all(x is not None for x in v): values[m]=sum(v)
            appearances.append(dict(id=pid,name=name,team=t,opp=away if t==home else home,
                                    pos=pos,minutes=mins,values=values,start=start,settled=settled))
        games.append((settled,gameid,appearances))
    return sorted(games,key=lambda g:(g[0],g[1]))

class History:
    def __init__(self,games):
        self.games=games; self.idx=0
        self.names=defaultdict(set); self.players=defaultdict(list)
        self.allowed=defaultdict(lambda:[0.,0.,set()])
        self.league=defaultdict(lambda:[0.,0.])

    def advance(self,cutoff):
        while self.idx<len(self.games) and self.games[self.idx][0]<cutoff:
            _,gid,ps=self.games[self.idx]; self.idx+=1
            for p in ps:
                self.names[p["name"]].add(p["id"])
                self.players[p["id"]].append(p)
                for m,v in p["values"].items():
                    cell=self.allowed[(p["opp"],p["pos"],m)]
                    cell[0]+=v; cell[1]+=p["minutes"]; cell[2].add(gid)
                    ref=self.league[(p["pos"],m)]
                    ref[0]+=v; ref[1]+=p["minutes"]

    def features(self,r,event):
        names=self.names.get(season.name_key(r.player),set())
        if len(names)!=1: return None,"identity"
        hist=self.players[next(iter(names))]
        if not hist: return None,"history"
        latest=max(hist,key=lambda p:p["start"])
        home,away=team(event.get("home")),team(event.get("away"))
        if not home or not away or home==away or latest["team"] not in (home,away):
            return None,"team_not_supported"
        opp=away if latest["team"]==home else home
        h=sorted((p for p in hist if r.market in p["values"]),key=lambda p:p["start"])
        if len(h)<5: return None,"history"
        actuals=[p["values"][r.market] for p in h]
        wins=sum(x>r.line for x in actuals); losses=sum(x<r.line for x in actuals)
        if wins+losses<5: return None,"history"
        p=(wins+.5)/(wins+losses+1)
        a,b=w.implied(r.over),w.implied(r.under); market=a/(a+b)
        full_minutes=sum(x["minutes"] for x in h)/len(h)
        # Recent role is a separate workload signal, not a recent hit-rate or
        # a replacement for the full-season player-stat baseline.
        recent_minutes=sum(x["minutes"] for x in h[-5:])/min(5,len(h))
        workload=clip((recent_minutes-full_minutes)/10)
        allowed,mins,games=self.allowed[(opp,latest["pos"],r.market)]
        total,league_mins=self.league[(latest["pos"],r.market)]
        if len(games)<5 or mins<=0 or league_mins<=0 or total<=0:
            return None,"defense"
        raw_ratio=(allowed/mins)/(total/league_mins)
        ratio=1+(raw_ratio-1)*mins/(mins+500)
        defense=clip((ratio-1)*4)
        rest=clip((r.kickoff-latest["start"])/86400-2,-2,3)
        base=logit(market)
        return {"game":r.game,"market_name":r.market,"forecast":r.forecast,
                "resolved":max(r.resolved,r.kickoff+43200),"day":day(r.forecast),
                "y":int(r.actual>r.line),"market":market,"season":p,
                "x":[1.,clip(base),clip(logit(p)-base),workload,defense,rest],
                "prior_n":len(h)},None

def fit(rows,width):
    if len(rows)<MIN_ROWS or len({r["game"] for r in rows})<MIN_GAMES: return None
    counts=Counter(r["game"] for r in rows)
    ng=len(counts)
    data=[(r["x"][:width],logit(r["market"]),r["y"],1/(ng*counts[r["game"]])) for r in rows]
    beta=[0.]*width
    for _ in range(STEPS):
        grad=[RIDGE*v for v in beta]
        for x,offset,y,wt in data:
            err=(sigmoid(offset+sum(b*v for b,v in zip(beta,x)))-y)*wt
            for i,v in enumerate(x): grad[i]+=err*v
        beta=[v-RATE*g for v,g in zip(beta,grad)]
    return beta

def predict(r,beta):
    return sigmoid(logit(r["market"])+sum(b*v for b,v in zip(beta,r["x"])))

def score(rows, labels):
    if not rows: return None
    groups=defaultdict(list)
    for r in rows: groups[r["game"]].append(r)
    metrics={}
    for label in labels:
        brier=lambda r:(r[label]-r["y"])**2
        ll=lambda r:-math.log(clip(r[label] if r["y"] else 1-r[label],1e-12,1))
        metrics[label]={"brier":round(sum(brier(r) for r in rows)/len(rows),6),
                        "game_balanced_brier":round(sum(sum(brier(r) for r in g)/len(g) for g in groups.values())/len(groups),6),
                        "log_loss":round(sum(ll(r) for r in rows)/len(rows),6)}
    return {"rows":len(rows),"games":len(groups),"metrics":metrics}

def game_bootstrap(rows,label,iterations=1000):
    groups=defaultdict(list)
    for r in rows:
        groups[r["game"]].append((r[label]-r["y"])**2-(r["market"]-r["y"])**2)
    diffs=[sum(g)/len(g) for _,g in sorted(groups.items())]
    if len(diffs)<2: return None
    rng=random.Random(20261230); n=len(diffs)
    values=sorted(sum(rng.choice(diffs) for _ in range(n))/n for _ in range(iterations))
    return {"difference":round(sum(diffs)/n,6),
            "ci95":[round(values[int(iterations*.025)],6),round(values[int(iterations*.975)],6)]}

def evaluate(raw,box,events,test_from,as_of):
    rows,reject=w.parse_rows(raw,as_of); history=History(load_games(box,as_of))
    event_groups=defaultdict(list)
    for e in events: event_groups[str(e.get("provider_event_id"))].append(e)
    eventmap={k:v[0] for k,v in event_groups.items() if len(v)==1}
    coverage=Counter(); pool=[]; scored=[]; fitcache={}
    labels=["market","season",*MODELS]
    for r in sorted((x for x in rows if x.sport=="basketball_nba" and x.priced),key=lambda x:(x.forecast,x.game,x.player,x.market)):
        cutoff=day(r.forecast); history.advance(cutoff)
        coverage["paired_rows"]+=1
        e=eventmap.get(str(r.game))
        if not e or not w.finite(e.get("kickoff")) or abs(e["kickoff"]-r.kickoff)>60:
            coverage["missing_event"]+=1; continue
        f,reason=history.features(r,e)
        if reason: coverage[reason]+=1; continue
        if r.actual==r.line:
            coverage["push"]+=1; continue
        if r.forecast>=test_from:
            key=(cutoff,r.market)
            if key not in fitcache:
                training=[p for p in pool if p["market_name"]==r.market
                          and p["forecast"]<cutoff and p["resolved"]<cutoff]
                fitcache[key]={k:fit(training,width) for k,width in MODELS.items()}
            betas=fitcache[key]
            if all(b is not None for b in betas.values()):
                scored.append({**f,**{k:predict(f,b) for k,b in betas.items()}})
            else: coverage["training_held"]+=1
        pool.append(f)
    by_market=defaultdict(list)
    for r in scored: by_market[r["market_name"]].append(r)
    return {"status":"RETROSPECTIVE_DIAGNOSTIC_ONLY","promote":False,"coverage":dict(coverage),
            "rejected":dict(reject),"official_games":len(history.games),"test":score(scored,labels),
            "by_market":{m:score(g,labels) for m,g in sorted(by_market.items())},
            "context_minus_market_game_bootstrap":game_bootstrap(scored,"plus_context"),
            "season_residual_minus_market_game_bootstrap":game_bootstrap(scored,"plus_season"),
            "limitations":["Current archive of official final box scores; 12h conservative availability proxy.",
                "Forecast day boundary excludes same-day settlements.",
                "Provider closing-main records do not establish opening-main status or executable price.",
                "Broad G/F/C positions; prior team must match fixture. No postgame current player positions.",
                "Defensive allowance per 36 position minutes, shrunk toward league; not causal defense attribution.",
                "Recent minutes is a workload signal; full-season outcome history remains the base.",
                "No frozen historical injury/lineup/pace inputs; not a live-model promotion or ROI finding."]}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("archive_jsonl");p.add_argument("nba_games_json");p.add_argument("events_json")
    p.add_argument("--test-from",default=w.DEFAULT_TEST_FROM);p.add_argument("--as-of",default=w.DEFAULT_AS_OF);args=p.parse_args()
    with open(args.nba_games_json,encoding="utf-8") as f: box=json.load(f)
    with open(args.events_json,encoding="utf-8") as f: events=json.load(f)
    with open(args.archive_jsonl,encoding="utf-8") as f:
        r=evaluate((json.loads(line) for line in f if line.strip()),box,events,w.epoch(args.test_from),w.epoch(args.as_of))
    print(json.dumps(r,indent=2,sort_keys=True))
if __name__=="__main__": main()
