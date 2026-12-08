"""Export a versioned research candidate; not a production probability override."""
import hashlib
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_prop_calibration import fit,logits,sigmoid

MARKETS=("rushYards","recYards","receptions","rushRecYards")
ENGINE_VERSION="game-first-volume-v5-counts-catch"
ENGINE_BLOB="31a2a286d9052bceae67d6001a7d9f2a884ea104"
SOURCE_RUN=48176270784

def export_candidate(raw,report,engine_bytes):
    if not report.get("validation"):raise ValueError("Disjoint validation required")
    blob=hashlib.sha1(b"blob "+str(len(engine_bytes)).encode()+b"\x00"+engine_bytes).hexdigest()
    if blob!=ENGINE_BLOB:raise ValueError("Unvalidated engine source")
    frame=pd.DataFrame(raw["probabilityRows"])
    if frame.duplicated(["game","player","market","line"]).any() or not frame.control.between(0,1).all() or not frame.outcome.isin([0,1]).all():raise ValueError("Invalid calibration training records")
    output={}
    for k in MARKETS:
        evidence=report["markets"][k]
        if any(evidence["paired_uncertainty"][m]["game_cluster_95"][1]>=0 for m in ("brier","logloss")):raise ValueError("Calibration lacks paired evidence: "+k)
        if any(evidence["season_robustness"][m]["improved_seasons"]!=evidence["season_robustness"][m]["evaluated_seasons"] or evidence["season_robustness"][m]["evaluated_seasons"]<8 for m in ("brier","logloss")):raise ValueError("Insufficient seasonal robustness: "+k)
        t=frame[frame.market==k]
        if t.game.nunique()<30 or len(t)<300:raise ValueError("Insufficient training data")
        beta=fit(t)
        if beta[1]<=0 or not np.isfinite(beta).all():raise ValueError("Non-monotone calibration")
        raw_prob=np.linspace(0,1,10001)
        calibrated=sigmoid(beta[0]+beta[1]*logits(raw_prob))
        if np.any(np.diff(calibrated)<0):raise ValueError("Threshold ordering violation")
        output[k]={"intercept":float(beta[0]),"slope":float(beta[1]),"training_games":int(t.game.nunique()),"training_observations":len(t),"training_max_season":int(t.season.max()),"training_latest_game":str(sorted(t.game)[-1]),"validation_observations":evidence["observations"],"validation_games":evidence["games"],"validation_brier_delta":evidence["paired_uncertainty"]["brier"]["mean_loss_delta"],"validation_logloss_delta":evidence["paired_uncertainty"]["logloss"]["mean_loss_delta"],"parity_examples":[{"hits":h,"draws":1000,"expected":float(sigmoid(beta[0]+beta[1]*logits((h+.5)/1001)))} for h in (0,1,10,100,500,900,990,999,1000)]}
    return {"schema":"nfl-marginal-calibration-candidate-v1","status":"research_only","engine_version":ENGINE_VERSION,"engine_git_blob":blob,"engine_sha256":hashlib.sha256(engine_bytes).hexdigest(),"source_workflow_run":SOURCE_RUN,"markets":output,"excluded_markets":["passYards"],"probability_semantics":"at_least_integer_threshold","smoothing":"(hits+0.5)/(draws+1) then clipped logit","limitations":["Final coefficients fitted to all original-sample records, not validation labels; the chronological calibration method, not these exact final coefficients, was validated","Only original replay engine and fixed thresholds evaluated; compatibility with live roster, current efficiency profiles and shared game engine unverified","Marginal probabilities only, not joint parlay probabilities or matchup ratings","Research candidate, prospective validation required before production use"]}

def main():
    root=Path("research_lab/local")
    raw=json.loads((root/"nfl_player_replay.json").read_text())
    report=json.loads((root/"nfl_prop_calibration_validation.json").read_text())
    result=export_candidate(raw,report,Path("nfl_game_engine.js").read_bytes())
    (root/"nfl_marginal_calibration_candidate.json").write_text(json.dumps(result,indent=2,allow_nan=False))
    print(json.dumps(result,indent=2))
if __name__=="__main__":main()
