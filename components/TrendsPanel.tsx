'use client';

import { useMemo } from 'react';
import type { ThreatEvent } from '@/lib/types';
import { computeTrends, type TrendCount } from '@/lib/trends';

function CountList({ title, rows, empty }: { title: string; rows: TrendCount[]; empty: string }) {
  const max = rows[0]?.count ?? 1;
  return (
    <div>
      <h3 className="text-[10px] font-mono tracking-[0.16em] text-secondary">{title}</h3>
      {rows.length === 0 ? (
        <p className="mt-1.5 text-[11px] text-secondary">{empty}</p>
      ) : (
        <ul className="mt-1.5 space-y-1">
          {rows.map((row) => (
            <li key={row.label} className="flex items-center gap-2 text-[11px] font-mono">
              <span className="w-20 shrink-0 truncate text-primary/90">{row.label}</span>
              <span aria-hidden className="h-1.5 rounded bg-phosphor/70" style={{ width: `${Math.max(8, (row.count / max) * 56)}px` }} />
              <span className="tabular-nums text-secondary">{row.count}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Trends computed client-side from the currently loaded events. */
export default function TrendsPanel({ events }: { events: ThreatEvent[] }) {
  const trends = useMemo(() => computeTrends(events), [events]);
  const maxHour = Math.max(1, ...trends.hourly.map((b) => b.count));

  return (
    <section aria-label="Trends" className="rounded-lg border border-border bg-panel px-4 py-3">
      <h2 className="text-[11px] font-mono tracking-[0.18em] text-secondary">TRENDS</h2>
      <div className="mt-3 space-y-4">
        <CountList title="TOP COUNTRIES" rows={trends.topCountries} empty="No geo-tagged events in view." />
        <CountList title="TOP ASNS" rows={trends.topAsns} empty="No ASN data in view." />
        <div>
          <h3 className="text-[10px] font-mono tracking-[0.16em] text-secondary">
            EVENTS PER HOUR <span className="text-secondary/70">(UTC, last 12h with data)</span>
          </h3>
          {trends.hourly.length === 0 ? (
            <p className="mt-1.5 text-[11px] text-secondary">No timestamped events in view.</p>
          ) : (
            <div className="mt-2 flex items-end gap-1" role="img" aria-label={`Hourly event counts, peak ${maxHour}`}>
              {trends.hourly.map((bucket) => (
                <div
                  key={bucket.label}
                  title={`${bucket.label} — ${bucket.count}`}
                  className="flex-1 rounded-sm bg-phosphor/60"
                  style={{ height: `${Math.max(4, (bucket.count / maxHour) * 44)}px` }}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
