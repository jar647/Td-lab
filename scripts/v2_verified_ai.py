"""Explicitly invoked NBA AI shadow review. No odds or identifiers leave the app."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
import urllib.request
import urllib.error
from scripts.v2_ai_review import apply_review
from scripts.v2_dual_review import MODELS
from scripts.v2_market_contracts import Contract, aware, quote_interval
from scripts.v2_review_queue import review_queue

FIELDS={"injury":"INJURY_UNCERTAINTY","role":"ROLE_UNCERTAINTY",
        "lineup":"LINEUP_UNCERTAINTY","context":"CONTEXT_UNCERTAINTY"}
STATES=frozenset({"CONFIRMED", "UNCERTAIN", "UNKNOWN"})
ENDPOINT="https://api.groq.com/openai/v1/chat/completions"
MAX_RESPONSE=65536
MAX_REVIEW_TOKENS=1500
MAX_COMPLETION_TOKENS=750

@dataclass(frozen=True)
class IndependentContext:
    """Local, caller-attested independent, pregame categorical observations."""
    contract: Contract
    observed_at: datetime
    injury: str
    role: str
    lineup: str
    context: str

def safe_context(evidence, quote, now):
    if (type(evidence) is not IndependentContext or not isinstance(quote.contract,Contract)
        or quote.contract.sport!="NBA" or quote.book!="hardrock" or quote.main_line is not True
        or quote.contract!=evidence.contract
        or not aware(now) or not aware(evidence.observed_at) or not aware(quote.start)
        or not quote_interval(quote)[1]<=now<quote.start
        or not timedelta(0)<=now-quote.observed<=timedelta(minutes=5)
        or quote_interval(quote)[1]-quote.observed>timedelta(minutes=2)
        or not timedelta(0)<=now-evidence.observed_at<=timedelta(minutes=30)):
        raise ValueError("Missing, stale, or mismatched context")
    # Construct a new allowlisted payload, never serialize the evidence or quote.
    result={field:getattr(evidence,field) for field in FIELDS}
    validate_context(result)
    return result

def validate_context(context):
    if (type(context) is not dict or set(context)!=set(FIELDS)
        or any(type(v) is not str or v not in STATES for v in context.values())):
        raise ValueError("Invalid independent context categories")

def required_flags(context):
    validate_context(context)
    return {flag for field,flag in FIELDS.items() if context[field]!="CONFIRMED"}

def unique_object(pairs):
    result={}
    for key,value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON field")
        result[key]=value
    return result

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None

SYSTEM_PROMPT=('Review only these independent NBA context categories. '
               'Do not infer news, odds, picks, identities or probabilities. '
               'Return JSON with only a flags array. Use INJURY_UNCERTAINTY, ROLE_UNCERTAINTY, '
               'LINEUP_UNCERTAINTY, CONTEXT_UNCERTAINTY for corresponding UNCERTAIN or UNKNOWN '
               'categories. NO_ADDITIONAL_CONCERN is allowed only if all are CONFIRMED.')

def review_payload(model, context):
    if model not in MODELS:raise ValueError("Unapproved AI model")
    validate_context(context)
    return {"model":model,"temperature":0,"max_completion_tokens":MAX_COMPLETION_TOKENS,
            "reasoning_effort":"low","include_reasoning":False,
            "response_format":{"type":"json_object"},"messages":[
                {"role":"system","content":SYSTEM_PROMPT},
                {"role":"user","content":json.dumps(context,sort_keys=True,separators=(",",":"))}]}

def sdk_post(request, timeout, *, client_factory=None):
    """Use the official pinned SDK, no retries or fallback; preserve raw JSON validation."""
    if (request.full_url!=ENDPOINT or request.get_method()!="POST" or timeout!=15
        or not isinstance(request.data,bytes) or len(request.data)>8192):
        raise ValueError("Unapproved AI request")
    authorization=request.get_header("Authorization")
    if not isinstance(authorization,str) or not authorization.startswith("Bearer "):
        raise ValueError("Missing AI credential")
    key=authorization[7:]
    if not key or any(c.isspace() for c in key):raise ValueError("Missing AI credential")
    try:
        supplied=json.loads(request.data,object_pairs_hook=unique_object)
        context=json.loads(supplied["messages"][1]["content"],object_pairs_hook=unique_object)
        payload=review_payload(supplied["model"],context)
        if supplied!=payload:raise ValueError("Unapproved payload")
    except Exception:
        raise ValueError("Unapproved AI payload") from None
    if client_factory is None:
        from scripts.v2_ai_sdk_probe import official_client
        client_factory=official_client
    try:
        with client_factory(key) as client:
            with client.chat.completions.with_streaming_response.create(**payload) as response:
                if response.status_code!=200:raise ValueError("AI response unavailable")
                result=bytearray()
                for chunk in response.iter_bytes():
                    if len(result)+len(chunk)>MAX_RESPONSE:raise ValueError("Invalid response size")
                    result.extend(chunk)
                return bytes(result)
    except Exception as exc:
        status=getattr(exc,"status_code",None)
        if type(status) is int and 400<=status<=599:
            raise urllib.error.HTTPError(ENDPOINT,status,"AI response unavailable",None,None) from None
        raise ValueError("AI response unavailable") from None

def post(request, timeout):
    return sdk_post(request,timeout)

def groq_reviewer(api_key, *, transport=post):
    """No call until invoked. No fallback provider, retries, or free text."""
    if not isinstance(api_key,str) or not api_key.strip() or any(c.isspace() for c in api_key):
        raise ValueError("Missing AI credential")
    def review(model, context):
        if model not in MODELS:
            raise ValueError("Unapproved AI model")
        validate_context(context)
        payload=review_payload(model,context)
        req=urllib.request.Request(ENDPOINT,data=json.dumps(payload).encode(),
            headers={"Authorization":"Bearer "+api_key,"Content-Type":"application/json"},method="POST")
        try:
            raw=transport(req,15)
            if not isinstance(raw,bytes) or len(raw)>MAX_RESPONSE:
                raise ValueError("Invalid response size")
            obj=json.loads(raw,object_pairs_hook=unique_object)
            usage=obj.get("usage",{})
            total=usage.get("total_tokens")
            completion=usage.get("completion_tokens")
            prompt=usage.get("prompt_tokens")
            if (any(type(v) is not int or v<0 for v in (total,completion,prompt))
                or total!=completion+prompt or total>MAX_REVIEW_TOKENS or completion>MAX_COMPLETION_TOKENS):
                raise ValueError("AI token usage missing or exceeds review allowance")
            choices=obj["choices"]
            if obj["model"]!=model or not isinstance(choices,list) or len(choices)!=1 or choices[0]["finish_reason"]!="stop":
                raise ValueError("Incomplete or mismatched AI response")
            message=choices[0]["message"]
            if message.get("tool_calls") or message.get("refusal") or not isinstance(message.get("content"),str):
                raise ValueError("Unexpected AI response")
            result=json.loads(message["content"],object_pairs_hook=unique_object)
            checked=apply_review({"status":"PASS"},result)
            # Model cannot dismiss uncertainty established by independent data.
            if not required_flags(context)<=set(checked["ai_flags"]):
                raise ValueError("AI omitted required uncertainty")
            return result
        except Exception:
            # Never propagate model text, credentials, or HTTP body into logs.
            raise ValueError("AI review unavailable") from None
    return review

def review_verified_queue(slate,budget,evidence_for,reviewer,*,clock=lambda:datetime.now(timezone.utc)):
    """Opt-in entry point for restricted transport; still research-only."""
    if slate.get("status")!="RESEARCH_ONLY" or slate.get("plays")!=[]:
        raise ValueError("Expected research-only slate")
    if type(budget.tokens_per_review) is not int or budget.tokens_per_review<MAX_REVIEW_TOKENS:
        raise ValueError("Insufficient per-review token allowance")
    quotes={}
    for row in slate["research_candidates"]:
        contract=row["contract"]
        if contract in quotes or row["target_quote"].contract!=contract:
            raise ValueError("Ambiguous research candidate")
        quotes[contract]=row["target_quote"]
    active=None
    def context_for(contract):
        nonlocal active
        active=(evidence_for(contract),quotes[contract])
        return safe_context(*active,clock())
    def checked_reviewer(model,context):
        # Recheck at the boundary even for injected test/alternate transports.
        validate_context(context)
        if active is None or safe_context(*active,clock())!=context:
            raise ValueError("Context changed or expired")
        result=reviewer(model,dict(context))
        if safe_context(*active,clock())!=context:
            raise ValueError("Context changed or expired")
        checked=apply_review({"status":"PASS"},result)
        if not required_flags(context)<=set(checked["ai_flags"]):
            raise ValueError("AI omitted required uncertainty")
        return result
    return review_queue(slate,budget,context_for,checked_reviewer,clock=clock)

