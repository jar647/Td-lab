"""Compare pre-existing frozen forecasts, not retrospective AI guesses."""
from scripts.v2_backtest_metrics import evaluate
MODELS=("v1","v2_math","v2_ai")
def compare_models(opportunities,forecasts,cutoff):
    base={}
    for row in opportunities:
        key=row["id"]
        if key in base: raise ValueError("Duplicate opportunity")
        base[key]=row
    indexed={m:{} for m in MODELS}
    for f in forecasts:
        model,key=f["model"],f["id"]
        if model not in indexed or key not in base or key in indexed[model]:
            raise ValueError("Unknown or duplicate forecast")
        row=base[key]
        if f["frozen_at"]!=row["observed"] or f["contract"]!=row["contract"] or f["price"]!=row["price"]:
            raise ValueError("Forecast does not match opportunity")
        if type(f["selected"]) is not bool: raise ValueError("Invalid selection")
        indexed[model][key]=f
    common=set(base).intersection(*(set(v) for v in indexed.values()))
    result={}
    for model,items in indexed.items():
        rows=[{**base[k],"probability":items[k]["probability"]} for k in sorted(common)]
        selected=[r for r in rows if items[r["id"]]["selected"]]
        result[model]={"coverage":len(items),"all_common":evaluate(rows,cutoff),"selected":evaluate(selected,cutoff)}
    return {"opportunities":len(base),"common":len(common),"excluded":len(base)-len(common),"models":result,"promotion":False}
