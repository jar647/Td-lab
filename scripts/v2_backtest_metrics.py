"""Offline evaluation of frozen predictions. No model fitting or promotion."""
from math import isfinite,log
from scripts.v2_market_pricing import decimal_odds, fair_two_way
from scripts.v2_market_contracts import aware

def evaluate(rows,cutoff):
    if not aware(cutoff): raise ValueError("Timezone required")
    seen=set()
    graded=[]
    for r in rows:
        key=r["id"]
        if key in seen: raise ValueError("Duplicate prediction")
        seen.add(key)
        t,start,final=r["observed"],r["start"],r["final"]
        if not all(aware(x) for x in (t,start,final)) or not cutoff<=t<start<final:
            raise ValueError("Invalid held-out chronology")
        p=r["probability"]
        if isinstance(p,bool) or not isfinite(p) or not 0<p<1: raise ValueError("Invalid probability")
        outcome=r["outcome"]
        if outcome not in ("win","loss","push","void"): raise ValueError("Invalid grade")
        d=decimal_odds(r["price"])
        clv=None
        close=r.get("closing")
        if close is not None:
            ct=close["observed"]
            if not aware(ct) or not t<=ct<start or close["contract"]!=r["contract"]:
                raise ValueError("Invalid closing contract or chronology")
            clv=d*fair_two_way(close["price"],close["opposite_price"])[0]-1
        graded.append((start,key,outcome,p,d,clv))
    graded.sort(key=lambda x:(x[0],str(x[1])))
    stake=profit=brier=loss=0
    decisive=0
    peak=drawdown=0
    closes=[]
    for _,_,o,p,d,c in graded:
        if o=="void": continue
        stake+=1
        profit+=d-1 if o=="win" else -1 if o=="loss" else 0
        peak=max(peak,profit)
        drawdown=max(drawdown,peak-profit)
        if c is not None: closes.append(c)
        if o in ("win","loss"):
            y=int(o=="win")
            decisive+=1
            brier+=(p-y)**2
            loss-=log(p if y else 1-p)
    return {"predictions":len(graded),"stake":stake,"profit":profit,"roi":profit/stake if stake else None,"decisive":decisive,"brier":brier/decisive if decisive else None,"log_loss":loss/decisive if decisive else None,"max_drawdown_units":drawdown,"closing_count":len(closes),"mean_fair_clv":sum(closes)/len(closes) if closes else None}
