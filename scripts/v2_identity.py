"""Explicit verified mapping records only; never infer identity from names."""
from dataclasses import dataclass
from scripts.v2_market_contracts import aware

@dataclass(frozen=True)
class Identity:
    sport: str
    kind: str
    provider_id: str
    stats_id: str
    source: str
    verified_at: object

def build_map(records,sport,kind,now,allowed_sources):
    if sport not in ("NBA","NFL") or kind not in ("player","event") or not aware(now):
        raise ValueError("Invalid identity scope")
    forward={}
    reverse={}
    for r in records:
        if not isinstance(r,Identity):
            raise ValueError("Invalid identity record")
        if (r.sport,r.kind)!=(sport,kind):
            continue
        if not all(isinstance(v,str) and v and v==v.strip() for v in (r.provider_id,r.stats_id,r.source)) or r.source not in allowed_sources or not aware(r.verified_at) or r.verified_at>now:
            raise ValueError("Unverified identity")
        if r.provider_id in forward and forward[r.provider_id]!=r.stats_id or r.stats_id in reverse and reverse[r.stats_id]!=r.provider_id:
            raise ValueError("Conflicting identity")
        forward[r.provider_id]=r.stats_id
        reverse[r.stats_id]=r.provider_id
    return forward
