import { describe, expect, it } from 'vitest';
import { computeTrends } from './trends';
import type { ThreatEvent } from './types';

function event(overrides: Partial<ThreatEvent>): ThreatEvent {
  return {
    id: 'EVT-1',
    title: 't',
    description: '',
    indicator: '203.0.113.1',
    indicatorType: 'ipv4',
    severity: 'info',
    type: 'scanning',
    sourceId: 's1',
    sourceUrl: null,
    timestamp: '2026-12-20T18:00:00Z',
    ingestedAt: '2026-12-20T18:00:00Z',
    confidence: null,
    primaryGeo: {
      lat: 1,
      lon: 2,
      label: 'x',
      countryCode: 'US',
      locationSource: 'resolved',
    },
    srcGeo: null,
    dstGeo: null,
    asn: 'AS15169',
    port: null,
    protocol: null,
    tags: [],
    provenance: {
      reporter: null,
      collectionMethod: null,
      firstSeen: null,
      lastSeen: null,
      reference: null,
    },
    dataOrigin: 'public-intel',
    verificationStatus: 'unverified',
    ...overrides,
  };
}

describe('computeTrends', () => {
  it('ranks countries/asns and buckets hourly volume', () => {
    const trends = computeTrends([
      event({ id: '1' }),
      event({ id: '2', timestamp: '2026-12-20T18:40:00Z' }),
      event({
        id: '3',
        timestamp: '2026-12-20T19:05:00Z',
        asn: 'AS13335',
        primaryGeo: { lat: 0, lon: 0, label: 'y', countryCode: 'NL', locationSource: 'resolved' },
      }),
    ]);
    expect(trends.topCountries).toEqual([
      { label: 'US', count: 2 },
      { label: 'NL', count: 1 },
    ]);
    expect(trends.topAsns[0]).toEqual({ label: 'AS15169', count: 2 });
    expect(trends.hourly).toEqual([
      { label: '2026-12-20T18:00Z', count: 2 },
      { label: '2026-12-20T19:00Z', count: 1 },
    ]);
  });

  it('excludes the unknown-country label and normalizes ASN case', () => {
    const trends = computeTrends([
      event({
        id: 'u1',
        asn: 'as15169',
        primaryGeo: { lat: 0, lon: 0, label: 'x', countryCode: '--', locationSource: 'resolved' },
      }),
      event({ id: 'u2' }),
    ]);
    expect(trends.topCountries).toEqual([{ label: 'US', count: 1 }]);
    expect(trends.topAsns[0]).toEqual({ label: 'AS15169', count: 2 });
  });

  it('returns empty trends for no events', () => {
    expect(computeTrends([])).toEqual({ topCountries: [], topAsns: [], hourly: [] });
  });
});
