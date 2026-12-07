'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { apiRequest, ApiError, errorMessage, mutate } from '@/lib/api';
import { BULK_SERVICE_LIMIT, bulkServiceApplyPayload, bulkServiceApplySchema, bulkServicePreviewSchema, bulkServiceSelectionSchema, type BulkServicePreview } from '@/lib/bulk-services';
import { serviceTypeSchema, type ServiceType } from '@/lib/service-types';
import { workCommandAttempt, type WorkCommandAttempt } from '@/lib/visit-work';
import type { RouteJob } from '@/lib/route-drafts';
import { deliveryServiceLabel } from './delivery-detail-presentation';
import { InboxAddToRoute } from './inbox-add-to-route';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Combobox } from './ui/combobox';
import { Field, Notice, Pending } from './ui';

type ApplyPayload = ReturnType<typeof bulkServiceApplyPayload>;
type PreviewDraft = { scope: string; data: BulkServicePreview; checked: string[] };

export function InboxBulkServices({ selectedIds, onSelectionChange, filterQuery, total, pageIds = [], refreshKey = 0, disabled, onApplied, onOpenRoute }: {
  selectedIds: string[]; onSelectionChange: (ids: string[]) => void; filterQuery: string;
  total: number; pageIds?: string[]; refreshKey?: number; disabled: boolean; onApplied: () => void;
  onOpenRoute?: (jobs: RouteJob[]) => void;
}) {
  const t = useTranslations('bulkServices');
  const inboxRouteText = useTranslations('inboxAddToRoute');
  const services = useTranslations('delivery');
  const locale = useLocale();
  const descriptionId = useId();
  const [open, setOpen] = useState(false);
  const [service, setService] = useState<ServiceType | ''>('');
  const [draft, setDraft] = useState<PreviewDraft | null>(null);
  const [busy, setBusy] = useState<'selection' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [rejectedScope, setRejectedScope] = useState<string | null>(null);
  const [failedApply, setFailedApply] = useState(false);
  const [previewPage, setPreviewPage] = useState(1);
  const [matchingSelection, setMatchingSelection] = useState<{ ids: string[]; filterQuery: string; refreshKey: number } | null>(null);
  const request = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const attempt = useRef<WorkCommandAttempt<ApplyPayload> | null>(null);
  // Preview versions are checked atomically by the server. An ordinary list refresh
  // must not discard an uncertain command's retry identity.
  const scope = JSON.stringify([selectedIds, service]);
  const latest = useRef({ scope, filterQuery, refreshKey });
  useLayoutEffect(() => { latest.current = { scope, filterQuery, refreshKey }; }, [scope, filterQuery, refreshKey]);
  const pageSelected = pageIds.length > 0 && pageIds.length === selectedIds.length && pageIds.every((id, index) => id === selectedIds[index]);
  const allMatchingSelected = matchingSelection?.ids === selectedIds
    && matchingSelection.filterQuery === filterQuery && matchingSelection.refreshKey === refreshKey && selectedIds.length === total;
  const tooManyMatches = total > BULK_SERVICE_LIMIT;
  const stale = draft !== null && (draft.scope !== scope || rejectedScope === scope);
  const retrying = failedApply && !stale;
  const payload = draft ? bulkServiceApplyPayload(draft.data, draft.checked) : null;
  const previewPages = Math.max(1, Math.ceil((draft?.data.items.length ?? 0) / 10));
  const failureMessage = error instanceof ApiError && (error.status === 413 || error.code === 'BULK_SERVICE_SELECTION_TOO_LARGE')
    ? t('tooLarge') : errorMessage(error, locale);

  useEffect(() => () => { request.current?.abort(); }, [scope, filterQuery, refreshKey]);

  async function selectMatching() {
    if (busy || disabled || tooManyMatches || allMatchingSelected) return;
    const filter = filterQuery;
    const previousScope = scope;
    const controller = new AbortController();
    request.current?.abort(); request.current = controller;
    setBusy('selection'); setError(null);
    try {
      const result = await apiRequest(`/deliveries/bulk-services/selection${filter ? `?${filter}` : ''}`, bulkServiceSelectionSchema, { signal: controller.signal });
      if (controller.signal.aborted || latest.current.filterQuery !== filter
        || latest.current.scope !== previousScope || latest.current.refreshKey !== refreshKey) return;
      if (result.total > result.limit) { setError(new Error(t('limit', { limit: result.limit }))); return; }
      setMatchingSelection({ ids: result.deliveryIds, filterQuery: filter, refreshKey });
      onSelectionChange(result.deliveryIds);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally { if (request.current === controller) setBusy(null); }
  }

  async function preview() {
    if (!service || !selectedIds.length || busy || retrying) return;
    const capturedScope = scope;
    const controller = new AbortController();
    request.current?.abort(); request.current = controller;
    setBusy('preview'); setError(null);
    try {
      const result = await apiRequest('/deliveries/bulk-services/preview', bulkServicePreviewSchema,
        { method: 'POST', body: JSON.stringify({ service, deliveryIds: selectedIds }), signal: controller.signal });
      if (controller.signal.aborted || latest.current.scope !== capturedScope) return;
      const returned = new Set(result.items.map(({ id }) => id));
      if (result.service !== service || returned.size !== selectedIds.length || selectedIds.some((id) => !returned.has(id))) {
        throw new ApiError(502, 'The backend returned an unexpected response. Refresh after checking API versions.');
      }
      setDraft({ scope: capturedScope, data: result, checked: result.items.filter(({ status, version }) => status === 'eligible' && version !== null).map(({ id }) => id) });
      setPreviewPage(1);
      setRejectedScope(null); setFailedApply(false); attempt.current = null;
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally { if (request.current === controller) setBusy(null); }
  }

  async function apply() {
    if (!draft || !payload?.deliveries.length || stale || submitting.current || busy) return;
    const command = workCommandAttempt(payload, attempt.current);
    attempt.current = command;
    submitting.current = true; setBusy('apply'); setError(null);
    try {
      const result = await mutate('/deliveries/bulk-services/apply', bulkServiceApplySchema, { ...command.payload, requestId: command.requestId });
      toast.success(t('saved', { count: result.updatedIds.length }));
      setFailedApply(false); setOpen(false);
      setDraft(null); attempt.current = null;
      onSelectionChange([]); onApplied();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        setRejectedScope(scope); setFailedApply(false); setError(null);
      } else { setError(failure); setFailedApply(true); }
    } finally { submitting.current = false; setBusy(null); }
  }

  function changeOpen(next: boolean) {
    if (busy === 'apply') return;
    if (!next) { request.current?.abort(); setBusy(null); }
    setOpen(next);
  }

  const title = onOpenRoute ? inboxRouteText('selection') : t('title');
  return <section aria-label={title} className="mb-4 space-y-3 rounded-lg border border-border bg-muted/20 p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h3 className="text-sm font-semibold">{title}</h3><p className="mt-1 text-xs text-muted-foreground" role="status">{t('selected', { count: selectedIds.length })}</p></div>
      <div className="flex min-w-0 flex-wrap gap-2">
        {pageIds.length > 0 ? <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal text-left"
          disabled={disabled || busy !== null || pageSelected} onClick={() => { setError(null); onSelectionChange(pageIds); }}>
          {t(pageSelected ? 'pageSelected' : 'selectOnlyPage', { count: pageIds.length })}
        </Button> : null}
        {total > pageIds.length ? <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal text-left"
          disabled={disabled || busy !== null || tooManyMatches || allMatchingSelected} onClick={() => { void selectMatching(); }}>
          {busy === 'selection' ? t('selecting') : t(allMatchingSelected ? 'matchingSelected' : 'selectMatching', { count: total })}
        </Button> : null}
        <Button type="button" variant="ghost" size="sm" disabled={!selectedIds.length || busy !== null} onClick={() => onSelectionChange([])}>{t('clear')}</Button>
      </div>
    </div>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant={onOpenRoute ? 'outline' : 'default'} disabled={!selectedIds.length || disabled || busy !== null} onClick={() => { setError(null); setOpen(true); }}>{t('title')}</Button>
      {onOpenRoute ? <InboxAddToRoute selectedIds={selectedIds} disabled={disabled || busy !== null} onOpenRoute={onOpenRoute} /> : null}
    </div>
    <p className="text-xs text-muted-foreground">{t('selectionHelp', { limit: BULK_SERVICE_LIMIT })}</p>
    {tooManyMatches ? <Notice>{t('limit', { limit: BULK_SERVICE_LIMIT })}</Notice> : null}
    {!open && error ? <Notice tone="error">{failureMessage}</Notice> : null}
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="dialog w-[calc(100vw-2rem)] max-w-4xl max-h-[85dvh] overflow-y-auto" aria-describedby={descriptionId}>
        <DialogTitle className="text-lg font-semibold">{t('title')}</DialogTitle>
        <p id={descriptionId} className="mt-2 text-sm text-muted-foreground">{t('description')}</p>
        <p className="mt-3 text-sm font-medium">{t('selected', { count: selectedIds.length })}</p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1"><Field label={t('chooseService')}>
            <Combobox value={service} aria-label={t('chooseService')}
              disabled={busy !== null || retrying} onChange={(event) => { const result = serviceTypeSchema.safeParse(event.currentTarget.value); setService(result.success ? result.data : ''); setError(null); }}>
              <option value="">{t('choose')}</option>
              {serviceTypeSchema.options.map((value) => <option key={value} value={value}>{deliveryServiceLabel(services, value)}</option>)}
            </Combobox>
          </Field></div>
          <Button type="button" variant={draft && !stale ? 'outline' : 'default'} disabled={!service || busy !== null || retrying || disabled || !selectedIds.length} onClick={() => { void preview(); }}>{t('preview')}</Button>
        </div>
        {busy === 'preview' ? <Pending>{t('previewing')}</Pending> : null}
        {stale ? <div className="mt-4"><Notice>{t('stale')}</Notice></div> : null}
        {error ? <div className="mt-4"><Notice tone="error">{failureMessage}</Notice></div> : null}
        {retrying ? <p className="mt-3 text-sm text-muted-foreground" role="status">{t('retryHelp')}</p> : null}
        {draft ? <div className="mt-5 space-y-3" aria-busy={busy === 'apply'}>
          <p className="text-sm text-muted-foreground">{t('previewHelp')}</p>
          <p className="text-sm font-medium" role="status">{t('summary', { eligible: draft.data.items.filter(({ status }) => status === 'eligible').length, skipped: draft.data.items.filter(({ status }) => status !== 'eligible').length })}</p>
          {draft.data.items.slice((previewPage - 1) * 10, previewPage * 10).map((item) => <details key={item.id} className="rounded-md border border-border bg-muted/20 p-3">
            <summary className="cursor-pointer rounded-sm text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="font-semibold">{item.pickingName ?? item.id}</span><span className="ml-2 text-muted-foreground">{t(item.status)}{item.reason ? ` · ${t(item.reason)}` : ''}</span>
              <span className="mt-1 block text-xs text-muted-foreground">{t('lines', { changed: item.lines.filter(({ change }) => change === 'will_change').length, kept: item.lines.filter(({ change }) => change === 'kept').length })}</span>
            </summary>
            <label className="my-3 flex min-h-8 items-center gap-2 text-sm">
              <Input type="checkbox" aria-label={t('selectEligible', { name: item.pickingName ?? item.id })} checked={draft.checked.includes(item.id)}
                disabled={item.status !== 'eligible' || item.version === null || stale || busy !== null || retrying}
                onChange={(event) => { const checked = event.currentTarget.checked; setDraft((current) => current ? { ...current, checked: checked ? [...current.checked, item.id] : current.checked.filter((id) => id !== item.id) } : null); }} />
              {t('selectEligible', { name: item.pickingName ?? item.id })}
            </label>
            <ul className="divide-y divide-border">{item.lines.map((line) => <li key={line.sourceLineId} className="grid gap-1 py-3 text-xs sm:grid-cols-[1fr_1.2fr] sm:gap-4">
              <div><p className="font-medium">{line.productName}</p>{line.orderName ? <p className="mt-1 text-muted-foreground">{line.orderName}</p> : null}</div>
              <div><p>{line.currentService ? deliveryServiceLabel(services, line.currentService) : t('unknown')} → {line.nextService ? deliveryServiceLabel(services, line.nextService) : t('unknown')}</p>
                <p className={line.change === 'will_change' ? 'mt-1 font-medium text-info-foreground' : 'mt-1 text-muted-foreground'}>{t(line.change)}{line.reason ? ` · ${t(line.reason)}` : ''}</p></div>
            </li>)}</ul>
          </details>)}
          {previewPages > 1 ? <nav className="flex flex-wrap items-center justify-between gap-2" aria-label={t('preview')}>
            <Button type="button" size="sm" variant="outline" disabled={previewPage === 1} onClick={() => setPreviewPage((page) => page - 1)}>{t('previous')}</Button>
            <span className="text-xs tabular-nums">{t('page', { page: previewPage, total: previewPages })}</span>
            <Button type="button" size="sm" variant="outline" disabled={previewPage === previewPages} onClick={() => setPreviewPage((page) => page + 1)}>{t('next')}</Button>
          </nav> : null}
          {!payload?.deliveries.length ? <p className="text-sm text-muted-foreground">{t('noEligible')}</p> : null}
        </div> : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" disabled={busy === 'apply'} onClick={() => changeOpen(false)}>{t('cancel')}</Button>
          {draft ? <Button type="button" disabled={busy !== null || stale || disabled || !payload?.deliveries.length} onClick={() => { void apply(); }}>
            {busy === 'apply' ? t('applying') : retrying ? t('retry') : t('apply', { count: payload?.deliveries.length ?? 0 })}
          </Button> : null}
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}
