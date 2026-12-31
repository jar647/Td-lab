"""Offline end-to-end orchestration; no production recommendations."""
from scripts.v2_slate import analyze
from scripts.v2_context_router import context_router
from scripts.v2_review_queue import review_queue

def run(quotes,records,feeds,now,budget,allowed_sources,reviewer):
    quotes=tuple(quotes)
    starts={}
    for q in quotes:
        key=(q.contract.sport,q.contract.event)
        if key in starts and starts[key]!=q.start:
            raise ValueError("Conflicting event start")
        starts[key]=q.start
    slate=analyze(quotes,now)
    route=context_router(records,feeds,starts,now,allowed_sources)
    result=review_queue(slate,budget,route,reviewer)
    return {**result,"contracts_examined":slate["contracts_examined"],"rejected":slate["rejected"]}
