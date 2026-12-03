'use client';

import { Combobox } from './ui/combobox';


import { useEffect, useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { motion, MotionConfig } from 'motion/react';
import { toast } from 'sonner';
import { z } from 'zod';
import { ApiError, apiRequest, errorMessage, mutate } from '@/lib/api';
import { detailSchema, templateSchema, type DeliveryDetail, type Participant, type TaskTemplate } from '@/lib/contracts';
import type { RouteDraft } from '@/lib/route-drafts';
import { publicationCapabilitySchema, publicationDetailSchema, publicationRequestSchema, publicationReviewSchema, publicationSummarySchema, type PublicationDetail, type PublicationRequest, type PublicationReview, type PublicationSummary } from '@/lib/route-publication';
import { initialWorkDrafts, validateWorkDrafts, type WorkDraft } from '@/lib/visit-work';
import { formatDateTime } from '@/lib/time';
import { Field, Notice } from './ui';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Input } from './ui/input';
import { WorkScopeFields } from './visit-work';
import { ScopeSummary } from './route-publication-summary';
import { RouteOperationsPanel, type RouteOperationCatalogs } from './route-operations';

type Selection = { drafts: WorkDraft[]; templateIds: string[]; responsibleParticipantId: string; returnRequestId: string };
type Loaded = { key: string; details: DeliveryDetail[]; templates: TaskTemplate[]; enabled: boolean };
type PreparationIssue = { message: string; fieldId?: string; openDelivery?: () => void };
const stopKey = (stop: RouteDraft['stops'][number]) => `${stop.deliveryId}:${stop.appointmentId ?? 'new'}`;

export function RoutePublication({ route, dirty, revision, participants, onPublished, onOpenDelivery, vehicleName, operationCatalogs, preparationId, participantsFieldId, onReviewParticipants }: {
  route?: RouteDraft; dirty: boolean; revision: number; participants: readonly Participant[]; onPublished: (summary: PublicationSummary) => void;
  onOpenDelivery?: (deliveryId: string) => void;
  vehicleName?: string;
  operationCatalogs?: RouteOperationCatalogs;
  preparationId?: string;
  participantsFieldId?: string;
  onReviewParticipants?: () => void;
}) {
  const t = useTranslations('routePublication');
  const operations = useTranslations('routeOperations');
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const [summary, setSummary] = useState<PublicationDetail | null>(null);
  const [summaryError, setSummaryError] = useState<unknown>(null);
  const routeId = route?.id;
  useEffect(() => {
    if (!routeId) return;
    const controller = new AbortController();
    void apiRequest(`/routes/${routeId}/publication`, publicationDetailSchema.nullable(), { signal: controller.signal }).then((value) => {
      if (controller.signal.aborted) return;
      setSummary(value); setSummaryError(null);
      if (value) onPublished(value);
    }, (error: unknown) => { if (!controller.signal.aborted) setSummaryError(error); });
    return () => controller.abort();
  }, [routeId, revision, onPublished]);
  return <Card id={preparationId} tabIndex={preparationId ? -1 : undefined} className="mt-4 grid scroll-mt-24 gap-3 border-info-foreground/25 p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-base font-semibold">{summary ? operations('title') : t('title')}</h2><p className="mt-1 text-sm text-muted-foreground">{summary ? operations('currentHelp') : t('intro')}</p></div>
      {!summary ? <Button type="button" variant="outline" disabled={!route} aria-expanded={open} onClick={() => { setOpened(true); setOpen((value) => !value); }}>{t(open ? 'hide' : 'open')}</Button> : null}</div>
    {!route ? <p className="text-xs text-muted-foreground">{t('saveFirst')}</p> : null}
    {summary ? <p className="text-xs text-muted-foreground">{t('alreadyPublished')} {t('publishedHelp')}</p> : null}
    {summary ? <RouteOperationsPanel routeId={summary.id} revision={revision} fallbackReview={summary.review} catalogs={operationCatalogs ?? { participants, crews: [], vehicles: [], points: [] }} onOpenDelivery={onOpenDelivery} /> : null}
    {summaryError && open ? <Notice tone="error">{errorMessage(summaryError, locale)}</Notice> : null}
    {route && opened && !summary ? <MotionConfig reducedMotion="user"><motion.div hidden={!open} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
      <PublicationForm key={route.id} route={route} dirty={dirty || !!summaryError} revision={revision} participants={participants} onPublished={(value) => { setSummary(value); onPublished(value); }} onOpenDelivery={onOpenDelivery} vehicleName={vehicleName} participantsFieldId={participantsFieldId} onReviewParticipants={onReviewParticipants} />
    </motion.div></MotionConfig> : null}
  </Card>;
}

function PublicationForm({ route, dirty, revision, participants, onPublished, onOpenDelivery, vehicleName, participantsFieldId, onReviewParticipants }: {
  route: RouteDraft; dirty: boolean; revision: number; participants: readonly Participant[]; onPublished: (summary: PublicationDetail) => void;
  onOpenDelivery?: (deliveryId: string) => void;
  vehicleName?: string;
  participantsFieldId?: string;
  onReviewParticipants?: () => void;
}) {
  const t = useTranslations('routePublication');
  const work = useTranslations('workPlan');
  const deliveryText = useTranslations('delivery');
  const routeText = useTranslations('routes');
  const routeChecks = useTranslations('routeChecks');
  const locale = useLocale();
  const preparationFields = useId();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  const [selections, setSelections] = useState<Record<string, Selection>>({});
  const [failure, setFailure] = useState<unknown>(null);
  const [pending, setPending] = useState<'review' | 'publish' | null>(null);
  const [review, setReview] = useState<{ key: string; input: PublicationRequest; result: PublicationReview } | null>(null);
  const [acceptedKey, setAcceptedKey] = useState<string | null>(null);
  const [published, setPublished] = useState<PublicationSummary | null>(null);
  const request = useRef<{ key: string; id: string } | null>(null);
  const busy = useRef(false);
  const selectedPeople = participants.filter((person) => route.planning?.participantIds.includes(person.id));
  const scopeKey = JSON.stringify(route.stops.map((stop) => ({ deliveryId: stop.deliveryId, appointmentId: stop.appointmentId })));
  const personIdsKey = JSON.stringify(route.planning?.participantIds ?? []);
  const loadKey = JSON.stringify([revision, scopeKey, personIdsKey]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([
      apiRequest('/routes/publication-capability', publicationCapabilitySchema, options),
      apiRequest('/templates', z.array(templateSchema), options),
      ...route.stops.map((stop) => apiRequest(`/deliveries/${stop.deliveryId}`, detailSchema, options)),
    ]).then((values) => {
      if (controller.signal.aborted) return;
      const capability = publicationCapabilitySchema.parse(values[0]);
      const templates = z.array(templateSchema).parse(values[1]);
      const details = z.array(detailSchema).parse(values.slice(2));
      setLoaded({ key: loadKey, details, templates, enabled: capability.enabled });
      setLoadError(null);
      setSelections((previous) => {
        const next = { ...previous };
        for (const stop of route.stops) {
          const key = stopKey(stop);
          if (next[key]) continue;
          const detail = details.find((entry) => entry.delivery.id === stop.deliveryId);
          const appointment = detail?.delivery.appointments.find(({ id }) => id === stop.appointmentId);
          next[key] = { drafts: initialWorkDrafts(detail?.lineServices ?? []), templateIds: [], returnRequestId: '',
            responsibleParticipantId: appointment?.responsibleParticipant?.id ?? (route.planning?.participantIds.length === 1 ? route.planning.participantIds[0] ?? '' : '') };
        }
        return next;
      });
    }, (error: unknown) => { if (!controller.signal.aborted) setLoadError(error); });
    return () => controller.abort();
  }, [route.id, loadKey, retry, route.stops, route.planning?.participantIds]);

  const dataReady = loaded?.key === loadKey && !loadError;
  const preparation = route.stops.map((stop, index) => {
    const detail = loaded?.details.find((entry) => entry.delivery.id === stop.deliveryId);
    const selection = selections[stopKey(stop)];
    const appointment = detail?.delivery.appointments.find(({ id }) => id === stop.appointmentId);
    const fields = {
      work: `${preparationFields}-work-${index}`,
      responsible: `${preparationFields}-responsible-${index}`,
      tasks: `${preparationFields}-tasks-${index}`,
      visit: `${preparationFields}-visit-${index}`,
    };
    const issues: PreparationIssue[] = [];
    let command: PublicationRequest['stops'][number] | null = null;
    if (!detail || !selection) {
      issues.push({ message: t('invalid') });
    } else if (stop.appointmentId) {
      const deliveryAction = onOpenDelivery ? () => onOpenDelivery(stop.deliveryId) : undefined;
      if (!appointment) {
        issues.push({ message: t('missingVisit'), fieldId: fields.visit, openDelivery: deliveryAction });
      } else {
        if (!appointment.workScope) issues.push({ message: t('missingVisitWork'), fieldId: fields.visit, openDelivery: deliveryAction });
        if (!appointment.responsibleParticipant) issues.push({ message: t('missingResponsible'), fieldId: fields.visit, openDelivery: deliveryAction });
        if (appointment.workScope && appointment.responsibleParticipant) {
          command = { mode: 'attach', deliveryId: stop.deliveryId, appointmentId: stop.appointmentId, responsibleParticipantId: appointment.responsibleParticipant.id };
        }
      }
    } else {
      const result = validateWorkDrafts(selection.drafts, detail.lineServices ?? []);
      if (result.error) issues.push({ message: work(result.error), fieldId: fields.work });
      if (!selection.templateIds.length) issues.push({ message: t('missingTasks'), fieldId: fields.tasks });
      if (!selectedPeople.length) {
        issues.push({ message: t('missingRoutePeople'), fieldId: participantsFieldId ?? fields.responsible });
      } else if (!selection.responsibleParticipantId) {
        issues.push({ message: t('missingResponsible'), fieldId: fields.responsible });
      } else if (!selectedPeople.some(({ id }) => id === selection.responsibleParticipantId)) {
        issues.push({ message: t('personMissing'), fieldId: fields.responsible });
      }
      if (!result.error && !issues.length) {
        command = { mode: 'create', deliveryId: stop.deliveryId, workLines: result.lines, templateIds: selection.templateIds, responsibleParticipantId: selection.responsibleParticipantId,
          ...(selection.returnRequestId ? { returnRequestId: selection.returnRequestId } : {}) };
      }
    }
    return { stop, detail, selection, appointment, fields, issues, command };
  });
  const commands = preparation.flatMap(({ command }) => command ? [command] : []);
  const parsed = commands.length === preparation.length ? publicationRequestSchema.safeParse({ version: route.version, stops: commands }) : null;
  const input = parsed?.success ? parsed.data : null;
  const commandKey = input ? JSON.stringify([route.id, input, revision]) : '';
  const currentKey = useRef(commandKey);
  useEffect(() => { currentKey.current = commandKey; }, [commandKey]);
  const currentReview = !!review && review.key === commandKey && !dirty && dataReady;
  const accepted = currentReview && acceptedKey === commandKey;

  function focusPreparationField(fieldId: string) {
    if (fieldId === participantsFieldId && onReviewParticipants) { onReviewParticipants(); return; }
    const field = document.getElementById(fieldId);
    if (!field) return;
    const details = field.closest('details');
    if (details) details.open = true;
    field.focus();
  }

  function change(stop: RouteDraft['stops'][number], values: Partial<Selection>) {
    setSelections((previous) => {
      const existing = previous[stopKey(stop)];
      return existing ? { ...previous, [stopKey(stop)]: { ...existing, ...values } } : previous;
    });
  }

  async function check() {
    if (busy.current || dirty || !dataReady || !input) return;
    busy.current = true; setPending('review'); setFailure(null); setAcceptedKey(null);
    try {
      const result = await mutate(`/routes/${route.id}/publication-review`, publicationReviewSchema, input);
      if (currentKey.current !== commandKey) { toast.error(t('freshNeeded')); return; }
      setReview({ key: commandKey, input: input, result });
      setAcceptedKey(null);
      toast.success(t('reviewComplete'));
    } catch (error: unknown) { setFailure(error); toast.error(errorMessage(error, locale)); }
    finally { busy.current = false; setPending(null); }
  }

  async function publish() {
    if (busy.current || !review || !currentReview || !accepted || !loaded?.enabled || !review.result.publicationEnabled || published) return;
    if (!request.current || request.current.key !== commandKey) request.current = { key: commandKey, id: crypto.randomUUID() };
    busy.current = true; setPending('publish'); setFailure(null);
    try {
      const result = await mutate(`/routes/${route.id}/publish`, publicationSummarySchema, { ...review.input,
        requestId: request.current.id, fingerprint: review.result.fingerprint, acknowledgeEstimates: true });
      setPublished(result); onPublished({ ...result, review: review.result }); toast.success(t('published'));
    } catch (error: unknown) {
      if (error instanceof ApiError && error.status === 409) { setAcceptedKey(null); setReview((previous) => previous && { ...previous, key: '' }); }
      setFailure(error); toast.error(errorMessage(error, locale));
    }
    finally { busy.current = false; setPending(null); }
  }

  if (published) return <Notice tone="success"><strong>{t('published')}</strong><p>{t('snapshot', { version: published.version })}</p><p>{t('publishedHelp')}</p></Notice>;
  return <div className="grid gap-4">
    {dirty ? <Notice>{t('unsaved')}</Notice> : null}
    {loaded && !loaded.enabled ? <Notice><strong>{t('gated')}</strong><p className="mt-1 text-xs">{t('gateHelp')}</p></Notice> : null}
    {loadError ? <Notice tone="error">{t('loadFailed')} {errorMessage(loadError, locale)} <Button type="button" variant="outline" size="sm" onClick={() => setRetry((value) => value + 1)}>{t('retry')}</Button></Notice> : null}
    {!dataReady && !loadError ? <p role="status" className="text-sm text-muted-foreground">{t('loading')}</p> : null}
    {loaded ? <>
      {dataReady ? <section aria-labelledby={`${preparationFields}-title`} className="grid gap-2 rounded-lg border bg-muted/20 p-3 sm:p-4">
        <h3 id={`${preparationFields}-title`} className="font-semibold">{t('readinessTitle')}</h3>
        <p className="text-sm" role="status">{t('readinessCount', { prepared: commands.length, total: preparation.length })}</p>
        {input ? <p className="text-xs text-muted-foreground">{t('readinessHelp')}</p> : null}
        {preparation.some(({ issues }) => issues.length > 0) ? <ul className="grid gap-2">
          {preparation.map(({ stop, detail, issues }, index) => issues.length ? <li key={stopKey(stop)}>
            <p className="text-sm font-medium">{index + 1}. {detail?.delivery.source.pickingName ?? routeText('unknownStop')}</p>
            <ul className="mt-1 grid justify-items-start gap-1">
              {issues.map(({ message, fieldId, openDelivery }) => <li key={message} className="min-w-0 text-sm text-warning-foreground">
                {fieldId || openDelivery ? <Button type="button" variant="ghost" size="sm" className="h-auto justify-start whitespace-normal px-1 text-left text-warning-foreground underline underline-offset-2"
                  aria-controls={openDelivery ? undefined : fieldId} disabled={pending !== null}
                  onClick={() => { if (openDelivery) openDelivery(); else if (fieldId) focusPreparationField(fieldId); }}>{message}</Button> : message}
              </li>)}
            </ul>
          </li> : null)}
        </ul> : null}
        {parsed?.success === false ? <p className="text-sm text-warning-foreground">{t('invalid')}</p> : null}
      </section> : null}
      <fieldset disabled={pending !== null} className="grid min-w-0 gap-4">
        {preparation.map(({ stop, detail, selection, appointment, fields }, index) => {
          if (!detail || !selection) return null;
          return <section key={stopKey(stop)} id={fields.visit} tabIndex={-1} className="min-w-0 rounded-lg border bg-muted/15 p-3 sm:p-4">
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-semibold">{index + 1}. {detail.delivery.source.pickingName}</h3><p className="text-sm text-muted-foreground">{detail.delivery.source.customer.name}</p></div><span className={`badge ${stop.appointmentId ? 'info' : 'neutral'}`}>{t(stop.appointmentId ? 'attach' : 'create')}</span></div>
            {stop.appointmentId ? <>
              <p className="mb-2 text-xs text-muted-foreground">{t('linkedHelp')}</p>
              {appointment?.workScope ? <ScopeSummary scope={appointment.workScope} source={detail.delivery.source} /> : null}
              <p className="mt-2 text-sm">{t('responsible')}: {appointment?.responsibleParticipant?.name ?? '—'}</p>
              <span className={`badge ${appointment?.customerConfirmation ? 'success' : 'warning'}`}>{t(appointment?.customerConfirmation ? 'customer_confirmed' : 'awaiting_customer_confirmation')}</span>
              {onOpenDelivery ? <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => onOpenDelivery(stop.deliveryId)}>{t('deliveryDetails')}</Button> : null}
            </> : <>
              <div id={fields.work} tabIndex={-1}><WorkScopeFields source={detail.delivery.source} lines={detail.lineServices ?? []} drafts={selection.drafts} onChange={(drafts) => change(stop, { drafts })} /></div>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <Field label={t('responsible')}><Combobox id={fields.responsible} value={selection.responsibleParticipantId} onChange={(event) => change(stop, { responsibleParticipantId: event.target.value })}><option value="">{t('selectResponsible')}</option>{selectedPeople.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</Combobox></Field>
                <fieldset id={fields.tasks} tabIndex={-1} className="grid content-start gap-2"><legend className="mb-2 text-sm font-medium">{t('tasks')}</legend>{loaded.templates.filter((template) => template.enabled).map((template) => <label key={template.id} className="flex items-start gap-2 text-sm"><Input type="checkbox" checked={selection.templateIds.includes(template.id)} onChange={(event) => change(stop, { templateIds: event.target.checked ? [...selection.templateIds, template.id] : selection.templateIds.filter((id) => id !== template.id) })} />{template.title}</label>)}{!loaded.templates.some((template) => template.enabled) ? <p className="text-xs text-muted-foreground">{t('noTemplates')}</p> : null}</fieldset>
              </div>
              {detail.delivery.returnRequests.some((entry) => entry.status === 'requested') ? <Field label={deliveryText('returnRequest')}><Combobox value={selection.returnRequestId} onChange={(event) => change(stop, { returnRequestId: event.target.value })}><option value="">{deliveryText('regularVisit')}</option>{detail.delivery.returnRequests.filter((entry) => entry.status === 'requested').map((entry) => <option key={entry.id} value={entry.id}>{entry.reason} · {entry.remainingWork}</option>)}</Combobox></Field> : null}
            </>}
          </section>;
        })}
      </fieldset>
      <div><Button type="button" variant="outline" disabled={pending !== null || dirty || !dataReady || !input} onClick={() => { void check(); }}>{t(pending === 'review' ? 'reviewing' : 'review')}</Button></div>
    </> : null}
    {failure ? <Notice tone="error">{errorMessage(failure, locale)}</Notice> : null}
    {review ? <section className="grid gap-3 rounded-lg border border-info-foreground/30 bg-info/30 p-3 sm:p-4">
      <h3 className="font-semibold">{t('selectedWork')}</h3>
      {!currentReview ? <Notice>{t('stale')}</Notice> : null}
      <p className="text-xs font-medium text-info-foreground">{t('estimate')}</p>
      <dl className="grid gap-2 text-sm sm:grid-cols-2"><div><dt className="text-muted-foreground">{t('departure')}</dt><dd className="font-mono text-xs">{formatDateTime(review.result.timeline.departAt, locale)}</dd></div><div><dt className="text-muted-foreground">{t('return')}</dt><dd className="font-mono text-xs">{review.result.timeline.returnAt ? formatDateTime(review.result.timeline.returnAt, locale) : '—'}</dd></div></dl>
      <p className="text-sm">{t('resources')}: {selectedPeople.map((person) => person.name).join(', ')}</p>
      <dl className="text-sm"><div><dt className="text-muted-foreground">{routeText('vehicle')}</dt><dd>{vehicleName ?? routeText('unassigned')}</dd></div></dl>
      <p className="text-xs text-muted-foreground">{t('routeBuffer', { minutes: route.planning?.transferBufferMinutes ?? 0 })}</p>
      {review.result.feasibility.findings.length ? <ul className="grid gap-1 text-sm text-warning-foreground">{review.result.feasibility.findings.map((finding, index) => <li key={`${finding.code}:${index}`}>{finding.message}</li>)}</ul> : null}
      <ol className="grid gap-3">{review.result.stops.map((stop, index) => <li key={stop.deliveryId} className="rounded-md border bg-background p-3">
        <h4 className="font-medium">{index + 1}. {stop.pickingName}</h4>
        <p className="text-xs text-muted-foreground">{t(stop.mode === 'attach' ? 'attach' : 'create')} · {formatDateTime(stop.startsAt, locale)} — {formatDateTime(stop.endsAt, locale)}</p>
        <p className="mt-1 text-xs">{routeChecks('eta')}: {review.result.timeline.stops.find((entry) => entry.deliveryId === stop.deliveryId)?.eta ? formatDateTime(review.result.timeline.stops.find((entry) => entry.deliveryId === stop.deliveryId)?.eta ?? '', locale) : '—'}</p>
        <p className="mt-1 text-xs">{stop.assignments.map((assignment) => `${assignment.crewName} · ${assignment.tasks.map((task) => task.title).join(', ')}`).join(' · ')}</p>
        <p className="my-2 text-sm">{t('responsible')}: {stop.responsibleParticipant.name}</p>
        <span className={`badge ${stop.customerConfirmationStatus === 'customer_confirmed' ? 'success' : 'warning'}`}>{t(stop.customerConfirmationStatus)}</span>
        <ScopeSummary scope={stop.workScope} source={loaded?.details.find((entry) => entry.delivery.id === stop.deliveryId)?.delivery.source} />
      </li>)}</ol>
      <p className="text-xs text-muted-foreground">{t('awaitingHelp')}</p>
      <label className="flex items-start gap-2 text-sm"><Input type="checkbox" checked={accepted} disabled={!currentReview || pending !== null} onChange={(event) => setAcceptedKey(event.target.checked ? commandKey : null)} />{t('acknowledge')}</label>
      <div><Button type="button" disabled={!accepted || pending !== null || !loaded?.enabled || !review.result.publicationEnabled || review.result.feasibility.status !== 'feasible_estimate'} onClick={() => { void publish(); }}>{t(pending === 'publish' ? 'publishing' : 'publish')}</Button></div>
    </section> : null}
  </div>;
}
