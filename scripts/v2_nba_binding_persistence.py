"""Server-only persistence for validated V2 bindings. No provider calls or logs.

The proposed SQL must be deployed and verified separately. The private table
keeps the first binding per exact forecast; existing production tables are
never written by this module.
"""
import datetime as dt
import hashlib
import json
import re
import math
from decimal import Decimal
from urllib.parse import urlencode
from scripts.propline_provider import stamp

TABLE="prop_shop_v2_nba_research_bindings"
FIELDS=("entry_key","sport","cohort","game_id","forecast_ref","model_version",
        "provider_event_id","market","forecast_at","forecast_start","tipoff",
        "board_fetched_at","observed_at","last_observed_at","recorded_at",
        "model_value","market_value","first_line","second_line","first_price","second_price")
HEX=re.compile(r"^[a-f0-9]{64}$")
EXTRA=("forecast_id","receipt_digest","forecast_digest","engine_version","source","book","settlement_verified","promotion")
STORED_FIELDS=FIELDS+EXTRA+("binding_digest","stored_at")
TIMES=("forecast_at","forecast_start","tipoff","board_fetched_at","observed_at","last_observed_at")
NUMBERS=("model_value","market_value","first_line","second_line","first_price","second_price")

def hash_value(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(",",":"),allow_nan=False).encode()).hexdigest()

def binding_digest(row):
    # PostgreSQL normalizes timestamp spelling and may return integral numerics
    # as int rather than float. Hash the values, not their wire representation.
    evidence={k:row[k] for k in FIELDS+EXTRA if k!="recorded_at"}
    for k in TIMES:
        t=stamp(evidence[k])
        if t is None:
            raise ValueError("Invalid binding digest timestamp")
        evidence[k]=t.isoformat(timespec="microseconds")
    for k in NUMBERS:
        v=evidence[k]
        if type(v) not in (int,float) or not math.isfinite(v):
            raise ValueError("Invalid binding digest number")
        d=Decimal(str(v))
        plain=format(d,"f")
        evidence[k]="0" if not d else plain.rstrip("0").rstrip(".") if "." in plain else plain
    return hash_value({"schema":"v2-binding-evidence-v1","evidence":evidence})

def prepare(receipt,entries,now):
    if now.utcoffset() is None or not HEX.fullmatch(str(receipt.get("digest",""))) or not isinstance(entries,list) or len(entries)>50:
        raise ValueError("Invalid private binding batch")
    records={r["key"]:r for r in receipt["records"]}
    if len(records)!=len(receipt["records"]):
        raise ValueError("Ambiguous frozen forecast")
    output=[]
    for e in entries:
        if not isinstance(e,dict) or set(e)!=set(FIELDS):
            raise ValueError("Invalid private binding fields")
        r=records.get(e["forecast_ref"])
        if not r or r.get("grade") is not None or not HEX.fullmatch(str(r.get("nba_score_distribution",{}).get("digest",""))) or not HEX.fullmatch(str(e.get("entry_key",""))) or e["sport"]!="NBA" or e["cohort"]!="scheduled_primary" or e["market"]!="spreads" or r["game_id"]!=e["game_id"] or r["model_version"]!=e["model_version"] or r["forecast"]["margin"]!=e["model_value"]:
            raise ValueError("Binding forecast mismatch")
        f,o,l,b,w,t=map(stamp,(e["forecast_at"],e["observed_at"],e["last_observed_at"],e["board_fetched_at"],e["recorded_at"],e["tipoff"]))
        if not all((f,o,l,b,w,t)) or f!=stamp(r["captured_at"]) or t!=stamp(r["starts_at"]) or t!=stamp(e["forecast_start"]) or not f<=o<=l<=b<=w<=now<t or now-o>dt.timedelta(minutes=5) or now-w>dt.timedelta(seconds=60) or l-o>dt.timedelta(minutes=2) or w-f>dt.timedelta(days=7):
            raise ValueError("Binding write window closed")
        lines=(e["first_line"],e["second_line"],e["market_value"])
        prices=(e["first_price"],e["second_price"])
        if any(type(x) not in (int,float) for x in lines) or not -60<=lines[0]<=60 or 2*lines[0]!=int(2*lines[0]) or lines[1]!=-lines[0] or lines[2]!=-lines[0] or any(type(x) is not int or not 100<=abs(x)<=100000 for x in prices):
            raise ValueError("Invalid private pair")
        row={**e,"forecast_id":hash_value(e["forecast_ref"]),"receipt_digest":receipt["digest"],
             "forecast_digest":r["nba_score_distribution"]["digest"],"engine_version":r["engine_version"],
             "source":"finalized_private_board_v1","book":"hardrockbet","settlement_verified":False,"promotion":False}
        # Retries for the same quote evidence may have a different write clock.
        # The first stored row stays immutable and its digest binds the quote.
        row["binding_digest"]=binding_digest(row)
        output.append(row)
    if len({r["forecast_id"] for r in output})!=len(output) or len({r["entry_key"] for r in output})!=len(output):
        raise ValueError("Duplicate binding batch")
    return output

def verify_stored(receipt,row,as_of):
    """Recheck immutable quote evidence and the actual server pregame clock.
    No re-simulation and no reliance on a hash alone for chronology."""
    if not isinstance(row,dict) or set(row)!=set(STORED_FIELDS) or as_of.utcoffset() is None:
        raise ValueError("Invalid stored binding shape")
    recorded,stored,observed,tip=map(stamp,(row["recorded_at"],row["stored_at"],row["observed_at"],row["tipoff"]))
    if not all((recorded,stored,observed,tip)) or not stored<tip or stored>as_of or recorded>as_of or recorded>stored+dt.timedelta(seconds=5) or stored-recorded>dt.timedelta(seconds=60) or stored-observed>dt.timedelta(minutes=5):
        raise ValueError("Invalid server pregame binding clock")
    entry={k:row[k] for k in FIELDS}
    expected=prepare(receipt,[entry],recorded)[0]
    if any(type(row[k]) is not type(expected[k]) or row[k]!=expected[k] for k in EXTRA+("binding_digest",)):
        raise ValueError("Stored binding identity or evidence mismatch")
    return True

def persist(store,receipt,entries,now):
    rows=prepare(receipt,entries,now)
    if not rows:
        return {"inserted":0,"identical_existing":0,"conflicting_existing":0,"db_writes":0,"db_reads":0}
    ids={r["forecast_id"]:r for r in rows}
    fields="forecast_id,entry_key,binding_digest"
    def validate(response,allowed):
        if not isinstance(response,list) or len(response)>len(allowed):
            raise ValueError("Binding acknowledgment unavailable")
        found={}
        for row in response:
            if not isinstance(row,dict) or set(row)!={"forecast_id","entry_key","binding_digest"} or row["forecast_id"] not in allowed or row["forecast_id"] in found or not all(HEX.fullmatch(str(row[k])) for k in row):
                raise ValueError("Binding acknowledgment invalid")
            found[row["forecast_id"]]=row
        return found
    # Ignore duplicate primary keys, never upsert. A conflicting previously
    # stored binding is reported, not overwritten or silently counted.
    ack=validate(store._request(TABLE+"?"+urlencode({"on_conflict":"forecast_id","select":fields}),rows,ignore_duplicates=True),ids)
    if any(any(a[k]!=ids[i][k] for k in ("entry_key","binding_digest")) for i,a in ack.items()):
        raise ValueError("Binding acknowledgment mismatch")
    missing=set(ids)-set(ack)
    prior={}
    if missing:
        prior=validate(store._request(TABLE+"?"+urlencode({"select":fields,"forecast_id":"in.("+",".join(sorted(missing))+")","limit":len(missing)})),missing)
        if set(prior)!=missing:
            raise ValueError("Binding acknowledgment incomplete")
    identical=sum(all(p[k]==ids[i][k] for k in ("entry_key","binding_digest")) for i,p in prior.items())
    return {"inserted":len(ack),"identical_existing":identical,"conflicting_existing":len(prior)-identical,"db_writes":1,"db_reads":int(bool(missing))}
