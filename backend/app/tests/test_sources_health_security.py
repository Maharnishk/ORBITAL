"""Sources, health, CORS, and public error-envelope tests."""

from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.core.config import get_settings
from app.db.session import get_db
from app.main import app, create_app


def test_rate_limit_ignores_spoofed_xff_when_proxy_not_trusted(
    session, monkeypatch
) -> None:
    """With TRUST_PROXY_HEADERS off (default), rotating X-Forwarded-For must
    not hand each request a fresh rate-limit bucket. (The uvicorn launch
    flag --no-proxy-headers covers the same hole below the app layer.)"""
    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.setenv("RATE_LIMIT_PER_MINUTE", "3")
    get_settings.cache_clear()
    try:
        limited_app = create_app()
    finally:
        get_settings.cache_clear()

    def override_get_db():
        yield session

    limited_app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(limited_app, raise_server_exceptions=False) as limited:
            codes = [
                limited.get(
                    "/api/v1/events", headers={"X-Forwarded-For": f"203.0.113.{i}"}
                ).status_code
                for i in range(5)
            ]
    finally:
        limited_app.dependency_overrides.clear()
    assert codes[:3] == [200, 200, 200]
    assert 429 in codes


def test_sources_endpoint_returns_lifetime_counts(client, seeded_data) -> None:
    response = client.get("/api/v1/sources")
    assert response.status_code == 200
    body = response.json()
    assert body["total"] == 2
    assert [item["name"] for item in body["items"]] == [
        "Meridian Honeynet",
        "OpenPhish Collective",
    ]
    assert [item["event_count"] for item in body["items"]] == [3, 2]
    assert body["items"][0]["trust_score"] == 92


def test_health_reports_database_ok(client) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    assert response.json()["database"] == "ok"


def test_health_degrades_without_exposing_details(client) -> None:
    class BrokenDB:
        def execute(self, *args, **kwargs):
            raise RuntimeError("password=hunter2 host=secret-db")

    def broken_db():
        return BrokenDB()

    previous = app.dependency_overrides[get_db]
    app.dependency_overrides[get_db] = broken_db
    try:
        response = client.get("/health")
    finally:
        app.dependency_overrides[get_db] = previous

    assert response.status_code == 503
    assert response.json()["status"] == "degraded"
    assert response.json()["database"] == "unavailable"
    assert "hunter2" not in response.text
    assert "secret-db" not in response.text


def test_cors_allows_configured_origin_only(client) -> None:
    allowed = client.get(
        "/health", headers={"Origin": "http://localhost:3000"}
    )
    assert allowed.headers.get("access-control-allow-origin") == (
        "http://localhost:3000"
    )

    denied = client.get("/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in denied.headers


def test_unknown_route_uses_error_envelope(client) -> None:
    response = client.get("/api/v1/not-a-route")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"
    assert "traceback" not in response.text.lower()


def test_unhandled_error_is_generic_and_does_not_leak(client) -> None:
    def broken_db():
        raise RuntimeError("super-secret-database-password")
        yield  # pragma: no cover

    previous = app.dependency_overrides[get_db]
    app.dependency_overrides[get_db] = broken_db
    try:
        response = client.get(
            "/api/v1/sources", headers={"Origin": "http://localhost:3000"}
        )
    finally:
        app.dependency_overrides[get_db] = previous

    assert response.status_code == 500
    body = response.json()
    assert body["error"]["code"] == "internal_error"
    assert "super-secret-database-password" not in response.text
    assert "Traceback" not in response.text
    assert "X-Request-ID" in response.headers
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers.get("Access-Control-Allow-Origin") == "http://localhost:3000"


def test_request_id_is_returned_and_propagated(client) -> None:
    response = client.get("/health", headers={"X-Request-ID": "test-request-id"})
    assert response.headers["X-Request-ID"] == "test-request-id"

    generated = client.get("/health")
    assert generated.headers.get("X-Request-ID")


def test_untrusted_request_id_is_replaced_not_reflected(client) -> None:
    response = client.get(
        "/health", headers={"X-Request-ID": "bad<script> alert(1) </script>"}
    )
    assert response.status_code == 200
    echoed = response.headers["X-Request-ID"]
    assert echoed != "bad<script> alert(1) </script>"
    assert len(echoed) == 32
    assert all(character in "0123456789abcdef" for character in echoed)


def test_security_headers_and_no_store_on_api_responses(client) -> None:
    response = client.get("/health")
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Referrer-Policy"] == "no-referrer"
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["Content-Security-Policy"].startswith("default-src 'none'")
    assert "max-age=31536000" in response.headers["Strict-Transport-Security"]


def test_database_failure_returns_structured_503_without_leaking(client) -> None:
    class BrokenDB:
        def execute(self, *args, **kwargs):
            raise OperationalError(
                "SELECT 1", {}, Exception("password=hunter2 host=secret-db")
            )

    def broken_db():
        return BrokenDB()

    previous = app.dependency_overrides[get_db]
    app.dependency_overrides[get_db] = broken_db
    try:
        response = client.get("/api/v1/sources")
    finally:
        app.dependency_overrides[get_db] = previous

    assert response.status_code == 503
    error = response.json()["error"]
    assert error["code"] == "database_unavailable"
    assert error["message"]
    assert "hunter2" not in response.text
    assert "secret-db" not in response.text
    assert "X-Request-ID" in response.headers


def test_production_rejects_development_database_credentials() -> None:
    import pytest
    from pydantic import ValidationError

    from app.core.config import Settings

    with pytest.raises(ValidationError):
        Settings(
            environment="production",
            database_url=(
                "postgresql+psycopg://orbital:orbital_dev_only@localhost:5432/orbital"
            ),
        )


def test_production_disables_docs_and_rate_limit_returns_429(monkeypatch) -> None:
    import app.main as main_module
    from app.core.config import Settings

    dev_settings = Settings(environment="development", rate_limit_per_minute=2)
    monkeypatch.setattr(main_module, "get_settings", lambda: dev_settings)
    limited_client = TestClient(main_module.create_app(), raise_server_exceptions=False)
    statuses = [limited_client.get("/api/v1/sources").status_code for _ in range(3)]
    assert statuses[2] == 429
    assert statuses[0] != 429 and statuses[1] != 429

    prod_settings = Settings(
        environment="production",
        database_url="postgresql+psycopg://orbital:real-password@db:5432/orbital",
        cors_origins="https://example.com",
    )
    monkeypatch.setattr(main_module, "get_settings", lambda: prod_settings)
    prod_client = TestClient(main_module.create_app(), raise_server_exceptions=False)
    assert prod_client.get("/openapi.json").status_code == 404
    assert prod_client.get("/docs").status_code == 404


def test_rate_limit_trusts_proxy_headers_only_when_enabled(monkeypatch) -> None:
    import app.main as main_module
    from app.core.config import Settings

    settings = Settings(
        environment="development", rate_limit_per_minute=2, trust_proxy_headers=True
    )
    monkeypatch.setattr(main_module, "get_settings", lambda: settings)
    client = TestClient(main_module.create_app(), raise_server_exceptions=False)
    for ip in ("203.0.113.1", "203.0.113.2", "203.0.113.3"):
        assert (
            client.get(
                "/api/v1/sources", headers={"X-Forwarded-For": ip}
            ).status_code
            != 429
        )
    # Third hit from the first IP crosses its own bucket limit.
    client.get("/api/v1/sources", headers={"X-Forwarded-For": "203.0.113.1"})
    assert (
        client.get(
            "/api/v1/sources", headers={"X-Forwarded-For": "203.0.113.1"}
        ).status_code
        == 429
    )


def test_ingestion_caps_metadata_and_normalizes_asn_and_country() -> None:
    import pytest
    from pydantic import ValidationError

    from app.schemas.ingestion import EventIngest
    from app.tests.helpers import event_payload

    payload = event_payload(event_id="EVT-NEW-1")
    payload["asn"] = " as12345 "
    payload["location"] = {
        "latitude": 1.0,
        "longitude": 2.0,
        "country_code": " us ",
    }
    record = EventIngest.model_validate(payload)
    assert record.asn == "AS12345"
    assert record.location.country_code == "US"

    payload["source_metadata"] = {"blob": "x" * 20_000}
    with pytest.raises(ValidationError):
        EventIngest.model_validate(payload)


def test_openapi_documents_required_endpoints(client) -> None:
    response = client.get("/openapi.json")
    assert response.status_code == 200
    paths = response.json()["paths"]
    for path in (
        "/health",
        "/api/v1/events",
        "/api/v1/events/{event_id}",
        "/api/v1/stats",
        "/api/v1/sources",
    ):
        assert path in paths
