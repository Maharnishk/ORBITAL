"""Live ingestion from public threat feeds, pushed over SSE.

Feeds: plain-IPv4 lists (CINSScore, Tor exit list, Emerging Threats
compromised IPs, Firehol CI Army ipset, Blocklist.de all-drone list) and the
abuse.ch Feodo Tracker C2 blocklist (CSV with malware/port/status). Records go through
the normal validated ingestion path; new IPs are best-effort enriched
with coordinates/ASN (ip-api batch) and, when ABUSEIPDB_API_KEY is set,
AbuseIPDB confidence scores that drive severity. Feed rows carry no
geolocation of their own: enrichment is what puts live events on the
globe, and when it is unavailable events simply have no location.
"""

import asyncio
import csv
import hashlib
import io
import ipaddress
import json
import logging
import re
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, time, timezone
from typing import Any

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.core.config import Settings
from app.db.session import SessionLocal
from app.models.enums import (
    DataOrigin,
    EventCategory,
    IndicatorType,
    Severity,
    SourceKind,
)
from app.models.event import ThreatEvent
from app.models.source import Source
from app.schemas.common import GeoLocation
from app.schemas.ingestion import EventIngest
from app.services.events import to_event_out
from app.services.ingestion import FutureEventError, IngestionService

logger = logging.getLogger(__name__)

# (source_id, display name, url, category, description)
FEEDS: tuple[tuple[str, str, str, EventCategory, str], ...] = (
    (
        "cins-score",
        "CINSScore Blocklist",
        "https://cinsscore.com/list/ci-badguys.txt",
        EventCategory.scanning,
        "IP reported by CINSScore as malicious (attack/scanning sources).",
    ),
    (
        "tor-exit-nodes",
        "Tor Exit Nodes",
        "https://check.torproject.org/torbulkexitlist",
        EventCategory.scanning,
        "Tor exit node IP observed in the Tor bulk exit list.",
    ),
    (
        "emerging-threats-compromised",
        "Emerging Threats Compromised IPs",
        "https://rules.emergingthreats.net/blockrules/compromised-ips.txt",
        EventCategory.scanning,
        "IP on the Emerging Threats compromised-IPs blockrule list.",
    ),
    (
        "firehol-ciarmy",
        "Firehol CI Army",
        "https://iplists.firehol.org/files/ciarmy.ipset",
        EventCategory.scanning,
        "IP in the Firehol CI Army ipset (sources attacking servers monitored by CI Army).",
    ),
    (
        "blocklist-de",
        "Blocklist.de All Drone IPs",
        "https://lists.blocklist.de/lists/all.txt",
        EventCategory.scanning,
        "IP on the Blocklist.de all-drone list (mail/server attackers reported by fail2ban-style sensors).",
    ),
)

FEODO_FEED = (
    "feodo-tracker",
    "Feodo Tracker (abuse.ch)",
    "https://feodotracker.abuse.ch/downloads/ipblocklist.csv",
    EventCategory.malware_c2,
    "Botnet command-and-control IP from the abuse.ch Feodo Tracker blocklist.",
)

MAX_NEW_PER_FEED_PER_POLL = 200
MAX_FEED_BYTES = 10 * 1024 * 1024
MAX_SUBSCRIBERS = 500
_ASN_RE = re.compile(r"^AS[0-9]{1,10}$")


class EventHub:
    """In-process fan-out: one queue per connected SSE client.

    shortcut: in-process pub/sub, <when to upgrade>: Redis/pub-sub once the
    API runs as more than one instance (events ingested by one instance
    would not reach clients connected to another).
    """

    def __init__(self) -> None:
        self._subscribers: set[asyncio.Queue[dict[str, Any]]] = set()

    def subscribe(self) -> asyncio.Queue[dict[str, Any]] | None:
        if len(self._subscribers) >= MAX_SUBSCRIBERS:
            return None
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=256)
        self._subscribers.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue[dict[str, Any]]) -> None:
        self._subscribers.discard(queue)

    def publish(self, payload: dict[str, Any]) -> None:
        for queue in tuple(self._subscribers):
            try:
                queue.put_nowait(payload)
            except asyncio.QueueFull:
                pass  # Slow client: drop instead of stalling ingestion.


event_hub = EventHub()

# Per-feed poll status for GET /api/v1/feeds/health.
FEED_HEALTH: dict[str, dict[str, Any]] = {}


def _health_update(source_id: str, **updates: Any) -> None:
    state = FEED_HEALTH.setdefault(
        source_id,
        {
            "source_id": source_id,
            "status": "never_polled",
            "last_poll_at": None,
            "last_fetched": 0,
            "last_created": 0,
            "total_created": 0,
        },
    )
    state.update(updates)
    state["last_poll_at"] = datetime.now(timezone.utc).isoformat()


def feed_health_snapshot() -> list[dict[str, Any]]:
    names = {feed[0]: feed[1] for feed in (*FEEDS, FEODO_FEED)}
    snapshot = []
    for source_id, name in names.items():
        state = FEED_HEALTH.get(source_id)
        snapshot.append(
            {
                "source_id": source_id,
                "name": name,
                "status": state["status"] if state else "never_polled",
                "last_poll_at": state["last_poll_at"] if state else None,
                "last_fetched": state["last_fetched"] if state else 0,
                "last_created": state["last_created"] if state else 0,
                "total_created": state["total_created"] if state else 0,
            }
        )
    return snapshot


def parse_ip_list(text: str) -> list[str]:
    ips: list[str] = []
    seen: set[str] = set()
    for line in text.splitlines():
        candidate = line.strip().split()[0] if line.strip() else ""
        try:
            ip = str(ipaddress.IPv4Address(candidate))
        except ipaddress.AddressValueError:
            continue
        if ip not in seen:
            seen.add(ip)
            ips.append(ip)
    return ips


def parse_feodo_csv(text: str) -> list[dict[str, Any]]:
    """Parse the Feodo CSV export (comment lines start with '#')."""
    body = "\n".join(line for line in text.splitlines() if not line.startswith("#"))
    records: list[dict[str, Any]] = []
    for row in csv.DictReader(io.StringIO(body)):
        ip = (row.get("dst_ip") or "").strip()
        first_seen_raw = (row.get("first_seen_utc") or "").strip()
        try:
            ipaddress.IPv4Address(ip)
            first_seen = datetime.strptime(first_seen_raw, "%Y-%m-%d %H:%M:%S").replace(
                tzinfo=timezone.utc
            )
        except (ipaddress.AddressValueError, ValueError):
            continue
        last_online_raw = (row.get("last_online") or "").strip()
        last_seen = None
        try:
            last_seen = datetime.combine(
                datetime.strptime(last_online_raw, "%Y-%m-%d").date(),
                time.min,
                tzinfo=timezone.utc,
            )
        except ValueError:
            pass
        try:
            port = int(row.get("dst_port") or "")
            if not 0 <= port <= 65535:
                port = None
        except ValueError:
            port = None
        records.append(
            {
                "ip": ip,
                "port": port,
                "first_seen": first_seen,
                "last_seen": last_seen,
                "status": (row.get("c2_status") or "").strip().lower(),
                "malware": (row.get("malware") or "unknown").strip() or "unknown",
            }
        )
    return records


class _SameHostHttpsRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Follow redirects only to the same host over https.

    Feed URLs are hardcoded, but a compromised feed origin must not be able
    to bounce the server at internal/metadata addresses.
    """

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001, ANN202
        target = urllib.parse.urlparse(newurl)
        origin = urllib.parse.urlparse(req.full_url)
        if target.hostname != origin.hostname or target.scheme != "https":
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _read_capped(response: Any, cap: int = MAX_FEED_BYTES) -> bytes:
    data = response.read(cap + 1)
    if len(data) > cap:
        raise ValueError("feed response exceeds size cap")
    return data


def _fetch(url: str) -> str:
    request = urllib.request.Request(url, headers={"User-Agent": "ORBITAL-live-feed/1.0"})
    opener = urllib.request.build_opener(_SameHostHttpsRedirectHandler())
    with opener.open(request, timeout=20) as response:
        return _read_capped(response).decode("utf-8", errors="replace")


# ip-api free batch endpoint: at most 100 IPs per request.
_GEO_BATCH_SIZE = 100


def fetch_geo(ips: list[str], api_key: str | None = None) -> dict[str, dict[str, Any]]:
    """Best-effort ip-api batch geolocation + ASN. {} on any failure.

    The free endpoint is HTTP-only; with a pro key (Settings.ip_api_pro_key)
    the same call goes over HTTPS. Geo results are display-only: they never
    drive severity or confidence, which come from scores/feed overlap.
    """
    geo_url = (
        f"https://pro.ip-api.com/batch?key={urllib.parse.quote(api_key, safe='')}"
        if api_key
        else "http://ip-api.com/batch"
    )
    geo_url += "?fields=status,message,query,country,countryCode,city,lat,lon,as"
    geo: dict[str, dict[str, Any]] = {}
    for start in range(0, len(ips), _GEO_BATCH_SIZE):
        chunk = ips[start : start + _GEO_BATCH_SIZE]
        try:
            body = json.dumps(chunk).encode()
            request = urllib.request.Request(
                geo_url,
                data=body,
                headers={"Content-Type": "application/json", "User-Agent": "ORBITAL-live-feed/1.0"},
                method="POST",
            )
            with urllib.request.urlopen(request, timeout=30) as response:
                rows = json.loads(_read_capped(response).decode("utf-8", errors="replace"))
        except Exception:
            continue  # One failed chunk must not lose the others.
        if not isinstance(rows, list):
            continue
        for row in rows or []:
            if isinstance(row, dict) and row.get("status") == "success" and row.get("query"):
                geo[row["query"]] = row
    return geo


def score_to_severity(score: int) -> Severity:
    if score >= 80:
        return Severity.high
    if score >= 50:
        return Severity.medium
    if score >= 25:
        return Severity.low
    return Severity.info


def _fetch_abuse_one(ip: str, api_key: str) -> tuple[str, int | None, bool]:
    """(ip, score, rate_limited) for one AbuseIPDB lookup."""
    try:
        request = urllib.request.Request(
            f"https://api.abuseipdb.com/api/v2/check?ipAddress={ip}&maxAgeInDays=90",
            headers={"Key": api_key, "Accept": "application/json"},
        )
        with urllib.request.urlopen(request, timeout=15) as response:
            data = json.loads(_read_capped(response, 1024 * 1024).decode("utf-8", errors="replace"))
        return ip, int(data["data"]["abuseConfidenceScore"]), False
    except urllib.error.HTTPError as exc:
        return ip, None, exc.code == 429
    except Exception:
        return ip, None, False


def fetch_abuse_scores(ips: list[str], api_key: str) -> dict[str, int]:
    """AbuseIPDB confidence per IP, bounded concurrency; stops on HTTP 429."""
    scores: dict[str, int] = {}
    if not ips:
        return scores
    with ThreadPoolExecutor(max_workers=10) as pool:
        futures = {pool.submit(_fetch_abuse_one, ip, api_key): ip for ip in ips}
        for future in as_completed(futures):
            ip, score, rate_limited = future.result()
            if score is not None:
                scores[ip] = score
            if rate_limited:
                for pending in futures:
                    pending.cancel()
                break
    return scores


def _geo_location(row: dict[str, Any] | None) -> GeoLocation | None:
    if not row:
        return None
    try:
        label = ", ".join(part for part in (row.get("city"), row.get("country")) if part)
        code = str(row.get("countryCode") or "")
        return GeoLocation(
            latitude=float(row["lat"]),
            longitude=float(row["lon"]),
            label=label or None,
            country_code=code if len(code) == 2 else None,
            location_source="resolved",
        )
    except (KeyError, TypeError, ValueError):
        return None


def _asn(row: dict[str, Any] | None) -> str | None:
    if not row:
        return None
    token = str(row.get("as") or "").split()[0].upper() if str(row.get("as") or "").split() else ""
    return token if _ASN_RE.fullmatch(token) else None


def _live_event_id(source_id: str, ip: str) -> str:
    return f"live-{hashlib.sha256(f'{source_id}:{ip}'.encode()).hexdigest()[:16]}"


def _feodo_event_id(ip: str, first_seen: datetime) -> str:
    return "live-feodo-" + hashlib.sha256(
        f"{ip}:{first_seen.isoformat()}".encode()
    ).hexdigest()[:16]


def filter_unseen_ips(
    db: Session, feed: tuple[str, str, str, EventCategory, str], ips: list[str]
) -> list[str]:
    """IPs with no record for this feed yet (by event_id or source_reference).

    Runs before enrichment so restarts don't pay geo/AbuseIPDB lookups for
    IPs the database already holds.
    """
    if not ips:
        return []
    source_id = feed[0]
    known_refs = set(
        db.scalars(
            select(ThreatEvent.source_reference).where(
                ThreatEvent.source_id == source_id,
                ThreatEvent.source_reference.in_(ips),
            )
        )
    )
    known_ids = set(
        db.scalars(
            select(ThreatEvent.event_id).where(
                ThreatEvent.event_id.in_([_live_event_id(source_id, ip) for ip in ips])
            )
        )
    )
    return [
        ip
        for ip in ips
        if ip not in known_refs and _live_event_id(source_id, ip) not in known_ids
    ]


def filter_unseen_feodo_records(
    db: Session, records: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Feodo records with no stored event yet (by event_id or source_reference)."""
    if not records:
        return []
    refs = [f"{r['ip']}:{r['first_seen'].isoformat()}" for r in records]
    known_refs = set(
        db.scalars(
            select(ThreatEvent.source_reference).where(
                ThreatEvent.source_id == FEODO_FEED[0],
                ThreatEvent.source_reference.in_(refs),
            )
        )
    )
    known_ids = set(
        db.scalars(
            select(ThreatEvent.event_id).where(
                ThreatEvent.event_id.in_(
                    [_feodo_event_id(r["ip"], r["first_seen"]) for r in records]
                )
            )
        )
    )
    return [
        r
        for r, ref in zip(records, refs, strict=True)
        if ref not in known_refs
        and _feodo_event_id(r["ip"], r["first_seen"]) not in known_ids
    ]


def _filter_with_session(feed, ips):  # noqa: ANN001, ANN202
    with SessionLocal() as db:
        return filter_unseen_ips(db, feed, ips)


def _filter_feodo_with_session(records):  # noqa: ANN001, ANN202
    with SessionLocal() as db:
        return filter_unseen_feodo_records(db, records)


def _ensure_source(db: Session, source_id: str, name: str, url: str) -> None:
    if db.get(Source, source_id) is None:
        db.add(
            Source(
                id=source_id,
                name=name,
                kind=SourceKind.osint,
                reliability="B",
                trust_score=None,
                url=url,
            )
        )
        try:
            db.commit()
        except IntegrityError:
            # Another worker created the source first; its row stands.
            db.rollback()


def _created_event(db: Session, event_id: str) -> dict[str, Any] | None:
    event = db.scalar(
        select(ThreatEvent)
        .where(ThreatEvent.event_id == event_id)
        .options(selectinload(ThreatEvent.source))
    )
    return to_event_out(event).model_dump(mode="json") if event is not None else None


def ingest_ips(
    db: Session,
    feed: tuple[str, str, str, EventCategory, str],
    ips: list[str],
    geo_by_ip: dict[str, dict[str, Any]] | None = None,
    scores: dict[str, int] | None = None,
    overlap_ips: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Ingest IPs not already recorded for this feed; return created events."""
    geo_by_ip = geo_by_ip or {}
    scores = scores or {}
    overlap_ips = overlap_ips or set()
    source_id, name, url, category, description = feed
    _ensure_source(db, source_id, name, url)
    now = datetime.now(timezone.utc)
    service = IngestionService(db, clock=lambda: now)
    created: list[dict[str, Any]] = []
    for ip in ips:
        event_id = _live_event_id(source_id, ip)
        tags = ["live-feed"]
        if ip in overlap_ips:
            tags.append("multi-feed")
        score = scores.get(ip)
        severity = score_to_severity(score) if score is not None else (
            Severity.low if ip in overlap_ips else Severity.info
        )
        try:
            result = service.ingest(
                EventIngest(
                    event_id=event_id,
                    title=f"Live feed IP ({name})",
                    description=description,
                    indicator=ip,
                    indicator_type=IndicatorType.ipv4,
                    category=category,
                    severity=severity,
                    source_id=source_id,
                    source_reference=ip,
                    source_url=url,
                    event_timestamp=now,
                    confidence=score,
                    asn=_asn(geo_by_ip.get(ip)),
                    location=_geo_location(geo_by_ip.get(ip)),
                    tags=tags,
                    data_origin=DataOrigin.public_intel,
                ),
                commit=False,
            )
        except (ValidationError, FutureEventError):
            logger.warning("Skipping invalid live IP ip=%s", ip)
            continue
        if result.status.value != "created":
            continue
        payload = _created_event(db, result.event_id)
        if payload is not None:
            created.append(payload)
    db.commit()  # One commit for the whole batch (per-record flushes above).
    return created


def ingest_feodo_records(
    db: Session,
    records: list[dict[str, Any]],
    geo_by_ip: dict[str, dict[str, Any]] | None = None,
    scores: dict[str, int] | None = None,
) -> list[dict[str, Any]]:
    geo_by_ip = geo_by_ip or {}
    scores = scores or {}
    source_id, name, url, _, description = FEODO_FEED
    _ensure_source(db, source_id, name, url)
    now = datetime.now(timezone.utc)
    service = IngestionService(db, clock=lambda: now)
    created: list[dict[str, Any]] = []
    for record in records:
        ip = record["ip"]
        first_seen: datetime = record["first_seen"]
        event_id = _feodo_event_id(ip, first_seen)
        score = scores.get(ip)
        severity = score_to_severity(score) if score is not None else (
            Severity.high if record["status"] == "online" else Severity.medium
        )
        malware_tag = re.sub(r"[^a-z0-9]+", "-", record["malware"].lower()).strip("-")[:64]
        malware_label = record["malware"][:60]
        last_seen = record["last_seen"]
        if last_seen is not None and last_seen < first_seen:
            last_seen = None
        try:
            result = service.ingest(
                EventIngest(
                    event_id=event_id,
                    title=f"Feodo botnet C2 ({malware_label})",
                    description=(
                        f"{description} Malware: {malware_label}; "
                        f"C2 status: {record['status'] or 'unknown'}."
                    ),
                    indicator=ip,
                    indicator_type=IndicatorType.ipv4,
                    category=EventCategory.malware_c2,
                    severity=severity,
                    source_id=source_id,
                    # Per-campaign reference: the same IP in a later campaign
                    # (new first_seen) is a new event, matching the event_id.
                    source_reference=f"{ip}:{first_seen.isoformat()}",
                    source_url=url,
                    event_timestamp=first_seen,
                    first_seen=first_seen,
                    last_seen=last_seen,
                    confidence=score,
                    asn=_asn(geo_by_ip.get(ip)),
                    port=record["port"],
                    location=_geo_location(geo_by_ip.get(ip)),
                    tags=["live-feed", malware_tag] if malware_tag else ["live-feed"],
                    data_origin=DataOrigin.public_intel,
                ),
                commit=False,
            )
        except (ValidationError, FutureEventError):
            # One bad feed record must not abort the rest of the batch.
            logger.warning("Skipping invalid Feodo record ip=%s", ip)
            continue
        if result.status.value != "created":
            continue
        payload = _created_event(db, result.event_id)
        if payload is not None:
            created.append(payload)
    db.commit()  # One commit for the whole batch (per-record flushes above).
    return created


def _ingest_with_session(feed, ips, geo_by_ip, overlap_ips, scores):
    with SessionLocal() as db:
        return ingest_ips(db, feed, ips, geo_by_ip, scores, overlap_ips)


def _ingest_feodo_with_session(records, geo_by_ip, scores):
    with SessionLocal() as db:
        return ingest_feodo_records(db, records, geo_by_ip, scores)


async def _scores_for(ips: list[str], settings: Settings) -> dict[str, int]:
    if not settings.abuseipdb_api_key:
        return {}
    return await asyncio.to_thread(fetch_abuse_scores, ips, settings.abuseipdb_api_key)


async def poll_live_feeds(settings: Settings) -> None:
    """Poll feeds forever, publishing newly created events to the hub."""
    seen: dict[str, set[str]] = {feed[0]: set() for feed in FEEDS}
    feodo_seen: set[str] = set()
    while True:
        fetched: dict[str, list[str]] = {}
        for feed in FEEDS:
            source_id, _, url, _, _ = feed
            try:
                text = await asyncio.to_thread(_fetch, url)
            except Exception as exc:  # Feed/network failure must not kill the loop.
                logger.warning("Live feed fetch failed feed=%s exc_type=%s", source_id, type(exc).__name__)
                _health_update(source_id, status="error", last_fetched=0, last_created=0)
                continue
            ips = parse_ip_list(text)
            fetched[source_id] = ips
            _health_update(source_id, status="ok", last_fetched=len(ips))

        overlap: set[str] = set()
        if len(fetched) == len(FEEDS):
            overlap = set.intersection(*(set(ips) for ips in fetched.values()))

        for feed in FEEDS:
            source_id = feed[0]
            if source_id not in fetched:
                continue
            ips = [ip for ip in fetched[source_id] if ip not in seen[source_id]]
            # Mark seen only after a successful ingest (below) and only for
            # the attempted batch: IPs past the per-poll cap, or in a batch
            # lost to a transient failure, must be retried next poll.
            batch = ips[:MAX_NEW_PER_FEED_PER_POLL]
            if not batch:
                _health_update(source_id, status="ok", last_created=0)
                continue
            try:
                # Skip enrichment for IPs already stored (e.g. after a restart
                # cleared the in-memory seen set); they will never be created.
                unknown = await asyncio.to_thread(_filter_with_session, feed, batch)
                if not unknown:
                    seen[source_id].update(batch)
                    _health_update(source_id, status="ok", last_created=0)
                    continue
                geo = await asyncio.to_thread(fetch_geo, unknown, settings.ip_api_pro_key)
                scores = await _scores_for(unknown, settings)
                created = await asyncio.to_thread(
                    _ingest_with_session, feed, unknown, geo, overlap, scores
                )
            except Exception as exc:
                logger.warning("Live feed ingest failed feed=%s exc_type=%s", source_id, type(exc).__name__)
                _health_update(source_id, status="error", last_created=0)
                continue
            seen[source_id].intersection_update(fetched[source_id])
            seen[source_id].update(batch)
            _health_update(
                source_id,
                status="ok",
                last_created=len(created),
                total_created=FEED_HEALTH[source_id]["total_created"] + len(created),
            )
            for payload in created:
                event_hub.publish(payload)

        # Feodo (CSV with malware/port/status).
        try:
            text = await asyncio.to_thread(_fetch, FEODO_FEED[2])
            records = parse_feodo_csv(text)
            _health_update(FEODO_FEED[0], status="ok", last_fetched=len(records))
            fresh = [
                r for r in records
                if f"{r['ip']}:{r['first_seen'].isoformat()}" not in feodo_seen
            ]
            batch = fresh[:MAX_NEW_PER_FEED_PER_POLL]
            if batch:
                unknown = await asyncio.to_thread(_filter_feodo_with_session, batch)
                created: list[dict[str, Any]] = []
                if unknown:
                    geo = await asyncio.to_thread(
                        fetch_geo, [r["ip"] for r in unknown], settings.ip_api_pro_key
                    )
                    scores = await _scores_for([r["ip"] for r in unknown], settings)
                    created = await asyncio.to_thread(
                        _ingest_feodo_with_session, unknown, geo, scores
                    )
                # Mark seen only after success, only for the attempted batch.
                feodo_seen.intersection_update(
                    f"{r['ip']}:{r['first_seen'].isoformat()}" for r in records
                )
                feodo_seen.update(
                    f"{r['ip']}:{r['first_seen'].isoformat()}" for r in batch
                )
                _health_update(
                    FEODO_FEED[0],
                    status="ok",
                    last_created=len(created),
                    total_created=FEED_HEALTH[FEODO_FEED[0]]["total_created"] + len(created),
                )
                for payload in created:
                    event_hub.publish(payload)
            else:
                _health_update(FEODO_FEED[0], status="ok", last_created=0)
        except Exception as exc:
            logger.warning("Feodo feed failed exc_type=%s", type(exc).__name__)
            _health_update(FEODO_FEED[0], status="error", last_fetched=0, last_created=0)

        await asyncio.sleep(settings.live_feed_poll_seconds)
