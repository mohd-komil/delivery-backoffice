'use client';

import { useId, type MouseEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { DeliveryFocus, DeliveryList, DeliveryTab, View } from '@/lib/contracts';
import { deliveryPageHref } from '@/lib/delivery-page-navigation';
import { canOpenInboxPlan } from '@/lib/inbox-planning-sequence';
import { sourceOrders, sourceServiceLabel, sourceStateLabel } from '@/lib/source';
import { formatDateTime } from '@/lib/time';
import { cn } from '@/lib/utils';
import { deliveryServiceLabel, deliveryServicePlanSummary, deliveryStatusLabel, ProgressBadge } from './delivery-detail-presentation';
import { DataTable, type DataTablePagination } from './ui/data-table';
import { WorkEstimateProvenance } from './delivery-work-time';
import { Button, buttonVariants } from './ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';
import { Input } from './ui/input';
import { BULK_SERVICE_LIMIT } from '@/lib/bulk-services';

type ListItem = DeliveryList['items'][number];
type Planning = NonNullable<ListItem['planning']>;
type ActiveVisit = Planning['activeVisits'][number];
type DisplayVisit = Omit<ActiveVisit, 'status'> & Pick<ListItem['appointments'][number], 'status'>;

function historicalVisits(delivery: ListItem, completedOnly = false): DisplayVisit[] {
  return delivery.appointments
    .filter(({ status }) => completedOnly ? status === 'completed' : status !== 'cancelled')
    .sort((first, second) => Date.parse(second.startsAt) - Date.parse(first.startsAt))
    .map(({ id, status, startsAt, endsAt, assignments }) => ({
      id, status, startsAt, endsAt, crews: assignments.map(({ crewId, crewName }) => ({ id: crewId, name: crewName })),
    }));
}

function openInWorkspace(event: MouseEvent<HTMLAnchorElement>, open: () => void) {
  if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  open();
}

export function DeliveryListTable({ items, selected, onOpen, onPlan, onPrepareRoute, onUpload, pagination, view = 'inbox', includeHistory = false, bulkSelection }: {
  items: DeliveryList['items']; selected: string | null; onOpen: (id: string, tab?: DeliveryTab, focus?: DeliveryFocus) => void; pagination?: DataTablePagination;
  onPlan?: (id: string) => void;
  onPrepareRoute?: (id: string) => void;
  onUpload?: (id: string) => void;
  view?: View; includeHistory?: boolean;
  bulkSelection?: { ids: string[]; onChange: (ids: string[]) => void; disabled: boolean };
}) {
  const t = useTranslations('workspace');
  const labels = useTranslations('deliveryList');
  const deliveryText = useTranslations('delivery');
  const common = useTranslations('common');
  const uploads = useTranslations('documentUpload');
  const bulkText = useTranslations('bulkServices');
  const locale = useLocale();
  const estimateHintId = useId();
  const inbox = view === 'inbox';
  const completed = view === 'completed';
  const supportsHistory = view === 'partially_completed' || view === 'return_required' || view === 'issues';
  const listQuery = new URLSearchParams({ view }).toString();
  const selection = inbox ? bulkSelection : undefined;
  const selectedOnPage = selection ? items.filter(({ id }) => selection.ids.includes(id)).length : 0;
  const allPageSelected = items.length > 0 && selectedOnPage === items.length;

  return <TooltipProvider delayDuration={250}><div className="min-w-0 space-y-2">
    <DataTable className={cn('delivery-table', inbox ? 'inbox-table' : 'min-w-[1000px]')}
      containerClassName={inbox ? 'relative inbox-table-wrap' : 'relative'} caption={labels('caption')} pagination={pagination}
        header={<tr role="row">
          {selection ? <th scope="col" role="columnheader" className="inbox-select-heading"><label><Input type="checkbox" aria-label={bulkText('selectPage')}
            checked={allPageSelected} aria-checked={selectedOnPage > 0 && !allPageSelected ? 'mixed' : allPageSelected}
            ref={(element) => { if (element) element.indeterminate = selectedOnPage > 0 && !allPageSelected; }}
            disabled={selection.disabled || !allPageSelected && selection.ids.length + items.length - selectedOnPage > BULK_SERVICE_LIMIT}
            onChange={(event) => selection.onChange(event.currentTarget.checked ? [...new Set([...selection.ids, ...items.map(({ id }) => id)])] : selection.ids.filter((id) => !items.some((item) => item.id === id)))} />
            <span className="inbox-select-page-label" aria-hidden="true">{bulkText('selectPage')}</span></label></th> : null}
          <th scope="col" className={inbox ? 'inbox-picking' : undefined}>{t('deliverySalesOrders')}</th><th scope="col" className={inbox ? 'inbox-customer' : undefined}>{t('customerDestination')}</th>
          <th scope="col">{labels('status')}</th><th scope="col" className={inbox ? 'inbox-visit' : undefined}>{labels(completed ? 'completionDate' : 'scheduled')}</th>
          <th scope="col" aria-describedby={estimateHintId}>{labels('remaining')}</th><th scope="col">{t('source')}</th><th scope="col" className={inbox ? 'inbox-actions' : undefined}><span className="sr-only">{t('open')}</span></th>
        </tr>}
        rows={items.map((delivery) => {
          const { source, planning } = delivery;
          const servicePlan = deliveryServicePlanSummary(deliveryText, delivery);
          const service = servicePlan?.productServices ?? (source.serviceType ? sourceServiceLabel(source.serviceType, locale) : undefined);
          const differentDefault = inbox ? servicePlan?.differentDefault : null;
          const activeVisits = planning?.activeVisits ?? [];
          const showHistory = supportsHistory && (includeHistory || activeVisits.length === 0);
          const visits = completed || showHistory ? historicalVisits(delivery, completed) : activeVisits;
          const crews = [...new Map(visits.flatMap((visit) => visit.crews.map((crew) => [crew.id, crew] as const))).values()];
          const plan = inbox && onPlan && canOpenInboxPlan(delivery) ? onPlan : null;
          const latestResult = completed ? delivery.appointments.flatMap((visit) => visit.results)
            .sort((first, second) => Date.parse(second.receivedAt) - Date.parse(first.receivedAt))[0] : undefined;
          const showInboxBlocker = inbox && onPlan && !delivery.completedAt && !plan;
          const issue = view === 'issues' || showInboxBlocker ? delivery.issues.find((entry) => entry.status === 'open') : undefined;
          const shortcut: { tab: DeliveryTab; focus?: DeliveryFocus; label: string; reason?: string } | null = showInboxBlocker && delivery.sourceReview
            ? { tab: 'overview', label: t('reviewSource'), reason: labels('sourceReviewBlocked') }
            : latestResult ? { tab: 'history', focus: { appointmentId: latestResult.appointmentId, resultId: latestResult.id, issueId: null, sourceLineId: null }, label: labels('reviewReport') }
              : issue ? { tab: 'issues', focus: { issueId: issue.id, appointmentId: issue.appointmentId ?? null, sourceLineId: null }, label: labels('reviewIssue'), reason: showInboxBlocker ? labels('openIssueBlocked') : undefined }
                : null;
          const overviewHref = deliveryPageHref({ id: delivery.id, tab: 'overview' }, listQuery);
          return <tr key={delivery.id} role="row" className={cn(selected === delivery.id ? 'row-selected' : '', selection?.ids.includes(delivery.id) && 'bg-info/30')}>
            {selection ? <td role="cell" className="inbox-select-cell"><Input type="checkbox" aria-label={bulkText('selectPicking', { name: source.pickingName })} checked={selection.ids.includes(delivery.id)}
              disabled={selection.disabled || !selection.ids.includes(delivery.id) && selection.ids.length >= BULK_SERVICE_LIMIT}
              onChange={(event) => selection.onChange(event.currentTarget.checked ? [...selection.ids, delivery.id] : selection.ids.filter((id) => id !== delivery.id))} /></td> : null}
            <td role="cell" className={inbox ? 'inbox-picking' : 'min-w-40'}><a className="reference" href={overviewHref} onClick={(event) => openInWorkspace(event, () => onOpen(delivery.id))}>{source.pickingName}</a><span className="cell-sub max-w-56 break-words">{sourceOrders(source).map((order) => order.name).join(', ')} · {t('productLines', { count: source.items.length })}</span></td>
            <td role="cell" className={inbox ? 'inbox-customer' : 'min-w-48 max-w-64 break-words'}>
              <strong>{source.customer.name}</strong>
              {source.customer.address ? <span className="cell-sub">{source.customer.address}</span> : null}
              <span className="cell-sub">{[source.customer.city, delivery.geography?.province, delivery.geography?.postalCode, source.customer.country].filter(Boolean).join(', ') || t('destinationMissing')}</span>
              <div className="mt-3 space-y-1.5">
                <span className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{inbox ? deliveryText('productServices') : t('service')}</span>
                {service ? <span className="inline-flex rounded-md bg-info px-2.5 py-1 text-xs font-semibold text-info-foreground">{service}</span> : <span className="muted">{common('notProvided')}</span>}
                {differentDefault ? <span className="cell-sub"><span className="font-medium">{deliveryText('defaultService')}</span> · {deliveryServiceLabel(deliveryText, differentDefault)}</span> : null}
              </div>
            </td>
            <td role="cell" className={inbox ? undefined : 'min-w-44 max-w-56'}>
              {inbox ? <span className="inbox-cell-label" aria-hidden="true">{labels('status')}</span> : null}
              {planning ? <PlanningStatus planning={planning} pickingName={source.pickingName} /> : <span className="muted">{labels('unavailable')}</span>}
              <div className="mt-3 space-y-1.5">
                <span className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{labels(completed || showHistory && visits.length > 0 ? 'visitTeams' : 'teams')}</span>
                {crews.length ? <ul className="space-y-1 font-medium">{crews.map((crew) => <li key={crew.id} className="break-words">{crew.name}</li>)}</ul> : <span className="muted">{labels(planning ? 'unassigned' : 'unavailable')}</span>}
              </div>
            </td>
            <td role="cell" className={inbox ? 'inbox-visit' : 'min-w-56'}>
              {inbox ? <span className="inbox-cell-label" aria-hidden="true">{labels('scheduled')}</span> : null}
              {completed
              ? delivery.completedAt ? <time className="text-xs tabular-nums" dateTime={delivery.completedAt}>{formatDateTime(delivery.completedAt, locale)}</time> : <span className="muted">{labels('unavailable')}</span>
              : <ScheduledVisits visits={visits} hasPlanning={Boolean(planning)} showHistory={showHistory} />}</td>
            <td role="cell" className={inbox ? undefined : 'min-w-44 max-w-52'}>
              {inbox ? <span className="inbox-cell-label" aria-hidden="true">{labels('remaining')}</span> : null}
              <RemainingWork planning={planning} /></td>
            <td role="cell" className={inbox ? undefined : 'min-w-28'}>
              {inbox ? <span className="inbox-cell-label" aria-hidden="true">{t('source')}</span> : null}
              <span className={delivery.sourceReview || delivery.sourceChanged ? 'badge warning' : 'badge success'}>{t(delivery.sourceReview ? 'reviewSource' : delivery.sourceChanged ? 'sourceChanged' : 'imported')}</span><span className="cell-sub">Odoo · {sourceStateLabel(source.sourceState, locale)}</span></td>
            <td role="cell" className={inbox ? 'inbox-actions' : undefined}><div className={cn('flex flex-col gap-2', plan ? 'items-stretch' : 'items-start')}>
              {plan ? <>
                <a className={buttonVariants({ size: 'sm' })} aria-label={labels('planDelivery', { name: source.pickingName })}
                  href={deliveryPageHref({ id: delivery.id, tab: 'visits', openBooking: true }, listQuery)}
                  onClick={(event) => openInWorkspace(event, () => plan(delivery.id))}>{labels('plan')}</a>
                {onPrepareRoute ? <a className={cn(buttonVariants({ size: 'sm', variant: 'ghost' }), 'h-auto min-h-8 whitespace-normal text-foreground underline-offset-4 hover:underline')}
                  aria-label={labels('prepareRouteFor', { name: source.pickingName })}
                  href={deliveryPageHref({ id: delivery.id, tab: 'overview', openNearbyWork: true }, listQuery)}
                  onClick={(event) => openInWorkspace(event, () => onPrepareRoute(delivery.id))}>{labels('prepareRoute')}</a> : null}
              </> : shortcut ? <>
                {shortcut.reason ? <p className="max-w-40 text-xs text-muted-foreground">{shortcut.reason}</p> : null}
                <a className={buttonVariants({ size: 'sm', variant: 'outline' })}
                  href={deliveryPageHref({ id: delivery.id, tab: shortcut.tab, focus: shortcut.focus }, listQuery)}
                  onClick={(event) => openInWorkspace(event, () => onOpen(delivery.id, shortcut.tab, shortcut.focus))}>{shortcut.label}</a>
              </>
                  : <a className="icon-button" aria-label={t('openDelivery', { name: source.pickingName })} href={overviewHref}
                    onClick={(event) => openInWorkspace(event, () => onOpen(delivery.id))}>↗</a>}
              {onUpload && !delivery.completedAt ? <Button size="sm" variant="outline" className="whitespace-nowrap" aria-label={uploads('action', { name: source.pickingName })} onClick={() => onUpload(delivery.id)}>{uploads('title')}</Button> : null}
            </div></td>
          </tr>;
        })} />
    <p id={estimateHintId} className="max-w-4xl text-xs text-muted-foreground">{labels('estimateHint')}</p>
  </div></TooltipProvider>;
}

function PlanningStatus({ planning, pickingName }: { planning: Planning; pickingName: string }) {
  const t = useTranslations('deliveryList');
  const deliveryText = useTranslations('delivery');
  const locale = useLocale();
  if (planning.status !== 'assigned') return <ProgressBadge progress={planning.status} />;
  const assignedVisits = planning.activeVisits.filter((visit) => visit.status === 'booked' && visit.crews.length > 0);
  return <Tooltip>
    <TooltipTrigger asChild><button type="button"
      className="inline-flex rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      aria-label={`${deliveryStatusLabel(deliveryText, planning.status)} · ${t('assignedVisitTime')} · ${pickingName}`}>
      <ProgressBadge progress={planning.status} />
    </button></TooltipTrigger>
    <TooltipContent side="top" align="start">
      <p className="mb-2 font-semibold">{t('assignedVisitTime')}</p>
      {assignedVisits.length ? <ul className="space-y-3">{assignedVisits.map((visit) => <li key={visit.id}>
        <p className="tabular-nums"><time dateTime={visit.startsAt}>{formatDateTime(visit.startsAt, locale)}</time></p>
        <p className="tabular-nums">→ <time dateTime={visit.endsAt}>{formatDateTime(visit.endsAt, locale)}</time></p>
        <p className="mt-1 text-muted-foreground">{visit.crews.map((crew) => crew.name).join(', ')}</p>
      </li>)}</ul> : <p>{t('unavailable')}</p>}
    </TooltipContent>
  </Tooltip>;
}

function ScheduledVisits({ visits, hasPlanning, showHistory }: { visits: DisplayVisit[]; hasPlanning: boolean; showHistory: boolean }) {
  const t = useTranslations('deliveryList');
  const first = visits[0];
  if (!first) return <span className="muted">{t(hasPlanning ? 'unscheduled' : 'unavailable')}</span>;
  return <div>
    <VisitTimes visit={first} />
    <span className="cell-sub">{t(showHistory ? 'visitHistory' : 'activeVisits', { count: visits.length })}</span>
    {visits.length > 1 ? <details className="mt-2 text-xs">
      <summary className="cursor-pointer rounded-sm py-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{t(showHistory ? 'allVisitHistory' : 'allVisits', { count: visits.length })}</summary>
      <ul className="mt-2 space-y-3 border-l border-border pl-3">{visits.map((visit) => <li key={visit.id}>
        <VisitTimes visit={visit} />
        <p className="cell-sub">{visit.crews.map((crew) => crew.name).join(', ') || t('unassigned')}</p>
      </li>)}</ul>
    </details> : null}
  </div>;
}

function VisitTimes({ visit }: { visit: DisplayVisit }) {
  const locale = useLocale();
  const t = useTranslations('delivery');
  return <div className="text-xs tabular-nums">
    <span className="mb-1 block font-medium">{deliveryStatusLabel(t, visit.status)}</span>
    <time dateTime={visit.startsAt} className="block">{formatDateTime(visit.startsAt, locale)}</time>
    <span className="cell-sub">→ <time dateTime={visit.endsAt}>{formatDateTime(visit.endsAt, locale)}</time></span>
  </div>;
}

function RemainingWork({ planning }: { planning: ListItem['planning'] }) {
  const t = useTranslations('deliveryList');
  const timeText = useTranslations('workTimes');
  const estimate = planning?.remainingWorkEstimate;
  return <div>
    <span className="font-medium tabular-nums">{estimate?.minutes === null || estimate?.minutes === undefined
      ? t('unknownEstimate') : t(estimate.basis !== 'no_remaining_work' ? 'provisionalMinutes' : 'minutes', { count: estimate.minutes })}</span>
    {estimate?.basis === 'proportional_remaining_operations' ? <span className="cell-sub">{t('provisional')}</span> : null}
    {estimate ? <WorkEstimateProvenance basis={estimate.basis} estimate={estimate} /> : null}
    {estimate?.exceedsLimit ? <span className="cell-sub text-warning-foreground">{timeText('exceedsLimit')}</span> : null}
    {estimate?.basis === 'no_remaining_work' ? <span className="cell-sub">{t('noRemaining')}</span> : null}
    {estimate?.sourceMinutes !== null && estimate?.sourceMinutes !== undefined ? <span className="cell-sub">{t('sourceMinutes', { count: estimate.sourceMinutes })}</span> : null}
  </div>;
}
