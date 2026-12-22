import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadWatchlist, matchesWatchlist } from './watchlist';

afterEach(() => vi.unstubAllGlobals());

describe('loadWatchlist', () => {
  it('normalizes, dedupes, drops empties and tolerates tampered storage', () => {
    vi.stubGlobal('localStorage', {
      getItem: () =>
        JSON.stringify([' 1.1.1.1 ', '1.1.1.1', '', '   ', 42, 'EXAMPLE.com.', 'example.com']),
    });
    expect(loadWatchlist()).toEqual(['1.1.1.1', 'example.com']);
  });

  it('returns [] on invalid JSON or non-array', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'not json' });
    expect(loadWatchlist()).toEqual([]);
    vi.stubGlobal('localStorage', { getItem: () => '{"a":1}' });
    expect(loadWatchlist()).toEqual([]);
  });
});

describe('matchesWatchlist', () => {
  it('never throws on a missing indicator', () => {
    expect(matchesWatchlist(undefined as unknown as string, ['1.1.1.1'])).toBe(false);
  });

  it('matches case-insensitively ignoring a trailing root dot', () => {
    expect(matchesWatchlist('Example.COM.', ['example.com'])).toBe(true);
    expect(matchesWatchlist('203.0.113.9', ['example.com'])).toBe(false);
  });
});
