import json
import unittest
from datetime import datetime,timedelta,timezone
from decimal import Decimal
from dataclasses import replace
from scripts.v2_market_contracts import Contract,Quote
from scripts.v2_ai_budget import Budget
from scripts.v2_dual_review import MODELS
from scripts.v2_verified_ai import (IndependentContext,safe_context,groq_reviewer,
    review_verified_queue,ENDPOINT,MAX_RESPONSE)

class VerifiedAITests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,tzinfo=timezone.utc)
        self.contract=Contract("NBA","private-event","player_points","private-player",Decimal("28.5"),"full","fixture","over")
        self.quote=Quote(self.contract,"hardrock",self.now-timedelta(seconds=20),self.now+timedelta(hours=1),-115,-105,True)
        self.evidence=IndependentContext(self.contract,self.now,"CONFIRMED","UNKNOWN","CONFIRMED","CONFIRMED")
        self.context=safe_context(self.evidence,self.quote,self.now)
        self.slate={"status":"RESEARCH_ONLY","plays":[],"research_candidates":[
            {"contract":self.contract,"target_quote":self.quote,
             "decision":{"status":"PASS","conservative_conditional_ev":.13}}]}
        self.calls=[]
    def response(self,model,content='{"flags":["ROLE_UNCERTAINTY"]}',finish="stop"):
        return json.dumps({"model":model,"usage":{"prompt_tokens":180,"completion_tokens":90,"total_tokens":270},"choices":[{"finish_reason":finish,"message":{"content":content}}]}).encode()
    def transport(self,request,timeout):
        self.calls.append(request)
        self.assertEqual(request.full_url,ENDPOINT)
        self.assertEqual(timeout,15)
        data=json.loads(request.data)
        self.assertEqual(json.loads(data["messages"][1]["content"]),self.context)
        for private in ("private-event","private-player","28.5","-115","hardrock","0.13"):
            self.assertNotIn(private,request.data.decode())
        return self.response(data["model"])
    def run_queue(self,evidence,reviewer,budget=12):
        return review_verified_queue(self.slate,Budget(budget,100000),lambda c:evidence,reviewer,clock=lambda:self.now)
    def test_two_models_private_payload_no_promotion(self):
        result=self.run_queue(self.evidence,groq_reviewer("test-key",transport=self.transport))
        self.assertEqual(len(self.calls),2)
        self.assertEqual([json.loads(r.data)["model"] for r in self.calls],list(MODELS))
        d=result["reviewed"][0]["decision"]
        self.assertEqual(d["status"],"PASS")
        self.assertEqual(d["conservative_conditional_ev"],.13)
        self.assertEqual(d["ai_flags"],["ROLE_UNCERTAINTY"])
        self.assertEqual(result["plays"],[])
    def test_missing_stale_future_mismatched_context_no_call(self):
        for e in (None,replace(self.evidence,observed_at=self.now-timedelta(minutes=31)),
                  replace(self.evidence,observed_at=self.now+timedelta(seconds=1)),
                  replace(self.evidence,contract=replace(self.contract,participant="wrong")),
                  replace(self.evidence,injury="private text")):
            r=self.run_queue(e,lambda *args:self.fail("unexpected request"))
            self.assertIn("AI_CONTEXT_UNAVAILABLE",r["reviewed"][0]["decision"]["reasons"])
    def test_no_budget(self):
        r=self.run_queue(self.evidence,lambda *args:self.fail("unexpected request"),10)
        self.assertEqual(r["deferred"],1)
    def test_extra_payload_or_unknown_model_rejected_before_transport(self):
        reviewer=groq_reviewer("test-key",transport=lambda *a:self.fail("unexpected request"))
        for m,c in [(MODELS[0],dict(self.context,odds=-115)),("other",self.context),
                    (MODELS[0],dict(self.context,injury={"private":"data"}))]:
            with self.assertRaises(ValueError): reviewer(m,c)
    def test_bad_outputs_fail_closed(self):
        for raw in (self.response(MODELS[0],'{"flags":["NO_ADDITIONAL_CONCERN"]}'),
                    self.response(MODELS[0],'{"flags":["ROLE_UNCERTAINTY"],"flags":["ROLE_UNCERTAINTY"]}'),
                    self.response(MODELS[0],'{"flags":["ROLE_UNCERTAINTY"],"price":-110}'),
                    self.response(MODELS[1]),self.response(MODELS[0],finish="length"),
                    b"x"*(MAX_RESPONSE+1),b"not JSON"):
            with self.assertRaisesRegex(ValueError,"AI review unavailable"):
                groq_reviewer("test-key",transport=lambda *a:raw)(MODELS[0],self.context)
    def test_usage_must_be_present_correct_and_bounded(self):
        for usage in (None,{"prompt_tokens":900,"completion_tokens":750,"total_tokens":1650},
                      {"prompt_tokens":50,"completion_tokens":800,"total_tokens":850},
                      {"prompt_tokens":50,"completion_tokens":50,"total_tokens":1}):
            obj=json.loads(self.response(MODELS[0]));obj["usage"]=usage
            with self.assertRaises(ValueError):
                groq_reviewer("test-key",transport=lambda *a:json.dumps(obj).encode())(MODELS[0],self.context)
    def test_failure_does_not_retry_or_expose_exception(self):
        def fail(*a):
            self.calls.append(1)
            raise RuntimeError("private key")
        r=self.run_queue(self.evidence,groq_reviewer("test-key",transport=fail))
        self.assertEqual(len(self.calls),1)
        self.assertIn("AI_REVIEW_UNAVAILABLE",r["reviewed"][0]["decision"]["reasons"])
        self.assertNotIn("private key",str(r))
    def test_injected_reviewer_cannot_suppress_uncertainty(self):
        r=self.run_queue(self.evidence,lambda *a:{"flags":["NO_ADDITIONAL_CONCERN"]})
        self.assertIn("AI_REVIEW_UNAVAILABLE",r["reviewed"][0]["decision"]["reasons"])
    def test_no_reviewer_on_invalid_quote(self):
        for q in (replace(self.quote,book="other"),replace(self.quote,start=self.now),
                  replace(self.quote,observed=self.now+timedelta(seconds=1)),
                  replace(self.quote,observed=self.now-timedelta(minutes=6)),
                  replace(self.quote,main_line=False)):
            with self.assertRaises(ValueError): safe_context(self.evidence,q,self.now)
    def test_context_expiry_between_requests(self):
        now=[self.now]
        def reviewer(*args):
            self.calls.append(1)
            now[0]=self.now+timedelta(minutes=6)
            return {"flags":["ROLE_UNCERTAINTY"]}
        r=review_verified_queue(self.slate,Budget(12,100000),lambda c:self.evidence,reviewer,clock=lambda:now[0])
        self.assertEqual(self.calls,[1])
        self.assertIn("AI_REVIEW_UNAVAILABLE",r["reviewed"][0]["decision"]["reasons"])
    def test_token_allowance(self):
        with self.assertRaises(ValueError):
            review_verified_queue(self.slate,Budget(12,100000,tokens_per_review=100),None,None)
    def test_no_live_slate(self):
        with self.assertRaises(ValueError):
            review_verified_queue({"status":"LIVE","plays":[]},Budget(12,100000),None,None)

if __name__=="__main__": unittest.main()
