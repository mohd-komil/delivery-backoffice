'use client';

import { Combobox } from './ui/combobox';

import { useFormatter, useLocale, useTranslations } from 'next-intl';

import { Dialog, DialogClose, DialogContent, DialogTitle, useDialogClose, useDialogState } from './ui/dialog';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { motion, MotionConfig } from 'motion/react';
import { Tabs } from 'radix-ui';
import { z } from 'zod';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion';
import { API_URL, apiRequest, errorMessage, mutate } from '@/lib/api';
import { crewSchema, detailSchema, skillSchema, templateSchema, vehicleSchema, type Appointment, type Crew, type Delivery, type DeliveryDetail, type DeliveryFocus, type DeliveryTab, type Skill, type TaskTemplate, type User, type Vehicle } from '@/lib/contracts';
import { sourceOrders, sourceLineLabel, sourceServiceLabel, sourceStateLabel } from '@/lib/source';
import { TransportReadout } from './visit-transport';
import { formatDateTime } from '@/lib/time';
import { ActionForm, ChoiceGroup, Empty, Field, Notice, Pending, optionalText, textField } from './ui';
import { DetailHeading, DetailIcon, ProgressBadge, deliveryAuditLabel, deliveryNoticeLabel, deliveryStatusLabel, type DetailIconName } from './delivery-detail-presentation';
import { VisitCustomerConfirmation, VisitManualConfirmationDialog } from './visit-customer-confirmation';
import { VisitConfirmationBadge } from './visit-confirmation-badge';
import { recordVisitConfirmation } from '@/lib/visit-confirmation';
import { deliveryDrawerSummary } from '@/lib/delivery-drawer';
import { emailConfirmationAuditKey } from '@/lib/customer-confirmation';
import { DeliveryProductLines } from './delivery-product-lines';
import { DeliveryDetailCard } from './delivery-detail-card';
import { PriorWorkHistory } from './delivery-prior-work';
import { DeliverySourceReview, SourceReviewHistory } from './delivery-source-review';
import { sourceReviewAuditKey } from '@/lib/source-review';
import { DeliveryResultEvidence } from './delivery-result-evidence';
import { DeliveryResultWork } from './delivery-result-work';
import { EntranceReviewAction } from './entrance-review-action';
import { DeliveryGeocoding } from './delivery-geocoding';
import { PageHelp } from './page-help';
import { VisitWorkEditor, VisitWorkSnapshot } from './visit-work';
import { InboxNearbyWork, nearbyWorkHeadingId } from './inbox-nearby-work';
import { DeliveryWorkReadiness, ResultIssueLinks } from './delivery-work-readiness';
import { DeliveryFiles, DeliveryDocumentSummary, DeliveryResultDocuments } from './delivery-files';
import { TimeStandardHistory } from './delivery-time-standard';
import { WorkQuantitiesHistory } from './delivery-work-quantities';
import { DeliveryWorkEstimate, WorkTimeAdjustmentsHistory } from './delivery-work-estimate';
import { SignatureRefusalReview } from './delivery-signature-refusal';
import { VisitAssignments, VisitResponsibleForm, VisitWorkspace, visitInterval } from './visit-workspace';
import { AppointmentBookingDialog, AppointmentBookingForm, type BookingNavigation } from './appointment-booking-form';
import { VisitSchedulingDialog } from './visit-scheduling-dialog';

type DrawerSection = DeliveryTab | 'completion';
const productLinesAnchor = 'delivery-product-lines';
const deliveryAddressAnchor = 'delivery-address-location';
type DeliveryAuditEvent = DeliveryDetail['history'][number];
type DeliveryPageOptions = {
  onTabChange: (tab: DeliveryTab) => void;
  openBooking?: boolean;
  openNearbyWork?: boolean;
  bookingNavigation?: BookingNavigation;
  backLabel: string;
};

const detailTabs = [
  { id: 'overview', label: 'overview', icon: 'customer' },
  { id: 'visits', label: 'visitsTasks', icon: 'calendar' },
  { id: 'issues', label: 'issuesReturns', icon: 'alert' },
  { id: 'files', label: 'documentsEvidence', icon: 'file' },
  { id: 'history', label: 'history', icon: 'history' },
] as const satisfies ReadonlyArray<{ id: DeliveryTab; label: string; icon: DetailIconName }>;

function useDeliveryAuditTitle() {
  const t = useTranslations('delivery');
  const sourceText = useTranslations('sourceReview');
  const emailText = useTranslations('customerConfirmation');
  const priorText = useTranslations('priorWork');
  const quantityText = useTranslations('workQuantities');
  const adjustmentText = useTranslations('workTimeAdjustments');
  const workText = useTranslations('workPlan');
  const refusalText = useTranslations('signatureRefusal');

  return (event: DeliveryAuditEvent) => {
    const emailAction = emailConfirmationAuditKey(event.action, event.details);
    if (emailAction) return emailText(emailAction);
    const sourceAction = sourceReviewAuditKey(event.action);
    if (sourceAction) return sourceText(sourceAction);
    switch (event.action) {
      case 'work_quantities.updated': return quantityText('historyTitle');
      case 'prior_work.confirmed': return priorText('historyTitle');
      case 'work_times.adjustments_updated': return adjustmentText('historyTitle');
      case 'appointment.work_scope_updated': return workText('auditScope');
      case 'execution.signature_refusal_reviewed': return refusalText('audit');
      default: return deliveryAuditLabel(t, event.action);
    }
  };
}

function DrawerDisclosure({ section, label, icon, expanded, loaded, summary, children }: {
  section: DrawerSection; label: string; icon: DetailIconName; expanded: boolean; loaded: boolean; summary?: ReactNode; children: ReactNode;
}) {
  return <AccordionItem value={section} className="min-w-0 rounded-xl border border-border bg-card shadow-xs">
    <AccordionTrigger data-delivery-section={section} className="min-h-12 px-4 font-semibold">
      <span className="flex min-w-0 items-center gap-2.5"><DetailIcon name={icon} className="shrink-0 text-muted-foreground" />{label}</span>
    </AccordionTrigger>
    {!expanded && summary ? <div className="px-4 pb-3 text-sm text-muted-foreground">{summary}</div> : null}
    <AccordionContent forceMount hidden={!expanded} className="border-t border-border p-3 data-[state=closed]:hidden sm:p-4">
      {loaded ? <div className={`detail-tab-content detail-tab-${section}`}>{children}</div> : null}
    </AccordionContent>
  </AccordionItem>;
}

function drawerOrigin(section: DeliveryTab, focus?: DeliveryFocus) {
  if (section === 'overview' && focus?.sourceLineId) return `product-line-${focus.sourceLineId}`;
  if (section === 'issues' && focus?.issueId) return `issue-${focus.issueId}`;
  if (section === 'history' && focus?.resultId) return `history-result-${focus.resultId}`;
  if (section === 'history' && focus?.appointmentId) return `history-visit-${focus.appointmentId}`;
  if (section === 'visits' && focus?.appointmentId) return `visit-${focus.appointmentId}`;
  return null;
}

export function DeliveryPanel({
  id, user, onClose, onChanged, onOpenRouteDraft, onOpenPage, refreshKey = 0, initialTab = 'overview', initialFocus, page,
}: {
  id: string;
  user: User;
  onClose: () => void;
  onChanged: () => void;
  onOpenRouteDraft?: (id: string) => void;
  onOpenPage?: (tab: DeliveryTab, focus?: DeliveryFocus) => void;
  refreshKey?: number;
  initialTab?: DeliveryTab;
  initialFocus?: DeliveryFocus;
  page?: DeliveryPageOptions;
}) {
  const t = useTranslations('delivery');
  const workspace = useTranslations('visitWorkspace');
  const calendar = useTranslations('calendarWorkspace');
  const workText = useTranslations('workPlan');
  const dialog = useDialogClose(onClose);
  const priorText = useTranslations('priorWork');
  const refusalText = useTranslations('signatureRefusal');
  const timeText = useTranslations('workTimes');
  const sourceText = useTranslations('sourceReview');
  const auditTitle = useDeliveryAuditTitle();
  const locale = useLocale();
  const [detail, setDetail] = useState<DeliveryDetail | null>(null);
  const [crews, setCrews] = useState<Crew[]>([]);
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [requestLoading, setLoading] = useState(true);
  const [settledRefreshKey, setSettledRefreshKey] = useState(refreshKey);
  const loading = requestLoading || settledRefreshKey !== refreshKey;
  const initialAnchor = page?.openBooking && initialTab === 'visits' ? 'delivery-plan-form'
    : page?.openNearbyWork && initialTab === 'overview' && onOpenRouteDraft ? nearbyWorkHeadingId : drawerOrigin(initialTab, initialFocus);
  const [sections, setSections] = useState<{ open: string[]; loaded: string[] }>(() => {
    const open = initialTab !== 'overview' || initialAnchor ? [initialTab] : [];
    return { open, loaded: [...new Set(['overview', ...open])] };
  });
  const [selectedVisit, setSelectedVisit] = useState(initialFocus?.appointmentId);
  const [assignmentId, setAssignmentId, assignmentOpen] = useDialogState<string>();
  const [sourceReviewDialog, setSourceReviewDialog, sourceReviewOpen] = useDialogState<true>();
  const [requestedBooking, setRequestedBooking] = useState<{ returnRequestId?: string } | null>(null);
  const [navigation, setNavigation] = useState<{ section: DrawerSection; anchor: string | null } | null>(() =>
    initialAnchor || initialTab !== 'overview' ? { section: initialTab, anchor: initialAnchor } : null);
  const [revision, setRevision] = useState(0);
  const readGeneration = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const pageTop = useRef<HTMLDivElement>(null);
  const primarySection = useRef<HTMLElement>(null);
  const pendingRead = useRef<AbortController | null>(null);
  const focusedNavigation = useRef<typeof navigation>(null);
  const hasDetail = detail !== null;
  const isPage = page !== undefined;
  useEffect(() => {
    if (!hasDetail || !navigation || focusedNavigation.current === navigation) return;
    const frame = requestAnimationFrame(() => {
      const target = (navigation.anchor ? document.getElementById(navigation.anchor) : null)
        ?? heading.current?.closest('.delivery-panel')?.querySelector<HTMLElement>(`[data-delivery-section="${navigation.section}"]`);
      if (!target) return;
      focusedNavigation.current = navigation;
      target.focus({ preventScroll: true });
      if (navigation.section === 'visits') {
        const view = target.closest('.panel-body')?.getBoundingClientRect();
        const start = target.getBoundingClientRect().top;
        if (view && start >= view.top && start + 70 <= view.bottom) return;
      }
      if (!isPage || navigation.anchor) target.scrollIntoView?.({ block: 'start', behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [hasDetail, isPage, navigation]);
  function updateSections(open: string[]) {
    setSections((previous) => ({ open, loaded: [...new Set([...previous.loaded, ...open])] }));
  }
  function selectPageTab(section: DeliveryTab) {
    setSections(({ open, loaded }) => ({ open, loaded: [...new Set([...loaded, initialTab, section])] }));
    page?.onTabChange(section);
  }
  function reveal(section: DrawerSection, anchor: string | null = null) {
    if (page) {
      selectPageTab(section === 'completion' ? 'overview' : section);
      setNavigation({ section, anchor: section === 'completion' ? 'delivery-completion' : anchor });
      return;
    }
    setSections(({ open, loaded }) => ({ open: [...new Set([...open, section])], loaded: [...new Set([...loaded, section])] }));
    setNavigation({ section, anchor });
  }
  function disclosure(section: DrawerSection) {
    return { section, expanded: sections.open.includes(section), loaded: sections.loaded.includes(section) };
  }
  // Geocoding updates its own cache without changing delivery.version.
  const locationRevision = `${refreshKey}:${revision}:${detail?.delivery.version ?? 0}`;
  const lineServices = detail?.lineServices;
  const needsNearbyService = !!lineServices?.length
    && lineServices.every(({ planningBlockedReason }) => planningBlockedReason === 'unknown_service')
    && !detail?.delivery.appointments.some(({ status }) => status === 'booked' || status === 'in_progress');
  useEffect(() => {
    const controller = new AbortController();
    const generation = ++readGeneration.current;
    pendingRead.current = controller;
    void Promise.all([
      apiRequest(`/deliveries/${id}`, detailSchema, { signal: controller.signal }),
      apiRequest('/crews', z.array(crewSchema), { signal: controller.signal }),
      apiRequest('/templates', z.array(templateSchema), { signal: controller.signal }),
      apiRequest('/skills', z.array(skillSchema), { signal: controller.signal }),
      apiRequest('/vehicles', z.array(vehicleSchema), { signal: controller.signal }),
    ]).then(([result, nextCrews, nextTemplates, nextSkills, nextVehicles]) => { if (controller.signal.aborted || generation !== readGeneration.current) return; setDetail((previous) => previous && previous.delivery.version > result.delivery.version ? previous : result); setCrews(nextCrews); setTemplates(nextTemplates); setSkills(nextSkills); setVehicles(nextVehicles); setError(null); setLoading(false); setSettledRefreshKey(refreshKey); }, (failure: unknown) => { if (!controller.signal.aborted && generation === readGeneration.current) { setError(errorMessage(failure, locale)); setLoading(false); setSettledRefreshKey(refreshKey); } });
    return () => controller.abort();
  }, [id, revision, refreshKey, locale]);
  const refresh = useCallback(() => { setLoading(true); setRevision((value) => value + 1); }, []);
  async function command(path: string, body: unknown, method = 'POST') {
    const updated = await mutate(`/deliveries/${id}${path}`, detailSchema, body, method);
    ++readGeneration.current;
    pendingRead.current?.abort();
    setDetail((previous) => previous && previous.delivery.version > updated.delivery.version ? previous : updated); setError(null); setLoading(false); setSettledRefreshKey(refreshKey); onChanged();
    return updated.delivery.version;
  }
  const pendingRefusal = detail?.delivery.appointments.flatMap((appointment) => appointment.results.filter((result) =>
    result.signatureRefusal && appointment.signatureRefusalReview?.resultId !== result.id
      && !appointment.results.some((candidate) => candidate.supersedesResultId === result.id)))[0];
  const pickingTitle = detail?.delivery.source.pickingName ?? t(loading ? 'loadingDelivery' : 'details');
  const orderReferences = detail ? sourceOrders(detail.delivery.source).map((order) => order.name).join(', ') : t('sourcePicking');
  const summary = detail ? deliveryDrawerSummary(detail) : null;
  const inlineBooking = page !== undefined && (page.openBooking || requestedBooking !== null);
  const showPrimaryAction = !(inlineBooking && initialTab === 'visits');
  const needsSourceReview = detail?.delivery.sourceReview || detail?.delivery.sourceChanged;
  const assignmentVisit = detail?.delivery.appointments.find(({ id }) => id === assignmentId);
  const latestEvent = detail?.history.reduce<DeliveryAuditEvent | undefined>((latest, entry) =>
    !latest || Date.parse(entry.at) > Date.parse(latest.at) ? entry : latest, undefined);

  function primaryAction(current: DeliveryDetail, { action }: ReturnType<typeof deliveryDrawerSummary>) {
    const { delivery } = current;
    switch (action.kind) {
      case 'book':
        return page ? <Button type="button" onClick={() => {
          setRequestedBooking({ returnRequestId: action.request?.id });
          reveal('visits', 'delivery-plan-form');
        }}>{action.request ? t('drawerBookReturn') : workspace('bookVisit')}</Button> : null;
      case 'assign':
        return <Button type="button" aria-haspopup="dialog" className="h-auto min-h-9 whitespace-normal"
          onClick={() => setAssignmentId(action.visit.id)}>{t('assignSnapshots')}</Button>;
      case 'confirm':
        return <VisitManualConfirmationDialog appointment={action.visit} version={delivery.version}
          onConfirm={() => recordVisitConfirmation(action.visit.id, delivery.version, command)} closeLabel={workspace('closeDialog')} />;
      case 'visit':
      case 'reviewVisit':
        return <Button type="button" onClick={() => {
          setSelectedVisit(action.visit.id);
          reveal('visits', `visit-${action.visit.id}`);
        }}>{t(action.kind === 'visit' ? 'drawerOpenVisit' : 'drawerReviewWork')}</Button>;
      case 'issue':
        return <Button type="button" onClick={() => reveal('issues', action.issue ? `issue-${action.issue.id}` : null)}>{t('drawerOpenIssue')}</Button>;
      case 'source':
        return <Button type="button" aria-haspopup="dialog" onClick={() => setSourceReviewDialog(true)}>{t('drawerReviewSource')}</Button>;
      case 'work':
        return <Button type="button" onClick={() => reveal('overview')}>{t('drawerReviewWork')}</Button>;
      case 'history':
        return <Button type="button" onClick={() => reveal('history')}>{t('drawerOpenHistory')}</Button>;
      case 'completion':
        return <Button type="button" onClick={() => reveal('completion')}>{t('completionReview')}</Button>;
    }
  }
  function restorePrimaryFocus(event: Event) {
    event.preventDefault();
    (primarySection.current?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? primarySection.current)?.focus({ preventScroll: true });
  }

  function sectionContent(section: DrawerSection, current: DeliveryDetail) {
    switch (section) {
      case 'overview':
        return <>
          {onOpenRouteDraft ? <div hidden={page ? initialTab !== 'overview' : !sections.open.includes('overview')}><InboxNearbyWork deliveryId={id} revision={locationRevision} needsService={needsNearbyService} onReviewService={() => reveal('overview', productLinesAnchor)}
            onReviewAddress={() => reveal('overview', deliveryAddressAnchor)} onOpenDraft={onOpenRouteDraft} /></div> : null}
          <Overview detail={current} command={command} refresh={() => { refresh(); onChanged(); }} locationRevision={locationRevision} />
          {page ? <div id="delivery-completion" tabIndex={-1} className="delivery-page-anchor">
            <DeliveryCompletionReview detail={current} user={user} command={command} />
          </div> : null}
        </>;
      case 'visits':
        if (inlineBooking) return <section id="delivery-plan-form" tabIndex={-1} className="delivery-page-anchor min-w-0">
          {needsNearbyService ? <Notice><p>{workText('missingServiceReview')}</p>
            <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => reveal('overview', productLinesAnchor)}>{t('drawerReviewWork')}</Button>
          </Notice> : null}
          <AppointmentBookingForm key={current.delivery.id} delivery={current.delivery} lineServices={current.lineServices} remainingWorkEstimate={current.remainingWorkEstimate}
            command={command} initialReturnRequestId={requestedBooking?.returnRequestId} navigation={page?.bookingNavigation}
            onBooked={() => setRequestedBooking(null)} />
        </section>;
        return <VisitWorkspace detail={current} crews={crews} templates={templates} skills={skills} vehicles={vehicles}
          selectedAppointmentId={selectedVisit} onSelectAppointment={setSelectedVisit} refreshKey={revision} command={command} refresh={refresh}
          renderResults={(appointment) => appointment.results.map((result) => <ResultCard key={result.id}
            result={result} deliveryId={current.delivery.id} superseded={appointment.results.some((candidate) => candidate.supersedesResultId === result.id)} />)} />;
      case 'issues':
        return <Issues detail={current} command={command} />;
      case 'files':
        return <DeliveryFiles detail={current} command={command} />;
      case 'history':
        return <History detail={current} command={command} />;
      case 'completion':
        return <DeliveryCompletionReview detail={current} user={user} command={command} />;
    }
  }

  const header = <header className={page ? 'panel-header delivery-page-header' : 'panel-header'}>
      <div className="panel-identity">
        {page ? <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={onClose}>
          <span aria-hidden="true">←</span>{page.backLabel}
        </Button> : null}
        <span className="detail-heading-icon info panel-symbol"><DetailIcon name="package" /></span>
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="eyebrow">{t('eyebrow')}</p>
          <div className="flex flex-wrap items-center gap-x-1.5">
            {page ? <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold tracking-tight">{pickingTitle}</h1>
              : <DialogTitle asChild><h2 ref={heading} tabIndex={-1}><span key={pickingTitle}>{pickingTitle}</span></h2></DialogTitle>}
            <PageHelp title={t('eyebrow')} topic="deliveryDetails" />
            {page && detail ? <ProgressBadge progress={detail.progress} /> : null}
          </div>
          <span key={orderReferences} className="muted">{orderReferences}</span>
        </div>
      </div>
      <div className="panel-header-actions flex-wrap justify-end">
        {needsSourceReview && (!showPrimaryAction || summary?.action.kind !== 'source') ? <Button type="button" size="sm" variant="outline"
          aria-haspopup="dialog" onClick={() => setSourceReviewDialog(true)}>{t('drawerReviewSource')}</Button> : null}
        <button className="button secondary small" disabled={loading} onClick={refresh}>{t('refresh')}</button>
        {!page && onOpenPage ? <Button type="button" size="sm" variant="outline" className="h-auto min-h-8 whitespace-normal"
          onClick={() => onOpenPage(initialTab, initialFocus)}>{initialFocus?.appointmentId ? calendar('manageVisit') : t('openDeliveryPage')}</Button> : null}
        {!page ? <button className="icon-button" onClick={dialog.close} aria-label={t('closeDetails')}>×</button> : null}
      </div>
    </header>;
  const body = <div className={page ? 'delivery-page-body' : 'panel-body'} aria-busy={loading}>{error ? <Notice tone="error">{error} {detail ? t('staleData') : ''}</Notice> : null}{loading && !detail ? <Pending>{t('loadingCurrent')}</Pending> : null}
        {detail && summary ? <motion.div className="delivery-drawer-content grid min-w-0 gap-4" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}>
          <section className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4 shadow-xs sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <h3 className="text-lg font-semibold">{detail.delivery.source.customer.name}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{[detail.delivery.source.customer.address, detail.delivery.source.customer.city].filter(Boolean).join(' · ') || t('addressMissing')}</p>
              </div>
              {!page ? <ProgressBadge progress={detail.progress} /> : null}
            </div>
            {summary.progress.length ? <ul className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
              {summary.progress.map(({ operation, done, total }) => <li key={operation}>{t('drawerWorkProgress', { operation: workText(operation), done, total })}</li>)}
            </ul> : null}
          </section>

          {detail.delivery.sourceReview ? <Notice tone="error">{t('sourceReview')}</Notice> : null}
          {detail.priorWork?.reviewRequired ? <Notice tone="error">{priorText('stale')}</Notice> : null}
          {pendingRefusal && (page ? initialTab !== 'history' : !sections.open.includes('history')) ? <Notice>
            <span>{refusalText('pendingNotice')}</span>
            <Button type="button" size="sm" variant="outline" className="ms-2"
              onClick={() => reveal('history', `history-result-${pendingRefusal.id}`)}>{refusalText('openHistory')}</Button>
          </Notice> : null}
          {detail.delivery.sourceWarnings.map((warning) => <Notice key={warning}>{deliveryNoticeLabel(t, warning)}</Notice>)}
          {showPrimaryAction ? <section ref={primarySection} tabIndex={-1} data-drawer-primary={summary.action.kind}
            className={`grid min-w-0 gap-3 rounded-xl border p-4 shadow-xs sm:p-5 ${summary.action.kind === 'issue' ? 'border-warning-foreground/20 bg-warning/55' : 'border-info-foreground/20 bg-info/55'}`}>
            <DetailHeading icon={summary.action.kind === 'history' ? 'check' : summary.action.kind === 'issue' ? 'alert' : 'calendar'}
              tone={summary.action.kind === 'issue' ? 'warning' : 'info'}>
              {t(summary.action.kind === 'history' ? 'deliveryCompleted'
                : summary.visit?.returnRequestId || (!summary.visit && summary.request) ? 'drawerReturnVisit'
                : summary.visit || summary.action.kind === 'book' ? 'drawerNextVisit' : 'drawerNextStep')}
            </DetailHeading>
            {summary.visit ? <div className="grid gap-2">
              <p className="text-base font-semibold tabular-nums sm:text-lg">{visitInterval(summary.visit, locale)}</p>
              <p className="text-sm text-muted-foreground">{[
                summary.visit.assignments.map(({ crewName }) => crewName).join(', ') || t('noCrew'),
                ...(summary.visit.transportAllocations ?? []).filter(({ status }) => status === 'active').map(({ vehicle }) => vehicle.name),
              ].join(' · ')}</p>
            </div> : detail.delivery.completedAt ? <p className="text-sm text-muted-foreground">
              {t('completedAt', { date: formatDateTime(detail.delivery.completedAt, locale) })}
            </p> : summary.action.kind === 'issue' && summary.action.issue ? <p className="break-words text-sm font-medium">{summary.action.issue.description}</p>
              : summary.request ? <p className="break-words text-sm text-muted-foreground">{summary.request.remainingWork}</p>
              : summary.action.kind === 'book' ? <p className="text-sm text-muted-foreground">{t('visitNotBooked')}</p> : null}
            {summary.remaining.length > 0 && !detail.delivery.completedAt ? <p className="text-xs text-muted-foreground">{t('drawerRemainingLines', { count: summary.remaining.length })}</p> : null}
            {summary.action.kind === 'book' && detail.remainingWorkEstimate?.minutes ? <p className="text-xs text-muted-foreground">
              {timeText('remaining')} · {timeText('minutes', { count: detail.remainingWorkEstimate.minutes })}
            </p> : null}
            <div className="flex flex-wrap items-center justify-between gap-3">
              {summary.confirmation ? <VisitConfirmationBadge state={summary.confirmation} /> : null}
              <div className="min-w-0 sm:ms-auto">
                {!page ? <AppointmentBookingDialog delivery={detail.delivery} lineServices={detail.lineServices} remainingWorkEstimate={detail.remainingWorkEstimate} command={command} primary
                  showTrigger={summary.action.kind === 'book'} initialReturnRequestId={summary.action.kind === 'book' ? summary.action.request?.id : undefined}
                  triggerLabel={summary.action.kind === 'book' && summary.action.request ? t('drawerBookReturn') : workspace('bookVisit')}
                  closeLabel={workspace('closeDialog')} onCloseAutoFocus={restorePrimaryFocus} /> : null}
                {primaryAction(detail, summary)}
              </div>
            </div>
          </section> : null}

          {page ? detailTabs.map(({ id: tab }) => <Tabs.Content key={tab} value={tab} forceMount hidden={tab !== initialTab}
            className="min-w-0 focus-visible:outline-ring">
            {initialTab === tab || sections.loaded.includes(tab)
              ? <div className={`detail-tab-content detail-tab-${tab}`}>{sectionContent(tab, detail)}</div>
              : null}
          </Tabs.Content>) : <Accordion type="multiple" value={sections.open} onValueChange={updateSections} className="grid min-w-0 gap-2">
            <DrawerDisclosure {...disclosure('files')} icon="file" label={t('documentsEvidence')} summary={<DeliveryDocumentSummary detail={detail} />}>
              {sectionContent('files', detail)}
            </DrawerDisclosure>
            <DrawerDisclosure {...disclosure('history')} icon="history" label={t('history')} summary={latestEvent
              ? <p>{auditTitle(latestEvent)} · {formatDateTime(latestEvent.at, locale)}</p> : <p>{t('noEvents')}</p>}>
              {sectionContent('history', detail)}
            </DrawerDisclosure>
            <DrawerDisclosure {...disclosure('overview')} icon="customer" label={t('overview')}>
              {sectionContent('overview', detail)}
            </DrawerDisclosure>
            <DrawerDisclosure {...disclosure('visits')} icon="calendar" label={t('visitsTasks')}>
              {sectionContent('visits', detail)}
            </DrawerDisclosure>
            <DrawerDisclosure {...disclosure('issues')} icon="alert" label={t('issuesReturns')}
              summary={summary.openIssues.length > 0 ? <p>{t('openCount', { count: summary.openIssues.length })}</p> : <p>{t('drawerNoOpenIssues')}</p>}>
              {sectionContent('issues', detail)}
            </DrawerDisclosure>
            <DrawerDisclosure {...disclosure('completion')} icon="shield" label={t(detail.delivery.completedAt ? 'deliveryCompleted' : 'completionReview')}>
              {sectionContent('completion', detail)}
            </DrawerDisclosure>
          </Accordion>}
          {assignmentVisit ? <VisitSchedulingDialog action="assign" open={assignmentOpen} detail={detail} appointment={assignmentVisit}
            crews={crews} templates={templates} skills={skills} refreshKey={revision} command={command}
            closeLabel={workspace('closeDialog')} onClose={() => setAssignmentId(null)} onCloseAutoFocus={restorePrimaryFocus} /> : null}
          {sourceReviewDialog ? <Dialog open={sourceReviewOpen} onOpenChange={(open) => { if (!open) setSourceReviewDialog(null); }}>
            <DialogContent className="dialog visit-scheduling-dialog z-[60]" overlayClassName="z-[55]" aria-describedby={undefined}
              onCloseAutoFocus={(event) => {
                if (!needsSourceReview) {
                  event.preventDefault();
                  heading.current?.focus({ preventScroll: true });
                }
              }}>
              <div className="section-title">
                <DialogTitle asChild><h2 className="text-base font-semibold">{sourceText('title')}</h2></DialogTitle>
                <DialogClose asChild><Button type="button" variant="ghost" size="icon" aria-label={workspace('closeDialog')}>×</Button></DialogClose>
              </div>
              <DeliverySourceReview delivery={detail.delivery} refreshKey={locationRevision} onRefreshDelivery={() => { refresh(); onChanged(); }}
                save={(input) => command('/source-review', input)} />
            </DialogContent>
          </Dialog> : null}
        </motion.div> : null}
      </div>;

  return <MotionConfig reducedMotion="user" transition={{ duration: 0.16, ease: 'easeOut' }}>
    {page ? <Tabs.Root value={initialTab} activationMode="manual" onValueChange={(value) => {
      const tab = detailTabs.find(({ id }) => id === value);
      if (tab && tab.id !== initialTab) {
        selectPageTab(tab.id);
        pageTop.current?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
      }
    }} className="delivery-panel delivery-page notranslate" translate="no">
      <div ref={pageTop} />
      <div className="delivery-page-bar">
        {header}
        <Tabs.List aria-label={t('detailsSections')} className="delivery-page-tabs">
          {detailTabs.map(({ id: tab, label, icon }) => <Tabs.Trigger key={tab} value={tab} data-delivery-section={tab} className="delivery-page-tab">
            <DetailIcon name={icon} className="shrink-0" />{t(label)}
          </Tabs.Trigger>)}
        </Tabs.List>
      </div>
      {body}
    </Tabs.Root> : <Dialog open={dialog.open} onOpenChange={(open) => { if (!open) dialog.close(); }}><DialogContent
      className="delivery-panel notranslate" translate="no" aria-describedby={undefined}
      onOpenAutoFocus={(event) => {
        if (heading.current) {
          event.preventDefault();
          heading.current.focus({ preventScroll: true });
        }
      }}>
      {header}{body}
    </DialogContent></Dialog>}
  </MotionConfig>;
}

type Command = (path: string, body: unknown, method?: string) => Promise<number>;

function DeliveryCompletionReview({ detail, user, command }: { detail: DeliveryDetail; user: User; command: Command }) {
  const t = useTranslations('delivery');
  const locale = useLocale();
  const { delivery, closureBlockers } = detail;
  const state = delivery.completedAt ? 'complete' : closureBlockers.length ? 'blocked' : 'ready';
  const title = t(delivery.completedAt ? 'deliveryCompleted' : 'completionReview');
  const content = delivery.completedAt ? <>
    <p>{t('reopenHint')}</p>
    <ActionForm dataVersion={delivery.version} dataScope={delivery.completedAt} submitLabel={t('reopen')} secondary onSubmit={async (data) => command('/reopen', { version: delivery.version, reason: textField(data, 'reason') })}>
      <Field label={t('reopenReason')}><Input name="reason" required maxLength={2000} /></Field>
    </ActionForm>
  </> : <>
    <p className="muted">{t('completionHint')}</p>
    {closureBlockers.length > 0 ? <ul className="blocker-list">{closureBlockers.map((reason, index) => <li key={`${index}:${reason}`}>{deliveryNoticeLabel(t, reason)}</li>)}</ul>
      : <Notice tone="success">{t('completionReady')}</Notice>}
    <ActionForm disabled={closureBlockers.length > 0} submitLabel={t('complete')} onSubmit={async () => command('/complete', { version: delivery.version })}>
      <fieldset disabled={closureBlockers.length > 0}><p className="small">{t('completionChecks')}</p></fieldset>
    </ActionForm>
    {user.role === 'admin' ? <p className="small muted">{t('completionHistory')}</p> : null}
  </>;
  return <section className="close-section detail-section" data-state={state}>
    <div className="section-title"><DetailHeading icon="shield" tone={state === 'blocked' ? 'warning' : 'success'}>{title}</DetailHeading>
      <span className={delivery.completedAt ? 'badge success' : 'badge neutral mono'}>{delivery.completedAt ? formatDateTime(delivery.completedAt, locale) : t('operatorCommand')}</span></div>
    {content}
  </section>;

}

function InProgressVisitResponsibility({ detail, command }: { detail: DeliveryDetail; command: Command }) {
  const delivery = detail.delivery;
  const t = useTranslations('delivery');
  const locale = useLocale();
  const activeVisits = delivery.appointments.map((appointment, index) => ({ appointment, index }))
    .filter(({ appointment }) => appointment.status === 'in_progress');
  if (delivery.completedAt || activeVisits.length === 0) return null;

  return <section className="detail-section mb-5" aria-label={t('activeVisitResults')}>
    <DetailHeading icon="crew">{t('activeVisitResults')}</DetailHeading>
    {activeVisits.map(({ appointment, index }) => <div className="section-gap" key={appointment.id}>
      <p className="small muted">{t('visitNumber', { number: index + 1 })} · {formatDateTime(appointment.startsAt, locale)}</p>
      <VisitResponsibleForm appointment={appointment} version={delivery.version} command={command} />
      <VisitWorkEditor detail={detail} appointment={appointment} planning={detail.appointmentPlanning?.find((entry) => entry.appointmentId === appointment.id)} command={command} />
    </div>)}
  </section>;
}

function Overview({ detail, command, refresh, locationRevision }: { detail: DeliveryDetail; command: Command; refresh: () => void; locationRevision: string }) {
  const t = useTranslations('delivery');
  const timeText = useTranslations('workTimes');
  const locale = useLocale();
  const delivery = detail.delivery;
  const source = delivery.source;
  return <>
    <InProgressVisitResponsibility detail={detail} command={command} />
    <DeliveryDetailCard title={t('customerDestination')} icon="customer" badge={t('sourceData')}><div className="customer-card"><span className="customer-avatar">{source.customer.name.slice(0, 1)}</span><div><h2>{source.customer.name}</h2><p>{source.customer.address ?? t('addressMissing')}</p><p>{[source.customer.city, source.customer.province, source.customer.postalCode, source.customer.country].filter(Boolean).join(', ') || t('cityCountryMissing')}</p></div></div>


      <dl className="detail-grid"><div><dt>{t('contactPerson')}</dt><dd>{source.customer.contact ?? t('notProvided')}</dd></div><div><dt>{t('telephone')}</dt><dd>{source.customer.phones.length ? source.customer.phones.join(' / ') : t('notProvided')}</dd></div><div><dt>{t('email')}</dt><dd>{source.customer.email ?? t('notProvided')}</dd></div><div><dt>{t('salesOrdersPicking')}</dt><dd>{sourceOrders(source).map((order) => order.name).join(', ')}</dd></div><div><dt>{t('service')}</dt><dd>{source.serviceType === null ? t('notProvided') : sourceServiceLabel(source.serviceType, locale)}</dd></div><div><dt>{timeText('sourceTotal')}</dt><dd>{source.estimatedMinutes ? t('minutes', { count: source.estimatedMinutes }) : t('notProvided')}</dd></div><div><dt>{t('sourceState')}</dt><dd>{sourceStateLabel(source.sourceState, locale)} {t('sourceStateNote')}</dd></div></dl>{source.notes ? <p className="source-note">{source.notes}</p> : null}
      <div id={deliveryAddressAnchor} tabIndex={-1} className="delivery-page-anchor">
        <DeliveryGeocoding key={delivery.id} deliveryId={delivery.id} revision={locationRevision} onChanged={refresh} />
      </div>
      <div className="mt-3"><EntranceReviewAction deliveryId={delivery.id} onSaved={refresh} onLocated={refresh} /></div></DeliveryDetailCard>
    <div id={productLinesAnchor} tabIndex={-1} className="delivery-page-anchor">
      <DeliveryProductLines detail={detail} saveService={(update) => command('/services', update, 'PATCH')} saveWorkTimes={(update) => command('/work-times', update, 'PATCH')} savePriorWork={(update) => command('/prior-work', update, 'PATCH')} applyTimeStandard={(update) => command('/work-times/standard', update)}
        saveWorkQuantities={(update) => command('/work-quantities', update, 'PATCH')} uploadInstruction={command} />
    </div>
    {detail.remainingWorkEstimate ? <DeliveryWorkEstimate delivery={delivery} estimate={detail.remainingWorkEstimate} save={(update) => command('/work-time-adjustments', update, 'PATCH')} /> : null}
    <DeliveryInstructionsForm delivery={delivery} command={command} />
  </>;
}

function DeliveryInstructionsForm({ delivery, command }: { delivery: Delivery; command: Command }) {
  const t = useTranslations('delivery');
  const { floor, elevator, access, parking, restrictions, notes } = delivery.instructions;
  const saved = { floor: String(floor ?? ''), elevator, access: access ?? '', parking: parking ?? '', restrictions: restrictions ?? '', notes: notes ?? '' };
  const [draft, setDraft] = useState<Partial<Record<keyof typeof saved, string>>>({});

  function field(name: keyof typeof saved) {
    return {
      name, value: draft[name] ?? saved[name],
      onChange(event: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) {
        const value = event.currentTarget.value;
        setDraft((previous) => ({ ...previous, [name]: value }));
      },
    };
  }

  return <DeliveryDetailCard title={t('accessInstructions')} icon="instructions" badge={t('backofficeOwned')}>
    <ActionForm dataVersion={delivery.version} dataScope={JSON.stringify(saved)} followLatestWhenUntouched submitLabel={t('saveInstructions')} onSubmit={async (data) => {
      const floorText = textField(data, 'floor');
      const nextVersion = await command('/instructions', {
        version: delivery.version, floor: floorText === '' ? null : z.coerce.number().int().min(-10).max(200).parse(floorText),
        elevator: z.enum(['unknown', 'yes', 'no']).parse(textField(data, 'elevator')),
        access: optionalText(data, 'access'), parking: optionalText(data, 'parking'), restrictions: optionalText(data, 'restrictions'), notes: optionalText(data, 'notes'),
      }, 'PATCH');
      setDraft({});
      return nextVersion;
    }}>
      <div className="form-grid">
        <Field label={t('floor')} hint={t('floorHint')}><Input type="number" min={-10} max={200} {...field('floor')} /></Field>
        <Field label={t('elevator')}><Combobox {...field('elevator')}><option value="unknown">{t('unknown')}</option><option value="yes">{t('yes')}</option><option value="no">{t('no')}</option></Combobox></Field>
        <Field label={t('access')}><Input {...field('access')} /></Field>
        <Field label={t('parking')}><Input {...field('parking')} /></Field>
      </div>
      <Field label={t('restrictions')}><Input {...field('restrictions')} /></Field>
      <Field label={t('localNotes')}><textarea rows={3} {...field('notes')} /></Field>
    </ActionForm>
  </DeliveryDetailCard>;
}

type VisitResult = Appointment['results'][number];

function SignatureReadout({ signature }: { signature: VisitResult['customerSignature'] }) {
  const t = useTranslations('delivery');
  const locale = useLocale();
  if (!signature) return <span>{t('missing')}</span>;
  if (signature.status === 'signed') return <span className="block min-w-0">
    {'capture' in signature ? <svg
      role="img"
      aria-label={t('drawnSignatureLabel', { name: signature.signerName })}
      viewBox="0 0 1000 1000"
      preserveAspectRatio="none"
      className="mb-2 block aspect-[2/1] w-full max-w-72 rounded-md border border-border bg-background text-foreground"
    >
      {signature.strokes.map((stroke, index) => {
        const first = stroke[0];
        if (!first) return null;
        if (stroke.length === 1) return <circle key={index} cx={first.x} cy={first.y} r={6} fill="currentColor" />;
        const points = stroke.map(({ x, y }) => `${x},${y}`).join(' ');
        return <polyline key={index} points={points} fill="none" stroke="currentColor" strokeWidth={2}
          strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />;
      })}
    </svg> : signature.text}
    <small className="cell-sub">{signature.signerName} · {formatDateTime(signature.at, locale)}</small>
  </span>;
  return <span>{deliveryStatusLabel(t, signature.status)}: {signature.reason}{signature.status === 'refused' ? ` · ${signature.signerName}` : ''}<small className="cell-sub">{formatDateTime(signature.at, locale)}</small></span>;
}

function ResultCard({ result, deliveryId, superseded, review, reviewAction, historical }: {
  result: VisitResult; deliveryId: string; superseded: boolean; review?: Appointment['signatureRefusalReview'];
  historical?: boolean;
  reviewAction?: { version: number; save: (body: unknown) => Promise<number> };
}) {
  const t = useTranslations('delivery');
  const refusalText = useTranslations('signatureRefusal');
  const locale = useLocale();
  const format = useFormatter();
  return <div id={`${historical ? "history-" : ""}result-${result.id}`} tabIndex={-1} className="scroll-mt-4"><DeliveryDetailCard className="result-card" title={t('receivedResult')} icon="file" tone={superseded ? 'neutral' : 'info'} badge={<>{superseded ? t('superseded') : t('currentResult')} · {result.source === 'crew_frontoffice' ? t('crewAppResult') : 'DEMO'}</>}><p>{result.summary}</p>{result.correctionReason ? <Notice>{t('correction', { reason: result.correctionReason })}</Notice> : null}<dl className="detail-grid"><div><dt>{t('actualWork')}</dt><dd>{formatDateTime(result.actualStart, locale)} → {formatDateTime(result.actualEnd, locale)}</dd></div><div><dt>{t(result.source === 'crew_frontoffice' ? 'resultSubmittedBy' : 'recordedCrew')}</dt><dd>{result.actor.name}</dd></div><div><dt>{t('customerSignature')}</dt><dd>{result.signatureRefusal ? refusalText('customerRefused') : <SignatureReadout signature={result.customerSignature} />}</dd></div><div><dt>{t('crewSignature')}</dt><dd><SignatureReadout signature={result.crewSignature} /></dd></div></dl>{result.signatureRefusal ? <SignatureRefusalReview result={result} refusal={result.signatureRefusal} review={review} reviewAction={reviewAction} /> : null}<VisitWorkSnapshot scope={result.workScopeSnapshot} source={result.sourceSnapshot} historical />{result.source === 'crew_frontoffice' || result.workScopeSnapshot ? <DeliveryResultWork result={result} /> : null}<details><summary>{t('resultSnapshot')}</summary><p>{result.sourceSnapshot.customer.name} · {result.sourceSnapshot.customer.address ?? t('noAddress')}</p><p className="small">{t('salesOrdersList', { orders: sourceOrders(result.sourceSnapshot).map((order) => order.name).join(', ') })}</p><ul>{result.sourceSnapshot.items.map((item) => <li key={item.sourceLineId}>{sourceLineLabel(result.sourceSnapshot, item, locale)} · {format.number(item.quantity)} {item.uom}</li>)}</ul><dl className="detail-grid"><div><dt>{t('floorElevator')}</dt><dd>{result.instructionsSnapshot.floor ?? t('unknown')} / {deliveryStatusLabel(t, result.instructionsSnapshot.elevator)}</dd></div><div><dt>{t('accessParking')}</dt><dd>{result.instructionsSnapshot.access ?? t('unknown')} / {result.instructionsSnapshot.parking ?? t('unknown')}</dd></div><div><dt>{t('restrictions')}</dt><dd>{result.instructionsSnapshot.restrictions ?? t('notProvided')}</dd></div><div><dt>{t('instructions')}</dt><dd>{result.instructionsSnapshot.notes ?? t('notProvided')}</dd></div></dl>{result.assignmentsSnapshot.map((assignment) => <div key={assignment.id}><strong>{assignment.crewName}</strong><p className="small muted">{assignment.people.map((person) => person.name).join(', ')}</p><ul className="small">{assignment.tasks.map((task) => <li key={task.id}>{task.title}{task.requiredSkillsSnapshot?.length ? ` · ${t('requiredSkills', { skills: task.requiredSkillsSnapshot.map((skill) => skill.name).join(', ') })}` : ''} · {t('taskOrder', { severity: deliveryStatusLabel(t, task.severity), order: task.order })} · {task.checklist.map((checkpoint) => `${checkpoint.label}: ${checkpoint.done ? t('checklistDone') : checkpoint.waiver ? t('checklistWaived', { reason: checkpoint.waiver.reason }) : t('checklistPending')}`).join('; ')}</li>)}</ul></div>)}{result.transportSnapshot ? <TransportReadout allocations={result.transportSnapshot} title={t('resultTransport')} /> : <p className="small muted">{t('noResultTransport')}</p>}<p className="small muted">{t('snapshotHint')}</p></details><ResultIssueLinks result={result} /><DeliveryResultEvidence result={result} deliveryId={deliveryId} /><DeliveryResultDocuments result={result} deliveryId={deliveryId} /></DeliveryDetailCard></div>;
}

function Issues({ detail, command }: { detail: DeliveryDetail; command: Command }) {
  const t = useTranslations('delivery');
  const locale = useLocale();
  const { delivery, files, lineServices } = detail;
  const workedVisits = delivery.appointments.filter((visit) => visit.status === 'completed' && visit.results.length > 0);
  const openIssueIds = delivery.issues.filter((issue) => issue.status === 'open').map((issue) => issue.id).sort();
  const openIssues = openIssueIds.length;
  const remainingWork = lineServices?.some((line) => line.remainingDeliveryMilli > 0 || line.remainingInstallationMilli > 0 || line.remainingCollectionMilli > 0);
  return <>
    <DeliveryDetailCard title={t('issues')} icon="alert" tone={openIssues ? 'warning' : 'neutral'} badge={t('openCount', { count: openIssues })}>
    {delivery.issues.length > 0 && openIssues === 0 ? <Notice tone="success">{t('allIssuesResolved')}</Notice> : null}
    <DeliveryWorkReadiness delivery={delivery} release={async (sourceLineId, note) => command(`/work-readiness/${sourceLineId}`, { version: delivery.version, note }, 'PATCH')} />
    {delivery.issues.length === 0 ? <Empty title={t('noIssues')} /> : delivery.issues.map((issue) => <IssueCard key={issue.id} issue={issue} delivery={delivery} files={files} command={command} />)}
    {!delivery.completedAt ? <IssueCreationForm delivery={delivery} command={command} /> : null}
    </DeliveryDetailCard><DeliveryDetailCard title={t('returnRequests')} icon="calendar" tone="warning" badge={t('openCount', { count: delivery.returnRequests.filter((request) => request.status !== 'resolved').length })}>

      {delivery.returnRequests.length === 0 ? <p className="muted">{t('noReturn')}</p> : delivery.returnRequests.map((request) => <ReturnCard key={request.id} request={request} delivery={delivery} files={files} remainingWork={remainingWork} command={command} />)}
      {!delivery.completedAt && workedVisits.length > 0 ? <details className="section-gap"><summary>{t('requestReturn')}</summary>
        <ActionForm dataVersion={delivery.version} dataScope={JSON.stringify([workedVisits.map(({ id, startsAt }) => [id, startsAt]), openIssueIds])} followLatestWhenUntouched resetAfterSave submitLabel={t('createReturn')} onSubmit={async (data) => command('/returns', { version: delivery.version, appointmentId: textField(data, 'appointmentId'), reason: textField(data, 'reason'), remainingWork: textField(data, 'remainingWork'), notes: optionalText(data, 'notes') })}>
          <Field label={t('originVisit')}><Combobox name="appointmentId" required>{workedVisits.map((visit) => <option key={visit.id} value={visit.id}>{t('visitNumber', { number: delivery.appointments.findIndex((candidate) => candidate.id === visit.id) + 1 })} · {formatDateTime(visit.startsAt, locale)}</option>)}</Combobox></Field>
          <Field label={t('reason')}><Input name="reason" required /></Field><Field label={t('remainingWork')}><textarea name="remainingWork" required rows={3} /></Field><Field label={t('notes')}><textarea name="notes" rows={2} maxLength={4000} /></Field>
        </ActionForm>
      </details> : !delivery.completedAt ? <Notice>{t('returnNeedsCompleted')}</Notice> : null}
    </DeliveryDetailCard>
  </>;
}

function IssueCreationForm({ delivery, command }: { delivery: Delivery; command: Command }) {
  const t = useTranslations('delivery');
  const common = useTranslations('common');
  const locale = useLocale();
  const { source, version } = delivery;
  const [selected, setSelected] = useState<ReadonlyMap<number, string>>(new Map());
  const productIds = new Set(source.items.map((item) => item.sourceLineId));
  const unavailable = [...selected].filter(([id]) => !productIds.has(id));
  const productChoices = source.items.map(({ sourceLineId, productId, name, saleOrderId }) => [sourceLineId, productId, name, saleOrderId]);

  function select(id: number, label: string, checked: boolean) {
    setSelected((previous) => {
      const next = new Map(previous);
      if (checked) next.set(id, label);
      else next.delete(id);
      return next;
    });
  }

  return <details className="section-gap"><summary>{t('registerIssue')}</summary>
    <ActionForm dataVersion={version} dataScope={JSON.stringify([productChoices, sourceOrders(source)])} followLatestWhenUntouched resetAfterSave submitLabel={t('createIssue')} submitDisabled={unavailable.length > 0} onSubmit={async (data) => {
      const nextVersion = await command('/issues', {
        version, type: z.enum(['damage', 'missing_parts', 'access', 'other']).parse(textField(data, 'type')),
        description: textField(data, 'description'), notes: optionalText(data, 'notes'),
        itemIds: data.getAll('itemIds').map((value) => z.coerce.number().int().positive().parse(value)),
      });
      setSelected(new Map());
      return nextVersion;
    }}>
      <Field label={t('issueType')}><Combobox name="type"><option value="damage">{t('damage')}</option><option value="missing_parts">{t('missingParts')}</option><option value="access">{t('access')}</option><option value="other">{t('other')}</option></Combobox></Field>
      <Field label={t('description')}><textarea name="description" rows={3} required /></Field>
      <Field label={t('notes')}><textarea name="notes" rows={2} maxLength={4000} /></Field>
      <ChoiceGroup label={t('relatedProducts')}><div className="choice-list">
        {source.items.map((item) => {
          const label = sourceLineLabel(source, item, locale);
          return <label className="checkbox-label" key={item.sourceLineId}>
            <Input name="itemIds" type="checkbox" value={item.sourceLineId} checked={selected.has(item.sourceLineId)} onChange={(event) => select(item.sourceLineId, label, event.currentTarget.checked)} />{label}
          </label>;
        })}
        {unavailable.map(([id, label]) => <label className="checkbox-label" key={id}>
          <Input type="checkbox" checked onChange={() => select(id, label, false)} />{label} · {common('notFound')}
        </label>)}
      </div></ChoiceGroup>
      <p className="small muted">{t('issueAuthorship')}</p>
    </ActionForm>
  </details>;
}

function PhotoLinks({ ids, files, deliveryId }: { ids: string[]; files: DeliveryDetail['files']; deliveryId: string }) {
  const t = useTranslations('delivery');
  if (ids.length === 0) return null;
  return <ul className="my-3 list-disc pl-5 text-xs">{ids.map((id) => {
    const file = files.find((entry) => entry.id === id);
    return <li key={id}>{file?.status === 'ready' ? <a className="underline underline-offset-4" href={`${API_URL}/deliveries/${deliveryId}/files/${id}`} target="_blank" rel="noreferrer">{file.name} ↗</a> : <span className="muted">{t('photoUnavailable', { status: deliveryStatusLabel(t, file?.status ?? 'missing') })}</span>}</li>;
  })}</ul>;
}

function IssueCard({ issue, delivery, files, command }: { issue: Delivery['issues'][number]; delivery: Delivery; files: DeliveryDetail['files']; command: Command }) {
  const t = useTranslations('delivery');
  const locale = useLocale();
  return <article id={`issue-${issue.id}`} tabIndex={-1} className="inset-card section-gap scroll-mt-4">
    <div className="section-title"><h4>{deliveryStatusLabel(t, issue.type)}</h4><span className={issue.status === 'open' ? 'badge danger' : 'badge success'}>{deliveryStatusLabel(t, issue.status)}</span></div>
    <p>{issue.description}</p><p className="small muted">{issue.authorName} · {deliveryStatusLabel(t, issue.source)} · {formatDateTime(issue.createdAt, locale)}</p>
    {issue.appointmentId ? <p className="small muted">{t('visitNumber', { number: delivery.appointments.findIndex((visit) => visit.id === issue.appointmentId) + 1 })}</p> : null}
    {issue.itemIds.length > 0 ? <ul className="my-2 grid gap-1 text-xs">{issue.itemIds.map((sourceLineId) => { const item = delivery.source.items.find((line) => line.sourceLineId === sourceLineId); return <li key={sourceLineId}>{item ? sourceLineLabel(delivery.source, item, locale) : t('productLineId', { id: sourceLineId })}</li>; })}</ul> : null}
    {issue.notes ? <p className="small">{t('notesText', { notes: issue.notes })}</p> : <p className="small muted">{t('noNotes')}</p>}
    <PhotoLinks ids={issue.photoIds} files={files} deliveryId={delivery.id} />
    {issue.status === 'resolved' && issue.resolution ? <Notice tone="success">{t('resolutionText', { resolution: issue.resolution })}</Notice> : null}
    {issue.status === 'open' && !delivery.completedAt ? <ActionForm dataVersion={delivery.version} dataScope={JSON.stringify([issue.type, issue.description, issue.itemIds])} followLatestWhenUntouched submitLabel={t('resolveIssue')} secondary onSubmit={async (data) => command(`/issues/${issue.id}/resolve`, { version: delivery.version, resolution: textField(data, 'resolution') })}><Field label={t('resolution')}><textarea name="resolution" required rows={2} /></Field></ActionForm> : null}
    {!delivery.completedAt ? <details className="section-gap"><summary>{t('editIssueNotes')}</summary><ActionForm dataVersion={delivery.version} dataScope={issue.notes ?? ''} followLatestWhenUntouched submitLabel={t('saveIssueNotes')} secondary onSubmit={async (data) => command(`/issues/${issue.id}/notes`, { version: delivery.version, notes: optionalText(data, 'notes') }, 'PATCH')}><Field label={t('notes')}><textarea name="notes" rows={2} maxLength={4000} defaultValue={issue.notes ?? ''} /></Field></ActionForm></details> : null}
  </article>;
}

function ReturnCard({ request, delivery, files, remainingWork, command }: { request: Delivery['returnRequests'][number]; delivery: Delivery; files: DeliveryDetail['files']; remainingWork?: boolean; command: Command }) {
  const t = useTranslations('delivery');
  const followUp = delivery.appointments.find((visit) => visit.id === request.appointmentId);
  const incompleteChecklist = followUp?.assignments.some(({ tasks }) => tasks.some(({ checklist }) => checklist.some((item) => !item.done && !item.waiver)));
  const openIssues = delivery.issues.filter((issue) => issue.status === 'open' && request.issueIds.includes(issue.id)).map((issue) => issue.id).sort();
  const resolutionScope = JSON.stringify([request.status, request.appointmentId, followUp?.status, incompleteChecklist, remainingWork, openIssues]);
  return <article className="inset-card section-gap">
    <div className="section-title"><h4>{request.reason}</h4><span className={request.status === 'resolved' ? 'badge success' : 'badge warning'}>{deliveryStatusLabel(t, request.status)}</span></div>
    <p>{request.remainingWork}</p><p className="small muted">{t('originVisitNumber', { number: delivery.appointments.findIndex((visit) => visit.id === request.originAppointmentId) + 1 })}{request.appointmentId ? ` · ${t('linkedVisit', { number: delivery.appointments.findIndex((visit) => visit.id === request.appointmentId) + 1 })}` : ` · ${t('visitNotBooked')}`}</p>
    {request.notes ? <p className="small">{t('notesText', { notes: request.notes })}</p> : <p className="small muted">{t('noNotes')}</p>}
    <PhotoLinks ids={request.photoIds} files={files} deliveryId={delivery.id} />
    {request.status === 'resolved' && request.resolution ? <Notice tone="success">{request.resolution}</Notice> : null}
    {request.status !== 'resolved' ? <><Notice>{t('returnResolutionHint')}</Notice>{!delivery.completedAt ? <ActionForm dataVersion={delivery.version} dataScope={resolutionScope} followLatestWhenUntouched submitLabel={t('resolveReturn')} secondary onSubmit={async (data) => command(`/returns/${request.id}/resolve`, { version: delivery.version, resolution: textField(data, 'resolution') })}><Field label={t('resolution')}><Input name="resolution" required /></Field></ActionForm> : null}</> : null}
    {!delivery.completedAt ? <ReturnNotesForm request={request} version={delivery.version} files={files} command={command} /> : null}
  </article>;
}

function ReturnNotesForm({ request, version, files, command }: { request: Delivery['returnRequests'][number]; version: number; files: DeliveryDetail['files']; command: Command }) {
  const t = useTranslations('delivery');
  const photos = files.filter((file) => file.status === 'ready' && file.mime.startsWith('image/'));
  const availableIds = new Set(photos.map((file) => file.id));
  const [notes, setNotes] = useState<string | null>(null);
  const [photoDraft, setPhotoDraft] = useState<Record<string, { checked: boolean; name: string }>>({});
  const unavailable = Object.entries(photoDraft).filter(([id, { checked }]) => checked && !availableIds.has(id));
  const photoScope = JSON.stringify([request.notes, request.photoIds.slice().sort(), [...availableIds].sort()]);

  return <details className="section-gap"><summary>{t('editReturn')}</summary>
    <ActionForm dataVersion={version} dataScope={photoScope} followLatestWhenUntouched submitLabel={t('saveReturn')} submitDisabled={unavailable.length > 0} secondary onSubmit={async (data) => {
      const nextVersion = await command(`/returns/${request.id}/notes`, { version, notes: optionalText(data, 'notes'), photoIds: z.array(z.uuid()).parse(data.getAll('photoIds')) }, 'PATCH');
      setNotes(null);
      setPhotoDraft({});
      return nextVersion;
    }}>
      <Field label={t('notes')}><textarea name="notes" rows={2} maxLength={4000} value={notes ?? request.notes ?? ''} onChange={(event) => setNotes(event.currentTarget.value)} /></Field>
      <ChoiceGroup label={t('relatedPhotos')}>
        {photos.length || unavailable.length ? <div className="choice-list">
          {photos.map((file) => <label className="checkbox-label" key={file.id}>
            <Input type="checkbox" name="photoIds" value={file.id} checked={photoDraft[file.id]?.checked ?? request.photoIds.includes(file.id)} onChange={(event) => {
              const { checked } = event.currentTarget;
              setPhotoDraft((previous) => ({ ...previous, [file.id]: { checked, name: file.name } }));
            }} />{file.name}
          </label>)}
          {unavailable.map(([id, { name }]) => <label className="checkbox-label" key={id}>
            <Input type="checkbox" checked onChange={() => setPhotoDraft((previous) => ({ ...previous, [id]: { checked: false, name } }))} />{name} · {t('fileUnavailable')}
          </label>)}
        </div> : <p className="small muted">{t('uploadPhotoFirst')}</p>}
      </ChoiceGroup>
    </ActionForm>
  </details>;
}

function History({ detail, command }: { detail: DeliveryDetail; command: Command }) {
  const t = useTranslations('delivery');
  const auditTitle = useDeliveryAuditTitle();
  const locale = useLocale();
  const recordedVisits = detail.delivery.appointments.map((appointment, index) => ({ appointment, index })).filter(({ appointment }) => appointment.status === 'in_progress' || appointment.workScope || appointment.failedAttempt || appointment.customerConfirmation || appointment.results.length > 0 || (appointment.transportAllocations?.length ?? 0) > 0);
  return <>
    <DeliveryDetailCard title={t('deliveryHistory')} icon="history" tone="neutral" badge={t('eventCount', { count: detail.history.length })}>
    {detail.history.length === 0 ? <Empty title={t('noEvents')} /> : <ol className="history-list">{detail.history.map((event) => {
      const sourceAction = sourceReviewAuditKey(event.action);
      const title = auditTitle(event);
      if (event.action === 'work_quantities.updated') return <li key={event.id}>
        <span className="history-dot" /><div><h4>{title}</h4><p>{event.actorName} · {formatDateTime(event.at, locale)}</p>
          <WorkQuantitiesHistory details={event.details} /><details><summary>{t('eventDetails')}</summary><pre>{JSON.stringify(event.details, null, 2)}</pre></details></div>
      </li>;
      return <li key={event.id}><span className="history-dot" /><div><h4>{title}</h4><p>{event.actorName} · {formatDateTime(event.at, locale)}</p>{sourceAction ? <SourceReviewHistory details={event.details} /> : event.action === 'prior_work.confirmed' ? <PriorWorkHistory details={event.details} /> : event.action === 'work_times.standard_applied' ? <TimeStandardHistory details={event.details} /> : event.action === 'work_times.adjustments_updated' ? <WorkTimeAdjustmentsHistory details={event.details} /> : null}<details><summary>{t('eventDetails')}</summary><pre>{JSON.stringify(event.details, null, 2)}</pre></details></div></li>;
    })}</ol>}
    </DeliveryDetailCard><DeliveryWorkReadiness delivery={detail.delivery} />
    {recordedVisits.length > 0 ? <DeliveryDetailCard title={t('recordedVisits')} icon="calendar" badge={recordedVisits.length}>

      {recordedVisits.map(({ appointment, index }) => <article id={`history-visit-${appointment.id}`} tabIndex={-1} className="inset-card section-gap scroll-mt-4" key={appointment.id}>
        <h4>{t('visitNumber', { number: index + 1 })}{appointment.failedAttempt ? null : ` · ${deliveryStatusLabel(t, appointment.status)}`}</h4>
        <p className="small muted">{formatDateTime(appointment.startsAt, locale)} → {formatDateTime(appointment.endsAt, locale)}</p>
        {appointment.failedAttempt ? <div className="my-3 rounded-md border border-border bg-muted/30 p-3">
          <span className="badge warning">{t('customerAbsent')}</span>
          <dl className="mt-2">
            <dt className="small muted">{t('reason')}</dt>
            <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{appointment.failedAttempt.reason}</dd>
          </dl>
          <p className="small muted mt-2">{appointment.failedAttempt.actor.name} · <time dateTime={appointment.failedAttempt.at}>{formatDateTime(appointment.failedAttempt.at, locale)}</time></p>
        </div> : null}
        <VisitWorkSnapshot scope={appointment.workScope} source={detail.delivery.source} historical />
        {appointment.customerConfirmation ? <VisitCustomerConfirmation appointment={appointment} /> : null}
        {appointment.responsibleParticipant ? <p>{t('currentVisitResponsible', { name: appointment.responsibleParticipant.name })}</p> : null}
        {appointment.status === 'in_progress' ? <VisitAssignments appointment={appointment} /> : null}
        {appointment.transportAllocations ? <TransportReadout allocations={appointment.transportAllocations} /> : null}
        {appointment.results.map((result) => {
          const superseded = appointment.results.some((candidate) => candidate.supersedesResultId === result.id);
          const review = appointment.signatureRefusalReview?.resultId === result.id ? appointment.signatureRefusalReview : undefined;
          const reviewAction = result.signatureRefusal && !superseded && !review && !detail.delivery.completedAt ? {
            version: detail.delivery.version,
            save: (body: unknown) => command(`/appointments/${appointment.id}/results/${result.id}/signature-refusal-review`, body),
          } : undefined;
          return <ResultCard key={result.id} result={result} deliveryId={detail.delivery.id} superseded={superseded} review={review} reviewAction={reviewAction} historical />;
        })}
      </article>)}
    </DeliveryDetailCard> : null}
    {detail.delivery.completions.length > 0 ? <DeliveryDetailCard title={t('completionRecords')} icon="shield" tone="success" badge={detail.delivery.completions.length}>{detail.delivery.completions.map((completion) => <article key={completion.id} className="inset-card"><h4>{t('completedAt', { date: formatDateTime(completion.at, locale) })}</h4><p className="small">{completion.actorName} · {t('resultCount', { count: completion.resultIds.length })}</p>{completion.reopenedAt ? <Notice>{t('reopenedAt', { date: formatDateTime(completion.reopenedAt, locale), reason: completion.reopenReason ?? '' })}</Notice> : null}<details><summary>{t('sourceSnapshot')}</summary><p>{completion.sourceSnapshot.customer.name} · {completion.sourceSnapshot.customer.address}</p></details></article>)}</DeliveryDetailCard> : null}
  </>;
}






