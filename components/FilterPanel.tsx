'use client';
import { useState } from 'react';
import type { EventType, FilterState, Severity, ThreatSource } from '@/lib/types';
import { EVENT_TYPES, SEVERITIES, SEVERITY_COLORS, SEVERITY_LABELS, TIME_RANGES } from '@/lib/types';
import { activeFilterCount } from '@/lib/utils';
import { ChevronDown, RotateCcw, Search, SlidersHorizontal, X } from 'lucide-react';

interface Props {
  filters: FilterState;
  onChange: (f: FilterState) => void;
  resultCount: number;
  anchor: number;
  sources: ThreatSource[];
}

function toggle<T>(set: Set<T>, v: T): Set<T> {
  const n = new Set(set);
  if (n.has(v)) n.delete(v);
  else n.add(v);
  return n;
}

function toUtcInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(+d)) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function fromUtcInput(v: string): string | null {
  if (!v) return null;
  const d = new Date(`${v}:00Z`);
  return Number.isNaN(+d) ? null : d.toISOString();
}

export const DEFAULT_FILTERS = (sources: ThreatSource[]): FilterState => ({
  severities: new Set(SEVERITIES),
  types: new Set(EVENT_TYPES.map((t) => t.key)),
  sources: new Set(sources.map((s) => s.id)),
  timeRange: '7d',
  customStart: null,
  customEnd: null,
  query: '',
});

export default function FilterPanel({ filters, onChange, resultCount, anchor, sources }: Props) {
  const [expanded, setExpanded] = useState(false);
  const set = (p: Partial<FilterState>) => onChange({ ...filters, ...p });
  const allSev = filters.severities.size === SEVERITIES.length;
  const allTypes = filters.types.size === EVENT_TYPES.length;
  const allSources = filters.sources.size === sources.length;

  const facetCount =
    (allSev ? 0 : 1) + (allTypes ? 0 : 1) + (allSources ? 0 : 1);
  const active = activeFilterCount(filters, {
    severities: SEVERITIES.length,
    types: EVENT_TYPES.length,
    sources: sources.length,
  });

  const customError =
    filters.timeRange === 'custom' &&
    filters.customStart &&
    filters.customEnd &&
    +new Date(filters.customStart) > +new Date(filters.customEnd)
      ? 'Start is after end — no events can match.'
      : null;

  return (
    <section aria-label="Event filters" className="rounded-lg border border-border bg-panel">
      {/* Compact top control bar */}
      <div className="px-3.5 py-2.5 flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[200px] flex-1 max-w-sm">
          <label htmlFor="orbital-search" className="sr-only">
            Search indicators, event types, sources, titles, IDs, references
          </label>
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-2.5 text-secondary"
            aria-hidden
          />
          <input
            id="orbital-search"
            value={filters.query}
            onChange={(e) => set({ query: e.target.value })}
            placeholder="Search indicator, ID, type, source…"
            className="focus-ring w-full bg-elevated border border-strong/70 rounded-md pl-8 pr-8 py-1.5 text-[12px] placeholder:text-secondary"
          />
          {filters.query && (
            <button
              onClick={() => set({ query: '' })}
              aria-label="Clear search query"
              className="focus-ring absolute right-1 top-1 rounded p-1 text-secondary hover:text-primary"
            >
              <X size={13} />
            </button>
          )}
        </div>

        {/* Time range pills — auto-sized so "Custom" never clips */}
        <div
          role="group"
          aria-label="Time range (UTC)"
          className="flex flex-wrap items-center gap-1 rounded-md border border-border bg-elevated/60 p-0.5"
        >
          {TIME_RANGES.map((r) => (
            <button
              key={r.key}
              onClick={() => set({ timeRange: r.key })}
              aria-pressed={filters.timeRange === r.key}
              className={`focus-ring whitespace-nowrap rounded px-2.5 py-1 text-[11px] font-mono transition-colors ${
                filters.timeRange === r.key
                  ? 'bg-phosphor/15 text-phosphor border border-phosphor/40'
                  : 'border border-transparent text-secondary hover:text-primary hover:bg-elevated'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>

        <button
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-controls="orbital-filter-drawer"
          className={`focus-ring inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1.5 text-[11px] font-mono transition-colors ${
            expanded || facetCount > 0
              ? 'border-phosphor/40 bg-phosphor/10 text-phosphor'
              : 'border-border bg-elevated text-secondary hover:text-primary'
          }`}
        >
          <SlidersHorizontal size={12} />
          Filters
          {facetCount > 0 && <span className="tabular-nums">· {facetCount}</span>}
          <ChevronDown
            size={12}
            className={`transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        </button>

        <div className="ml-auto flex items-center gap-2 shrink-0">
          <span
            className="text-[11px] font-mono text-secondary tabular-nums whitespace-nowrap"
            aria-live="polite"
          >
            <span className="text-primary">{resultCount}</span>{' '}
            {resultCount === 1 ? 'match' : 'matches'}
            {active > 0 && <span className="text-phosphor ml-1.5">({active} active)</span>}
          </span>
          <button
            onClick={() => onChange(DEFAULT_FILTERS(sources))}
            title="Reset to default view (all severities, types, sources; last 7 days)"
            aria-label="Reset all filters to the default view"
            className="focus-ring inline-flex items-center justify-center rounded border border-border p-1.5 text-secondary hover:text-primary"
          >
            <RotateCcw size={12} />
          </button>
        </div>
      </div>

      {/* Inline custom range bar whenever Custom is active */}
      {filters.timeRange === 'custom' && (
        <div className="border-t border-border/60 bg-elevated/40 px-3.5 py-2 flex flex-wrap items-end gap-3">
          <label className="block text-[11px]">
            <span className="font-mono text-[10px] tracking-[0.12em] text-secondary">FROM (UTC)</span>
            <input
              type="datetime-local"
              value={toUtcInput(filters.customStart)}
              max={toUtcInput(filters.customEnd ?? new Date(anchor).toISOString())}
              onChange={(e) => set({ customStart: fromUtcInput(e.target.value) })}
              className="focus-ring mt-0.5 block rounded border border-strong bg-panel px-2 py-1 font-mono text-[11.5px]"
            />
          </label>
          <label className="block text-[11px]">
            <span className="font-mono text-[10px] tracking-[0.12em] text-secondary">TO (UTC)</span>
            <input
              type="datetime-local"
              value={toUtcInput(filters.customEnd)}
              min={toUtcInput(filters.customStart)}
              max={toUtcInput(new Date(anchor).toISOString())}
              onChange={(e) => set({ customEnd: fromUtcInput(e.target.value) })}
              className="focus-ring mt-0.5 block rounded border border-strong bg-panel px-2 py-1 font-mono text-[11.5px]"
            />
          </label>
          {customError ? (
            <p role="alert" className="text-[11px] text-coral pb-1">
              {customError}
            </p>
          ) : (
            <p className="text-[10.5px] font-mono text-secondary pb-1">
              Leave a bound empty for open-ended.
            </p>
          )}
        </div>
      )}

      {/* Expandable facet drawer */}
      {expanded && (
        <div
          id="orbital-filter-drawer"
          className="border-t border-border/70 px-3.5 py-3 grid gap-4 md:grid-cols-3 bg-panel"
        >
          {/* Severity */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <div className="text-[10px] font-mono tracking-[0.14em] text-secondary">SEVERITY</div>
              <button
                onClick={() => set({ severities: allSev ? new Set<Severity>() : new Set(SEVERITIES) })}
                aria-label={allSev ? 'Clear all severities' : 'Select all severities'}
                className="focus-ring text-[10px] font-mono text-secondary hover:text-primary"
              >
                {allSev ? 'Clear' : 'All'}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Severity">
              {SEVERITIES.map((s) => {
                const on = filters.severities.has(s);
                return (
                  <button
                    key={s}
                    onClick={() => set({ severities: toggle(filters.severities, s) })}
                    aria-pressed={on}
                    className={`focus-ring inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-mono transition-colors ${
                      on
                        ? 'border-strong/70 bg-elevated text-primary'
                        : 'border-border/60 bg-transparent text-secondary/60 hover:text-secondary'
                    }`}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: SEVERITY_COLORS[s], opacity: on ? 1 : 0.3 }}
                      aria-hidden
                    />
                    {SEVERITY_LABELS[s]}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Event Type */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <div className="text-[10px] font-mono tracking-[0.14em] text-secondary">EVENT TYPE</div>
              <button
                onClick={() =>
                  set({
                    types: allTypes ? new Set<EventType>() : new Set(EVENT_TYPES.map((t) => t.key)),
                  })
                }
                aria-label={allTypes ? 'Clear all event types' : 'Select all event types'}
                className="focus-ring text-[10px] font-mono text-secondary hover:text-primary"
              >
                {allTypes ? 'Clear' : 'All'}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Event type">
              {EVENT_TYPES.map((t) => {
                const on = filters.types.has(t.key);
                return (
                  <button
                    key={t.key}
                    onClick={() => set({ types: toggle(filters.types, t.key as EventType) })}
                    aria-pressed={on}
                    className={`focus-ring rounded border px-2 py-1 text-[11px] transition-colors ${
                      on
                        ? 'border-strong/70 bg-elevated text-primary'
                        : 'border-border/60 bg-transparent text-secondary/60 hover:text-secondary'
                    }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Sources */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <div className="text-[10px] font-mono tracking-[0.14em] text-secondary">SOURCE</div>
              <button
                onClick={() =>
                  set({
                    sources: allSources ? new Set<string>() : new Set(sources.map((s) => s.id)),
                  })
                }
                aria-label={allSources ? 'Clear all sources' : 'Select all sources'}
                className="focus-ring text-[10px] font-mono text-secondary hover:text-primary"
              >
                {allSources ? 'Clear' : 'All'}
              </button>
            </div>
            <div className="space-y-1" role="group" aria-label="Source">
              {sources.map((s) => {
                const on = filters.sources.has(s.id);
                return (
                  <button
                    key={s.id}
                    onClick={() => set({ sources: toggle(filters.sources, s.id) })}
                    aria-pressed={on}
                    title={`${on ? 'Included' : 'Excluded'} · source-reported trust ${s.trustScore == null ? 'not provided' : `${s.trustScore}/100`} · reliability ${s.reliability ?? 'not provided'}`}
                    className={`focus-ring w-full flex items-center gap-2 rounded border px-2 py-1 text-left text-[11px] transition-colors ${
                      on
                        ? 'border-strong/60 bg-elevated text-primary'
                        : 'border-border/50 bg-transparent text-secondary/60 hover:text-secondary'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${on ? 'bg-phosphor' : 'bg-border'}`}
                      aria-hidden
                    />
                    <span className="min-w-0 truncate">{s.name}</span>
                    <span
                      className="ml-auto shrink-0 font-mono text-[10px] text-secondary tabular-nums"
                      title="Source-reported trust score, not an ORBITAL assessment"
                    >
                      {s.trustScore == null ? 'trust —' : `trust ${s.trustScore}`}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
