'use client';
import type { ApiStats } from '@/lib/api';
import type { ThreatEvent } from '@/lib/types';
import { computeMetrics, timeAgo, type DashboardMetrics } from '@/lib/utils';
import { useMemo } from 'react';

interface Props {
  events: ThreatEvent[];
  timeLabel: string;
  /** Server aggregates for the active filter; preferred over counting loaded events. */
  stats?: ApiStats | null;
}

function metricsFromStats(stats: ApiStats): DashboardMetrics {
  return {
    totalRecords: stats.total_events,
    uniqueIndicators: stats.unique_indicators,
    bySeverity: {
      info: stats.by_severity.info ?? 0,
      low: stats.by_severity.low ?? 0,
      medium: stats.by_severity.medium ?? 0,
      high: stats.by_severity.high ?? 0,
      critical: stats.by_severity.critical ?? 0,
    },
    bySource: Object.fromEntries(stats.by_source.map((s) => [s.source_name, s.count])),
    highCritical: stats.high_critical,
    pairedLocations: stats.paired_locations,
    singlePoint: stats.single_point_locations,
    noGeo: stats.no_location,
    latestAt: stats.latest_event_at,
  };
}

export default function MetricsStrip({ events, timeLabel, stats }: Props) {
  const m = useMemo(
    () => (stats ? metricsFromStats(stats) : computeMetrics(events)),
    [events, stats]
  );
  const latest = m.latestAt ? timeAgo(m.latestAt) : '—';
  const sourcesInView = Object.keys(m.bySource).length;

  const items: [string, string, string?][] = [
    ['EVENT RECORDS', String(m.totalRecords), 'records in current filter'],
    ['UNIQUE INDICATORS', String(m.uniqueIndicators), 'distinct indicator values'],
    ['HIGH / CRITICAL', String(m.highCritical), `crit ${m.bySeverity.critical} · high ${m.bySeverity.high}`],
    ['SOURCES IN VIEW', String(sourcesInView), Object.entries(m.bySource).map(([k, v]) => `${k}:${v}`).join(' · ') || 'none'],
    ['PAIRED LOCATIONS', String(m.pairedLocations), `${m.singlePoint} single-point · ${m.noGeo} no reported geo`],
    ['LATEST SIGNAL', latest, m.latestAt ?? 'no events'],
  ];

  return (
    <section aria-label="Summary metrics derived from the current filter selection" className="border-y border-border bg-panel">
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-px bg-border">
        {items.map(([k, v, title]) => (
          <div key={k} className="min-w-0 bg-panel px-4 py-2.5" title={title}>
            <div className="text-[10px] font-mono tracking-[0.16em] text-secondary">{k}</div>
            <div className="text-[15px] font-semibold tabular-nums mt-0.5 truncate">{v}</div>
          </div>
        ))}
      </div>
      <div className="border-t border-border/60 px-4 py-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] font-mono text-secondary">
        <span aria-live="polite">
          Window: <span className="text-primary/90">{timeLabel}</span>
        </span>
        <span aria-hidden>·</span>
        <span className="tabular-nums">
          sev — info {m.bySeverity.info} · low {m.bySeverity.low} · med {m.bySeverity.medium} · high {m.bySeverity.high} · crit {m.bySeverity.critical}
        </span>
        <span aria-hidden>·</span>
        <span>Counts reflect the filtered set only; no sampling or extrapolation.</span>
      </div>
    </section>
  );
}
