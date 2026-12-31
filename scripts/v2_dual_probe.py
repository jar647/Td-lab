"""Two live synthetic requests; no sportsbook data."""
import os
from scripts.v2_dual_review import dual_review, MODELS
from scripts.v2_groq_transport import synthetic_reviewer

def main():
    decision={"status":"ELIGIBLE","expected_return":0.05}
    result=dual_review(decision,{"synthetic":True,"scenario":"unconfirmed injury"},synthetic_reviewer(os.environ["GROQ_API_KEY"]))
    if set(result.get("ai_reviews",{}))!=set(MODELS):
        raise SystemExit("Dual review incomplete")
    if any(flags!=["INJURY_UNCERTAINTY"] for flags in result["ai_reviews"].values()):
        raise SystemExit("Unexpected synthetic review")
    if result["status"]!="PASS" or result["expected_return"]!=decision["expected_return"]:
        raise SystemExit("Decision safety invariant failed")
    print("Dual-model synthetic decision probe passed")

if __name__=="__main__":
    main()
