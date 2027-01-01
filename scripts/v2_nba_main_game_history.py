"""Private, opt-in narrow game closing-history read. No provider/AI requests."""
import re
import json
from scripts.propline_provider import stamp
from scripts.propline_store import StoreUnavailable

RPC="rpc/prop_shop_v2_nba_main_game_history"
MARKETS={"h2h","spreads","totals"}

def read_main_history(store,event):
    if not isinstance(event,dict) or event.get("sport")!="basketball_nba":
        raise StoreUnavailable("NBA projected archive requires NBA metadata")
    eid=event.get("provider_event_id")
    tip=stamp(event.get("commence_time"))
    if not isinstance(eid,str) or not re.fullmatch(r"[0-9]{1,32}",eid) or not tip:
        raise StoreUnavailable("Invalid NBA projected archive metadata")
    # Deliberate opt-in; missing schema/denied REST is a hold, not a full-row fallback.
    rows=store._request(RPC,{"p_event_id":eid})
    if not isinstance(rows,list) or len(rows)!=1 or not isinstance(rows[0],dict):
        raise StoreUnavailable("NBA projected archive unavailable")
    row=rows[0]
    if (set(row)!={"sport","provider_event_id","commence_time","closing"} or
        row["sport"]!="basketball_nba" or row["provider_event_id"]!=eid or stamp(row["commence_time"])!=tip):
        raise StoreUnavailable("NBA projected archive identity mismatch")
    closing=row["closing"]
    if (not isinstance(closing,list) or len(closing)>500 or any(not isinstance(q,dict) or
        not isinstance(q.get("market"),str) or q["market"] not in MARKETS or q.get("line_type")!="main" for q in closing)):
        raise StoreUnavailable("Invalid NBA projected archive")
    try:
        if len(json.dumps(closing,ensure_ascii=False,allow_nan=False,separators=(",",":")).encode())>250000:
            raise StoreUnavailable("NBA projected archive exceeds bound")
    except (TypeError,ValueError,OverflowError):
        raise StoreUnavailable("Invalid NBA projected archive") from None
    return closing
