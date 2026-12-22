"""Live-feed parser, ingestion, and SSE stream tests (no network)."""

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.event import ThreatEvent
from app.services.live_feed import FEEDS, event_hub, ingest_ips, parse_ip_list


def test_parse_ip_list_keeps_valid_unique_ipv4_only() -> None:
    text = "# comment\n203.0.113.1\nnot-an-ip\n203.0.113.1\n\n198.51.100.7 extra\n256.1.1.1\n"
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
    monkeypatch.setattr(live_feed, "fetch_geo", lambda _ips: {})
    monkeypatch.setattr(live_feed, "_scores_for", fake_scores)
    monkeypatch.setattr(live_feed, "_ingest_with_session", fake_ingest)
    monkeypatch.setattr(live_feed, "_ingest_feodo_with_session", lambda *a: [])
    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    settings = SimpleNamespace(abuseipdb_api_key=None, live_feed_poll_seconds=0)
    try:
        asyncio.run(live_feed.poll_live_feeds(settings))  # type: ignore[arg-type]
    except asyncio.CancelledError:
        pass

    ingested = [ip for batch in batches for ip in batch]
    assert len(batches) == 2
    assert set(ingested) == set(ips)
    assert len(ingested) == 250


def test_feeds_health_endpoint(client) -> None:
    response = client.get("/api/v1/feeds/health")
    assert response.status_code == 200
    ids = {feed["source_id"] for feed in response.json()["feeds"]}
    assert {"cins-score", "tor-exit-nodes", "feodo-tracker"} <= ids


def test_stream_endpoint_connects(client) -> None:
    with client.stream("GET", "/api/v1/events/stream") as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        first = next(response.iter_lines())
        assert first == ": connected"
