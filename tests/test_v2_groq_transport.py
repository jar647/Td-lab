import io
import json
import unittest
from scripts.v2_groq_transport import synthetic_reviewer
from scripts.v2_dual_review import dual_review, MODELS

class TransportTests(unittest.TestCase):
    def test_two_models(self):
        calls=[]
        def open_fake(req,timeout):
            calls.append(json.loads(req.data)["model"])
            return io.BytesIO(json.dumps({"choices":[{"message":{"content":json.dumps({"flags":["INJURY_UNCERTAINTY"]})}}]}).encode())
        reviewer=synthetic_reviewer("fake",open_fake)
        context={"synthetic":True,"scenario":"unconfirmed injury"}
        result=dual_review({"status":"ELIGIBLE"},context,reviewer)
        self.assertEqual(result["status"],"PASS")
        self.assertEqual(calls,list(MODELS))
        with self.assertRaises(RuntimeError): reviewer(MODELS[0],context)
    def test_reject_private_context(self):
        def forbidden(*a,**kw): self.fail("Network must not be called")
        reviewer=synthetic_reviewer("fake",forbidden)
        with self.assertRaises(ValueError): reviewer(MODELS[0],{"player":"real"})
    def test_missing_key(self):
        with self.assertRaises(ValueError): synthetic_reviewer("")
