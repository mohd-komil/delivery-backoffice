import type { ReactNode } from 'react';
import { Icon } from './icon';

export function Notice({ children, tone = 'error' }: { children: ReactNode; tone?: 'error' | 'info' }) {
  return <div role={tone === 'error' ? 'alert' : 'status'} className={`notice notice-${tone}`}><Icon name="alert" /> <div>{children}</div></div>;
}

export function Loading({ children }: { children: ReactNode }) {
  return <div className="panel min-h-44 overflow-hidden p-5 sm:p-6" role="status" aria-live="polite" aria-atomic="true" aria-busy="true">
    <div className="flex items-center gap-3">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-muted-surface" aria-hidden="true">
        <span className="spinner motion-reduce:animate-none" />
      </span>
      <span className="text-sm font-medium text-foreground">{children}</span>
    </div>
    <div className="mt-5 grid gap-2.5" aria-hidden="true">
      <span className="h-3 w-3/4 max-w-80 rounded bg-muted-surface motion-safe:animate-pulse" />
      <span className="h-3 w-full max-w-lg rounded bg-muted-surface motion-safe:animate-pulse" />
      <span className="h-3 w-1/2 max-w-56 rounded bg-muted-surface motion-safe:animate-pulse" />
    </div>
  </div>;
}
