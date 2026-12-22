import type { ThreatEvent } from './types';

export interface TrendCount {
  label: string;
  count: number;
}

export interface Trends {
  topCountries: TrendCount[];
  topAsns: TrendCount[];
  hourly: TrendCount[];
}

function topCounts(values: string[], limit = 5): TrendCount[] {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit);
}

/** Aggregate loaded events into trend panels (countries, ASNs, hourly volume). */
export function computeTrends(events: ThreatEvent[]): Trends {
  const countries: string[] = [];
  const asns: string[] = [];
  const hours = new Map<string, number>();
  for (const event of events) {
    const geo = event.primaryGeo ?? event.srcGeo ?? event.dstGeo;
    // '--' is the unknown-country label from toGeo, not a real country.
    if (geo?.countryCode && geo.countryCode !== '--') countries.push(geo.countryCode);
    if (event.asn) asns.push(event.asn.toUpperCase());
    const date = new Date(event.timestamp);
    if (!Number.isNaN(date.getTime())) {
      const hour = date.toISOString().slice(0, 13) + ':00Z';
      hours.set(hour, (hours.get(hour) ?? 0) + 1);
    }
  }
  const hourly = [...hours.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-12)
    .map(([label, count]) => ({ label, count }));
  return { topCountries: topCounts(countries), topAsns: topCounts(asns), hourly };
}
