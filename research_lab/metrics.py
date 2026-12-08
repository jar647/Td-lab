"""Research-only scoring. No production imports or sportsbook features."""
import math

def evaluate(rows):
    """Rows contain pregame forecasts and final scores; odds are optional benchmarks."""
    rows=list(rows)
    if not rows:
        raise ValueError("No forecasts supplied")
    errors={k:[] for k in ("home","away","margin","total")}
    brier=[]; logloss=[]; market_margin=[]; market_total=[]
    from datetime import datetime
    def timestamp(value):
        t=datetime.fromisoformat(value.replace("Z","+00:00"))
        if t.utcoffset() is None: raise ValueError("Timestamp requires timezone")
        return t
    seen=set()
    for r in rows:
        if r["game_id"] in seen: raise ValueError("Duplicate game")
        seen.add(r["game_id"])
        if not timestamp(r["feature_max_at"]) <= timestamp(r["forecast_at"]) < timestamp(r["tipoff_at"]):
            raise ValueError("Invalid point-in-time ordering")
        h,a,ph,pa,p,tie=(float(r[k]) for k in ("home_score","away_score","pred_home","pred_away","home_win_probability","tie_probability"))
        if not all(math.isfinite(x) for x in (h,a,ph,pa,p,tie)) or min(h,a,ph,pa,p,tie)<0 or p+tie>1 or h%1 or a%1:
            raise ValueError("Invalid score or probability")
        for k,e in zip(errors,(ph-h,pa-a,(ph-pa)-(h-a),(ph+pa)-(h+a))):
            errors[k].append(e)
        # Three-category outcome supports NFL ties, NBA tie probability should be zero.
        probs=(p,1-p-tie,tie); outcome=0 if h>a else 1 if h<a else 2
        brier.append(sum((q-(i==outcome))**2 for i,q in enumerate(probs)))
        logloss.append(-math.log(max(1e-15,probs[outcome])))
        if r.get("closing_home_spread") is not None:
            market_margin.append(abs(-float(r["closing_home_spread"])-(h-a)))
        if r.get("closing_total") is not None:
            market_total.append(abs(float(r["closing_total"])-(h+a)))
    def mean(xs): return sum(xs)/len(xs) if xs else None
    return {"games":len(rows),"errors":{k:{"bias":mean(v),"mae":mean([abs(x) for x in v]),"rmse":math.sqrt(mean([x*x for x in v]))} for k,v in errors.items()},
            "multiclass_brier":mean(brier),"log_loss":mean(logloss),
            "closing_margin_mae":mean(market_margin),"closing_margin_n":len(market_margin),
            "closing_total_mae":mean(market_total),"closing_total_n":len(market_total)}
