'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Command } from 'cmdk';
import { useLocale, useTranslations } from 'next-intl';
import { apiRequest, errorMessage } from '@/lib/api';
import { routeCatalogueSchema, type RouteCatalogue, type RouteDraftSummary } from '@/lib/route-drafts';
import { formatDateTime } from '@/lib/time';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

const pageSize = 10;

/** Browsing the saved routes catalogue preserves the current route. */
export function RouteDraftSelect({ value, selectedDraft, revision, onChange }: {
  value: string;
  selectedDraft?: RouteDraftSummary;
  revision: number;
  onChange: (value: string) => void;
}) {
  const t = useTranslations('routes');
  const operations = useTranslations('routeOperations');
  const pages = useTranslations('dataTable');
  const locale = useLocale();
  const id = useId();
  const input = useRef<HTMLInputElement | null>(null);
  const command = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [unfilteredTotal, setUnfilteredTotal] = useState(0);
  const [chosen, setChosen] = useState<RouteDraftSummary>();
  const [loaded, setLoaded] = useState<{ key: string; data: RouteCatalogue }>();
  const [failed, setFailed] = useState<{ key: string; error: unknown }>();
  const search = query.trim();
  const requestKey = JSON.stringify([page, search, revision, refresh]);
  const loading = loaded?.key !== requestKey && failed?.key !== requestKey;
  const searchable = unfilteredTotal > 5 || query.length > 0;
  // Published amendments can be newer than the original draft returned by the editor.
  const current = [selectedDraft, loaded?.data.drafts.find((draft) => draft.id === value), chosen]
    .filter((draft): draft is RouteDraftSummary => draft !== undefined && draft.id === value)
    .reduce<RouteDraftSummary | undefined>((latest, draft) => !latest || Date.parse(draft.updatedAt) > Date.parse(latest.updatedAt) ? draft : latest, undefined);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const parameters = new URLSearchParams({ page: String(page), pageSize: String(pageSize), ...(search ? { search } : {}) });
      void apiRequest(`/routes/catalogue?${parameters}`, routeCatalogueSchema, { signal: controller.signal }).then((data) => {
        if (controller.signal.aborted) return;
        setLoaded({ key: requestKey, data });
        setUnfilteredTotal(data.totalDrafts);
        // Persist a clamped page so a later refresh cannot restore an out-of-range page.
        if (data.pagination.page !== page) setPage(data.pagination.page);
      }, (error: unknown) => {
        if (!controller.signal.aborted) setFailed({ key: requestKey, error });
      });
    }, search ? 200 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, page, search, revision, refresh, requestKey]);

  const previousSearchable = useRef(searchable);
  useLayoutEffect(() => {
    if (open && previousSearchable.current !== searchable) (searchable ? input.current : command.current)?.focus();
    previousSearchable.current = searchable;
  }, [open, searchable]);

  function choose(draft?: RouteDraftSummary) {
    setChosen(draft);
    const next = draft?.id ?? '';
    if (next !== value) onChange(next);
    setOpen(false);
  }

  function optionLabel(draft: RouteDraftSummary) {
    return `${t('draftOption', { name: draft.name, count: draft.stopCount })} · ${formatDateTime(draft.departAt, locale)}`;
  }

  function statusLabel(status: RouteDraftSummary['status']) {
    if (!status) return t('routeStatusUnavailable');
    return status === 'draft' ? t('draftStatus') : operations(status);
  }

  const data = loaded?.data;
  const pagination = data?.pagination;
  const first = pagination && pagination.total > 0 ? (pagination.page - 1) * pagination.pageSize + 1 : 0;
  const last = pagination ? Math.min(pagination.page * pagination.pageSize, pagination.total) : 0;
  const failure = failed?.key === requestKey ? failed : null;

  return <div className="space-y-1">
    <p className="text-xs font-medium text-muted-foreground">{t('savedRoutes')}</p>
    <Popover open={open} onOpenChange={(next) => {
    if (next) { setQuery(''); setPage(1); setRefresh((count) => count + 1); }
    setOpen(next);
  }}>
    <PopoverTrigger asChild><button type="button" role="combobox" aria-expanded={open} aria-haspopup="dialog"
      aria-label={t('savedRoutes')} aria-controls={open ? `${id}-popup` : undefined}
      className="flex min-h-12 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-2 text-left text-xs text-foreground shadow-xs outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
      <span className="min-w-0">
        <span className="block truncate">{value ? current ? optionLabel(current) : t('loadingRoute') : t('unsavedDraft')}</span>
        {current ? <span className="mt-0.5 block text-[10px] text-muted-foreground">{statusLabel(current.status)}</span> : null}
      </span>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="shrink-0 text-muted-foreground" aria-hidden="true"><path d="m8 9 4-4 4 4m-8 6 4 4 4-4" /></svg>
    </button></PopoverTrigger>
    <PopoverContent id={`${id}-popup`} aria-label={t('savedRoutes')} className="flex max-h-[min(32rem,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] min-w-64 flex-col overflow-hidden p-0"
      onOpenAutoFocus={(event) => { event.preventDefault(); (searchable ? input.current : command.current)?.focus(); }}>
      <div className="shrink-0 border-b border-border p-1"><Button type="button" variant="ghost" aria-label={t('unsavedDraft')} className="w-full justify-start text-foreground" onClick={() => choose()}>
        <span aria-hidden="true" className={value ? 'invisible' : ''}>✓</span>{t('unsavedDraft')}
      </Button></div>
      <Command id={`${id}-list`} ref={command} tabIndex={-1} shouldFilter={false} label={t('savedRoutes')} defaultValue={value} className="flex min-h-0 flex-1 flex-col">
        {searchable ? <div className="shrink-0 border-b border-border px-3"><Command.Input ref={input} value={query} onValueChange={(next) => { setQuery(next); setPage(1); }}
          placeholder={t('searchDrafts')} aria-label={t('searchDrafts')} maxLength={120}
          className="h-10 w-full border-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground focus:ring-0" /></div> : null}
        <Command.List aria-label={t('savedRoutes')} aria-busy={loading} className="max-h-64 min-h-0 overflow-y-auto overscroll-contain p-1">
          {data?.drafts.map((draft) => <Command.Item key={draft.id} value={draft.id} disabled={loading || failure !== null} onSelect={() => choose(draft)}
            className="flex cursor-default items-start gap-2 rounded-md px-2 py-2 text-xs outline-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-45">
            <span aria-hidden="true" className={`w-4 shrink-0 ${draft.id === value ? '' : 'invisible'}`}>✓</span>
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="block font-medium">{t('draftOption', { name: draft.name, count: draft.stopCount })}</span>
              <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-[10px] text-muted-foreground">{formatDateTime(draft.departAt, locale)}</span>
                <span className={`badge whitespace-normal ${!draft.status || draft.status === 'draft' ? 'neutral' : draft.status === 'closed' ? 'success' : draft.status === 'cancelled' ? 'warning' : 'bg-info text-info-foreground'}`}>{statusLabel(draft.status)}</span>
              </span>
            </span>
          </Command.Item>)}
          {!loading && failure === null && data?.drafts.length === 0 ? <p className="p-4 text-center text-xs text-muted-foreground">{t('noDrafts')}</p> : null}
        </Command.List>
      </Command>
      {loading ? <p role="status" className="shrink-0 border-t border-border px-3 py-2 text-xs text-muted-foreground">{t('loadingDrafts')}</p> : null}
      {failure !== null ? <div role="alert" className="shrink-0 border-t border-border p-3 text-xs text-destructive">{errorMessage(failure.error, locale)} <Button type="button" variant="outline" size="sm" onClick={() => setRefresh((count) => count + 1)}>{t('retryDrafts')}</Button></div> : null}
      {pagination && pagination.totalPages > 1 ? <nav aria-label={pages('navigation', { caption: t('savedRoutes') })} className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs">
        <p aria-live="polite" aria-atomic="true" className="text-muted-foreground tabular-nums">{pages('range', { first, last, total: pagination.total })}</p>
        <div className="flex items-center gap-1"><Button type="button" variant="outline" size="sm" aria-label={pages('previousPage')} aria-controls={`${id}-list`} disabled={loading || failure !== null || pagination.page <= 1} onClick={() => setPage(pagination.page - 1)}>{pages('previous')}</Button>
          <Button type="button" variant="outline" size="sm" aria-label={pages('nextPage')} aria-controls={`${id}-list`} disabled={loading || failure !== null || pagination.page >= pagination.totalPages} onClick={() => setPage(pagination.page + 1)}>{pages('next')}</Button></div>
      </nav> : null}
    </PopoverContent>
    </Popover>
  </div>;
}
