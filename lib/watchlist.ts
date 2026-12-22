const KEY = 'orbital-watchlist';

const MAX_WATCHED = 50;
const MAX_WATCHED_LENGTH = 253;

function normalize(item: string): string {
  return item.trim().toLowerCase().replace(/\.+$/, '').slice(0, MAX_WATCHED_LENGTH);
}

export function loadWatchlist(): string[] {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const value = normalize(item);
      if (!value || seen.has(value)) continue;
      seen.add(value);
      result.push(value);
      if (result.length >= MAX_WATCHED) break;
    }
    return result;
  } catch {
    return [];
  }
}

export function saveWatchlist(items: string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    // Storage unavailable (private mode): watchlist simply does not persist.
  }
}

export function matchesWatchlist(indicator: string, watched: readonly string[]): boolean {
  if (typeof indicator !== 'string') return false;
  const needle = normalize(indicator);
  return watched.some((item) => typeof item === 'string' && normalize(item) === needle);
}
