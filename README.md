# ORBITAL — Map the signals. Understand the threat.

ORBITAL is a threat-intelligence visualization dashboard. A Next.js / React Three
Fiber frontend renders normalized, provenance-preserving events on an interactive
globe, with a filterable event stream, inspector, timeline, and data-derived
metrics. A FastAPI + SQLAlchemy service serves the data from PostgreSQL.

![ORBITAL dashboard showing the threat globe, filter panel, event stream, inspector, metrics, and activity timeline](docs/orbital-dashboard.png)

*Dashboard against the deterministic simulation seed, shown in the default
last-7-days window (52 of 72 events in range). Live feeds are disabled in this capture.*

The current revision is the **Phase 06 engineering and QA pass**: the interface
keeps its graphite-black / phosphor-green identity while removing generic
dashboard decoration, tightening data-integrity and security behavior, and
verifying the loading, empty, error, reduced-motion, mobile, and no-WebGL states.

> **What this is not:** ORBITAL does not claim that a feed entry proves an
> attack. It has optional live public-feed adapters (CINSScore, Tor exit list,
> Emerging Threats compromised IPs, Firehol CI Army, Blocklist.de, Feodo
> Tracker; disabled by default via `LIVE_FEED_ENABLED`), no HTTP ingest
> endpoint, no authentication, and no automatic IP geolocation for simulated
> records (live-feed IPs are enriched via ip-api when available). The only bundled data is an
> explicit deterministic **simulation** seed. Public-intel and observed records
> are supported by the schema, but none are shipped in this repository.

## Contents

[Architecture](#architecture-and-data-flow) · [Data integrity](#data-integrity-rules) ·
[Interface](#interface-and-design) · [Stack](#stack) · [Layout](#repository-layout) ·
[Quick start](#quick-start--docker-compose) · [Host setup](#quick-start--host-processes) ·
[API](#api) · [Seed](#simulation-seed) · [Migrations](#migrations) ·
[Configuration](#configuration) · [Security](#security-controls) · [Tests](#tests-and-checks) ·
[Verification](#verification-status-2026-12-27) · [Limitations](#limitations-and-not-in-scope) ·
[Troubleshooting](#troubleshooting) · [Manual checklist](#manual-verification-checklist)

## Architecture and data flow

```
Browser
  Next.js 15 dashboard (app/, components/)
      │  lib/api.ts             typed fetch client, 12 s timeout, no fallback
      │  lib/useOrbitalData.ts  loading / ready / error state for the page
      ▼
  FastAPI (backend/app/main.py)
      │  /health, /api/v1/events (+ /stream SSE), /api/v1/stats,
      │  /api/v1/sources, /api/v1/feeds/health
      │  explicit CORS origins, request IDs, structured errors
      ▼
  SQLAlchemy 2.x (sync, psycopg3) ── Alembic migrations
      ▼
  PostgreSQL 16 (Docker Compose) or SQLite for local verification
      ▲
      └── python -m app.seed    explicit, deterministic simulation data
      ▲
      └── live-feed poller      optional (LIVE_FEED_ENABLED): CINSScore, Tor,
                                Emerging Threats, Firehol, Blocklist.de, Feodo
                                -> same ingestion path -> SSE fan-out
```

* The browser fetches pages of events and the source registry after mount.
  It never receives database credentials; only `NEXT_PUBLIC_API_BASE_URL` is
  public.
* When `LIVE_FEED_ENABLED` is set, the API process polls CINSScore, the Tor
  bulk exit list, Emerging Threats compromised IPs, the Firehol CI Army ipset,
  Blocklist.de's all-drone list, and Feodo Tracker, ingesting new IPs through the normal
  validated ingestion path (best-effort ip-api geo/ASN enrichment, optional
  AbuseIPDB severity scores), and pushes created events to every dashboard
  over SSE (`GET /api/v1/events/stream`). The browser buffers live events
  that arrive during the initial load and refetches/merges after an SSE
  reconnect, so a disconnect does not silently drop events. Per-feed poll
  status is at `GET /api/v1/feeds/health` and shown in the dashboard.
* Filters and search are sent to the API: changing them refetches the matching
  events (debounced) plus `/api/v1/stats`, whose aggregates drive the metrics
  tiles for the full matched set. The same filters are applied again in the
  browser over the loaded set — that second pass is what keeps live SSE
  arrivals correctly filtered. Sorting, timeline buckets, and globe plotting
  work on the loaded set. The client loads at most **1,000 matching records**
  (100 per request); if more match, a `PARTIAL LOAD` banner states exactly what
  is shown. No sample or synthetic replacement is displayed.
* No generated trend, inferred route, confidence value, or coordinate is added
  when the source did not provide one. Arcs require valid explicit source and
  destination coordinates; a primary `location` alone is shown as a single
  point, never an arc.
* All stored and displayed timestamps are UTC. Relative durations use the
  browser clock; time-window labels are anchored to the page's load time.

## Data-integrity rules

* Events are normalized with a stable `event_id`, indicator + indicator type,
  category, severity, source + source reference, event/ingestion timestamps,
  optional first/last-seen values, optional confidence, and optional primary,
  source, and destination locations. Geographic location source is stored
  separately (`reported`, `resolved`, `inferred`, `unknown`).
* Simulation records use RFC 5737 documentation IPs (`192.0.2.0/24`,
  `198.51.100.0/24`, `203.0.113.0/24`), `example.*` domains, and fictional
  sector names/country code `XX`. They carry `data_origin=simulation` and a
  database check constraint prevents marking them `verified`.
* Sources have a source-reported `trust_score` and `reliability`. The UI labels
  these as source-reported; they are not ORBITAL assessments.
* Ingestion is idempotent by stable event ID, SHA-256 fingerprint, and
  `(source_id, source_reference)`. A duplicate returns the original record
  instead of overwriting it. Migration `20261027_0002` adds the partial unique
  index enforcing one reference per source.
* `source_metadata` is retained for ingestion/internal use and is **not** part
  of the public event response.

## Interface and design

* **Globe first:** an R3F globe with a graticule, severity-colored markers,
  selection ring, camera reset, marker tooltip, and optional arcs. Controls
  state that arcs use reported endpoints only and do not imply attack traffic.
* **Readability over decoration:** panel borders, a restrained palette, no
  generic glow/gradient card treatment. Phosphor `#38BDF8`, amber `#E8B34B`,
  and coral `#F0716A` are reserved for state and emphasis. Background is
  `#070B12` (`void`) with `#0C1220` panels.
* **Live panels:** a feed-health strip (per-feed status, last poll, ingested
  count), a watchlist (indicators stored in `localStorage`; matches are marked
  in the stream and can raise browser notifications, capped per burst), and a
  trends panel (top countries/ASNs and hourly volume derived from the loaded
  events) sit alongside the existing views and update from the same state.
* **Synchronized selection:** selecting in the stream, globe, timeline, or
  inspector pagination keeps the other views on the same event. The stream
  moves to the selected event's page and scrolls it into view.
* **Real controls only:** every visible control changes state. The “All” time
  range uses the real timestamp extent of the loaded events; a custom range is
  validated (start after end is called out). Search mirrors the API's searchable
  fields. A dedicated X clears only the search text; the reset button restores
  defaults.
* **Honest states:** loading (skeleton + explicit “no synthetic fallback”),
  API/network error (code, HTTP status, request ID, retry), empty dataset,
  empty filter result, invalid/missing geography, no-WebGL fallback, partial
  load, and latest-signal age are all distinct.
* **Responsive order:** at `<1024px`, the page stacks globe + timeline, then
  filters, then the event stream, then the inspector. Metrics switch from six
  columns to three and then two. Verified at 1280px, 768px, 390px, and 320px
  with no horizontal page overflow.
* **Reduced motion:** `prefers-reduced-motion` disables globe auto-rotation and
  arc animation, pauses the rotate control, and uses instant scrolling. The
  system CSS also suppresses animation and transition durations.
* **Keyboard and screen readers:** native buttons, visible focus rings,
  labeled groups, `aria-pressed` toggles, labeled inputs, live regions for
  result counts, copy confirmation, and a keyboard path to every event through
  the event stream. The globe is marked as an image with a text alternative;
  WebGL interaction is optional, not the only route.

## Stack

| Layer | Version |
| --- | --- |
| Node.js | `>=22.12.0` (development/Docker image `node:22-alpine`) |
| Next.js | `15.5.31` (App Router, production build verified) |
| React / React DOM | `19.3.1` |
| React Three Fiber / drei / three | `9.8.2` / `10.7.9` / `0.169.0` |
| TypeScript / Tailwind CSS / Vitest | `5.6.3` / `3.4.14` / `5.0.5` |
| ESLint | `9.x` (flat config, `eslint.config.mjs`) |
| Python (API image) | `3.12-slim` |
| FastAPI / SQLAlchemy / Alembic | `0.168.3` / `2.1.10` / `1.20.1` |
| Pydantic / psycopg | `2.14.4` / `3.3.10` |
| PostgreSQL | `16-alpine` |

## Repository layout

```
app/ components/ lib/             Next.js dashboard and shared client logic
lib/api.ts                        typed API client + snake_case → camelCase mapping
lib/api.test.ts                   client mapping, pagination, errors, timeout tests
lib/useOrbitalData.ts             page data hook (server-filtered fetch + stats, SSE buffer + reconnect refetch)
lib/trends.ts / watchlist.ts       trends aggregation; watchlist storage + matching
lib/worldMap.ts / worldMap.test.ts earth textures + vector borders; lat/lon placement tests
lib/utils.ts / utils.test.ts      filters (+ API query mapping), metrics, timeline, geo, arcEndpoints, URL safety
backend/app/main.py               FastAPI app factory, request IDs, security headers
backend/app/api/                  health, events (+SSE stream), stats, sources, feeds/health routes
backend/app/core/                 config, errors, logging, normalization
backend/app/db/                   engine/session, UTC type, declarative base
backend/app/models/               Source, ThreatEvent, enums, constraints, indexes
backend/app/schemas/              Pydantic v2 public and ingestion schemas
backend/app/services/             query/filter/stats/source/ingestion logic; live_feed poller + SSE hub
backend/app/seed.py               deterministic simulation seed CLI
backend/app/tests/                93 backend tests
backend/alembic/versions/         20261019_0001 initial, 20261027_0002 unique reference
docker-compose.yml                PostgreSQL + API (+ optional frontend profile)
.env.example                      documented environment template
```

## Prerequisites

* **Node.js 22.12+** and npm (enforced by `package.json` engines).
* **Python 3.12+** for running the API on the host (the API image uses
  `python:3.12-slim`).
* **Docker Desktop / Docker Engine with Compose v2** — optional, for the
  PostgreSQL stack.
* A modern browser with WebGL for the globe. The stream, inspector, filters,
  and timeline remain usable when WebGL is unavailable.

### Get the code

```powershell
git clone https://github.com/Maharnishk/ORBITAL.git
cd ORBITAL
```

Unless noted, run commands from the repository root.

## Quick start — Docker Compose

Requires Docker Desktop / Docker Engine with Compose v2.

```powershell
copy .env.example .env
docker compose up -d --build db api
curl.exe http://localhost:8000/health
```

Expected health body:

```json
{"status":"ok","service":"ORBITAL API","version":"0.1.0","database":"ok"}
```

The copied template uses local-development defaults (`ENVIRONMENT=development`,
demo seed on). The Compose `api` service waits for a healthy PostgreSQL, runs
`alembic upgrade head`, loads 72 deterministic simulation events (development
only), then starts uvicorn. Set `SEED_SIMULATION=0` in `.env` to start empty;
see [Configuration](#configuration) for the production values.
The API image itself never migrates or seeds.

Start the dashboard on the host:

```powershell
npm ci
npm run dev
# http://localhost:3000
```

Optional frontend container (development server with polling for Windows bind
mounts):

```powershell
docker compose --profile frontend up -d
```

Useful commands:

```powershell
docker compose logs -f api
docker compose run --rm api alembic upgrade head
docker compose run --rm api alembic downgrade -1
docker compose run --rm api python -m app.seed --count 72 --reset
docker compose down          # keeps the orbital_pgdata volume
docker compose down -v       # deletes database data
```

`docker compose run` replaces the service command, so manual migrations/seeds
do not trigger the automatic migrate-and-seed path.

## Quick start — host processes

### PostgreSQL (project default)

Requires Python 3.12+ and a reachable PostgreSQL 16 instance.

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1        # macOS/Linux: source .venv/bin/activate
pip install -r requirements-dev.txt

copy ..\.env.example ..\.env         # adjust DATABASE_URL if needed
alembic upgrade head
python -m app.seed
uvicorn app.main:app --reload --port 8000 --no-access-log --no-proxy-headers
```

### SQLite (local demo / verification only)

The migrations and test suite also run on SQLite. This is convenient for a
single-machine demo; PostgreSQL remains the production target.

```powershell
cd backend
$env:DATABASE_URL = "sqlite+pysqlite:///./orbital_dev.db"
alembic upgrade head
python -m app.seed
uvicorn app.main:app --port 8000 --no-access-log --no-proxy-headers
```

From the repository root:

```powershell
npm ci
npm run dev
```

The frontend reads `NEXT_PUBLIC_API_BASE_URL` (default
`http://localhost:8000`). It is baked into the production build, so rebuild
after changing it. The page shows explicit loading, empty, timeout, network,
and server-error states; it never substitutes synthetic data.

### Production build

Build and serve the dashboard from the repository root:

```powershell
npm ci
npm run build
npm start
# http://localhost:3000
```

For production, set `ENVIRONMENT=production` on the API, apply migrations
explicitly (`alembic upgrade head`), do not run the simulation seed (the CLI
refuses production without `--force`), and restrict `CORS_ORIGINS` to the
deployed dashboard origin. Terminate TLS at a reverse proxy; Next.js and
uvicorn both serve plain HTTP.

## API

Base URL: `http://localhost:8000`. Interactive docs: `/docs`; OpenAPI:
`/openapi.json`.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/health` | Liveness + `SELECT 1`. Returns `503` with `status=degraded`, `database=unavailable` when the DB is down. |
| GET | `/api/v1/events` | Filterable, paginated, deterministically sorted event list. |
| GET | `/api/v1/events/{event_id}` | One event; `404 event_not_found` when absent. |
| GET | `/api/v1/stats` | Data-derived aggregates for the full dataset or the supplied filters. |
| GET | `/api/v1/sources` | Registered sources with lifetime event counts (not filtered). |
| GET | `/api/v1/events/stream` | Server-sent events: `new-event` messages carry one newly ingested event (same shape as `GET /events/{event_id}`), with `: connected` on connect and `: heartbeat` every 15s. Capped at 500 subscribers (`503 service_unavailable` beyond). |
| GET | `/api/v1/feeds/health` | Per-feed live-poller status: `never_polled`/`ok`/`error`, last poll time, fetched/created counts. In-memory; resets on restart. |

### Event list parameters

| Parameter | Default | Notes |
| --- | --- | --- |
| `severity` | none | Repeatable (`info`, `low`, `medium`, `high`, `critical`). Max 50 supplied values (duplicates removed). |
| `event_type` | none | Repeatable (`malware-c2`, `phishing`, `scanning`, `brute-force`, `data-exfil`, `dns-tunneling`, `botnet`, `vulnerability`). Max 50. |
| `source` | none | Repeatable source ID (1–64 chars: letters, digits, `.`, `:`, `_`, `-`). Max 50. |
| `data_origin` | none | Repeatable (`simulation`, `public-intel`, `observed`). Max 50. |
| `q` | none | Case-insensitive search over indicator, event ID, title, description, category, source name/id, and source reference (1–200 chars). `%` and `_` are escaped. |
| `start_time` | none | Inclusive lower bound on `event_timestamp`; must include a UTC offset (`Z` accepted). |
| `end_time` | none | Inclusive upper bound; must include a UTC offset. |
| `page` | `1` | 1-based; capped at `1000`. |
| `page_size` | `50` | `1`–`100`. |
| `sort` | `newest` | `newest`, `oldest`, or `severity` (critical first, then newest, then event ID for stable ordering). |

Response shape (`EventPage`):

```json
{
  "items": [{"event_id": "...", "indicator": "...", "event_timestamp": "2026-10-19T03:28:10.914577Z"}],
  "page": 1,
  "page_size": 50,
  "total": 72,
  "pages": 2,
  "has_next": true,
  "sort": "newest"
}
```

`/api/v1/stats` accepts the same filters (without pagination/sort). It always
states its scope: `"scope": "all_events"` when no filters were supplied, or
`"scope": "filtered"` with the applied filter values. `by_severity`,
`by_category`, `by_source`, `high_critical`, `paired_locations`,
`single_point_locations`, `no_location`, and the event timestamps describe
exactly that scope. Paired/single/absent counts use only explicit source and
destination coordinates; the primary `location` is not treated as an endpoint.

### Error handling

Every error uses the same envelope and never includes a stack trace, raw input
value, DSN, or secret:

```json
{
  "error": {
    "code": "validation_error",
    "message": "Request validation failed.",
    "details": [{"loc": ["query", "page_size"], "message": "Input should be less than or equal to 100", "type": "less_than_equal"}]
  }
}
```

Stable codes include `validation_error`, `too_many_filter_values`,
`invalid_source_filter`, `invalid_time_range`, `event_not_found`, `not_found`,
`method_not_allowed`, `database_unavailable`, `service_unavailable`, and
`internal_error`. Database driver errors are mapped to `503
database_unavailable` with a class-only server log. The `500` handler logs the
exception server-side and exposes only a generic message. Responses carry a
sanitized `X-Request-ID` (client values are echoed only when they match
`[A-Za-z0-9._:-]{1,64}`). `/api/*` and `/health` responses send
`Cache-Control: no-store`; all API responses send `nosniff`, `DENY` framing,
and `no-referrer`.

## Simulation seed

```powershell
cd backend
python -m app.seed                                  # 72 events, deterministic defaults
python -m app.seed --count 120 --seed 20261014
python -m app.seed --anchor 2026-10-19T12:00:00Z
python -m app.seed --reset                          # replace all simulation rows
python -m app.seed --dry-run                        # validate without touching the DB
```

* Deterministic generator (`random.Random(seed)`), stable IDs `SIM-EVT-…`,
  default anchor `now - 15 minutes`, count 1–500.
* Reruns upsert by `event_id`, so the same seed/anchor is idempotent. A stale
  row from a different count remains until `--reset`; the command reports this.
* Refuses `ENVIRONMENT=production` without `--force`.
* Refuses to overwrite a non-simulation event that already uses a generated
  `event_id`.
* Never runs at application startup.
* Writes only `data_origin=simulation`, `verification_status=unverified` rows.

## Migrations

```powershell
cd backend
alembic upgrade head
alembic current
alembic downgrade -1
```

Current head: `20261027_0002` (partial unique index on
`threat_events(source_id, source_reference)`), following the initial normalized
schema `20261019_0001`. The migration checks for existing duplicate references
and aborts with a clear message if any exist. Alembic resolves the URL from
`DATABASE_URL`, then `alembic.ini`, then application settings; no credentials
are committed to `alembic.ini`.

## Configuration

Copy `.env.example` to `.env`. Compose interpolates it; the host backend reads
it through pydantic-settings.

| Variable | Default | Purpose |
| --- | --- | --- |
| `ENVIRONMENT` | `development` | `development`, `test`, or `production`. The seed refuses production without `--force`. |
| `LOG_LEVEL` | `INFO` | `CRITICAL`…`DEBUG`. |
| `DATABASE_URL` | dev PostgreSQL URL | SQLAlchemy URL for API, Alembic, and seed. Compose overrides the host with `db`. |
| `CORS_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Exact browser origins. Wildcards are rejected. |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `orbital` / dev-only | Compose database credentials. |
| `SEED_SIMULATION` | `1` in the template (Compose only) | Compose startup toggle for the seed (`1` = migrate + seed on container start, local demo only; `0` = empty database, required for production). |
| `SEED_COUNT` | `72` (Compose only) | Compose seed size (1–500). |
| `NEXT_PUBLIC_API_BASE_URL` | `http://localhost:8000` | Browser-visible API URL. Never put secrets in `NEXT_PUBLIC_*`. |
| `LIVE_FEED_ENABLED` | `false` | Enable the public-feed poller (CINSScore, Tor, Emerging Threats, Firehol, Blocklist.de, Feodo) + SSE stream. Single-instance only. |
| `LIVE_FEED_POLL_SECONDS` | `300` | Feed poll interval; minimum 30. |
| `ABUSEIPDB_API_KEY` | _(unset)_ | Optional AbuseIPDB key: confidence scores drive live-event severity. |
| `IP_API_PRO_KEY` | _(unset)_ | Optional ip-api pro key: switches geo lookups from the HTTP-only free endpoint to HTTPS. Geo data is display-only either way. |
| `RATE_LIMIT_PER_MINUTE` | `300` | Per-client-IP fixed-window limit for `/api/` (skipped in tests). |
| `TRUST_PROXY_HEADERS` | `false` | Trust the last `X-Forwarded-For` hop. Enable only behind a proxy that appends it. |

Repository credentials are development-only. Do not reuse them outside a
developer workstation.

## Security controls

* Explicit CORS allowlist with credentials disabled and only `GET`/`OPTIONS`;
  `*` is rejected at configuration load.
* Parameterized SQLAlchemy queries; `LIKE` terms escape `%`, `_`, and `\`.
* Pydantic `extra="forbid"` schemas, enum validation, timezone-required
  timestamps, bounded strings, coordinates, confidence, and port ranges;
  database check constraints mirror the important rules.
* Filter cardinality caps (50 values per facet), query length cap (200), page
  size cap (100), and page-number cap (1,000) to limit resource use.
* Sanitized request IDs, path-only structured logs (query strings and search
  terms are not logged; uvicorn access logs are disabled), no response stack
  traces, and class-only database error logs. Unhandled exceptions return a
  generic `internal_error` envelope with the same security headers, `no-store`
  caching, and CORS headers as other responses.
* Public responses exclude `source_metadata`; source URLs are rejected for
  rendering unless they are absolute `http(s)` URLs.
* Next.js sends `X-Content-Type-Options`, `X-Frame-Options`,
  `Referrer-Policy`, `Permissions-Policy`, and `Cross-Origin-Opener-Policy`;
  the `X-Powered-By` header is disabled.
* Per-IP fixed-window rate limiting on `/api/` (default 300/min, `429
  rate_limited`): expired windows are pruned (never a global reset), and with
  `TRUST_PROXY_HEADERS` the proxy-appended last hop is used, not the
  client-controlled first hop. In-process counter: move to a shared store
  when running more than one API instance. All documented launch commands
  pass `--no-proxy-headers` to uvicorn: uvicorn's own proxy handling is on
  by default and would let a rotating spoofed `X-Forwarded-For` hand every
  request a fresh rate-limit bucket, bypassing the app-level setting. Keep
  it disabled and let `TRUST_PROXY_HEADERS` handle trusted proxies.
* Live-feed fetches are size-capped (10 MB), follow redirects only to the
  same host over HTTPS, and per-record ingest failures are skipped and
  logged without aborting the batch; IPs are marked seen only after a
  successful ingest of the attempted batch. IPs already stored are filtered
  out before enrichment, batches commit once, and geo lookups are chunked to
  ip-api's 100-IP batch limit (HTTPS with `IP_API_PRO_KEY`; see Limitations).
* API container runs as an unprivileged UID and does not migrate/seed itself.

## Tests and checks

```powershell
# Backend (93 tests, SQLite in-memory)
cd backend
.\.venv\Scripts\python.exe -m pytest

# Frontend (59 tests: 17 API client + 31 utilities + 4 world map + 3 trends + 4 watchlist)
npm test
npm run typecheck
npm run lint
npm run build
npm audit
```

Backend coverage includes schema/constraint validation, UTC normalization,
ingestion normalization and deduplication (stable ID, fingerprint, source
reference), filtering/pagination/sorting, filter cardinality, stats scope,
sources, health, CORS, request-ID sanitization, security headers (including
on 500 responses), database failure mapping, error envelopes, migration
up/down including the partial unique index, and seed
determinism/idempotence/production guard/non-simulation overwrite refusal,
live-feed parsers (including ipset headers), Feodo/IP ingest deduplication and
per-record failure isolation, poll-loop seen/cap retry behavior, pre-enrichment
unseen-IP filtering, single-commit batch ingestion, geo batch chunking at
ip-api's 100-IP limit and its HTTPS pro endpoint, SSE hub cap, and the
feeds-health/stream endpoints.

Frontend coverage includes snake_case → camelCase mapping (including primary
location and invalid-coordinate rejection), query serialization, timeout/abort/
network/HTTP error mapping, malformed pagination, cross-page ID deduplication,
the 1,000-record safety cap, truncation reporting, stats and feed-health
client calls, filter/search behavior, filter-state → API query mapping, geo
validity and primary-location fallback, arc endpoint geometry, world-map
border/texture placement on the sphere, paired/single-point/no-geo metrics,
newest/oldest/severity sorting, timeline windows and buckets, relative time,
external URL safety, trends aggregation (unknown-country exclusion, ASN
normalization), and watchlist load normalization/matching.

### CI workflow

GitHub Actions (`.github/workflows/ci.yml`) runs on push and pull requests to
`main`, on `ubuntu-latest`:

* **backend** - Python 3.12, installs `backend/requirements-dev.txt` plus
  `pip-audit`, runs `pytest app/tests -q`, then
  `pip-audit -r requirements.txt`.
* **frontend** - Node 22, `npm ci`, then `lint`, `typecheck`, `test`, `build`
  (with `NEXT_PUBLIC_API_BASE_URL=http://localhost:8000`), and
  `npm audit --audit-level=high`.

CI uses SQLite for the backend suite; it does not exercise PostgreSQL,
Docker Compose, or the live feeders (no network keys), so those remain
manual/local checks below.

## Verification status (2026-12-27)

Verified locally (automated checks re-run 2026-12-27; layout/interaction checks
at four widths last run 2026-10-27, globe rendering re-checked 2026-12-27):

* Backend: **93 passed** against SQLite in-memory; Alembic upgrade/downgrade
  including `20261027_0002` verified against SQLite.
* Frontend: **59 passed**, `npm run typecheck`, `npm run lint`, and
  `npm run build` all pass. `npm audit` (production and full) reports
  **0 vulnerabilities**.
* Production build served with `next start` + uvicorn: desktop (1280px),
  tablet (768px), mobile (390px), and small mobile (320px) layouts checked with
  no horizontal page overflow; no console exceptions in the captured runs.
* Interaction checks: empty search state, search clear, stream/globe/inspector
  selection synchronization, real “All” timeline extent, and event pagination.
* Emulated reduced-motion and blocked-WebGL states: auto-rotation/arc animation
  disable correctly; the no-WebGL fallback leaves the stream, inspector,
  filters, and timeline usable.
* API smoke tests: health, pagination, severity filter, newest/oldest sort,
  search, detail, stats `all_events`/`filtered`, sources, `404`/`422` envelopes,
  CORS allow/deny, and `Z`-suffixed UTC timestamps.
* Live-path smoke against uvicorn + `next start` (seeded SQLite): security
  headers on API responses, `/feeds/health` payload, SSE
  `GET /events/stream` connecting with `: connected`, and the dashboard page
  serving 200 with a CSP header.
* Live poller run against the real public feeds (2026-12-27, SQLite host
  process, `LIVE_FEED_ENABLED=true`, 30s poll): all six feeds fetched and
  ingested through the dedupe/batch-commit/geo pipeline with no
  warning/error log lines (1,005 events created in the first capped cycle).
* Globe in headless Chrome (CDP, software GL): one canvas mounted and
  rendering, SIMULATION MODE banner present, zero console errors over a 15s
  session. Pointer interaction was not exercised.

**Not verified locally:**

* Docker is not installed on this machine, so `docker build`, `docker compose
  up`, and migrations against a real PostgreSQL 16 server were not executed.
  The Compose file was parsed and structurally validated; re-run the migration,
  seed, and pytest suite against PostgreSQL/CI before relying on the Compose
  stack.
* Automated accessibility testing (axe/Pa11y) is not installed. Accessibility
  was checked by code review plus keyboard/focus and responsive inspection.
* Real-GPU rendering, WebGL context-loss recovery, frame rate, and memory
  cleanup were not profiled; headless captures use SwiftShader. GPU resources
  are disposed explicitly in component cleanups, but this is not a substitute
  for profiling on target hardware.
* Physical mobile/touch devices and real screen readers were not tested.
* Full browser layout and interaction checks were last run before the
  2026-12-20 UI fixes (timeline hit targets, primary-location inspector
  fallback, sort/step order, globe fallback structure); only the globe
  mount/no-console-error check has been re-run since (2026-12-27, headless
  Chrome). Re-run the manual checklist before release.

## Limitations and not in scope

* Live feeds (CINSScore, Tor, Emerging Threats, Firehol, Blocklist.de, Feodo)
  poll in-process when `LIVE_FEED_ENABLED`
  is set: single-instance only (per-process seen-sets, in-memory feed health,
  and SSE fan-out), so multi-worker/multi-instance deployments need leader
  election and a shared pub/sub. There is no HTTP ingestion endpoint.
* No authentication/authorization or multi-tenant access. (Per-IP rate
  limiting on `/api/` does exist; see Security controls.)
* Simulated records are never geolocated automatically, and no routes are
  inferred. Live-feed IPs do get ip-api geo/ASN enrichment, display-only (never
  severity or confidence). With no `IP_API_PRO_KEY` set, that enrichment goes
  over **plain HTTP** to the free ip-api endpoint, so those IPs leave this host
  unencrypted. Free HTTPS is not available: without a key,
  `https://ip-api.com/batch` returns 403 ("SSL unavailable for this endpoint",
  verified 2026-12-27). Set a pro key for HTTPS. A missing coordinate stays
  missing; the UI says so.
* Real-time push is SSE-only (single instance). The dashboard queries with
  server-side filters and loads up to 1,000 matching records, stating when
  that is partial; metrics from `/api/v1/stats` still count the full matched
  set. With six feeds polling, first-cycle geo volume can exceed ip-api's
  free rate limits, so some live events may have no coordinates.
* Feed health is reported from the in-memory poller state (`/feeds/health`)
  and resets on restart. Source-level trust and provenance are displayed as
  reported, not independently validated.
* CI (`.github/workflows/ci.yml`) runs the backend/frontend gates above on push/PR to `main`.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| “Could not reach the ORBITAL API” | Confirm `curl http://localhost:8000/health` succeeds, `NEXT_PUBLIC_API_BASE_URL` points at the browser-visible API, and the dashboard origin is listed in `CORS_ORIGINS`. Rebuild after changing a `NEXT_PUBLIC_*` value. |
| Health returns `503` / `database_unavailable` | Start PostgreSQL and verify `DATABASE_URL`; Compose waits for the database healthcheck before starting the API. |
| “API CONNECTED · NO EVENTS” | The API is reachable but the table is empty. Run `alembic upgrade head` and `python -m app.seed` from `backend/`, or clear the active filters. No data is fabricated. |
| `relation "..." does not exist` | Migrations have not been applied: run `alembic upgrade head` with the same `DATABASE_URL` as the API. |
| Port 3000 or 8000 already in use | Stop the previous process, or run uvicorn with `--port <n>` and update `NEXT_PUBLIC_API_BASE_URL` before rebuilding. |
| Globe reports “WebGL is unavailable” | Expected fallback. Enable browser hardware acceleration or use a WebGL-capable browser; the stream, inspector, filters, and timeline still work. |

## Manual verification checklist

1. `docker compose up -d --build db api` (or the host commands above) and check
   `/health` returns `database: ok`.
2. `npm ci && npm run build && npm start`; open `http://localhost:3000`.
3. Confirm the banner says **SIMULATION MODE** and the inspector repeats the
   simulated-record warning.
4. Filter by severity/type/source, search for an indicator, and clear the
   search with the X. Result counts, metrics, timeline, globe, and stream must
   agree.
5. Select events from the stream, a globe marker, and a timeline bar; confirm
   the inspector and `SELECTED` overlay stay in sync. Use Prev/Next.
6. Switch to **All** and confirm the timeline spans the real data extent.
7. Page through the stream and sort by oldest/severity.
8. Toggle arcs/rotation, drag and zoom the globe, and use **Reset view**.
9. Resize to 768px, 390px, and 320px; confirm there is no horizontal page
   scroll and the mobile order is globe/timeline → filters → stream → inspector.
10. Enable OS reduced motion; reload and confirm “Rotate paused” and the
    reduced-motion note. Block WebGL (or use a browser without it) and confirm
    the fallback remains usable.
11. Stop the API and reload; confirm the error screen shows code/status/request
    ID and **Retry connection** only. Do not expect synthetic data.
12. With `LIVE_FEED_ENABLED=true`, confirm the feed-health strip leaves
    `never_polled`, `/api/v1/feeds/health` reports `ok` per feed, and new
    public-intel events appear in the stream without a reload (SSE). Stop and
    restart the API mid-stream; confirm the dashboard reconciles on reconnect
    instead of showing a gap.
