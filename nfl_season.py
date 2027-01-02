"""Default NFL season selection for the year-spanning football calendar."""
from datetime import timezone


def resolve_nfl_season(now, override=None):
    """Keep January/February games in the previous fall's NFL season.

    Preserve explicit TDLAB_SEASON overrides, including historical runs.
    From March onward retain the prior default of the current calendar year.
    """
    if override is not None:
        return int(override)
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("An aware timestamp is required")
    utc = now.astimezone(timezone.utc)
    return utc.year - int(utc.month <= 2)
