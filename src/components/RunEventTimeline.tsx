'use client';

import type { AgentEvent } from '../contracts';
import { eventTone } from '../lib/client/operator-view';
import styles from './RunEventTimeline.module.css';

export type RunEventTimelineProps = {
  title?: string;
  className?: string;
  runId?: string;
  events: AgentEvent[];
  total: number;
  nextCursor: string | null;
  loading?: boolean;
  error?: string;
  onLoadMore?: () => void;
};

function compareEvents(a: AgentEvent, b: AgentEvent): number {
  const byInstant = Date.parse(a.timestamp) - Date.parse(b.timestamp);
  if (byInstant) return byInstant;
  const fraction = (value: string) => (value.match(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/)?.[1] ?? '').padEnd(6, '0').slice(0, 6);
  return fraction(a.timestamp).localeCompare(fraction(b.timestamp)) || a.id.localeCompare(b.id);
}

export function RunEventTimeline({ title = 'Run event history', className, runId, events, total, nextCursor, loading = false, error, onLoadMore }: RunEventTimelineProps) {
  const ordered = events.slice().sort(compareEvents);
  return <details className={styles.timeline + (className ? ' ' + className : '')} open>
    <summary><span>{title}</span><small>{ordered.length} of {total} events{runId ? ' · ' + runId : ''}</small></summary>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {ordered.length ? <ol className={styles.events}>{ordered.map(event => <li key={event.id} className={styles['tone-' + eventTone(event.type)]}>
      <span>{event.type.replaceAll('_', ' ')} · {event.actor.replaceAll('_', ' ')}</span>
      <strong>{event.summary}</strong>
      <time dateTime={event.timestamp}>{new Date(event.timestamp).toLocaleString()}</time>
    </li>)}</ol> : !loading && !error && <p className={styles.empty}>No run events are recorded.</p>}
    {loading && <p className={styles.loading} role="status">Loading more events…</p>}
    {nextCursor && onLoadMore && <button type="button" className={styles.more} disabled={loading} onClick={onLoadMore}>{loading ? 'Loading…' : `Load more events · ${Math.max(0, total - ordered.length)} remaining`}</button>}
    {!loading && !error && total > ordered.length && !nextCursor && <p className={styles.error}>Only {ordered.length} of {total} events could be loaded.</p>}
  </details>;
}
