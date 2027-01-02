import datetime as dt
import unittest
from scripts.v2_nba_rest_probe_request import authorize, REQUEST, BRANCH

NOW=dt.datetime(2027,1,1,5,10,tzinfo=dt.timezone.utc)
VALID={"schema":"nba-rest-probe-request-v1","request_id":"a"*32,"mode":"metadata","issued_at":"2027-01-01T05:00:00Z","expires_at":"2027-01-01T05:30:00Z"}
def allowed(r=VALID, **kw):
    return authorize(r,**{"changed":{REQUEST},"ref":BRANCH,"attempt":"1","now":NOW,**kw})
class RequestTest(unittest.TestCase):
    def test_explicit_metadata(self):
        self.assertTrue(allowed())
    def test_only_allowed_modes(self):
        self.assertTrue(allowed({**VALID,"mode":"research_table"}))
        self.assertTrue(allowed({**VALID,"mode":"dashboard_tables"}))
        self.assertFalse(allowed({**VALID,"mode":"dashboard_tables"},changed={REQUEST,"other"}))
        for mode in ("write","refresh","",None):
            self.assertFalse(allowed({**VALID,"mode":mode}))
    def test_normal_push_never_authorizes(self):
        for changed in (set(),{"scripts/v2_nba_rest_probe_request.py"},{REQUEST,"game_odds_engine.js"}):
            self.assertFalse(allowed(changed=changed))
    def test_no_other_branch_or_reruns(self):
        for ref in ("refs/heads/main","refs/tags/prop-shop-v2",None):
            self.assertFalse(allowed(ref=ref))
        for attempt in ("2","0",None):
            self.assertFalse(allowed(attempt=attempt))
    def test_time_window(self):
        for dates in ({"expires_at":"2027-01-01T05:31:00Z"},{"expires_at":"2027-01-01T05:10:00Z"},{"issued_at":"2027-01-01T05:11:00Z"},{"issued_at":"2027-01-01T05:00:00"},{"issued_at":"bad"},{"expires_at":None}):
            self.assertFalse(allowed({**VALID,**dates}))
    def test_request_validation(self):
        for r in (None,[],{}, {**VALID,"extra":"secret"},{**VALID,"schema":"other"},{**VALID,"request_id":"bad"}):
            self.assertFalse(allowed(r))
    def test_one_game_explicit_publish_authorization(self):
        self.assertTrue(allowed({**VALID,"mode":"dashboard_tables","aligned_game_id":"401910241"}))
        for value in (None,0,"0","01","1 2","$(bad)","1"*21):
            self.assertFalse(allowed({**VALID,"mode":"dashboard_tables","aligned_game_id":value}))
        self.assertFalse(allowed({**VALID,"aligned_game_id":"401910241"}))
        self.assertFalse(allowed({**VALID,"mode":"dashboard_tables","aligned_game_id":"401910241"},attempt="2"))
