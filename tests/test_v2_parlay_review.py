import unittest
from datetime import datetime,timezone,timedelta
from decimal import Decimal
from dataclasses import replace
from scripts.v2_market_contracts import Contract,Quote
from scripts.v2_review_queue import review_queue
from scripts.v2_ai_budget import Budget
from scripts.v2_parlay_pipeline import run
from scripts.v2_dual_review import MODELS
from scripts.v2_slate import analyze

class ParlayReviewTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,tzinfo=timezone.utc)
        self.pool=[(Quote(Contract("NBA","1","player_points",p,Decimal("10.5"),"full","fixture","over"),"hardrock",self.now-timedelta(seconds=30),self.now+timedelta(hours=1),-110,-110,True),.1) for p in ("a","b","c")]
        self.calls=[]
    def queue(self,budget=16):
        slate={"status":"RESEARCH_ONLY","plays":[],"research_candidates":[{"contract":q.contract,"target_quote":q,"price":q.price,"decision":{"status":"PASS"}} for q,_ in self.pool]}
        def reviewer(model,context):
            self.calls.append((model,context))
            return {"flags":["ROLE_UNCERTAINTY" if context=="a" and model==MODELS[0] else "NO_ADDITIONAL_CONCERN"]}
        return review_queue(slate,Budget(budget,200000),lambda c:c.participant,reviewer,clock=lambda:self.now)
    def run_tickets(self,queue):
        return run(self.pool,self.now,lambda c:None,lambda c:self.fail("No quote"),ai_queue=queue,legs=2,kind="SGP")
    def test_reuse_and_union(self):
        queue=self.queue()
        r=self.run_tickets(queue)
        self.assertEqual(len(self.calls),6)
        self.assertEqual(len(r["tickets"]),3)
        for ticket in r["tickets"]:
            context=ticket["ai_context"]
            self.assertTrue(context["complete"])
            self.assertFalse(context["ticket_context_validated"])
            self.assertEqual(context["flags"],["ROLE_UNCERTAINTY"] if any(q.contract.participant=="a" for q in ticket["legs"]) else [])
            self.assertEqual(ticket["status"],"PASS")
        self.assertEqual(r["plays"],[])
    def test_missing_budget(self):
        r=self.run_tickets(self.queue(12))
        self.assertTrue(all(not t["ai_context"]["complete"] for t in r["tickets"]))
    def test_quote_changed(self):
        queue=self.queue()
        self.pool[0]=(replace(self.pool[0][0],price=-120),.1)
        r=self.run_tickets(queue)
        self.assertEqual(sum(t["ai_context"]["complete"] for t in r["tickets"]),1)
    def test_future_or_old_review(self):
        for stamp in (self.now+timedelta(seconds=1),self.now-timedelta(minutes=1)):
            queue=self.queue()
            for row in queue["reviewed"]: row["reviewed_at"]=stamp
            self.assertTrue(all(not t["ai_context"]["complete"] for t in self.run_tickets(queue)["tickets"]))
    def test_partial_model(self):
        queue=self.queue()
        queue["reviewed"][0]["decision"]["ai_reviews"].pop(MODELS[0])
        self.assertEqual(sum(t["ai_context"]["complete"] for t in self.run_tickets(queue)["tickets"]),1)
    def test_duplicate_review(self):
        queue=self.queue()
        queue["reviewed"].append(queue["reviewed"][0])
        with self.assertRaises(ValueError): self.run_tickets(queue)
    def test_no_review_queue(self):
        self.assertTrue(all(not t["ai_context"]["complete"] for t in self.run_tickets(None)["tickets"]))
    def test_real_slate_keeps_exact_quote(self):
        quotes=[]
        for q,_ in self.pool:
            quotes.append(q)
            quotes.extend(replace(q,book=b,price=-160,opposite_price=130) for b in ("draftkings","fanduel","betmgm"))
        slate=analyze(quotes,self.now)
        queue=review_queue(slate,Budget(16,200000),lambda c:c.participant,
                           lambda m,c:{"flags":["NO_ADDITIONAL_CONCERN"]},clock=lambda:self.now)
        r=self.run_tickets(queue)
        self.assertEqual(len(queue["reviewed"]),3)
        self.assertTrue(all(t["ai_context"]["complete"] for t in r["tickets"]))
    def test_inconsistent_flags(self):
        queue=self.queue()
        queue["reviewed"][0]["decision"]["ai_flags"]=["NO_ADDITIONAL_CONCERN"]
        self.assertEqual(sum(t["ai_context"]["complete"] for t in self.run_tickets(queue)["tickets"]),1)
