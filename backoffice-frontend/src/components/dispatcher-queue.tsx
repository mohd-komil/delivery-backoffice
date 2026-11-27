'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { z } from 'zod';
import { dispatcherContentText } from '@/i18n/dispatcher';
import { apiRequest, errorMessage } from '@/lib/api';
import type { DeliveryFocus, DeliveryTab } from '@/lib/contracts';
import { dispatcherFiltersSchema, dispatcherKindSchema, dispatcherListSchema, dispatcherOwnerSchema, dispatcherQuery, type DispatcherCase, type DispatcherFilters, type DispatcherList, type DispatcherOwner } from '@/lib/dispatcher';
import { formatDateTime } from '@/lib/time';
import { Empty, Field, Notice, Pending } from './ui';
import { Button } from './ui/button';
import { Combobox } from './ui/combobox';
import { DataTable } from './ui/data-table';
import { Input } from './ui/input';
import { PageHeadingTitle } from './page-help';
import { DispatcherCaseDialog } from './dispatcher-case-dialog';
import { DetailIcon, type DetailIconName } from './delivery-detail-presentation';

const initialFilters = dispatcherFiltersSchema.parse({ status: 'open', kind: 'all', owner: 'all', page: 1 });
const kindIcons = { source_review: 'file', address_review: 'location', issue: 'alert', signature_refusal: 'shield', evidence: 'instructions', cargo: 'package' } satisfies Record<DispatcherCase['kind'], DetailIconName>;

export function DispatcherQueue({ refreshKey = 0, active = true, onOpenDelivery, onOpenRouteDraft }: {
  refreshKey?: number; active?: boolean; onOpenDelivery: (id: string, tab?: DeliveryTab, focus?: DeliveryFocus) => void; onOpenRouteDraft: (id: string) => void;
}) {
  const t = useTranslations('dispatcher');
  const locale = useLocale();
  const [filters, setFilters] = useState<DispatcherFilters>(initialFilters);
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; data: DispatcherList; owners: DispatcherOwner[] } | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [activation, setActivation] = useState({ active, revision: 0 });
  if (activation.active !== active) setActivation({ active, revision: activation.revision + 1 });
  const query = dispatcherQuery(filters);
  const key = `${query}:${revision}:${refreshKey}:${activation.revision}`;
  const ready = loaded?.key === key && failure === null;
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void Promise.all([apiRequest(`/dispatcher/queue?${query}`, dispatcherListSchema, { signal: controller.signal }),
      apiRequest('/dispatcher/owners', z.array(dispatcherOwnerSchema), { signal: controller.signal })]).then(([data, owners]) => {
      if (controller.signal.aborted) return;
      const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
      if (data.page > lastPage) { setFilters((current) => ({ ...current, page: lastPage })); return; }
      setLoaded({ key, data, owners }); setFailure(null);
    }, (error: unknown) => { if (!controller.signal.aborted) setFailure(error); });
    return () => controller.abort();
  }, [query, key, active]);
  function refresh() { setFailure(null); setRevision((value) => value + 1); }
  function openOriginal(item: DispatcherCase) {
    const target = item.target;
    if (target.section === 'routes' && target.routeId) onOpenRouteDraft(target.routeId);
    else if (target.section === 'deliveries' && target.deliveryId) onOpenDelivery(target.deliveryId, target.tab ?? 'overview', item.origin);
  }
  const data = loaded?.data;
  const filtered = filters.status !== 'open' || filters.kind !== 'all' || filters.owner !== 'all' || filters.view !== 'all' || filters.search !== '' || search !== '';
  const kinds = dispatcherKindSchema.options.filter((kind) => filters.view === 'all' || (kind === 'address_review') === (filters.view === 'data_quality'));
  function clear() { setSearch(''); setFailure(null); setFilters(initialFilters); }
  return <>
    <div className="page-heading"><div><p className="eyebrow">{t('eyebrow')}</p><PageHeadingTitle title={t('title')} topic="decisions" /><p className="subtitle">{t('subtitle')}</p></div>
      <Button type="button" variant="outline" disabled={!ready && failure === null} onClick={refresh}>{t('refresh')}</Button></div>
    <section aria-label={t('filters')} className="mb-4 rounded-xl border border-border bg-card p-4 shadow-sm sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="text-sm font-semibold">{t('filters')}</h2><p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t('sortHelp')}</p></div>
        {data ? <span className="rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs font-medium tabular-nums">{t('counts', { open: data.counts.open, resolved: data.counts.resolved })}</span> : null}
      </div>
      <div role="group" aria-label={t('view')} className="mb-4 flex flex-wrap gap-2">
        {(['all', 'operational', 'data_quality'] as const).map((view) => <Button key={view} type="button" size="sm" variant={filters.view === view ? 'default' : 'outline'} aria-pressed={filters.view === view}
          onClick={() => { setFailure(null); setFilters((current) => ({ ...current, view, kind: 'all', page: 1 })); }}>{t(view === 'all' ? 'allCases' : view)}</Button>)}
      </div>
      <form className="mb-4 flex flex-wrap items-end gap-2 [&>.field]:m-0 [&>.field]:min-w-48 [&>.field]:flex-1" onSubmit={(event) => {
        event.preventDefault(); setFailure(null); setFilters((current) => ({ ...current, search: dispatcherFiltersSchema.shape.search.parse(search), page: 1 }));
      }}>
        <Field label={t('search')}><Input type="search" name="dispatcherSearch" maxLength={200} placeholder={t('searchPlaceholder')} value={search} onChange={(event) => setSearch(event.target.value)} /></Field>
        <Button type="submit" variant="outline">{t('applySearch')}</Button>
        <Button type="button" variant="ghost" disabled={!filtered} onClick={clear}>{t('clearFilters')}</Button>
      </form>
      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-3 [&>.field]:m-0 [&>.field]:min-w-0">
      <Field label={t('status')}><Combobox value={filters.status} onChange={(event) => { setFailure(null); setFilters((current) => ({ ...current, page: 1, status: dispatcherFiltersSchema.shape.status.parse(event.target.value) })); }}>{(['open', 'resolved', 'all'] as const).map((status) => <option key={status} value={status}>{t(status)}</option>)}</Combobox></Field>
      <Field label={t('kind')}><Combobox value={filters.kind} onChange={(event) => { setFailure(null); setFilters((current) => ({ ...current, page: 1, kind: dispatcherFiltersSchema.shape.kind.parse(event.target.value) })); }}><option value="all">{t('all')}</option>{kinds.map((kind) => <option key={kind} value={kind}>{t(kind)}{data ? ` (${data.counts.kinds[kind]})` : ''}</option>)}</Combobox></Field>
      <Field label={t('ownerFilter')}><Combobox value={filters.owner} onChange={(event) => { setFailure(null); setFilters((current) => ({ ...current, page: 1, owner: dispatcherFiltersSchema.shape.owner.parse(event.target.value) })); }}>{(['all', 'unassigned', 'mine'] as const).map((owner) => <option key={owner} value={owner}>{t(owner)}</option>)}{loaded?.owners.map((owner) => <option key={owner.id} value={owner.id}>{owner.name}</option>)}</Combobox></Field>
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">{t('countsHelp')} {filters.status !== 'open' ? t('resolvedHistoryHelp') : ''}</p>
    </section>
    <div className="mb-3 min-h-6 text-xs" role="status">{failure ? <Notice tone="error">{t('failed')} {errorMessage(failure, locale)} <Button type="button" variant="outline" size="sm" onClick={refresh}>{t('retry')}</Button></Notice> : !ready && data ? t('refreshing') : null}</div>
    {!data && !failure ? <Pending>{t('loading')}</Pending> : null}
    {data ? <DataTable caption={t('title')} containerClassName="dispatcher-table-region" className="table-fixed [&_td]:align-top [&_th]:align-top [&_td]:px-3 [&_th]:px-3 lg:[&_td]:px-5 lg:[&_th]:px-5" resetKey={query}
      header={<tr><th scope="col" className="w-[38%]">{t('caseAndDelivery')}</th><th scope="col" className="w-[36%]">{t('nextAction')}</th><th scope="col" className="w-[26%]">{t('ownerAndStatus')}</th></tr>}
      pagination={{ page: data.page, pageSize: data.pageSize, total: data.total, disabled: !ready, onPageChange: (page) => setFilters((current) => ({ ...current, page })) }}
      rows={data.items.map((item) => <tr key={item.key}>
        <th scope="row" className="whitespace-normal text-sm font-normal normal-case tracking-normal [overflow-wrap:anywhere]">
          <div className="mb-2 flex items-center gap-2"><span className={`inline-flex size-7 shrink-0 items-center justify-center rounded-md ${item.kind === 'address_review' ? 'bg-muted text-muted-foreground' : 'bg-info text-info-foreground'}`}><DetailIcon name={kindIcons[item.kind]} className="size-4" /></span>
            <button type="button" className="text-button text-left text-xs font-medium" disabled={!ready} onClick={() => setSelected(item.key)}>{t(item.kind)}</button></div>
          <strong className="text-sm font-semibold text-foreground">{item.pickingName ?? item.customerName ?? t('notProvided')}</strong>
          <span className="cell-sub">{item.customerName}</span><span className="cell-sub">{[item.orderName, item.productName].filter(Boolean).join(' · ')}</span>
          {item.origin.sourceLineId ? <span className="cell-sub font-mono">{t('line', { id: item.origin.sourceLineId })}</span> : null}
          <div className="mt-3 flex flex-wrap gap-x-3 gap-y-2"><button type="button" className="text-button text-left text-xs" disabled={!ready} onClick={() => setSelected(item.key)}>{t('details')}</button>
            <button type="button" className="text-button text-left text-xs" disabled={!ready || (item.target.section === 'routes' ? !item.target.routeId : !item.target.deliveryId)} onClick={() => openOriginal(item)}>{t('openOriginal')}</button></div>
        </th>
        <td className="whitespace-normal text-xs leading-relaxed [overflow-wrap:anywhere]"><p className="mb-1.5 font-medium text-foreground">{dispatcherContentText(item.title, locale)}</p>
          <p className="text-muted-foreground">{dispatcherContentText(item.nextAction ?? item.description, locale)}</p>{item.coordinationStale ? <p className="mt-2 rounded-md bg-warning p-2 text-warning-foreground">{t('coordinationStale')}</p> : null}</td>
        <td className="whitespace-normal text-xs [overflow-wrap:anywhere]"><span className={`badge ${item.status === 'open' ? 'warning' : 'success'}`}>{t(item.status)}</span>
          <p className="mt-3 font-medium text-foreground">{item.owner?.name ?? t('unassigned')}</p><span className="cell-sub">{item.ownerSource === 'source' ? t('inheritedOwner') : item.ownerSource === 'coordination' ? t('explicitOwner') : t('needsCoordinator')}</span>
          <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">{item.updatedAt ? <>{t('lastCoordinated')}<br />{formatDateTime(item.updatedAt, locale)}</> : t('notCoordinated')}</p>
        </td>
      </tr>)} emptyRow={<tr><td colSpan={3}><Empty title={t('empty')}>{t('emptyHelp')}{filtered ? <Button type="button" variant="outline" size="sm" className="mt-3" onClick={clear}>{t('clearFilters')}</Button> : null}</Empty></td></tr>} /> : null}
    {selected ? <DispatcherCaseDialog key={selected} active={active} caseKey={selected} refreshKey={`${revision}:${refreshKey}:${activation.revision}`} owners={loaded?.owners ?? []}
      onClose={() => setSelected(null)} onSaved={refresh} onOpenOriginal={openOriginal} /> : null}
  </>;
}
