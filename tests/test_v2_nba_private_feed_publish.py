"""Server publication tests; no network or live provider credentials."""
import io
import json
import unittest
import urllib.error
from copy import deepcopy
from datetime import timedelta
from unittest.mock import patch

import test_v2_nba_expanded_slot as slots
from test_v2_nba_release_readiness import NOW,REST,SHA
from scripts.propline_store import PROJECT_URL,StoreUnavailable
from scripts.v2_nba_private_feed import empty
from scripts.v2_nba_private_feed_publish import PrivateResearchPublisher,ResearchFeedTransport,projection,RPC

OWNER="10000000-0000-4000-8000-000000000001"
SCHEMA={"status":"PRIVATE_RESEARCH_SCHEMA_VERIFIED","table_present":True,"publisher_present":True,
        "permissions_verified":True,"promotion":False}

class Transport:
    def __init__(self,result=True):self.result=result;self.calls=[]
    def publish_projection(self,payload):
        self.calls.append(deepcopy(payload))
        if isinstance(self.result,Exception):raise self.result
        return self.result

class PublishTests(unittest.TestCase):
    def setUp(self):
        f=slots.ExpandedSlotTests();f.setUp()
        self.slot=f.slot();self.fixture=f
        self.assertEqual(f.run_slot(self.slot)["status"],"PRIVATE_CAPTURE_VERIFIED")
        self.t=Transport()
    def publisher(self,authorize=None,clock=lambda:NOW,transport=None):
        return PrivateResearchPublisher(transport or self.t,authorize or (lambda:(REST,SCHEMA,NOW)),
                                        OWNER,SHA,clock=clock)
    def test_verified_slot_with_missing_settlement_publishes_hold_once(self):
        p=self.publisher()
        x=p.publish_slot(self.slot,verified_settlement=None,evidence=[])
        self.assertEqual(x["status"],"PRIVATE_FEED_HOLD_PUBLISHED")
        self.assertEqual(x["db_requests"],1);self.assertEqual(x["provider_requests"],0)
        self.assertFalse(x["promotion"]);self.assertEqual(x["plays"],[])
        self.assertEqual(len(self.t.calls),1)
        payload=self.t.calls[0]
        self.assertEqual(set(payload),{"p_owner","p_generation","p_feed"})
        self.assertEqual(payload["p_owner"],OWNER)
        self.assertEqual(payload["p_generation"],NOW.isoformat())
        self.assertEqual(payload["p_feed"]["status"],"HELD")
        self.assertEqual(payload["p_feed"]["candidates"],[])
        self.assertNotIn(OWNER,json.dumps(x))
        self.assertEqual(p.publish_slot(self.slot,verified_settlement=None,evidence=[])["status"],"PRIVATE_FEED_SESSION_CLOSED")
        self.assertEqual(len(self.t.calls),1)
        self.assertEqual(self.fixture.api.calls,1);self.assertEqual(self.fixture.store.writes,2)
    def test_missing_rest_schema_or_freshness_never_writes(self):
        for proof,schema,observed in (({**REST,"proof_head_sha":"b"*40},SCHEMA,NOW),
                ({**REST,"authorized":False},SCHEMA,NOW),(REST,{**SCHEMA,"permissions_verified":False},NOW),
                (REST,SCHEMA,NOW-timedelta(minutes=16)),(REST,SCHEMA,NOW+timedelta(seconds=1))):
            p=self.publisher(lambda:(proof,schema,observed))
            self.assertEqual(p.publish_slot(self.slot,verified_settlement=None,evidence=[])["status"],"PRIVATE_FEED_PREFLIGHT_HELD")
        p=self.publisher(clock=lambda:NOW+timedelta(minutes=5))
        self.assertEqual(p.publish_slot(self.slot,verified_settlement=None,evidence=[])["db_requests"],0)
        self.assertEqual(self.t.calls,[])
    def test_tampered_source_or_unverified_slot_never_writes(self):
        board,receipt=self.slot.verified_snapshot();board[0]["bookmakers"][0]["markets"][0]["outcomes"][0]["price"]=125
        with patch.object(self.slot,"verified_snapshot",return_value=(board,receipt)):
            self.assertEqual(self.publisher().publish_slot(self.slot,verified_settlement=None,evidence=[])["status"],"PRIVATE_FEED_PREFLIGHT_HELD")
        self.assertEqual(self.publisher().publish_slot(self.fixture.slot(),verified_settlement=None,evidence=[])["db_requests"],0)
        self.assertEqual(self.t.calls,[])
    def test_ack_unknown_or_duplicate_no_retry(self):
        for ack,status in ((False,"PRIVATE_FEED_NEWER_OR_DUPLICATE"),(1,"PRIVATE_FEED_ACK_UNKNOWN"),
                           (StoreUnavailable("Private research HTTP 402"),"PRIVATE_FEED_ACK_UNKNOWN")):
            t=Transport(ack);p=self.publisher(transport=t)
            x=p.publish_slot(self.slot,verified_settlement=None,evidence=[])
            self.assertEqual(x["status"],status);self.assertEqual(x["db_requests"],1)
            p.publish_slot(self.slot,verified_settlement=None,evidence=[])
            self.assertEqual(len(t.calls),1)
            self.assertNotIn("402",json.dumps(x))
    def test_invalid_forged_projection_never_reaches_rpc(self):
        good=empty("SYNTHETIC_HOLD")
        for bad in ({**good,"promotion":True},{**good,"plays":["test"]},{**good,"raw_odds":[]},
                    {**good,"reason":"private raw error"},{**good,"candidates":[{}]}):
            with self.assertRaises(ValueError):projection(bad,NOW,NOW)
        self.assertEqual(projection(good,NOW,NOW),good)
        with self.assertRaises(ValueError):projection(good,NOW,NOW+timedelta(minutes=5))
    def test_transport_only_fixed_rpc_and_scalar_ack(self):
        calls=[]
        class Resp(io.BytesIO):
            pass
        def open_(req,timeout):
            calls.append((req,timeout));return Resp(b"true")
        p={"p_owner":OWNER,"p_generation":NOW.isoformat(),"p_feed":empty("SYNTHETIC_HOLD")}
        self.assertIs(ResearchFeedTransport(PROJECT_URL,"synthetic-service-key",open_).publish_projection(p),True)
        req,timeout=calls[0]
        self.assertEqual(req.full_url,PROJECT_URL+"/rest/v1/"+RPC)
        self.assertEqual(req.get_method(),"POST");self.assertEqual(timeout,15)
        self.assertEqual(json.loads(req.data),p);self.assertEqual(req.get_header("Authorization"),"Bearer synthetic-service-key")
        self.assertIsNone(req.get_header("Prefer"))
        for body in (b"1",b"[]",b"invalid",b"x"*257):
            with self.assertRaises(StoreUnavailable):
                ResearchFeedTransport(PROJECT_URL,"synthetic-service-key",lambda *_args,**_kw:Resp(body)).publish_projection(p)
        def missing(req,timeout):
            raise urllib.error.HTTPError(req.full_url,402,"quota",None,None)
        with self.assertRaisesRegex(StoreUnavailable,"HTTP 402"):
            ResearchFeedTransport(PROJECT_URL,"synthetic-service-key",missing).publish_projection(p)
