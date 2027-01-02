"""Server-only private publication, one bounded write/read per explicit session.

No scheduled calls, no provider requests, no public odds or receipt logging.
A trusted caller supplies the existing recovery-gate authorization callback;
the callback must obtain authenticated recent proof, not client/user input.
"""
from copy import deepcopy
from datetime import datetime, timezone, timedelta
import array
import base64
import hashlib
import json
import re
import sys
import zlib
import urllib.error
import urllib.parse
import urllib.request
from scripts.v2_nba_rest_proof import rest_verified
from scripts.propline_store import PrivateStore, StoreUnavailable
from scripts.propline_provider import stamp
from scripts.v2_market_contracts import aware

TABLE="prop_shop_v2_nba_prop_receipts"
MAX_PAYLOAD=1_500_000
MAX_METADATA=4096
MAX_READ=1_600_000
META=("receipt_digest","game_id","tipoff","completed_at","published_at","object_digest","payload_bytes","capture_slot")
HEX=re.compile(r"[a-f0-9]{64}")
ID=re.compile(r"[0-9]+")
B64=re.compile(r"[A-Za-z0-9+/]+={0,2}")
BITPACK=re.compile(r"b1:([1-9]|1[0-5]):([A-Za-z0-9+/]+={0,2})")
SUM="sum1"
COMPONENTS={"PRA":("points","rebounds","assists"),"Points + Rebounds":("points","rebounds"),
    "Points + Assists":("points","assists"),"Rebounds + Assists":("rebounds","assists"),"Steals + Blocks":("steals","blocks")}
SCHEMA="nba-aligned-prop-evidence-v2"
from scripts.v2_nba_prop_markets import MODEL_PROP_MARKETS
MARKETS=set(MODEL_PROP_MARKETS.values())
ROOT_FIELDS={"schema","status","promotion","draws","fixture","provider_event_id","outcome_set","model",
             "started_at","completed_at","input_times","home","away","players","digest"}
PLAYER_FIELDS={"provider_player_id","model_player_id","team","name_key","verified_at","valid_until","source","participation","markets"}

def req(ok):
    if not ok: raise ValueError("Invalid private aligned receipt")

def matches(pattern,v):
    return isinstance(v,str) and pattern.fullmatch(v) is not None

def compact(x):
    return json.dumps(x,ensure_ascii=False,separators=(",",":"),allow_nan=False).encode("utf-8")

def sha(raw): return hashlib.sha256(raw).hexdigest()

def plain(v,n):
    return isinstance(v,str) and 0<len(v)<=n and bool(v.strip())

def packed(v):
    return isinstance(v,str) and len(v)<=400000 and v!=SUM and (matches(B64,v) or matches(BITPACK,v))

def unpack(v):
    req(packed(v))
    try:
        m=BITPACK.fullmatch(v);width=int(m[1]) if m else 16;encoded=m[2] if m else v
        compressed=base64.b64decode(encoded,validate=True)
        req(base64.b64encode(compressed).decode("ascii")==encoded)
        length=100000*width//8
        d=zlib.decompressobj(-zlib.MAX_WBITS)
        raw=d.decompress(compressed,length+1)
        req(len(raw)==length and d.eof and not d.unused_data and not d.unconsumed_tail)
        if width==8:return array.array("H",iter(raw))
        if width!=16:
            out=array.array("H");a=n=j=0;mask=(1<<width)-1
            for _ in range(100000):
                while n<width:
                    a|=raw[j]<<n;j+=1;n+=8
                out.append(a&mask);a>>=width;n-=width
            req(j==length and n==0 and a==0)
            return out
        out=array.array("H");out.frombytes(raw)
        if sys.byteorder!="little":out.byteswap()
        return out
    except (ValueError,zlib.error):
        raise ValueError("Invalid private aligned receipt") from None


def market_vector(markets,market,cache):
    if market not in cache:
        m=markets.get(market);req(isinstance(m,dict))
        if m["values"]==SUM:
            req(market in COMPONENTS and all(k in markets and markets[k]["values"]!=SUM for k in COMPONENTS[market]))
            parts=[market_vector(markets,k,cache) for k in COMPONENTS[market]]
            sums=[sum(row) for row in zip(*parts)];req(all(v<=65535 for v in sums))
            cache[market]=array.array("H",sums)
        else:cache[market]=unpack(m["values"])
    return cache[market]

def prepare(receipt):
    """Retain JSON object order. JSONB would reorder keys and break the JS hash."""
    req(isinstance(receipt,dict) and set(receipt)==ROOT_FIELDS)
    raw=compact(receipt);req(0<len(raw)<=MAX_PAYLOAD)
    req(receipt["schema"]==SCHEMA and receipt["status"]=="RESEARCH_ONLY" and receipt["promotion"] is False
        and type(receipt["draws"]) is int and receipt["draws"]==100000
        and matches(HEX,receipt["digest"]) and (receipt["provider_event_id"] is None or matches(ID,receipt["provider_event_id"]))
        and plain(receipt["outcome_set"],4000) and plain(receipt["model"],200)
        and packed(receipt["home"]) and packed(receipt["away"]))
    f=receipt["fixture"];req(isinstance(f,dict) and set(f)=={"game_id","home_team","away_team","starts_at"})
    req(matches(ID,f["game_id"]) and all(plain(f[k],150) for k in ("home_team","away_team")) and f["home_team"]!=f["away_team"])
    start,end,tip=map(stamp,(receipt["started_at"],receipt["completed_at"],f["starts_at"]))
    req(start and end and tip and start<=end<tip)
    times=receipt["input_times"];req(isinstance(times,dict) and set(times)=={"games","injuries","rosters"})
    req(all((t:=stamp(v)) and t<=start for v in times.values()))
    ps=receipt["players"];req(isinstance(ps,list) and 1<=len(ps)<=50)
    pids=set();mids=set()
    for p in ps:
        req(isinstance(p,dict) and set(p)==PLAYER_FIELDS and isinstance(p["provider_player_id"],str)
            and re.fullmatch(r"nba:[0-9]+",p["provider_player_id"]) and matches(ID,p["model_player_id"])
            and p["provider_player_id"] not in pids and p["model_player_id"] not in mids
            and p["team"] in (f["home_team"],f["away_team"]) and plain(p["name_key"],150) and plain(p["source"],500)
            and packed(p["participation"]))
        pids.add(p["provider_player_id"]);mids.add(p["model_player_id"])
        verified,expires=map(stamp,(p["verified_at"],p["valid_until"]))
        req(verified and expires and verified<=start<=end<expires)
        ms=p["markets"];req(isinstance(ms,dict) and 1<=len(ms)<=len(MARKETS) and set(ms)<=MARKETS)
        for market,m in ms.items():
            req(isinstance(m,dict) and set(m)=={"sides","values"} and (packed(m["values"]) or (m["values"]==SUM and market in COMPONENTS))
                and isinstance(m["sides"],list) and 1<=len(m["sides"])<=2
                and all(x in ("over","under") for x in m["sides"]) and len(set(m["sides"]))==len(m["sides"]))
    home,away=unpack(receipt["home"]),unpack(receipt["away"])
    req(not any(h==a for h,a in zip(home,away)))
    for p in ps:
        participation=unpack(p["participation"]);req(all(x in (0,1) for x in participation))
        cache={}
        for market in p["markets"]:
            values=market_vector(p["markets"],market,cache);req(not any(not active and v for active,v in zip(participation,values)))
    data={k:v for k,v in receipt.items() if k!="digest"}
    req(sha(compact(data))==receipt["digest"])
    return {"receipt_digest":receipt["digest"],"game_id":f["game_id"],"tipoff":f["starts_at"],
            "completed_at":receipt["completed_at"],"payload":raw.decode("utf-8")},sha(raw)

def publication(receipt,row,now):
    expected,obj=prepare(receipt)
    req(isinstance(row,dict) and set(row)==set(META) and aware(now)
        and row["receipt_digest"]==expected["receipt_digest"] and row["game_id"]==expected["game_id"]
        and row["object_digest"]==obj and type(row["payload_bytes"]) is int
        and row["payload_bytes"]==len(expected["payload"].encode("utf-8")))
    tip,end,pub=(stamp(row[k]) for k in ("tipoff","completed_at","published_at"))
    req(tip and end and pub and tip==stamp(expected["tipoff"]) and end==stamp(expected["completed_at"])
        and end<=pub<=now<tip and pub-end<=timedelta(seconds=120)
        and timedelta(seconds=2)<tip-pub<timedelta(hours=6)
        and type(row["capture_slot"]) is int and row["capture_slot"]==int((tip-pub).total_seconds()//7200)
        and any(pub<stamp(p["valid_until"]) for p in receipt["players"]))
    return {"receipt":deepcopy(receipt),"publication":{"status":"PRIVATE_PREGAME_PUBLICATION_VERIFIED",
            "receipt_digest":expected["receipt_digest"],"object_digest":obj,"published_at":pub.isoformat()}}

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None

class ReceiptTransport(PrivateStore):
    """Dedicated limits; existing shared NBA/NFL store behavior is unchanged."""
    def __init__(self,url,key,opener=None):
        super().__init__(url,key,opener or urllib.request.build_opener(_NoRedirect()).open)
    def bounded_request(self,path,data=None,*,limit):
        headers={"apikey":self.key,"Authorization":"Bearer "+self.key,"Accept":"application/json"}
        raw=None
        if data is not None:
            raw=compact(data)
            if len(raw)>MAX_READ: raise StoreUnavailable("Private receipt request exceeds limit")
            headers.update({"Content-Type":"application/json","Prefer":"resolution=ignore-duplicates,return=representation"})
        request=urllib.request.Request(self.url+"/rest/v1/"+path,data=raw,headers=headers)
        try:
            with self.opener(request,timeout=30) as response:
                body=response.read(limit+1)
                if len(body)>limit: raise StoreUnavailable("Private receipt response exceeds limit")
                return json.loads(body) if body else None
        except urllib.error.HTTPError as exc:
            raise StoreUnavailable("Private receipt HTTP "+str(exc.code)) from None
        except (OSError,ValueError,TimeoutError):
            raise StoreUnavailable("Private receipt transport unavailable") from None

class ReceiptSession:
    def __init__(self,transport,authorize,clock=lambda:datetime.now(timezone.utc)):
        if not callable(authorize) or not callable(clock): raise ValueError("Recovery authorization required")
        self.transport=transport;self.authorize=authorize;self.clock=clock
        self.writes=0;self.reads=0;self.closed=False;self.cache={}
    def _request(self,path,data=None,*,limit):
        if self.closed or (self.writes if data is not None else self.reads)>=1:
            raise StoreUnavailable("Private receipt session budget exhausted")
        try:
            proof=self.authorize()
            if not rest_verified(proof,self.clock()):
                raise StoreUnavailable("Private receipt recovery gate held")
            if data is not None:self.writes+=1
            else:self.reads+=1
            return self.transport.bounded_request(path,data,limit=limit)
        except Exception as exc:
            # Latch all errors, including HTTP 402, ambiguous writes, and
            # stale authorization. There are no retries or follow-up reads.
            self.closed=True
            if isinstance(exc,StoreUnavailable):raise
            raise StoreUnavailable("Private receipt recovery or transport unavailable") from None
    def publish(self,receipt):
        row,_=prepare(receipt)
        key=(row["game_id"],row["receipt_digest"]);now=self.clock()
        if key in self.cache:
            e=self.cache[key]
            req(stamp(e["receipt"]["fixture"]["starts_at"])>now)
            return deepcopy(e)
        end,tip=map(stamp,(row["completed_at"],row["tipoff"]))
        req(aware(now) and end<=now and now-end<=timedelta(seconds=120)
            and timedelta(seconds=2)<tip-now<timedelta(hours=6))
        path=TABLE+"?"+urllib.parse.urlencode({"on_conflict":"receipt_digest","select":",".join(META)})
        try:
            result=self._request(path,[row],limit=MAX_METADATA)
            if not isinstance(result,list) or len(result)!=1:
                raise StoreUnavailable("Private receipt publication not newly acknowledged")
            e=publication(receipt,result[0],self.clock())
        except Exception:
            self.closed=True
            raise
        self.cache[key]=deepcopy(e)
        return e
    def recover(self,game_id,digest):
        """Explicit exact-digest recovery, never a list or bulk query."""
        req(matches(ID,game_id) and matches(HEX,digest))
        key=(game_id,digest)
        if key in self.cache:
            e=self.cache[key]
            req(stamp(e["receipt"]["fixture"]["starts_at"])>self.clock())
            return deepcopy(e)
        path=TABLE+"?"+urllib.parse.urlencode({"select":",".join((*META,"payload")),
            "game_id":"eq."+game_id,"receipt_digest":"eq."+digest,"limit":1})
        try:
            result=self._request(path,limit=MAX_READ)
            req(isinstance(result,list) and len(result)==1 and isinstance(result[0],dict)
                and set(result[0])==set((*META,"payload")))
            row=dict(result[0]);raw=row.pop("payload")
            req(isinstance(raw,str) and len(raw.encode("utf-8"))<=MAX_PAYLOAD and sha(raw.encode("utf-8"))==row["object_digest"])
            receipt=json.loads(raw)
            req(receipt["digest"]==digest and receipt["fixture"]["game_id"]==game_id and compact(receipt)==raw.encode("utf-8"))
            e=publication(receipt,row,self.clock())
        except Exception:
            self.closed=True
            raise
        self.cache[key]=deepcopy(e)
        return e

