import io,unittest
from urllib.error import HTTPError
from scripts.v2_ai_access import network_check,ENDPOINT

class NetworkTests(unittest.TestCase):
    def test_explicit_proxy_policy_never_logs_body(self):
        def load(req):
            self.assertEqual(req.full_url,ENDPOINT);self.assertIsNone(req.get_header("Authorization"))
            raise HTTPError(ENDPOINT,403,"denied",{"x-mitmproxy-blocked-reason":"private"},io.BytesIO(b"private body"))
        r=network_check(load)
        self.assertEqual(r["status"],"NETWORK_POLICY_RESTRICTION")
        self.assertNotIn("private",str(r))
    def test_plain_403_not_treated_as_network_policy(self):
        def load(req):raise HTTPError(ENDPOINT,403,"denied",{},io.BytesIO(b"<html>Forbidden</html>"))
        r=network_check(load)
        self.assertEqual(r["status"],"ACCESS_REJECTED_WITHOUT_CREDENTIAL")
        self.assertFalse(r["explicit_network_policy"])
    def test_api_reachable(self):
        def load(req):raise HTTPError(ENDPOINT,401,"denied",{},io.BytesIO(b'{"error":{"message":"auth required"}}'))
        self.assertEqual(network_check(load)["status"],"API_REACHABLE_AUTH_REQUIRED")
if __name__=="__main__":unittest.main()
