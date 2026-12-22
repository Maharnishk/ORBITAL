"""Live-feed health endpoint."""

from fastapi import APIRouter

from app.services.live_feed import feed_health_snapshot

router = APIRouter(tags=["feeds"])


@router.get(
    "/feeds/health",
    summary="Live feed poll status",
    description="Per-feed last poll time, fetched/created counts, and status.",
)
def feeds_health() -> dict:
    return {"feeds": feed_health_snapshot()}
