"""Local planning limits, not a distributed quota counter."""
from dataclasses import dataclass

@dataclass(frozen=True)
class Budget:
    remaining_requests: int
    remaining_tokens: int
    max_candidates: int = 8
    tokens_per_review: int = 1500

    def capacity(self):
        # Each candidate requires two independent model requests.
        if any(type(v) is not int or v<0 for v in (self.remaining_requests,self.remaining_tokens,self.max_candidates)) or type(self.tokens_per_review) is not int or self.tokens_per_review<=0:
            raise ValueError("Invalid budget")
        return min(8,self.max_candidates,max(0,self.remaining_requests-10)//2,max(0,self.remaining_tokens-10000)//(2*self.tokens_per_review))

def shortlist(candidates,budget):
    """Input must already be ranked and gated; no external transmission."""
    return list(candidates)[:budget.capacity()]
