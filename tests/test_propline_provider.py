import copy
import datetime as dt
import gzip
import io
import json
import unittest
import urllib.error
import urllib.parse

from scripts.propline_provider import fetch_board, normalize, ProviderUnavailable

UTC = dt.timezone.utc
NOW = dt.datetime(2026, 12, 17, 15, 0, tzinfo=UTC)
SPORT = "basketball_nba"


def board():
    return [{
        "id": "event-abc", "sport_key": SPORT, "home_team": "Home", "away_team": "Away",
        "commence_time": (NOW + dt.timedelta(hours=4)).isoformat(),
        "bookmakers": [{"key": "hardrock", "markets": [
            {"key": "player_points", "period": None, "last_update": (NOW-dt.timedelta(seconds=20)).isoformat(),
             "line_type": "main", "outcomes": [
                 {"name": "Over", "description": "Player One", "point": 23.5, "price": -115},
                 {"name": "Under", "description": "Player One", "point": 23.5, "price": -115}]},
            {"key": "player_points", "last_update": (NOW-dt.timedelta(seconds=25)).isoformat(),
             "line_type": "milestone", "outcomes": [
                 {"name": "25+ Points", "description": "Player One", "price": 110}]},
            {"key": "totals", "last_update": (NOW-dt.timedelta(seconds=12)).isoformat(),
             "line_type": "main", "outcomes": [{"name": "Over", "point": 220.5, "price": -110}]},
        ]}],
    }]


class Response(io.BytesIO):
    def __init__(self, payload):
        super().__init__(gzip.compress(json.dumps(payload).encode()))
        self.headers = {"Content-Encoding": "gzip", "X-Daily-Limit": "1000", "X-Daily-Used": "9", "X-Daily-Remaining": "991", "X-Daily-Reset": "1797552000"}


class AdapterTests(unittest.TestCase):
    def test_preserves_separate_main_milestone_and_game_prices(self):
        rows = normalize(SPORT, board(), NOW)
        self.assertEqual(len(rows), 4)
        milestone = next(r for r in rows if r["line_type"] == "milestone")
        self.assertEqual((milestone["side"], milestone["threshold"], milestone["line"]), ("25+ Points", 25, None))
        self.assertEqual(milestone["american_odds"], 110)
        self.assertNotEqual(milestone["observed_at"], NOW.isoformat())
        self.assertEqual(sum(r["market"] == "points" for r in rows), 3)

    def test_exact_combined_markets_requested_and_normalized(self):
        data = board()
        base = data[0]["bookmakers"][0]["markets"][0]
        combo = {"player_points_rebounds": "pr", "player_points_assists": "pa", "player_rebounds_assists": "ra"}
        data[0]["bookmakers"][0]["markets"] = [{**base, "key": code} for code in combo]
        rows = normalize(SPORT, data, NOW)
        self.assertEqual({r["market"] for r in rows}, set(combo.values()))
        self.assertEqual(len(rows), 6)
        self.assertTrue(all(r["line_type"] == "main" and r["line"] == 23.5 for r in rows))
        self.assertEqual({r["provider_market"] for r in rows}, set(combo))

    def test_no_live_stale_future_partial_or_suspended_quotes(self):
        for change in (
            {"last_update": (NOW-dt.timedelta(minutes=16)).isoformat()},
            {"last_update": (NOW+dt.timedelta(seconds=1)).isoformat()},
            {"last_update": None},
            {"period": "1st_half"},
            {"suspended_at": NOW.isoformat()},
        ):
            data = board()
            data[0]["bookmakers"][0]["markets"][0].update(change)
            self.assertEqual(len(normalize(SPORT, data, NOW)), 2)
        data = board()
        data[0]["commence_time"] = NOW.isoformat()
        self.assertFalse(normalize(SPORT, data, NOW))
        data = board()
        data[0]["bookmakers"][0]["key"] = "draftkings"
        self.assertFalse(normalize(SPORT, data, NOW))

    def test_invalid_price_and_conflicting_duplicates_fail_closed(self):
        data = board()
        m = data[0]["bookmakers"][0]["markets"][0]
        m["outcomes"][0]["price"] = 99
        self.assertEqual(len(normalize(SPORT, data, NOW)), 3)
        data = board()
        m = data[0]["bookmakers"][0]["markets"][0]
        other = copy.deepcopy(m["outcomes"][0]); other["price"] = 120
        m["outcomes"].append(other)
        self.assertEqual(len(normalize(SPORT, data, NOW)), 3)

    def test_transport_one_call_one_book_header_only_and_quota(self):
        requests = []
        def open_request(req, timeout):
            requests.append(req)
            return Response(board())
        result = fetch_board(SPORT, "private-secret", opener=open_request, clock=lambda: NOW)
        self.assertEqual(len(requests), 1)
        req = requests[0]
        self.assertNotIn("private-secret", req.full_url)
        self.assertEqual(req.get_header("X-api-key"), "private-secret")
        params = urllib.parse.parse_qs(urllib.parse.urlparse(req.full_url).query)
        self.assertEqual(params["bookmakers"], ["hardrock"])
        self.assertIn("player_points", params["markets"][0])
        for key in ("player_points_rebounds", "player_points_assists", "player_rebounds_assists"):
            self.assertIn(key, params["markets"][0].split(","))
        self.assertEqual(params["max_age"], ["900"])
        self.assertEqual(result["quota"]["remaining"], 991)
        self.assertNotIn("private-secret", json.dumps(result))

    def test_reserve_skips_request_but_old_quota_does_not(self):
        count = []
        def opener(req, timeout):
            count.append(1)
            return Response(board())
        quota = {"limit": 1000, "remaining": 199, "reset": int(NOW.timestamp()) + 60}
        with self.assertRaisesRegex(ProviderUnavailable, "reserve"):
            fetch_board(SPORT, "key", last_quota=quota, opener=opener, clock=lambda: NOW)
        self.assertFalse(count)
        quota["reset"] = int(NOW.timestamp()) - 60
        fetch_board(SPORT, "key", last_quota=quota, opener=opener, clock=lambda: NOW)
        self.assertEqual(count, [1])

    def test_429_one_attempt_no_sensitive_exception_text(self):
        count = []
        def opener(req, timeout):
            count.append(1)
            raise urllib.error.HTTPError("https://secret.example/key", 429, "secret", {}, None)
        with self.assertRaisesRegex(ProviderUnavailable, "^Provider HTTP 429$"):
            fetch_board(SPORT, "key", opener=opener, clock=lambda: NOW)
        self.assertEqual(count, [1])

    def test_nfl_scorer_and_yards(self):
        data = board()
        data[0]["sport_key"] = "football_nfl"
        ts = NOW.isoformat()
        data[0]["bookmakers"][0]["markets"] = [
            {"key": "player_reception_yds", "last_update": ts, "line_type": "main",
             "outcomes": [{"name": "Over", "description": "Receiver", "point": 65.5, "price": -115}]},
            {"key": "player_anytime_td", "last_update": ts, "line_type": "main",
             "outcomes": [{"name": "Receiver", "price": 120}, {"name": "No", "description":"Receiver", "price": -150}]},
            {"key": "player_pass_tds", "last_update": ts, "line_type": "main",
             "outcomes": [{"name": "Over", "description": "Passer", "point": 1.5, "price": -120}]},
        ]
        rows = normalize("football_nfl", data, NOW)
        self.assertEqual([(r["market"], r["side"]) for r in rows], [("rec_yds", "Over"), ("anytime_td", "Yes"), ("pass_tds", "Over")])


if __name__ == "__main__":
    unittest.main()
