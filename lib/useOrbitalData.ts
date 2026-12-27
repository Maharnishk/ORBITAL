'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  DEFAULT_MAX_RECORDS,
  fetchAllEvents,
  fetchSources,
  fetchStats,
  subscribeLiveEvents,
  toThreatEvent,
  toThreatSource,
  type ApiStats,
  type EventQuery,
} from './api';
import type { ThreatEvent, ThreatSource } from './types';

export type OrbitalDataStatus = 'loading' | 'ready' | 'error';

export interface OrbitalDataState {
  status: OrbitalDataStatus;
  events: ThreatEvent[];
  sources: ThreatSource[];
  /** Server aggregates for the active query; null until loaded or if it failed. */
  stats: ApiStats | null;
  error: ApiError | null;
  /** Total matching records reported by the API (may exceed loaded events). */
  total: number;
  truncated: boolean;
  loadedAt: number | null;
  retry: () => void;
}

const INITIAL = {
  status: 'loading' as const,
  events: [] as ThreatEvent[],
  sources: [] as ThreatSource[],
  stats: null as ApiStats | null,
  error: null,
  total: 0,
  truncated: false,
  loadedAt: null,
};

/**
 * Loads events matching `query` (server-side filters) plus sources and stats.
 * Changing the query refetches; previous data stays on screen meanwhile.
 * Live SSE events prepend as they arrive and are filtered client-side again
 * by the caller, so they never show up under a filter they don't match.
 */
export function useOrbitalData(query: EventQuery = {}): OrbitalDataState {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Omit<OrbitalDataState, 'retry'>>(INITIAL);
  // Live events that arrive before the initial fetch lands; merged on ready.
  const buffered = useRef<ThreatEvent[]>([]);
  const loadedOnce = useRef(false);
  const queryRef = useRef(query);
  queryRef.current = query;
  const queryKey = JSON.stringify(query);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    const fetchAll = async (signal: AbortSignal) => {
      const activeQuery = queryRef.current;
      const [eventResult, sourceResult, statsResult] = await Promise.all([
        fetchAllEvents({ signal, query: activeQuery }),
        fetchSources({ signal }),
        // Stats are a convenience overlay; their failure must not blank events.
        fetchStats(activeQuery, { signal }).catch(() => null),
      ]);
      return { eventResult, sourceResult, statsResult };
    };

    const load = async () => {
      try {
        const { eventResult, sourceResult, statsResult } = await fetchAll(controller.signal);
        if (!active) return;
        loadedOnce.current = true;
        const fetched = eventResult.items.map(toThreatEvent);
        const fetchedIds = new Set(fetched.map((item) => item.id));
        const extra = buffered.current.filter((item) => !fetchedIds.has(item.id));
        buffered.current = [];
        setState((prev) => {
          // On a filter refetch, keep any live events that arrived meanwhile.
          const carryOver =
            prev.status === 'ready'
              ? prev.events.filter((item) => !fetchedIds.has(item.id) && !extra.some((e) => e.id === item.id))
              : [];
          const merged = [...extra, ...fetched, ...carryOver];
          return {
            status: 'ready',
            events: merged.slice(0, DEFAULT_MAX_RECORDS),
            sources: sourceResult.items.map(toThreatSource),
            stats: statsResult,
            error: null,
            total: eventResult.total + extra.length,
            truncated: eventResult.truncated,
            loadedAt: Date.now(),
          };
        });
      } catch (error) {
        if (!active) return;
        if (error instanceof ApiError && error.code === 'aborted') return;
        // A failed refetch keeps the data already on screen.
        if (loadedOnce.current) return;
        setState({
          ...INITIAL,
          status: 'error',
          error:
            error instanceof ApiError
              ? error
              : new ApiError('An unexpected client error occurred.', {
                  code: 'client_error',
                  status: null,
                }),
        });
      }
    };

    // First load starts now; filter typing is debounced so each keystroke
    // doesn't fire a full refetch.
    const delay = loadedOnce.current ? 250 : 0;
    if (!loadedOnce.current) setState(INITIAL);
    const timer = setTimeout(() => void load(), delay);

    // Live events (live-feed poller -> SSE) prepend as they are ingested.
    // Before the initial fetch lands they are buffered and merged on ready,
    // so a mid-load ingest is never silently dropped.
    const unsubscribe = subscribeLiveEvents(
      (event) => {
        if (!active) return;
        setState((prev) => {
          if (prev.status !== 'ready') {
            if (!buffered.current.some((item) => item.id === event.id)) {
              buffered.current.push(event);
            }
            return prev;
          }
          return prev.events.some((item) => item.id === event.id)
            ? prev
            : {
                ...prev,
                events: [event, ...prev.events].slice(0, DEFAULT_MAX_RECORDS),
                total: prev.total + 1,
              };
        });
      },
      () => {
        // SSE reconnected after a gap: refetch and merge anything ingested
        // while disconnected (no replay ids on the stream).
        if (!active) return;
        void load();
      }
    );

    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
      unsubscribe();
    };
    // queryKey stands in for the query object identity (see queryRef above).
  }, [attempt, queryKey]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  return { ...state, retry };
}
