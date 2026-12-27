'use client';

import { useEffect, useState } from 'react';
import { fetchFeedHealth, type ApiFeedStatus } from '@/lib/api';
import { timeAgo } from '@/lib/utils';

type FeedStatus = ApiFeedStatus;

const DOT: Record<string, string> = {
  ok: 'bg-phosphor',
  error: 'bg-coral',
  never_polled: 'bg-secondary',
};

/** Compact live-feed status strip; polls the health endpoint every 30s. */
export default function FeedHealth() {
  const [feeds, setFeeds] = useState<FeedStatus[] | null>(null);

  useEffect(() => {
    let active = true;
    let controller: AbortController | null = null;
    const load = async () => {
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      try {
        const feeds = await fetchFeedHealth({ signal });
        if (active) setFeeds(feeds);
      } catch {
        // Keep last-good data on a transient blip; only show "unavailable"
        // when we have never successfully loaded.
        if (active) setFeeds((prev) => prev ?? []);
      }
    };
    void load();
    const timer = setInterval(load, 30_000);
    return () => {
      active = false;
      clearInterval(timer);
      controller?.abort();
    };
  }, []);

  return (
    <section
      aria-label="Live feed health"
      className="border-b border-border bg-panel/60"
    >
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-5 gap-y-1 px-4 py-1.5 text-[11px] font-mono text-secondary">
        <span className="font-semibold tracking-[0.14em] text-primary/80">LIVE FEEDS</span>
        {feeds === null && <span>checking…</span>}
        {feeds !== null && feeds.length === 0 && <span>health endpoint unavailable</span>}
        {feeds?.map((feed) => (
          <span key={feed.source_id} className="inline-flex items-center gap-1.5">
            <span
              aria-hidden
              className={`h-1.5 w-1.5 rounded-full ${DOT[feed.status] ?? DOT.never_polled}`}
            />
            <span className="text-primary/85">{feed.name}</span>
            {feed.status === 'ok' ? (
              <span className="tabular-nums">
                {feed.last_poll_at ? timeAgo(feed.last_poll_at) : '—'} · +{feed.total_created} ingested
              </span>
            ) : (
              <span>{feed.status === 'never_polled' ? 'not polled yet' : 'unavailable'}</span>
            )}
          </span>
        ))}
      </div>
    </section>
  );
}
