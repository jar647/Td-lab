"""Scheduled, server-only odds refresh; never writes quotes to a git checkout."""
import datetime as dt
import collections
import contextlib
import uuid
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from scripts.propline_provider import MARKETS, ProviderUnavailable, fetch_board, reserve_reached, stamp

UTC = dt.timezone.utc
PROJECT_URL = "https://sztsnosjypcokgwpquxx.supabase.co"


class StoreUnavailable(RuntimeError):
    pass


class PrivateStore:
    def __init__(self, url, key, opener=None):
        if url.rstrip("/") != PROJECT_URL or not key:
            raise StoreUnavailable("Missing or unexpected private store configuration")
        self.url = url.rstrip("/")
        self.key = key
        self.opener = opener or urllib.request.urlopen

    def _request(self, path, data=None, *, upsert=False, ignore_duplicates=False):
        headers = {"apikey": self.key, "Authorization": "Bearer " + self.key,
                   "Accept": "application/json"}
        payload = None
        if data is not None:
            payload = json.dumps(data, separators=(",", ":"), allow_nan=False).encode()
            headers["Content-Type"] = "application/json"
            if upsert and ignore_duplicates:
                raise StoreUnavailable("Conflicting write semantics")
            if upsert:
                headers["Prefer"] = "resolution=merge-duplicates,return=minimal"
            if ignore_duplicates:
                headers["Prefer"] = "resolution=ignore-duplicates,return=representation"
        req = urllib.request.Request(self.url + "/rest/v1/" + path,
                                     data=payload, headers=headers)
        try:
            with self.opener(req, timeout=100) as response:
                raw = response.read(4_000_001)
                if len(raw) > 4_000_000:
                    raise StoreUnavailable("Private store response exceeded limit")
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as exc:
            raise StoreUnavailable("Private store HTTP " + str(exc.code)) from None
        except (OSError, ValueError, TimeoutError):
            raise StoreUnavailable("Private store transport or response failure") from None

    @contextlib.contextmanager
    def writer_lease(self, seconds):
        owner = str(uuid.uuid4())
        def renew():
            if self._request("rpc/prop_shop_claim_odds_writer",
                             {"p_owner": owner, "p_seconds": seconds}) is not True:
                raise StoreUnavailable("Private odds writer lease unavailable")
        acquired = self._request("rpc/prop_shop_claim_odds_writer",
                                 {"p_owner": owner, "p_seconds": seconds})
        if acquired is not True:
            if acquired is not False:
                raise StoreUnavailable("Invalid writer lease response")
            yield None
            return
        try:
            yield renew
        finally:
            self._request("rpc/prop_shop_release_odds_writer", {"p_owner": owner})

    def provision_vault(self, api_key):
        if not api_key or self._request("rpc/prop_shop_provision_propline_key",
                                        {"p_key": api_key}) is not True:
            raise StoreUnavailable("Private credential provisioning failed")

    def metadata(self):
        rows = self._request("prop_shop_odds_board_manifest?select=sport,fetched_at,quota,quote_count,event_starts")
        states = self._request("prop_shop_odds_refresh_state?select=sport,attempted_at,next_due_at,status")
        if not isinstance(rows, list) or not isinstance(states, list):
            raise StoreUnavailable("Private metadata response invalid")
        return ({r["sport"]: r for r in rows}, {r["sport"]: r for r in states})

    def publish(self, batch):
        # Each staged chunk is small. Readers only use the generation pointed
        # to by the manifest, which changes after all chunks are acknowledged.
        chunks = board_chunks(batch)
        for group in chunk_requests(chunks):
            self._request("prop_shop_odds_board_chunks?on_conflict=sport,fetched_at,provider_event_id,chunk_index",
                          group, upsert=True)
        result = self._request("rpc/prop_shop_finalize_board", {
            "p_sport": batch["sport"], "p_fetched_at": batch["fetched_at"],
            "p_quota": batch["quota"], "p_expected_chunks": len(chunks),
            "p_expected_quotes": len(batch["markets"]),
            "p_event_starts": sorted({r["commence_time"] for r in batch["markets"]})
        })
        if result != len(batch["markets"]):
            raise StoreUnavailable("Private store did not acknowledge full batch")
        return result

    def record(self, sport, now, next_due, status):
        self._request("prop_shop_odds_refresh_state?on_conflict=sport", {
            "sport": sport, "attempted_at": now.isoformat(),
            "next_due_at": next_due.isoformat(), "status": status
        }, upsert=True)


def board_chunks(batch, max_bytes=300_000):
    grouped = collections.defaultdict(list)
    for row in batch["markets"]:
        grouped[row["provider_event_id"]].append({
            k: v for k, v in row.items() if k not in ("sport", "provider", "bookmaker")
        })
    chunks = []
    for event, rows in grouped.items():
        part, size, index = [], 0, 0
        def emit():
            return {"sport": batch["sport"], "fetched_at": batch["fetched_at"],
                    "provider_event_id": event, "chunk_index": index,
                    "quote_count": len(part), "markets": part}
        for row in rows:
            row_size = len(json.dumps(row, separators=(",", ":")).encode()) + 1
            if row_size >= max_bytes:
                raise StoreUnavailable("Single quote exceeded chunk limit")
            if part and size + row_size > max_bytes:
                chunks.append(emit())
                part, size, index = [], 0, index + 1
            part.append(row)
            size += row_size
        if part:
            chunks.append(emit())
    return chunks


def chunk_requests(chunks, max_bytes=900_000):
    group, size = [], 2
    for chunk in chunks:
        n = len(json.dumps(chunk, separators=(",", ":")).encode()) + 1
        if n >= max_bytes:
            raise StoreUnavailable("Chunk exceeded request limit")
        if group and size + n > max_bytes:
            yield group
            group, size = [], 2
        group.append(chunk)
        size += n
    if group:
        yield group


def delay_for(starts, now):
    upcoming = [t for t in (stamp(x) for x in starts or []) if t is not None and t > now]
    if not upcoming:
        return dt.timedelta(minutes=60)
    # A pregame board is useful even when the next game is days away. A
    # 60-minute cadence would make quotes ineligible after 15 minutes.
    # Keep one pull per sport per five minutes while games are offered;
    # the shared quota reserve and provider cooldown still take precedence.
    return dt.timedelta(minutes=5)


def due(board, state, now):
    # A failed attempt's cooldown takes precedence over an old snapshot.
    retry = stamp((state or {}).get("next_due_at"))
    if state and state.get("status") != "ok" and retry and retry > now:
        return False
    fetched = stamp((board or {}).get("fetched_at"))
    if not fetched:
        return True
    return now >= fetched + delay_for(board.get("event_starts"), now)


def run(store, api_key, *, clock=None, fetch=fetch_board, force=False):
    clock = clock or (lambda: dt.datetime.now(UTC))
    boards, states = store.metadata()
    newest = max(boards.values(), key=lambda x: x.get("fetched_at", ""), default={})
    quota = newest.get("quota") or {}
    report = []
    if any(state.get("status") == "rate_limited" and stamp(state.get("next_due_at"))
           and stamp(state["next_due_at"]) > clock() for state in states.values()):
        return [{"status":"provider_cooldown"}]
    for sport in MARKETS:
        now = clock()
        if not force and not due(boards.get(sport), states.get(sport), now):
            report.append({"sport": sport, "status": "not_due"})
            continue
        if reserve_reached(quota, now):
            reset = dt.datetime.fromtimestamp(quota["reset"], UTC)
            store.record(sport, now, reset, "reserve")
            report.append({"sport": sport, "status": "reserve"})
            break
        try:
            batch = fetch(sport, api_key, last_quota=quota)
            quota = batch["quota"]
        except ProviderUnavailable as exc:
            now = clock()
            limited = str(exc) == "Provider HTTP 429"
            # Preserve last-good odds and their old timestamps. Do not retry
            # immediately or call the other league after provider throttling.
            next_due = now + dt.timedelta(minutes=60 if limited else 30)
            if limited and quota.get("reset") and quota.get("remaining", 1) <= 0:
                next_due = max(next_due, dt.datetime.fromtimestamp(quota["reset"], UTC))
            status = "rate_limited" if limited else "unavailable"
            store.record(sport, now, next_due, status)
            report.append({"sport": sport, "status": status})
            if limited:
                break
            continue
        try:
            count = store.publish(batch)
        except StoreUnavailable:
            now = clock()
            store.record(sport, now, now+dt.timedelta(minutes=30), "storage_unavailable")
            report.append({"sport": sport, "status": "storage_unavailable"})
            break
        now = clock()
        starts = [row["commence_time"] for row in batch["markets"]]
        store.record(sport, now, now+delay_for(starts, now), "ok")
        report.append({"sport": sport, "status": "ok", "quotes": count, "quota": quota})
    return report


def main():
    api_key = os.environ.get("PROPLINE_API_KEY")
    store = PrivateStore(os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_ROLE_KEY"))
    if "--provision-vault" in sys.argv:
        if os.environ.get("GITHUB_REF") != "refs/heads/main":
            raise StoreUnavailable("Credential provisioning requires trusted main workflow")
        store.provision_vault(api_key)
        print("PRIVATE_VAULT_PROVISIONED")
        return
    # The workflow has a five-minute timeout; expired leases recover safely.
    with store.writer_lease(360) as renew:
        report = run(store, api_key, force="--force" in sys.argv) if renew else [{"status":"writer_busy"}]
    print("PRIVATE_REFRESH_SUMMARY:", json.dumps(report, separators=(",", ":")))
    if any(r["status"] in ("unavailable", "rate_limited", "storage_unavailable") for r in report):
        sys.exit(1)


if __name__ == "__main__":
    try:
        main()
    except StoreUnavailable as exc:
        sys.exit(str(exc))
