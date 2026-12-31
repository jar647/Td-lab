"""Offline context validation; no external data transmission."""
from dataclasses import dataclass
from datetime import datetime,timedelta
from scripts.v2_market_contracts import aware

@dataclass(frozen=True)
class Context:
    sport: str
    event: str
    participant: str
    source: str
    published: datetime
    retrieved: datetime
    injury: str
    lineup: str
    role: str

def validate_context(contract, context, now, start, allowed_sources, max_age=timedelta(hours=6)):
    if not isinstance(context,Context) or not all(aware(t) for t in (now,start,context.published,context.retrieved)):
        raise ValueError("Missing timestamp or context")
    if (context.sport,context.event,context.participant)!=(contract.sport,contract.event,contract.participant):
        raise ValueError("Context identity mismatch")
    if not context.source or context.source not in allowed_sources:
        raise ValueError("Unapproved context source")
    if not context.published<=context.retrieved<=now<start or now-context.published>max_age or max_age<=timedelta(0):
        raise ValueError("Stale or future context")
    if any(v not in ("confirmed","uncertain","unknown","not_applicable") for v in (context.injury,context.lineup,context.role)):
        raise ValueError("Invalid context status")
    return {"injury":context.injury,"lineup":context.lineup,"role":context.role}
