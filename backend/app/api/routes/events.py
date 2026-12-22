"""Event list, live stream, and detail endpoints."""

import asyncio
import json
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy.orm import Session

from app.api.deps import get_event_filters
from app.core.errors import api_error
from app.db.session import get_db
from app.models.enums import SortOrder
from app.schemas.event import EventOut, EventPage
from app.services import events as events_service
from app.services.events import EventFilters
from app.services.live_feed import event_hub

router = APIRouter(prefix="/events", tags=["events"])


@router.get(
    "",
    response_model=EventPage,
    summary="List threat events",
    description=(
        "Filterable, deterministically sorted event list. Filters use repeated "
        "query parameters (for example `severity=high&severity=critical`). "
        "`start_time`/`end_time` are inclusive UTC bounds on `event_timestamp`. "
        "Unknown filter values are rejected with a structured 422 response."
    ),
)
def list_events(
    db: Annotated[Session, Depends(get_db)],
    filters: Annotated[EventFilters, Depends(get_event_filters)],
    page: Annotated[
        int, Query(ge=1, le=1_000, description="1-based page number (max 1000).")
    ] = 1,
    page_size: Annotated[
        int, Query(ge=1, le=100, description="Page size (1-100).")
    ] = 50,
    sort: Annotated[SortOrder, Query(description="Deterministic sort order.")] = (
        SortOrder.newest
    ),
) -> EventPage:
    return events_service.list_events(db, filters, page=page, page_size=page_size, sort=sort)


@router.get(
    "/stream",
    summary="Stream newly ingested events (SSE)",
    description=(
        "Server-sent events: each `new-event` message carries one created "
        "event (same shape as GET /events/{event_id}). Emitted when the "
        "live-feed poller ingests new records."
    ),
)
async def stream_events() -> StreamingResponse:
    queue = event_hub.subscribe()
    if queue is None:
        return JSONResponse(
            {
                "error": {
                    "code": "service_unavailable",
                    "message": "Too many stream subscribers. Try again later.",
                }
            },
            status_code=503,
        )

    async def generate():
        try:
            yield ": connected\n\n"
            while True:
                try:
                    payload = await asyncio.wait_for(queue.get(), timeout=15)
                except TimeoutError:
                    yield ": heartbeat\n\n"
                    continue
                yield f"event: new-event\ndata: {json.dumps(payload)}\n\n"
        finally:
            event_hub.unsubscribe(queue)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.get(
    "/{event_id}",
    response_model=EventOut,
    summary="Get one threat event",
    responses={404: {"description": "Event not found"}},
)
def get_event(
    event_id: str,
    db: Annotated[Session, Depends(get_db)],
) -> EventOut:
    event = events_service.get_event(db, event_id)
    if event is None:
        raise api_error(404, "event_not_found", "No event with that id.")
    return event
