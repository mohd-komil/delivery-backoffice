'use client';

import { useEffect, useId, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { apiRequest, errorMessage } from '@/lib/api';
import { inboxRouteSelectionInput, inboxRouteSelectionResponse, type InboxRouteSelection } from '@/lib/inbox-route-selection';
import { MAX_ROUTE_STOPS, type RouteJob } from '@/lib/route-drafts';
import { Button } from './ui/button';
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from './ui/dialog';
import { Notice, Pending } from './ui';

type Review = { scope: string; attempt: number } & ({ status: 'loaded'; data: InboxRouteSelection } | { status: 'failed'; error: unknown });

export function InboxAddToRoute({ selectedIds, disabled, onOpenRoute }: {
  selectedIds: string[];
  disabled: boolean;
  onOpenRoute: (jobs: RouteJob[]) => void;
}) {
  const t = useTranslations('inboxAddToRoute');
  const locale = useLocale();
  const introId = useId();
  const limitId = useId();
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [review, setReview] = useState<Review | null>(null);
  const scope = selectedIds.join(',');
  const selection = inboxRouteSelectionInput.safeParse({ deliveryIds: selectedIds });
  const current = review?.scope === scope && review.attempt === attempt ? review : null;

  useEffect(() => {
    if (!open) return;
    const input = inboxRouteSelectionInput.safeParse({ deliveryIds: scope.split(',') });
    if (!input.success) return;
    const controller = new AbortController();
    void apiRequest('/routes/jobs/selection', inboxRouteSelectionResponse(input.data.deliveryIds), {
      method: 'POST', body: JSON.stringify(input.data), signal: controller.signal,
    }).then((data) => {
      if (!controller.signal.aborted) setReview({ scope, attempt, status: 'loaded', data });
    }, (error: unknown) => {
      if (!controller.signal.aborted) setReview({ scope, attempt, status: 'failed', error });
    });
    return () => controller.abort();
  }, [open, scope, attempt]);

  const items = current?.status === 'loaded' ? current.data.items : [];
  const jobs = items.flatMap(({ status, job }) => status === 'ready' && job ? [job] : []);
  const overLimit = selectedIds.length > MAX_ROUTE_STOPS;

  return <>
    <Dialog open={open} onOpenChange={(value) => { setOpen(value); setReview(null); }}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" disabled={disabled || !selection.success} aria-describedby={overLimit ? limitId : undefined}>
          {t('action')}
        </Button>
      </DialogTrigger>
      <DialogContent className="dialog w-[calc(100vw-2rem)] max-w-xl max-h-[85dvh] overflow-y-auto" aria-describedby={introId}>
        <DialogTitle className="text-lg font-semibold">{t('action')}</DialogTitle>
        <p id={introId} className="mt-2 text-sm text-muted-foreground">{t('description')}</p>
        {!current && selection.success ? <Pending>{t('checking')}</Pending> : null}
        {!selection.success ? <Notice>{t('selectionChanged')}</Notice> : null}
        {current?.status === 'failed' ? <div className="mt-4 flex flex-wrap items-center gap-2">
          <Notice tone="error">{errorMessage(current.error, locale)}</Notice>
          <Button type="button" size="sm" variant="outline" onClick={() => setAttempt((value) => value + 1)}>{t('retry')}</Button>
        </div> : null}
        {current?.status === 'loaded' ? <div className="mt-4 grid gap-2">
          <p className="text-sm font-medium" role="status">{t('summary', { ready: jobs.length, skipped: items.length - jobs.length })}</p>
          <ol className="max-h-72 overflow-y-auto rounded-md border border-border divide-y divide-border">
            {items.map(({ deliveryId, pickingName, status, job }, index) => <li key={deliveryId} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3 py-2.5 text-sm">
              <span className="break-words font-medium">{pickingName ?? t('selectedPicking', { number: index + 1 })}</span>
              <span className="text-muted-foreground">{t(status)}</span>
              {status === 'ready' && (job.point === null || job.suggestedWorkMinutes === null) ? <span className="flex basis-full flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {job.point === null ? <span>{t('missingLocation')}</span> : null}
                {job.suggestedWorkMinutes === null ? <span>{t('missingDuration')}</span> : null}
              </span> : null}
            </li>)}
          </ol>
          {jobs.length === 0 ? <p className="text-sm text-muted-foreground">{t('noReady')}</p> : null}
        </div> : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <DialogClose asChild><Button type="button" variant="ghost">{t('cancel')}</Button></DialogClose>
          <Button type="button" disabled={disabled || !selection.success || jobs.length === 0} onClick={() => {
            setOpen(false);
            setReview(null);
            onOpenRoute(jobs);
          }}>{t('openDraft')}</Button>
        </div>
      </DialogContent>
    </Dialog>
    {overLimit ? <p id={limitId} className="basis-full text-xs text-muted-foreground">{t('limit', { limit: MAX_ROUTE_STOPS })}</p> : null}
  </>;
}
