"""Source-agnostic ingestion.

The service validates a Pydantic record, normalizes it, rejects future or
unknown-source records, and deduplicates by stable event ID, fingerprint, or
source reference. Existing records are never overwritten by a duplicate.
"""

from collections.abc import Callable, Mapping
from datetime import datetime, timedelta, timezone
from typing import Any

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.normalization import compute_fingerprint
from app.models.event import ThreatEvent
from app.models.source import Source
from app.schemas.common import GeoLocation
from app.schemas.ingestion import EventIngest, IngestionResult, IngestionStatus

MAX_FUTURE_SKEW = timedelta(minutes=5)


class UnknownSourceError(ValueError):
    def __init__(self, source_id: str) -> None:
        super().__init__(
            f"Unknown source_id '{source_id}'. Register the source before ingesting events."
        )
        self.source_id = source_id


class FutureEventError(ValueError):
    """Raised when an event timestamp is unreasonably far in the future."""


def _location_fields(
    location: GeoLocation | None, prefix: str = "", *, missing_source: Any = "unknown"
) -> dict[str, Any]:
    # Model column names: primary uses location_*, src/dst use bare country_code.
    country_key = f"{prefix}country_code" if prefix else "location_country_code"
    if location is None:
        return {
            f"{prefix}latitude": None,
            f"{prefix}longitude": None,
            f"{prefix}location_label": None,
            country_key: None,
            f"{prefix}location_source": missing_source,
        }
    return {
        f"{prefix}latitude": location.latitude,
        f"{prefix}longitude": location.longitude,
        f"{prefix}location_label": location.label,
        country_key: location.country_code,
        f"{prefix}location_source": location.location_source,
    }


def build_event(
    record: EventIngest,
    event_id: str,
    fingerprint: str,
    ingested_at: datetime,
) -> ThreatEvent:
    """Map a validated ingestion record to ORM fields.

    Shared by the ingestion service and the explicit simulation seed command so
    normalization and provenance mapping cannot diverge.
    """
    return ThreatEvent(
        event_id=event_id,
        fingerprint=fingerprint,
        title=record.title,
        description=record.description,
        indicator=record.indicator,
        indicator_type=record.indicator_type,
        category=record.category,
        severity=record.severity,
        source_id=record.source_id,
        source_reference=record.source_reference,
        source_url=record.source_url,
        event_timestamp=record.event_timestamp,
        ingested_at=ingested_at,
        first_seen=record.first_seen,
        last_seen=record.last_seen,
        confidence=record.confidence,
        asn=record.asn,
        port=record.port,
        protocol=record.protocol,
        tags=record.tags,
        data_origin=record.data_origin,
        verification_status=record.verification_status,
        reporter=record.reporter,
        collection_method=record.collection_method,
        source_metadata=record.source_metadata,
        **_location_fields(record.location),
        **_location_fields(record.src_location, "src_", missing_source=None),
        **_location_fields(record.dst_location, "dst_", missing_source=None),
    )


class IngestionService:
    def __init__(
        self,
        db: Session,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self.db = db
        self.clock = clock or (lambda: datetime.now(timezone.utc))

    def ingest(
        self, payload: EventIngest | Mapping[str, Any], *, commit: bool = True
    ) -> IngestionResult:
        # commit=False flushes inside a savepoint and leaves the transaction
        # open, so batch callers (live feeds) commit once for many records.
        # Re-validating even EventIngest instances keeps a single validation
        # path for adapters that pass dictionaries.
        record = EventIngest.model_validate(payload)
        now = self.clock()
        if now.tzinfo is None or now.utcoffset() is None:
            raise ValueError("ingestion clock must return a UTC-aware datetime")
        now = now.astimezone(timezone.utc)

        if record.event_timestamp > now + MAX_FUTURE_SKEW:
            raise FutureEventError(
                "event_timestamp is more than 5 minutes in the future"
            )
        if record.first_seen is not None and record.first_seen > now + MAX_FUTURE_SKEW:
            raise FutureEventError("first_seen is more than 5 minutes in the future")
        if record.last_seen is not None and record.last_seen > now + MAX_FUTURE_SKEW:
            raise FutureEventError("last_seen is more than 5 minutes in the future")

        source = self.db.get(Source, record.source_id)
        if source is None:
            raise UnknownSourceError(record.source_id)

        fingerprint = compute_fingerprint(
            record.source_id,
            record.indicator_type,
            record.indicator,
            record.event_timestamp,
        )

        existing = self._find_duplicate(record, fingerprint)
        if existing is not None:
            return IngestionResult(
                status=IngestionStatus.duplicate,
                event_id=existing.event_id,
                fingerprint=existing.fingerprint,
                message="Event already ingested; the original record was preserved.",
            )

        event_id = record.event_id or f"EVT-{fingerprint[:16].upper()}"
        event = build_event(record, event_id, fingerprint, ingested_at=now)

        try:
            with self.db.begin_nested():
                self.db.add(event)
                self.db.flush()
        except IntegrityError:
            # Savepoint rolled back; the session stays usable. A concurrent
            # insert may have won the unique fingerprint race.
            existing = self._find_duplicate(record, fingerprint)
            if existing is None:
                raise
            return IngestionResult(
                status=IngestionStatus.duplicate,
                event_id=existing.event_id,
                fingerprint=existing.fingerprint,
                message="Event already ingested; the original record was preserved.",
            )

        if commit:
            self.db.commit()
        return IngestionResult(
            status=IngestionStatus.created,
            event_id=event.event_id,
            fingerprint=fingerprint,
            message="Event validated and ingested.",
        )

    def _find_duplicate(
        self, record: EventIngest, fingerprint: str
    ) -> ThreatEvent | None:
        if record.event_id is not None:
            by_id = self.db.get(ThreatEvent, record.event_id)
            if by_id is not None:
                return by_id

        by_fingerprint = self.db.scalar(
            select(ThreatEvent).where(ThreatEvent.fingerprint == fingerprint)
        )
        if by_fingerprint is not None:
            return by_fingerprint

        if record.source_reference:
            by_reference = self.db.scalar(
                select(ThreatEvent).where(
                    ThreatEvent.source_id == record.source_id,
                    ThreatEvent.source_reference == record.source_reference,
                )
            )
            if by_reference is not None:
                return by_reference

        return None


__all__ = [
    "FutureEventError",
    "IngestionService",
    "UnknownSourceError",
    "ValidationError",
]
