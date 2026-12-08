"""Research-only signed integer yardage bridge for aligned regulation trials.

Historical game-level yards per opportunity are proxy samples, not play-level
yard distributions. Passing yards are derived from the same receiving yards;
there is no independent passing-yard draw. Residual players remain included.
"""
import numpy as np

def efficiency_evidence(players,team,ids):
    p=players[players.team==team].copy()
    games=p[["game_id","gameday"]].drop_duplicates().sort_values(["gameday","game_id"]).game_id.tail(8)
    p=p[p.game_id.isin(games)]
    if len(games)<4:raise ValueError("Insufficient prior yardage evidence")
    out={}
    for kind,op,yards in (("rush","carries","rushing_yards"),("receive","receptions","receiving_yards")):
        q=p[p[op]>0].copy()
        if q.empty:raise ValueError("Missing team efficiency evidence")
        def sample(z):
            vals=z[yards].to_numpy(float)/z[op].to_numpy(float)
            weights=z[op].to_numpy(float)*np.where(z.game_id.isin(games.iloc[-4:]),2.,1.)
            if not np.isfinite(vals).all() or not np.isfinite(weights).all() or weights.sum()<=0:raise ValueError("Invalid efficiency evidence")
            return vals,weights/weights.sum()
        pool=sample(q)
        groups=[]
        for pid in ids:
            z=q[q.player_id.astype(str)==str(pid)]
            # Shrink sparse per-player efficiency samples toward team evidence.
            exposure=float(z[op].sum())
            groups.append((sample(z) if exposure>0 else pool,exposure/(exposure+20)))
        residual=q[~q.player_id.astype(str).isin(set(map(str,ids)))]
        groups.append((sample(residual) if not residual.empty else pool,0.5 if not residual.empty else 0.))
        out[kind]={"pool":pool,"groups":groups}
    return out

def allocate_yards(work,evidence,seed=6472028):
    arrays=[np.asarray(work[k]) for k in ("attempts","carries","targets","receptions")]
    if len({a.shape for a in arrays})!=1 or any(a.ndim!=2 or not np.issubdtype(a.dtype,np.integer) or (a<0).any() for a in arrays):raise ValueError("Invalid workload trials")
    attempts,carries,targets,receptions=arrays
    if (receptions>targets).any() or (targets.sum(axis=1)>attempts.sum(axis=1)).any():raise ValueError("Inconsistent workload trials")
    n,m=attempts.shape
    rng=np.random.default_rng(seed)
    # Assign actual receiving credits to passing players within attempt capacity.
    # Sampling without replacement preserves team completions exactly.
    completions=np.zeros_like(attempts)
    remaining=receptions.sum(axis=1).copy()
    capacity=attempts.sum(axis=1).copy()
    for j in range(m):
        active=(remaining>0)&(capacity>0)
        if active.any():completions[active,j]=rng.hypergeometric(attempts[active,j],capacity[active]-attempts[active,j],remaining[active])
        remaining-=completions[:,j];capacity-=attempts[:,j]
    if remaining.any() or (completions>attempts).any():raise ValueError("Completion conservation")
    def rates(spec,counts):
        if len(spec["groups"])!=m:raise ValueError("Efficiency identity mismatch")
        result=np.zeros_like(counts)
        for j,(individual,weight) in enumerate(spec["groups"]):
            use=counts[:,j]>0
            if not use.any():continue
            num=int(use.sum())
            pool,pw=spec["pool"];own,ow=individual
            v=np.where(rng.random(num)<weight,rng.choice(own,size=num,p=ow),rng.choice(pool,size=num,p=pw))
            result[use,j]=np.rint(v*counts[use,j]).astype(int)
        return result
    rushing=rates(evidence["rush"],carries)
    receiving=rates(evidence["receive"],receptions)
    # With multiple passers, distribute each receiver's signed integer yards
    # among QB completion credits. Exact team conservation, not a claim of
    # historical QB/receiver pairing. Handle negative receiving yards legally.
    passing=np.zeros_like(attempts)
    remaining_qb=completions.copy()
    for j in range(m):
        c=receptions[:,j]
        if not c.any():continue
        capacity=remaining_qb.sum(axis=1)
        left=c.copy()
        # Integer quotient plus remainder allocates signed yard totals across catches.
        total=receiving[:,j]
        quotient=np.floor_divide(total,np.maximum(c,1))
        extra=total-quotient*c
        for k in range(m):
            active=(left>0)&(capacity>0)
            assigned=np.zeros(n,dtype=int)
            if active.any():assigned[active]=rng.hypergeometric(remaining_qb[active,k],capacity[active]-remaining_qb[active,k],left[active])
            bonus=np.zeros(n,dtype=int)
            use=(assigned>0)&(left>0)
            if use.any():bonus[use]=rng.hypergeometric(extra[use],left[use]-extra[use],assigned[use])
            passing[:,k]+=quotient*assigned+bonus
            extra-=bonus;left-=assigned;capacity-=remaining_qb[:,k]
            remaining_qb[:,k]-=assigned
        if left.any() or extra.any():raise ValueError("Receiver credit conservation")
    if remaining_qb.any() or not np.array_equal(passing.sum(axis=1),receiving.sum(axis=1)) or (passing[completions==0]!=0).any():raise ValueError("Passing yard conservation")
    if (rushing[carries==0]!=0).any() or (receiving[receptions==0]!=0).any():raise ValueError("Yards without opportunities")
    return {"completions":completions,"passing_yards":passing,"rushing_yards":rushing,"receiving_yards":receiving,"rush_rec_yards":rushing+receiving}
