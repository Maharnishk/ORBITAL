import type { EventSort, FilterState, GeoPoint, Severity, ThreatEvent, ThreatSource } from './types';
import { EVENT_TYPES, SEVERITIES, TIME_RANGES } from './types';
import type { EventQuery } from './api';

/** Resolve event timestamp cutoff (ms) for the active time filter. Null = unbounded. */
export function filterCutoff(f: FilterState, now = Date.now()): { start: number | null; end: number | null } {
  if (f.timeRange === 'custom') {
    const s = f.customStart ? +new Date(f.customStart) : null;
    const e = f.customEnd ? +new Date(f.customEnd) : null;
    return {
      start: s != null && Number.isFinite(s) ? s : null,
      end: e != null && Number.isFinite(e) ? e : null,
    };
  }
  const range = TIME_RANGES.find((r) => r.key === f.timeRange);
  if (range?.hours != null) return { start: now - range.hours * 3600_000, end: null };
  return { start: null, end: null };
}

/**
 * The same filters as an API query, so the server — not the loaded subset —
 * decides what matches. `now` anchors relative windows at fetch time.
 */
export function filterStateToEventQuery(f: FilterState, now = Date.now()): EventQuery {
  const { start, end } = filterCutoff(f, now);
  const q = f.query.trim();
  return {
    severity: [...f.severities],
    eventType: [...f.types],
    source: [...f.sources],
    q: q || undefined,
    startTime: start != null ? new Date(start).toISOString() : undefined,
    endTime: end != null ? new Date(end).toISOString() : undefined,
  };
}

export function applyFilters(
  events: ThreatEvent[],
  f: FilterState,
  now = Date.now(),
  sources: ThreatSource[] = []
): ThreatEvent[] {
  const { start, end } = filterCutoff(f, now);
  const q = f.query.trim().toLowerCase();
  const sourceNames = new Map(sources.map((s) => [s.id, s.name.toLowerCase()]));
  return events.filter((e) => {
    if (!f.severities.has(e.severity)) return false;
    if (!f.types.has(e.type)) return false;
    if (!f.sources.has(e.sourceId)) return false;
    const t = +new Date(e.timestamp);
    if (!Number.isFinite(t)) return false;
    if (start != null && t < start) return false;
    if (end != null && t > end) return false;
    if (q) {
      const typeLabel = EVENT_TYPES.find((x) => x.key === e.type)?.label.toLowerCase() ?? e.type;
      const sourceName = sourceNames.get(e.sourceId) ?? e.sourceId.toLowerCase();
      // Mirrors the API search fields: indicator, event ID, title, description,
      // category, source name/id, and source reference. Rendered as plain text.
      const hay = [
        e.indicator,
        e.id,
        e.title,
        e.description,
        e.type,
        typeLabel,
        e.sourceId,
        sourceName,
        e.provenance.reference ?? '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** Order a copy of events for the stream and inspector. */
export function sortEvents(events: ThreatEvent[], sort: EventSort): ThreatEvent[] {
  const arr = [...events];
  const time = (e: ThreatEvent) => +new Date(e.timestamp);
  if (sort === 'oldest') arr.sort((a, b) => time(a) - time(b));
  else if (sort === 'severity') {
    arr.sort(
      (a, b) =>
        SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity) ||
        time(b) - time(a)
    );
  } else arr.sort((a, b) => time(b) - time(a));
  return arr;
}

/** Human-readable label for the active time window, always with UTC reference. */
export function timeWindowLabel(f: FilterState, anchor = Date.now()): string {
  if (f.timeRange === 'custom') {
    const s = f.customStart ? formatUtc(f.customStart) : 'start';
    const e = f.customEnd ? formatUtc(f.customEnd) : 'now';
    return `${s} → ${e}`;
  }
  const range = TIME_RANGES.find((r) => r.key === f.timeRange);
  if (!range) return 'Unknown window';
  if (range.hours == null) return 'All available data (UTC)';
  return `Last ${range.label} · as of ${new Date(anchor).toISOString().slice(11, 16)} UTC`;
}

export interface DashboardMetrics {
  totalRecords: number;
  uniqueIndicators: number;
  bySeverity: Record<Severity, number>;
  bySource: Record<string, number>;
  highCritical: number;
  pairedLocations: number;
  singlePoint: number;
  noGeo: number;
  latestAt: string | null;
}

/** Pure metric calculation over the already-filtered result set. No invented values. */
export function computeMetrics(events: ThreatEvent[]): DashboardMetrics {
  const bySeverity: Record<Severity, number> = { info: 0, low: 0, medium: 0, high: 0, critical: 0 };
  const bySource: Record<string, number> = {};
  const indicators = new Set<string>();
  let pairedLocations = 0;
  let singlePoint = 0;
  let noGeo = 0;
  let latestAt: string | null = null;
  let latestMs = -Infinity;

  for (const e of events) {
    bySeverity[e.severity] += 1;
    bySource[e.sourceId] = (bySource[e.sourceId] ?? 0) + 1;
    indicators.add(e.indicator);
    const hasSrc = isValidGeo(e.srcGeo);
    const hasDst = isValidGeo(e.dstGeo);
    if (hasSrc && hasDst) pairedLocations += 1;
    else if (plottableGeo(e)) singlePoint += 1;
    else noGeo += 1;
    const t = +new Date(e.timestamp);
    if (Number.isFinite(t) && t > latestMs) {
      latestMs = t;
      latestAt = e.timestamp;
    }
  }

  return {
    totalRecords: events.length,
    uniqueIndicators: indicators.size,
    bySeverity,
    bySource,
    highCritical: bySeverity.high + bySeverity.critical,
    pairedLocations,
    singlePoint,
    noGeo,
    latestAt,
  };
}

/** Active filter count (facets + query + non-default time range) for "N filters active" display. */
export function activeFilterCount(
  f: FilterState,
  totals: { severities: number; types: number; sources: number }
): number {
  let n = 0;
  if (f.severities.size !== totals.severities) n += 1;
  if (f.types.size !== totals.types) n += 1;
  if (f.sources.size !== totals.sources) n += 1;
  if (f.timeRange !== '7d') n += 1;
  if (f.query.trim()) n += 1;
  return n;
}

export function isValidGeo(g: GeoPoint | null | undefined): g is GeoPoint {
  if (!g) return false;
  if (!Number.isFinite(g.lat) || !Number.isFinite(g.lon)) return false;
  return g.lat >= -90 && g.lat <= 90 && g.lon >= -180 && g.lon <= 180;
}

/** Preferred plot point: dstGeo, then srcGeo, then primary location. Null when no valid coords. */
export function plottableGeo(e: ThreatEvent): GeoPoint | null {
  if (isValidGeo(e.dstGeo)) return e.dstGeo;
  if (isValidGeo(e.srcGeo)) return e.srcGeo;
  if (isValidGeo(e.primaryGeo)) return e.primaryGeo;
  return null;
}

/** True only when both endpoints carry valid reported coordinates. */
export function hasValidEndpoints(e: ThreatEvent): boolean {
  return isValidGeo(e.srcGeo) && isValidGeo(e.dstGeo);
}

export interface TimelineBucket {
  start: number;
  end: number;
  count: number;
  crit: number;
  latestId: string | null;
}

/**
 * Bucket events by timestamp (UTC ms). Pure and deterministic.
 * - spanMs <= 0 or bucketCount <= 0 returns [].
 * - Events outside [windowStart, windowEnd] are ignored (not clamped into edge buckets).
 * - Invalid timestamps are ignored.
 */
export function bucketTimeline(
  events: ThreatEvent[],
  windowStart: number,
  windowEnd: number,
  bucketCount: number
): TimelineBucket[] {
  if (!Number.isFinite(windowStart) || !Number.isFinite(windowEnd) || windowEnd <= windowStart) return [];
  if (!Number.isInteger(bucketCount) || bucketCount <= 0) return [];
  const span = windowEnd - windowStart;
  const width = span / bucketCount;
  const buckets: TimelineBucket[] = Array.from({ length: bucketCount }, (_, i) => ({
    start: windowStart + width * i,
    end: windowStart + width * (i + 1),
    count: 0,
    crit: 0,
    latestId: null,
  }));
  // Track latest timestamp per bucket so latestId is the newest event in that bucket.
  const latestTs = new Array<number>(bucketCount).fill(-Infinity);
  for (const e of events) {
    const t = +new Date(e.timestamp);
    if (!Number.isFinite(t)) continue;
    if (t < windowStart || t > windowEnd) continue;
    const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor(((t - windowStart) / span) * bucketCount)));
    buckets[idx].count += 1;
    if (e.severity === 'critical' || e.severity === 'high') buckets[idx].crit += 1;
    if (t >= latestTs[idx]) {
      latestTs[idx] = t;
      buckets[idx].latestId = e.id;
    }
  }
  return buckets;
}

/**
 * Resolve timeline window [start, end] in ms for the active filter + anchor.
 * The "All" range uses the actual timestamp extent of the supplied events
 * (plus a small margin) instead of pretending the last seven days is everything.
 */
export function timelineWindow(
  f: FilterState,
  anchor: number,
  events: ThreatEvent[] = [],
  fallbackSpanHours = 168
): { start: number; end: number } {
  if (f.timeRange === 'custom') {
    const { start, end } = filterCutoff(f, anchor);
    const s = start ?? anchor - fallbackSpanHours * 3600_000;
    const e = end ?? anchor;
    if (e <= s) return { start: anchor - fallbackSpanHours * 3600_000, end: anchor };
    return { start: s, end: e };
  }

  if (f.timeRange === 'all') {
    let min = Infinity;
    let max = -Infinity;
    for (const e of events) {
      const t = +new Date(e.timestamp);
      if (Number.isFinite(t)) {
        if (t < min) min = t;
        if (t > max) max = t;
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      return { start: anchor - fallbackSpanHours * 3600_000, end: anchor };
    }
    const span = Math.max(0, max - min);
    const margin = Math.max(15 * 60_000, Math.min(6 * 3600_000, span * 0.02));
    return { start: min - margin, end: max + margin };
  }

  const { start } = filterCutoff(f, anchor);
  if (start != null) return { start, end: anchor };
  return { start: anchor - fallbackSpanHours * 3600_000, end: anchor };
}

export function latLonToVec3(lat: number, lon: number, radius: number): [number, number, number] {
  const phi = ((90 - lat) * Math.PI) / 180;
  const theta = ((lon + 180) * Math.PI) / 180;
  const x = -radius * Math.sin(phi) * Math.cos(theta);
  const z = radius * Math.sin(phi) * Math.sin(theta);
  const y = radius * Math.cos(phi);
  return [x, y, z];
}

/**
 * Globe arc endpoints for a paired event, or null when either end is missing
 * or the two ends coincide (no drawable arc). Pure; unit-tested.
 */
export function arcEndpoints(
  e: ThreatEvent,
  radius: number
): { from: [number, number, number]; to: [number, number, number] } | null {
  if (!hasValidEndpoints(e)) return null;
  const from = latLonToVec3(e.srcGeo!.lat, e.srcGeo!.lon, radius);
  const to = latLonToVec3(e.dstGeo!.lat, e.dstGeo!.lon, radius);
  const dist = Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]);
  if (dist < 0.02) return null;
  return { from, to };
}

export function formatUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(+d)) return 'Unknown time';
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export function timeAgo(iso: string, now = Date.now()): string {
  const t = +new Date(iso);
  if (!Number.isFinite(t)) return 'Unknown time';
  const deltaMs = now - t;
  if (deltaMs < 0) {
    const s = Math.max(1, Math.ceil(-deltaMs / 1000));
    if (s < 60) return `in ${s}s`;
    if (s < 3600) return `in ${Math.floor(s / 60)}m`;
    if (s < 86400) return `in ${Math.floor(s / 3600)}h`;
    return `in ${Math.floor(s / 86400)}d`;
  }
  const s = Math.max(1, Math.floor(deltaMs / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/**
 * Return an absolute http(s) URL or null. The API normalizes source URLs on
 * ingestion, but the browser must never trust a stored value enough to render
 * javascript:/data: links if a database row was written outside that path.
 */
export function safeExternalUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}
