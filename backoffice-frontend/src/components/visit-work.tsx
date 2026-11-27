'use client';

import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useId, useRef, useState, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { Appointment, AppointmentPlanning, Delivery, DeliveryDetail, LineService, WorkLine, WorkScope } from '@/lib/contracts';
import { sourceLineLabel } from '@/lib/source';
import { formatDateTime } from '@/lib/time';
import { initialWorkDrafts, rebaseWorkDrafts, validateWorkDrafts, visitWorkReviewReason, workCapacity, workCommandAttempt, workFormData, workLineBlocked, workOperations, type WorkCommandAttempt, type WorkDraft } from '@/lib/visit-work';
import { ActionForm, Field, Notice, textField } from './ui';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion';
import { Button } from './ui/button';
import { Card, CardContent, CardHeader } from './ui/card';
import { Input } from './ui/input';
import { DataTable } from './ui/data-table';
import { DetailIcon, deliveryServiceLabel } from './delivery-detail-presentation';

type Source = Delivery['source'];

export function WorkAvailabilityTable({ source, lines }: { source: Source; lines: readonly LineService[] }) {
  const t = useTranslations('workPlan');
  const locale = useLocale();
  const format = useFormatter();
  const items = new Map(source.items.map((item) => [item.sourceLineId, item]));
  return <section className="mt-4 rounded-lg border border-border p-3">
    <h4 className="mb-3 font-medium">{t('title')}</h4>
    <DataTable caption={t('caption')} className="min-w-[720px]" header={<tr>{(['item', 'operation', 'total', 'done', 'remaining', 'reserved', 'available'] as const).map((key) => <th scope="col" key={key}>{t(key)}</th>)}</tr>}
      rows={lines.flatMap((line) => {
        const item = items.get(line.sourceLineId);
        if (!item) return [];
        return workOperations.filter((operation) => line[operation.total] > 0 || line[operation.done] > 0 || line[operation.reserved] > 0).map((operation) => <tr key={`${line.sourceLineId}:${operation.key}`}>
          <th scope="row" className="max-w-xs whitespace-normal text-xs font-medium normal-case">{sourceLineLabel(source, item, locale)}<span className="cell-sub">{item.uom}</span></th>
          <td>{t(operation.label)}</td>
          {[operation.total, operation.done, operation.remaining, operation.reserved].map((key) => <td key={key} className="tabular-nums">{format.number(line[key] / 1000)}</td>)}
          <td className="tabular-nums">{line.planningBlockedReason ? <>
            <span className="badge warning">{t('availabilityReview')}</span>
            <span className="cell-sub max-w-64 whitespace-normal">{t(line.planningBlockedReason)}</span>
          </> : format.number(line[operation.available] / 1000)}</td>
        </tr>);
      })} />
  </section>;
}

export function WorkScopeFields({ source, lines, drafts, onChange, scope, editing = false }: {
  source: Source; lines: readonly LineService[]; drafts: readonly WorkDraft[]; onChange: (drafts: WorkDraft[]) => void; scope?: WorkScope; editing?: boolean;
}) {
  const t = useTranslations('workPlan');
  const locale = useLocale();
  const format = useFormatter();
  const items = new Map(source.items.map((item) => [item.sourceLineId, item]));
  const linesById = new Map(lines.map((line) => [line.sourceLineId, line]));
  const selected = drafts.filter((draft) => workOperations.some((operation) => Number(draft[operation.key]) > 0)).length;
  function update(sourceLineId: number, change: Partial<Omit<WorkDraft, 'sourceLineId'>>) {
    onChange(drafts.map((draft) => draft.sourceLineId === sourceLineId ? { ...draft, ...change } : draft));
  }
  function selectAvailable() {
    const includingThisVisit = lines.map((line) => ({ ...line,
      availableDeliveryMilli: workCapacity(line, workOperations[0], scope),
      availableInstallationMilli: workCapacity(line, workOperations[1], scope),
      availableCollectionMilli: workCapacity(line, workOperations[2], scope),
    }));
    onChange(initialWorkDrafts(includingThisVisit, undefined, editing));
  }
  return <div className="work-scope-fields">
    <p className="small muted">{t('scopeIntro')}</p>
    {lines.every((line) => workOperations.every((operation) => workCapacity(line, operation, scope) === 0)) ? <p className="mt-2 text-sm">{t('noWork')}</p> : null}
    <div className="my-3 flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" onClick={selectAvailable}>{t('chooseAvailable')}</Button>
      <Button type="button" variant="ghost" size="sm" onClick={() => onChange(drafts.map((draft) => ({ ...draft, deliveryMilli: '0', installationMilli: '0', collectionMilli: '0', customerStockConfirmed: false })))}>{t('clearSelection')}</Button>
      <span className="small muted" aria-live="polite">{t('selectedCount', { count: selected })}</span>
    </div>
    <DataTable caption={t('scopeTitle')} className="min-w-[740px]" header={<tr><th scope="col">{t('item')}</th>{workOperations.map((operation) => <th scope="col" key={operation.key}>{t(operation.label)}</th>)}</tr>} rows={drafts.map((draft) => {
      const item = items.get(draft.sourceLineId);
      const line = linesById.get(draft.sourceLineId);
      const label = item ? sourceLineLabel(source, item, locale) : `${t('item')} #${draft.sourceLineId}`;
      const blocked = !item || !line || workLineBlocked(line, editing);
      return <tr key={draft.sourceLineId} data-work-line={draft.sourceLineId}>
        <th scope="row" className="max-w-xs whitespace-normal text-xs font-medium normal-case">{label}
          {line?.planningBlockedReason ? <span className="cell-sub text-warning-foreground">{t(line.planningBlockedReason)}</span> : null}
          {!line || !item ? <span className="cell-sub text-warning-foreground">{t('unavailable')}</span> : null}
        </th>
        {workOperations.map((operation) => {
          const capacity = !blocked && line ? workCapacity(line, operation, scope) : 0;
          const outsideCapacity = Number(draft[operation.key]) > capacity / 1000;
          return <td key={operation.key} className="min-w-36 align-top">
            <Input type="number" inputMode="decimal" min={0} step="0.001" max={capacity / 1000} value={draft[operation.key]} disabled={capacity === 0 && !outsideCapacity} aria-invalid={outsideCapacity || undefined}
              aria-label={t('quantityLabel', { operation: t(operation.label), line: label })}
              onChange={(event) => update(draft.sourceLineId, { [operation.key]: event.target.value })} />
            {item ? <p className="small muted mt-1">{t('capacity', { amount: format.number(capacity / 1000), unit: item.uom })}</p> : null}
            {operation.key === 'installationMilli' && line?.service === 'installation_only' && Number(draft.installationMilli) > 0 ? <label className="mt-2 flex items-start gap-2 text-xs"><input type="checkbox" checked={draft.customerStockConfirmed} disabled={blocked} onChange={(event) => update(draft.sourceLineId, { customerStockConfirmed: event.target.checked })} /><span>{t('stockConfirm')}<small className="cell-sub">{t('stockHint')}</small></span></label> : null}
          </td>;
        })}
      </tr>;
    })} />
  </div>;
}

function VisitWorkCard({ title, scope, action, children, compact = false, expanded = false }: { title: string; scope?: WorkScope; action?: ReactNode; children: ReactNode; compact?: boolean; expanded?: boolean }) {
  const t = useTranslations('workPlan');
  const locale = useLocale();
  return <Card data-work-expanded={expanded} className={`visit-work-snapshot min-w-0 overflow-hidden rounded-xl shadow-xs ${compact ? '@min-[42rem]:data-[work-expanded=true]:col-span-full' : 'section-gap'}`}>
    <CardHeader className="flex-row flex-wrap items-center justify-between gap-4 border-b border-border bg-muted/25 p-4">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="detail-heading-icon info shrink-0"><DetailIcon name="instructions" /></span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="text-sm font-semibold">{title}</h4>
            {scope ? <span className="badge neutral">{t('snapshotRevision', { revision: scope.revision })}</span> : null}
          </div>
          {scope ? <p className="mt-1 text-xs text-muted-foreground">{t('snapshotCaptured', { name: scope.confirmedBy.name, date: formatDateTime(scope.confirmedAt, locale) })}</p> : null}
        </div>
      </div>
      {action}
    </CardHeader>
    <CardContent className="grid min-w-0 gap-4 p-4">{children}</CardContent>
  </Card>;
}

function VisitWorkSnapshotTable({ scope, source }: { scope: WorkScope; source: Source }) {
  const t = useTranslations('workPlan');
  const deliveryText = useTranslations('delivery');
  const locale = useLocale();
  const format = useFormatter();
  return <DataTable caption={t('snapshotTitle')} className="min-w-[660px]" header={<tr><th scope="col">{t('item')}</th><th scope="col">{t('recordedService')}</th>{workOperations.map((operation) => <th scope="col" key={operation.key}>{t(operation.label)}</th>)}</tr>} rows={scope.lines.map((line) => <tr key={line.sourceLineId}>
    <th scope="row" className="max-w-xs whitespace-normal text-xs font-medium normal-case">{sourceLineLabel(source, line.sourceItem, locale)}<span className="cell-sub">{line.sourceItem.uom}</span></th>
    <td>{deliveryServiceLabel(deliveryText, line.service)}{line.customerStockConfirmed ? <span className="cell-sub">{t('stockRecorded')}</span> : null}</td>
    {workOperations.map((operation) => <td key={operation.key} className="tabular-nums">{format.number(line[operation.key] / 1000)}</td>)}
  </tr>)} />;
}

export function VisitWorkSnapshot({ scope, source, historical = false }: { scope: WorkScope | undefined; source: Source; historical?: boolean }) {
  const t = useTranslations('workPlan');
  if (!scope) return historical ? <p className="small muted">{t('noSnapshot')}</p> : null;
  return <VisitWorkCard scope={scope} title={t('snapshotTitle')}>
    <VisitWorkSnapshotTable scope={scope} source={source} />
    {historical ? <p className="small muted">{t('snapshotHint')}</p> : null}
  </VisitWorkCard>;
}

function WorkSnapshotSummary({ scope }: { scope: WorkScope }) {
  const t = useTranslations('workPlan');
  const format = useFormatter();
  const totals = workOperations.map((operation) => {
    const byUnit = new Map<string, number>();
    for (const line of scope.lines) {
      if (line[operation.key] <= 0) continue;
      const { uom } = line.sourceItem;
      byUnit.set(uom, (byUnit.get(uom) ?? 0) + line[operation.key]);
    }
    return { operation, byUnit };
  });
  return <dl className="flex min-w-0 flex-wrap gap-x-5 gap-y-2">
    {totals.filter(({ byUnit }) => byUnit.size > 0).map(({ operation, byUnit }) => <div key={operation.key} className="min-w-0">
      <dt className="text-xs text-muted-foreground">{t(operation.label)}</dt>
      <dd className="mt-1 break-words text-sm font-semibold tabular-nums">{Array.from(byUnit, ([unit, amount]) => `${format.number(amount / 1000)} ${unit}`).join(' · ')}</dd>
    </div>)}
  </dl>;
}

export function VisitWorkEditor({ detail, appointment, planning, command, compact = false }: {
  detail: DeliveryDetail; appointment: Appointment; planning: AppointmentPlanning | undefined;
  command: (path: string, body: unknown, method?: string) => Promise<number>; compact?: boolean;
}) {
  const t = useTranslations('workPlan');
  const workspace = useTranslations('visitWorkspace');
  const [open, setOpen] = useState(false);
  const [snapshotOpen, setSnapshotOpen] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const editorId = useId();
  const reducedMotion = useReducedMotion();
  const scope = appointment.workScope;
  const lines = detail.lineServices;
  const canEdit = planning?.canEdit === true && lines !== undefined;
  const editing = open && lines !== undefined;
  const reviewReason = visitWorkReviewReason(scope, planning);

  function closeEditor() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  return <VisitWorkCard title={t(scope && !editing ? 'snapshotTitle' : 'scopeTitle')} scope={scope} compact={compact} expanded={editing || snapshotOpen === 'scope'} action={canEdit || editing ? (
    <Button ref={trigger} type="button" variant={reviewReason && (!compact || reviewReason !== 'stock_pending') && !editing ? 'default' : 'outline'} size="sm"
      className="min-h-9 w-full whitespace-normal min-[500px]:w-auto" aria-expanded={editing} aria-controls={editorId} onClick={() => setOpen((value) => !value)}>
      <DetailIcon name="edit" />{t(editing ? 'hideScope' : reviewReason ? 'reviewScope' : 'editScope')}
    </Button>
  ) : undefined}>
    {reviewReason ? <Notice>{t(reviewReason === 'work_changed' && appointment.lineWorkReviewRequired ? 'bookedLineWorkReview'
      : reviewReason === 'damage_hold' ? 'damage_hold' : reviewReason === 'missing_scope' ? 'reviewMissing' : reviewReason === 'source_review' ? 'reviewSource' : reviewReason === 'stock_pending' ? 'stockPending' : 'reviewChanged')}</Notice> : null}
    {scope ? <div className="min-w-0" hidden={editing}>{compact ? <div className="grid gap-3">
      <WorkSnapshotSummary scope={scope} />
      <Accordion type="single" collapsible value={snapshotOpen} onValueChange={setSnapshotOpen} className="rounded-lg border border-border"><AccordionItem value="scope">
        <AccordionTrigger>{workspace('showWork')}</AccordionTrigger>
        <AccordionContent forceMount className="data-[state=closed]:hidden"><VisitWorkSnapshotTable scope={scope} source={detail.delivery.source} /></AccordionContent>
      </AccordionItem></Accordion>
    </div> : <VisitWorkSnapshotTable scope={scope} source={detail.delivery.source} />}</div> : null}
    {canEdit || editing ? <div id={editorId} className="min-w-0" hidden={!editing}>
      {editing ? <motion.div className="[&_.action-form]:mt-0 [&_.form-actions]:justify-end" initial={reducedMotion ? false : { opacity: 0 }} animate={{ opacity: 1 }}>
        <WorkScopeEditForm detail={detail} appointment={appointment} lines={lines} canEdit={canEdit} reviewReason={reviewReason} command={command} onSaved={closeEditor} />
      </motion.div> : null}
    </div> : null}
  </VisitWorkCard>;
}

type WorkScopeUpdate = { version: number; workLines: WorkLine[]; reason: string };

function WorkScopeEditForm({ detail, appointment, lines, canEdit, reviewReason, command, onSaved }: {
  detail: DeliveryDetail; appointment: Appointment; lines: LineService[]; canEdit: boolean; reviewReason: AppointmentPlanning['reviewReason'];
  command: (path: string, body: unknown, method?: string) => Promise<number>; onSaved: () => void;
}) {
  const t = useTranslations('workPlan');
  const initialDrafts = () => initialWorkDrafts(lines, appointment.workScope, true, appointment.lineWorkReviewRequired === true);
  const [defaults, setDefaults] = useState(initialDrafts);
  const [drafts, setDrafts] = useState(defaults);
  const attempt = useRef<WorkCommandAttempt<WorkScopeUpdate> | null>(null);
  const [baseScope, setBaseScope] = useState(appointment.workScope);
  const scope = JSON.stringify({
    canEdit, reviewReason, status: appointment.status, revision: appointment.workScope?.revision,
    reviewRequired: appointment.lineWorkReviewRequired === true,
    work: workFormData(detail.delivery.source, lines, appointment.workScope),
  });
  function rebase() {
    const next = initialDrafts();
    setDrafts((current) => rebaseWorkDrafts(current, defaults, next));
    setDefaults(next);
    setBaseScope(appointment.workScope);
  }
  return <ActionForm dataVersion={detail.delivery.version} dataScope={scope} onRebaseDraft={rebase} submitLabel={t('saveScope')} submitDisabled={!canEdit} onSubmit={async (data) => {
    const result = validateWorkDrafts(drafts, lines, baseScope, true);
    if (result.error) throw new Error(t(result.error));
    const payload: WorkScopeUpdate = { version: detail.delivery.version, workLines: result.lines, reason: textField(data, 'reason') };
    const request = workCommandAttempt(payload, attempt.current);
    attempt.current = request;
    const savedVersion = await command(`/appointments/${appointment.id}/work-scope`, { ...payload, requestId: request.requestId }, 'PATCH');
    onSaved();
    return savedVersion;
  }}>
    <WorkScopeFields source={detail.delivery.source} lines={lines} drafts={drafts} onChange={setDrafts} scope={baseScope} editing />
    <div className="mt-5 grid gap-3 rounded-lg border border-border bg-muted/25 p-4 [&_.field]:my-0">
      <Field label={t('changeReason')}><Input name="reason" required maxLength={2000} /></Field>
      <div className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
        <DetailIcon name="alert" className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
        <p>{t('confirmationReset')}</p>
      </div>
    </div>
  </ActionForm>;
}
