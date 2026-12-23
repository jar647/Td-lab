"""Research-only betting opportunity score.

This module never changes a matchup score and never promotes a wager. It only
reorders already-qualified, priced player props for opt-in research. Missing
evidence is scored as zero, never guessed.
"""
from __future__ import annotations

import math

WEIGHTS = {
    "price_adj_ev": 0.35,
    "projection_reliability": 0.25,
    "matchup_quality": 0.20,
    "workload_role_certainty": 0.10,
    "historical_calibration": 0.10,
}
EV_CAP = 0.20  # 20% EV gives the full 35-point price component.


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _component(value, name):
    if value is None:
        return 0.0
    if not _number(value) or value < 0 or value > 100:
        raise ValueError(f"{name} must be a number from 0 to 100")
    return float(value)


def ev_component(estimated_ev):
    """0 at EV <= 0, 100 at 20% EV or more, linear in between."""
    if not _number(estimated_ev):
        return 0.0
    if estimated_ev <= 0:
        return 0.0
    return min(100.0, 100.0 * estimated_ev / EV_CAP)


def research_score(
    estimated_ev=None,
    projection_reliability=None,
    matchup_score=None,
    workload_role_certainty=None,
    historical_calibration=None,
    calibration_approved=False,
):
    """Return a 0-100 research score and its components.

    projection_reliability and historical_calibration must stay 0 until an
    approved out-of-sample record exists. Callers can pass approved values
    only when such a record is supplied separately.
    """
    price = ev_component(estimated_ev)
    reliability = _component(projection_reliability, "projection_reliability")
    matchup = _component(matchup_score, "matchup_score")
    workload = _component(workload_role_certainty, "workload_role_certainty")
    calibration = _component(historical_calibration, "historical_calibration")
    if not calibration_approved and calibration != 0:
        raise ValueError("historical_calibration stays 0 until an approved record exists")
    parts = {
        "price_adj_ev": price,
        "projection_reliability": reliability,
        "matchup_quality": matchup,
        "workload_role_certainty": workload,
        "historical_calibration": calibration,
    }
    total = sum(parts[name] * WEIGHTS[name] for name in WEIGHTS)
    return {
        "score": round(total, 4),
        "components": {name: round(value, 4) for name, value in parts.items()},
        "weights": dict(WEIGHTS),
        "estimatedEv": estimated_ev if _number(estimated_ev) else None,
        "evCap": EV_CAP,
        "calibrated": False,
        "validatedValue": False,
        "researchOnly": True,
    }


def rank_research_candidates(candidates):
    """Reorder only qualified, priced candidates. Missing prices stay out."""
    ranked = []
    for item in candidates or []:
        if not isinstance(item, dict):
            continue
        if item.get("qualified") is not True:
            continue
        if item.get("priced") is not True:
            continue
        score = item.get("score")
        if not _number(score):
            continue
        ranked.append(item)
    ranked.sort(
        key=lambda item: (
            -item["score"],
            -(item.get("estimatedEv") if _number(item.get("estimatedEv")) else 0.0),
            str(item.get("id") or ""),
        )
    )
    return ranked


def should_outrank(lower_matchup, higher_matchup):
    """Convenience check for the owner's ranking goal.

    A lower matchup score with genuine positive price value must outrank a
    higher matchup score that has no price value. Both inputs are research
    score dictionaries from research_score().
    """
    return lower_matchup.get("score", -1) > higher_matchup.get("score", -1)
