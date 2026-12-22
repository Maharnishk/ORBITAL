'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  DEFAULT_MAX_RECORDS,
  fetchAllEvents,
  fetchSources,
  subscribeLiveEvents,
  toThreatEvent,
  toThreatSource,
} from './api';
import type { ThreatEvent, ThreatSource } from './types';

export type OrbitalDataStatus = 'loading' | 'ready' | 'error';

export interface OrbitalDataState {
  status: OrbitalDataStatus;
  events: ThreatEvent[];
  sources: ThreatSource[];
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
  error: null,
  total: 0,
  truncated: false,
  loadedAt: null,
};

export function useOrbitalData(): OrbitalDataState {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<
    Omit<OrbitalDataState, 'retry'>
  >(INITIAL);
  // Live events that arrive before the initial fetch lands; merged on ready.
  const buffered = useRef<ThreatEvent[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState(INITIAL);

    (async () => {
      try {
        const [eventResult, sourceResult] = await Promise.all([
          fetchAllEvents({ signal: controller.signal }),
          fetchSources({ signal: controller.signal }),
        ]);
        if (!active) return;
        const fetched = eventResult.items.map(toThreatEvent);
        const fetchedIds = new Set(fetched.map((item) => item.id));
        const extra = buffered.current.filter((item) => !fetchedIds.has(item.id));
        buffered.current = [];
        setState({
          status: 'ready',
          events: [...extra, ...fetched].slice(0, DEFAULT_MAX_RECORDS),
          sources: sourceResult.items.map(toThreatSource),
          error: null,
          total: eventResult.total + extra.length,
          truncated: eventResult.truncated,
          loadedAt: Date.now(),
        });
      } catch (error) {
        if (!active) return;
        if (error instanceof ApiError && error.code === 'aborted') return;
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
    })();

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
        void (async () => {
          try {
            const [eventResult, sourceResult] = await Promise.all([
              fetchAllEvents({ signal: controller.signal }),
              fetchSources({ signal: controller.signal }),
            ]);
            if (!active) return;
            setState((prev) => {
              if (prev.status !== 'ready') return prev;
              const fetched = eventResult.items.map(toThreatEvent);
              const fetchedIds = new Set(fetched.map((item) => item.id));
              const carryOver = prev.events.filter((item) => !fetchedIds.has(item.id));
              return {
                ...prev,
                events: [...fetched, ...carryOver].slice(0, DEFAULT_MAX_RECORDS),
                sources: sourceResult.items.map(toThreatSource),
                total: Math.max(eventResult.total, prev.total),
                truncated: eventResult.truncated,
                loadedAt: Date.now(),
              };
            });
          } catch {
            // Keep current state; the next reconnect retries reconciliation.
          }
        })();
      }
    );

    return () => {
      active = false;
      controller.abort();
      unsubscribe();
    };
  }, [attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  return { ...state, retry };
}
