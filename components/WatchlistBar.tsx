'use client';

import { Bell, Plus, X } from 'lucide-react';
import { useState } from 'react';

interface Props {
  watched: string[];
  onChange: (items: string[]) => void;
}

/** Local watchlist: indicators typed here are badged in the stream and,
 * when notification permission is granted, raise a browser notification
 * the moment they arrive from a live feed. */
export default function WatchlistBar({ watched, onChange }: Props) {
  const [draft, setDraft] = useState('');

  const add = () => {
    const value = draft.trim().toLowerCase();
    if (!value || watched.includes(value)) {
      setDraft('');
      return;
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission();
    }
    onChange([...watched, value]);
    setDraft('');
  };

  return (
    <section aria-label="Watchlist" className="rounded-lg border border-border bg-panel px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-mono tracking-[0.16em] text-secondary">
          <Bell size={13} className="text-phosphor" aria-hidden /> WATCHLIST
        </span>
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <label htmlFor="watchlist-input" className="sr-only">
            Watch an IP or domain
          </label>
          <input
            id="watchlist-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="IP or domain to watch…"
            className="focus-ring w-48 rounded border border-strong bg-elevated px-2 py-1 font-mono text-[12px] text-primary placeholder:text-secondary/60"
          />
          <button
            type="submit"
            className="focus-ring inline-flex items-center gap-1 rounded border border-phosphor/50 bg-phosphor/10 px-2 py-1 text-[11px] font-mono text-phosphor hover:bg-phosphor/20"
          >
            <Plus size={12} aria-hidden /> Watch
          </button>
        </form>
        {watched.length === 0 && (
          <span className="text-[11px] text-secondary">
            Matches are highlighted in the stream and can raise browser notifications.
          </span>
        )}
        <span className="flex flex-wrap gap-1.5">
          {watched.map((item) => (
            <span
              key={item}
              className="inline-flex items-center gap-1 rounded border border-phosphor/40 bg-phosphor/[0.08] px-1.5 py-0.5 font-mono text-[11px] text-phosphor"
            >
              {item}
              <button
                type="button"
                aria-label={`Remove ${item} from watchlist`}
                onClick={() => onChange(watched.filter((w) => w !== item))}
                className="focus-ring rounded-sm hover:text-primary"
              >
                <X size={11} aria-hidden />
              </button>
            </span>
          ))}
        </span>
      </div>
    </section>
  );
}
