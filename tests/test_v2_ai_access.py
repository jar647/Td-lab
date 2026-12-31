import io,json,unittest
from urllib.error import HTTPError
from scripts.v2_ai_access import check,ENDPOINT
from scripts.v2_dual_review import MODELS

class AccessTests(unittest.TestCase):
    def test_catalog_no_text_completion(self):
        def load(req):
            self.assertEqual(req.full_url,ENDPOINT);self.assertEqual(req.get_method(),"GET");self.assertIsNone(req.data)
            return json.dumps({"data":[{"id":m} for m in (*MODELS,"private-other-model")]}).encode()
        r=check("secret",load)
        self.assertEqual(r["requested_models_listed"],list(MODELS))
        self.assertEqual(r["requests"],1)
        self.assertNotIn("secret",str(r));self.assertNotIn("private-other-model",str(r))
    def test_403_classifier(self):
        for body,fmt,category in [(b'{"error":{"message":"Project permission denied. private body"}}',"API_JSON","ACCOUNT_OR_PROJECT_PERMISSION"),(b"<html>private body</html>","NON_API_OR_UNREADABLE",None)]:
            def load(req):raise HTTPError(ENDPOINT,403,"private body",{},io.BytesIO(body))
            r=check("secret",load)
            self.assertEqual(r["http_status"],403);self.assertEqual(r["error_format"],fmt)
            self.assertEqual(r["error_category"],category);self.assertNotIn("private",str(r))
    def test_missing_key(self):
        self.assertEqual(check("",lambda *a:self.fail("Unexpected request"))["requests"],0)
if __name__=="__main__":unittest.main()
