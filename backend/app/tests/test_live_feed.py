"""Live-feed parser, ingestion, and SSE stream tests (no network)."""

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.event import ThreatEvent
from app.services.live_feed import (
    FEEDS,
    FEODO_FEED,
    event_hub,
    fetch_geo,
    filter_unseen_feodo_records,
    filter_unseen_ips,
    ingest_feodo_records,
    ingest_ips,
    parse_ip_list,
)


def test_parse_ip_list_keeps_valid_unique_ipv4_only() -> None:
    text = "# comment\n203.0.113.1\nnot-an-ip\n203.0.113.1\n\n198.51.100.7 extra\n256.1.1.1\n"
    assert parse_ip_list(text) == ["203.0.113.1", "198.51.100.7"]


def test_parse_ip_list_handles_ipset_header_lines() -> None:
    """Firehol ipset files carry '#' headers and '!' negations; both skip."""
    text = "#\n# ciarmy\n#\n! 203.0.113.99\n203.0.113.1  # inline note\n198.51.100.7\n"
    assert parse_ip_list(text) == ["203.0.113.1", "198.51.100.7"]


def test_ingest_ips_creates_source_and_events_once(session: Session) -> None:
    created = ingest_ips(session, FEEDS[0], ["203.0.113.9"])
    assert len(created) == 1
    assert created[0]["indicator"] == "203.0.113.9"
    assert created[0]["source_id"] == FEEDS[0][0]
    assert created[0]["data_origin"] == "public-intel"
    assert created[0]["location"] is None

    # Stable event_id + source_reference dedupe: second ingest is a no-op.
    assert ingest_ips(session, FEEDS[0], ["203.0.113.9"]) == []
    assert session.scalar(select(func.count(ThreatEvent.event_id))) == 1


def test_hub_publish_reaches_subscribers() -> None:
    import asyncio

    async def scenario() -> None:
        queue = event_hub.subscribe()
        try:
            event_hub.publish({"event_id": "live-test"})
            assert await asyncio.wait_for(queue.get(), timeout=1) == {
                "event_id": "live-test"
            }
        finally:
            event_hub.unsubscribe(queue)

    asyncio.run(scenario())


def test_parse_feodo_csv_and_enriched_ingest(session: Session) -> None:
    from app.models.enums import Severity
    from app.services.live_feed import ingest_feodo_records, parse_feodo_csv, score_to_severity

    assert score_to_severity(95) is Severity.high
    assert score_to_severity(60) is Severity.medium
    assert score_to_severity(30) is Severity.low
    assert score_to_severity(0) is Severity.info

    text = (
        "# comment\n"
        '"first_seen_utc","dst_ip","dst_port","c2_status","last_online","malware"\n'
        '"2026-01-13 21:24:53","203.0.113.44","8080","online","2026-03-07","Emotet"\n'
        '"bad-date","999.1.1.1","443","offline","2026-03-01","QakBot"\n'
    )
    records = parse_feodo_csv(text)
    assert len(records) == 1
    assert records[0]["ip"] == "203.0.113.44"
    assert records[0]["port"] == 8080

    geo = {
        "203.0.113.44": {
            "countryCode": "US",
            "country": "United States",
            "city": "Ashburn",
            "lat": 39.04,
            "lon": -77.47,
            "as": "AS15169 Google LLC",
        }
    }
    created = ingest_feodo_records(session, records, geo, {"203.0.113.44": 92})
    assert len(created) == 1
    event = created[0]
    assert event["category"] == "malware-c2"
    assert event["severity"] == "high"  # score 92
    assert event["confidence"] == 92
    assert event["port"] == 8080
    assert event["asn"] == "AS15169"
    assert event["location"]["latitude"] == 39.04
    assert event["location"]["country_code"] == "US"
    assert "emotet" in event["tags"]


def _feodo_record(ip: str, first_seen: str, malware: str = "Emotet") -> dict:
    from datetime import datetime, timezone

    return {
        "ip": ip,
        "first_seen": datetime.fromisoformat(first_seen).replace(tzinfo=timezone.utc),
        "last_seen": None,
        "port": 443,
        "status": "online",
        "malware": malware,
    }


def test_feodo_bad_record_does_not_abort_batch(session: Session) -> None:
    from app.services.live_feed import ingest_feodo_records

    records = [
        # Future first_seen is rejected by ingestion; must not abort the batch.
        _feodo_record("203.0.113.50", "2999-01-01T00:00:00"),
        _feodo_record("203.0.113.51", "2026-01-13T21:24:53"),
        # Over-long malware must be truncated, not fatal.
        _feodo_record("203.0.113.52", "2026-01-13T21:24:53", malware="M" * 500),
    ]
    created = ingest_feodo_records(session, records)
    assert {c["indicator"] for c in created} == {"203.0.113.51", "203.0.113.52"}


def test_feodo_reappearance_in_new_campaign_creates_new_event(session: Session) -> None:
    from app.services.live_feed import ingest_feodo_records

    first = ingest_feodo_records(
        session, [_feodo_record("203.0.113.60", "2026-01-01T00:00:00", "Emotet")]
    )
    second = ingest_feodo_records(
        session, [_feodo_record("203.0.113.60", "2026-06-01T00:00:00", "QakBot")]
    )
    # Same campaign re-ingested is still deduped.
    third = ingest_feodo_records(
        session, [_feodo_record("203.0.113.60", "2026-06-01T00:00:00", "QakBot")]
    )
    assert len(first) == 1 and len(second) == 1 and third == []


def test_hub_rejects_subscribers_past_cap() -> None:
    from app.services.live_feed import MAX_SUBSCRIBERS, EventHub

    hub = EventHub()
    queues = [hub.subscribe() for _ in range(MAX_SUBSCRIBERS)]
    assert all(q is not None for q in queues)
    assert hub.subscribe() is None
    for queue in queues:
        hub.unsubscribe(queue)


def test_poll_loop_retries_ips_past_per_poll_cap(monkeypatch) -> None:
    """IPs beyond MAX_NEW_PER_FEED_PER_POLL are ingested on the next poll."""
    import asyncio
    from types import SimpleNamespace

    from app.services import live_feed

    ips = [f"203.0.{i // 256}.{i % 256}" for i in range(250)]
    batches: list[list[str]] = []

    def fake_fetch(url: str) -> str:
        return "\n".join(ips) if "cinsscore" in url else ""

    def fake_ingest(feed, batch, geo, overlap, scores):  # noqa: ANN001
        if feed[0] == "cins-score":
            batches.append(list(batch))
        return []

    sleep_calls = {"n": 0}

    async def fake_sleep(_seconds: float) -> None:
        sleep_calls["n"] += 1
        if sleep_calls["n"] >= 2:
            raise asyncio.CancelledError

    async def fake_scores(_ips, _settings):  # noqa: ANN001
        return {}

    monkeypatch.setattr(live_feed, "_fetch", fake_fetch)
    monkeypatch.setattr(live_feed, "fetch_geo", lambda _ips, _key=None: {})
    monkeypatch.setattr(live_feed, "_scores_for", fake_scores)
    monkeypatch.setattr(live_feed, "_filter_with_session", lambda _feed, ips: ips)
    monkeypatch.setattr(live_feed, "_filter_feodo_with_session", lambda records: records)
    monkeypatch.setattr(live_feed, "_ingest_with_session", fake_ingest)
    monkeypatch.setattr(live_feed, "_ingest_feodo_with_session", lambda *a: [])
    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    settings = SimpleNamespace(
        abuseipdb_api_key=None, ip_api_pro_key=None, live_feed_poll_seconds=0
    )
    try:
        asyncio.run(live_feed.poll_live_feeds(settings))  # type: ignore[arg-type]
    except asyncio.CancelledError:
        pass

    ingested = [ip for batch in batches for ip in batch]
    assert len(batches) == 2
    assert set(ingested) == set(ips)
    assert len(ingested) == 250


def test_poll_loop_ingests_new_feeds_under_own_source_ids(monkeypatch) -> None:
    """New FEEDS entries flow fetch->filter->ingest and appear in health."""
    import asyncio
    from types import SimpleNamespace

    from app.services import live_feed
    from app.services.live_feed import feed_health_snapshot

    by_url = {
        "emergingthreats.net": "198.51.100.11\n198.51.100.12\n",
        "firehol.org": "# ciarmy\n203.0.113.21\n",
        "blocklist.de": "192.0.2.31\n",
    }
    captured: dict[str, list[str]] = {}

    def fake_fetch(url: str) -> str:
        for marker, body in by_url.items():
            if marker in url:
                return body
        return ""

    def fake_ingest(feed, batch, geo, overlap, scores):  # noqa: ANN001
        captured[feed[0]] = list(batch)
        return []

    async def fake_sleep(_seconds: float) -> None:
        raise asyncio.CancelledError

    async def fake_scores(_ips, _settings):  # noqa: ANN001
        return {}

    monkeypatch.setattr(live_feed, "_fetch", fake_fetch)
    monkeypatch.setattr(live_feed, "fetch_geo", lambda _ips, _key=None: {})
    monkeypatch.setattr(live_feed, "_scores_for", fake_scores)
    monkeypatch.setattr(live_feed, "_filter_with_session", lambda _feed, ips: ips)
    monkeypatch.setattr(live_feed, "_filter_feodo_with_session", lambda records: records)
    monkeypatch.setattr(live_feed, "_ingest_with_session", fake_ingest)
    monkeypatch.setattr(live_feed, "_ingest_feodo_with_session", lambda *a: [])
    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    settings = SimpleNamespace(
        abuseipdb_api_key=None, ip_api_pro_key=None, live_feed_poll_seconds=0
    )
    try:
        asyncio.run(live_feed.poll_live_feeds(settings))  # type: ignore[arg-type]
    except asyncio.CancelledError:
        pass

    assert captured["emerging-threats-compromised"] == ["198.51.100.11", "198.51.100.12"]
    assert captured["firehol-ciarmy"] == ["203.0.113.21"]
    assert captured["blocklist-de"] == ["192.0.2.31"]
    health_ids = {row["source_id"] for row in feed_health_snapshot()}
    assert {feed[0] for feed in FEEDS} | {FEODO_FEED[0]} <= health_ids


def test_feeds_health_endpoint(client) -> None:
    response = client.get("/api/v1/feeds/health")
    assert response.status_code == 200
    ids = {feed["source_id"] for feed in response.json()["feeds"]}
    assert {
        "cins-score",
        "tor-exit-nodes",
        "feodo-tracker",
        "emerging-threats-compromised",
        "firehol-ciarmy",
        "blocklist-de",
    } <= ids


def test_fetch_geo_chunks_batches_at_ip_api_limit(monkeypatch) -> None:
    """ip-api free batch accepts at most 100 IPs per request."""
    import json as json_module
    import urllib.request

    bodies: list[list[str]] = []

    class FakeResponse:
        def __init__(self, ips: list[str]) -> None:
            self._body = json_module.dumps(
                [
                    {"status": "success", "query": ip, "lat": 1.0, "lon": 2.0}
                    for ip in ips
                ]
            ).encode()

        def read(self, _cap: int = -1) -> bytes:
            return self._body

        def __enter__(self) -> "FakeResponse":
            return self

        def __exit__(self, *exc: object) -> None:
            return None

    def fake_urlopen(request, timeout: float = 0) -> FakeResponse:
        ips = json_module.loads(request.data.decode())
        bodies.append(ips)
        return FakeResponse(ips)

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    ips = [f"203.0.{i // 256}.{i % 256}" for i in range(150)]

    geo = fetch_geo(ips)

    assert len(bodies) == 2
    assert all(len(batch) <= 100 for batch in bodies)
    assert set(geo) == set(ips)


def test_filter_unseen_excludes_ips_and_records_already_ingested(
    session: Session,
) -> None:
    """Poll-time pre-filter: enrichment must not be paid for known records."""
    assert len(ingest_ips(session, FEEDS[0], ["203.0.113.9"])) == 1
    assert filter_unseen_ips(session, FEEDS[0], ["203.0.113.9", "203.0.113.10"]) == [
        "203.0.113.10"
    ]

    from app.services.live_feed import parse_feodo_csv

    records = parse_feodo_csv(
        "dst_ip,dst_port,first_seen_utc,last_online,c2_status,malware\n"
        "203.0.113.20,443,2026-01-01 00:00:00,2026-01-02,online,Emotet\n"
        "203.0.113.21,443,2026-01-01 00:00:00,2026-01-02,online,Emotet\n"
    )
    assert len(ingest_feodo_records(session, records[:1])) == 1
    assert [r["ip"] for r in filter_unseen_feodo_records(session, records)] == [
        "203.0.113.21"
    ]
    assert FEODO_FEED[0] == "feodo-tracker"


def test_ingest_batch_commits_once_and_survives_rollback(session: Session) -> None:
    """commit=False batches flush per record but commit once at the end."""
    from unittest.mock import patch

    ingest_ips(session, FEEDS[0], ["203.0.113.9"])  # pre-create source
    new_ips = ["203.0.113.10", "203.0.113.11", "203.0.113.12"]
    with patch.object(session, "commit", wraps=session.commit) as spy:
        created = ingest_ips(session, FEEDS[0], new_ips)
    assert len(created) == 3
    assert spy.call_count == 1
    session.rollback()
    assert session.scalar(select(func.count(ThreatEvent.event_id))) == 4


def test_fetch_geo_uses_https_pro_endpoint_when_key_set(monkeypatch) -> None:
    import urllib.request

    urls: list[str] = []

    class FakeResponse:
        def read(self, _cap: int = -1) -> bytes:
            return b'[{"status":"success","query":"203.0.113.1","lat":1.0,"lon":2.0}]'

        def __enter__(self) -> "FakeResponse":
            return self

        def __exit__(self, *exc: object) -> None:
            return None

    def fake_urlopen(request, timeout: float = 0) -> FakeResponse:
        urls.append(request.full_url)
        return FakeResponse()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    fetch_geo(["203.0.113.1"], api_key="k-test")
    assert urls[0].startswith("https://pro.ip-api.com/batch")
    assert "key=k-test" in urls[0]

    urls.clear()
    fetch_geo(["203.0.113.1"])
    assert urls[0].startswith("http://ip-api.com/batch")


def test_stream_endpoint_connects(client) -> None:
    with client.stream("GET", "/api/v1/events/stream") as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        first = next(response.iter_lines())
        assert first == ": connected"
