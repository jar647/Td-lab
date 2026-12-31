import json
import unittest
import urllib.request
import urllib.error
from contextlib import nullcontext
from types import SimpleNamespace
from scripts.v2_verified_ai import sdk_post,review_payload,ENDPOINT,MAX_RESPONSE
from scripts.v2_dual_review import MODELS
from scripts.v2_ai_smoke import CONTEXT

class SDKTransportTests(unittest.TestCase):
    def req(self,payload=None,url=ENDPOINT):
        return urllib.request.Request(url,data=json.dumps(payload or review_payload(MODELS[0],CONTEXT)).encode(),
                                     headers={"Authorization":"Bearer mock-key"},method="POST")
    def fake(self,chunks,status=200,err=None):
        self.calls=[]
        def create(**payload):
            self.calls.append(payload)
            if err:raise err
            return nullcontext(SimpleNamespace(status_code=status,iter_bytes=lambda:iter(chunks)))
        return lambda key:nullcontext(SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(
            with_streaming_response=SimpleNamespace(create=create)))))
    def test_preserves_raw_bytes_and_rebuilds_allowlisted_payload(self):
        f=self.fake([b'{"a":',b'1,"a":2}'])
        self.assertEqual(sdk_post(self.req(),15,client_factory=f),b'{"a":1,"a":2}')
        self.assertEqual(self.calls,[review_payload(MODELS[0],CONTEXT)])
    def test_wrong_endpoint_or_free_text_rejected_before_client(self):
        p=review_payload(MODELS[0],CONTEXT);p["messages"][0]["content"]="private"
        for req in (self.req(p),self.req(url="https://example.invalid/")):
            with self.assertRaises(ValueError):
                sdk_post(req,15,client_factory=lambda _:self.fail("Unexpected client"))
    def test_oversize_is_held_without_logging_body(self):
        f=self.fake([b"x"*MAX_RESPONSE,b"secret"])
        with self.assertRaisesRegex(ValueError,"AI response unavailable"):
            sdk_post(self.req(),15,client_factory=f)
        self.assertEqual(len(self.calls),1)
    def test_403_remains_a_single_redacted_hold(self):
        class Denied(Exception):status_code=403
        f=self.fake([],err=Denied("secret"))
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            sdk_post(self.req(),15,client_factory=f)
        self.assertEqual(ctx.exception.code,403)
        self.assertNotIn("secret",str(ctx.exception))
        self.assertEqual(len(self.calls),1)
    def test_non_200_rejected(self):
        f=self.fake([b"secret"],status=302)
        with self.assertRaises(ValueError):sdk_post(self.req(),15,client_factory=f)
        self.assertEqual(len(self.calls),1)
if __name__=="__main__":unittest.main()
