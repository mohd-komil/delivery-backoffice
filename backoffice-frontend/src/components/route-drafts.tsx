'use client';

import { Combobox } from './ui/combobox';


import { useEffect, useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { z } from 'zod';
import { Tabs } from 'radix-ui';
import { apiRequest, errorMessage, mutate } from '@/lib/api';
import { crewSchema, participantSchema, vehicleSchema, type Crew, type Participant, type Vehicle } from '@/lib/contracts';
import { dayWorkStop } from '@/lib/day-work-suggestion';
import { nearestRoutePoint, parseRoutePin, routeJobHasStoredPoint, routeStopRequiresAppointment, routeDraftInputSchema, routeDraftSchema, routeJobsSchema, routeListSchema, routePlanningWithoutDriver, routePreviewSchema, type RouteDraft, type RouteDraftSummary, type RouteJob, type RouteList, type RouteManualContext, type RoutePinFields, type RoutePreview } from '@/lib/route-drafts';
import { publicationDetailSchema, type PublicationDetail } from '@/lib/route-publication';
import type { EntranceReviewData } from '@/lib/delivery-entrance';
import { formatDateTime } from '@/lib/time';
import { DateTimeInput } from './date-time-fields';
import { NearbyWork, RouteStopDetails, RouteStops, RouteTimeline } from './route-planning-panels';
import type { RouteCanvasPoint } from '@/lib/route-leaflet-map';
import { RouteWorkspace } from './route-workspace';
import { PageHeadingTitle } from './page-help';
import { ActionForm, Empty, Field, Notice, Pending } from './ui';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion';
import { Button, buttonVariants } from './ui/button';
import { Card } from './ui/card';
import { Input } from './ui/input';
import { emptyRoutePlanning, RouteFeasibility, RouteResourceFields } from './route-planning-controls';
import { RouteOrderSuggestion, type RouteComparison } from './route-order-suggestion';
import { PublishedRoute, RoutePublication } from './route-publication';
import { RouteDraftSelect } from './route-draft-select';
import type { RoutePlanning, RouteWindow } from '@/lib/route-drafts';

type Catalogs = { list: RouteList; jobs: RouteJob[]; crews: Crew[]; vehicles: Vehicle[]; participants: Participant[] };
type RoutePane = 'add' | 'details' | 'map';
type LoadedRoute = { id: string; record?: { draft: RouteDraft; publication: PublicationDetail | null }; error?: unknown };
type RouteFields = {
  name: string;
  departAt: string;
  crewId: string;
  vehicleId: string;
  startPointId: string;
  endPointId: string;
  useLocalEstimates: boolean;
  stops: { deliveryId: string; appointmentId?: string; workMinutes: string; workDurationSource?: 'manual' | 'remaining_estimate' | 'unknown'; workFingerprint?: string; customerWindow?: RouteWindow; pin?: RoutePinFields }[];
  planning: RoutePlanning;
  estimates: { fromPointId: string; toPointId: string; minutes: string; context?: RouteManualContext }[];
};

function legKey(from: string, to: string) {
  return JSON.stringify([from, to]);
}

function jobWithEntrance(job: RouteJob, entrance: NonNullable<EntranceReviewData['entrance']>): RouteJob {
  return { ...job, point: entrance.point, entranceConfirmed: !entrance.demoLabel, demoLabel: entrance.demoLabel ?? null, geocoding: undefined,
    pointSource: entrance.demoLabel ? 'public_demo' : 'confirmed_entrance' };
}

function estimatedStopFields(job: RouteJob): RouteFields['stops'][number] {
  const { workMinutes, ...stop } = dayWorkStop(job);
  return { ...stop, workMinutes: workMinutes?.toString() ?? '' };
}

function draftFields(catalogs: Catalogs, draft?: RouteDraft, initialJobs: readonly RouteJob[] = [], initialName = ''): RouteFields {
  const warehouse = nearestRoutePoint(catalogs.list.points, initialJobs.find(({ point }) => point !== null)?.point ?? null)?.id ?? '';
  return {
    name: draft?.name ?? initialName,
    departAt: draft?.departAt ?? '',
    crewId: draft?.crewId ?? '',
    vehicleId: draft?.vehicleId ?? '',
    startPointId: draft?.startPointId ?? warehouse,
    endPointId: draft?.endPointId ?? warehouse,
    useLocalEstimates: draft?.useLocalEstimates ?? true,
    stops: draft?.stops.map(({ deliveryId, appointmentId, workMinutes, workDurationSource, workFingerprint, customerWindow, pin }) => ({
      deliveryId, appointmentId, workMinutes: workMinutes === null ? '' : String(workMinutes), workDurationSource, workFingerprint, customerWindow,
      ...(pin ? { pin: { latitude: String(pin.latitude), longitude: String(pin.longitude), addressKey: pin.addressKey } } : {}),
    })) ?? initialJobs.map(estimatedStopFields),
    estimates: draft?.manualEstimates.map((leg) => ({ ...leg, minutes: String(leg.minutes) })) ?? [],
    planning: draft?.planning ? routePlanningWithoutDriver(draft.planning) : emptyRoutePlanning,
  };
}

type RouteDraftsProps = { initialDraftId?: string; initialJobs?: readonly RouteJob[]; onDraftChange?: (id: string) => void; onOpenDelivery?: (deliveryId: string) => void };

export function RouteDrafts({ initialDraftId = '', initialJobs, onDraftChange, onOpenDelivery }: RouteDraftsProps) {
  const t = useTranslations('routes');
  const locale = useLocale();
  const [catalogs, setCatalogs] = useState<Catalogs | null>(null);
  const [catalogError, setCatalogError] = useState<unknown>(null);
  const [revision, setRevision] = useState(0);
  const [loadedRevision, setLoadedRevision] = useState(-1);
  const [selectedId, setSelectedId] = useState(initialDraftId);
  const [editorKey, setEditorKey] = useState(0);
  const [loadedRoute, setLoadedRoute] = useState<LoadedRoute | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([
      apiRequest('/routes', routeListSchema, options),
      apiRequest('/routes/jobs', routeJobsSchema, options),
      apiRequest('/crews', z.array(crewSchema), options),
      apiRequest('/vehicles', z.array(vehicleSchema), options),
      apiRequest('/participants', z.array(participantSchema), options),
    ]).then(([list, work, crews, vehicles, participants]) => {
      if (controller.signal.aborted) return;
      setCatalogs({ list, jobs: work.jobs, crews, vehicles, participants });
      setCatalogError(null);
      setLoadedRevision(revision);
    }, (failure: unknown) => {
      if (controller.signal.aborted) return;
      setCatalogError(failure);
      setLoadedRevision(revision);
    });
    return () => controller.abort();
  }, [revision]);

  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([
      apiRequest(`/routes/${selectedId}`, routeDraftSchema, options),
      apiRequest(`/routes/${selectedId}/publication`, publicationDetailSchema.nullable(), options),
    ]).then(([draft, publication]) => {
      if (controller.signal.aborted) return;
      setLoadedRoute((previous) => {
        const record = previous?.id === selectedId ? previous.record : undefined;
        const earlierPublication = record?.publication;
        return { id: selectedId, record: {
          draft: record && record.draft.version > draft.version ? record.draft : draft,
          publication: earlierPublication && (!publication || earlierPublication.version > publication.version) ? earlierPublication : publication,
        } };
      });
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      setLoadedRoute((previous) => ({ id: selectedId, record: previous?.id === selectedId ? previous.record : undefined, error }));
    });
    return () => controller.abort();
  }, [selectedId, revision]);

  const current = selectedId && loadedRoute?.id === selectedId ? loadedRoute : null;
  const record = current?.record;
  const listedRoute = catalogs?.list.drafts.find((draft) => draft.id === selectedId);
  const selectedRoute: RouteDraftSummary | undefined = record ? {
    ...(listedRoute ?? { ...record.draft, stopCount: record.draft.stops.length }),
    status: record.publication?.status ?? 'draft',
  } : listedRoute;

  function selectDraft(id: string) {
    setLoadedRoute(null);
    setSelectedId(id);
    onDraftChange?.(id);
    setEditorKey((value) => value + 1);
  }

  function saved(value: RouteDraft) {
    setSelectedId(value.id);
    onDraftChange?.(value.id);
    setLoadedRoute({ id: value.id, record: { draft: value, publication: null } });
    setCatalogs((previous) => previous && ({
      ...previous,
      list: { ...previous.list, drafts: [{
        id: value.id, name: value.name, departAt: value.departAt, version: value.version, stopCount: value.stops.length, updatedAt: value.updatedAt, status: 'draft',
      }, ...previous.list.drafts.filter((draft) => draft.id !== value.id)] },
    }));
  }

  function refresh() { setRevision((value) => value + 1); }

  function published(publication: PublicationDetail) {
    setLoadedRoute((previous) => previous?.record && previous.id === publication.id
      ? { id: previous.id, record: { draft: previous.record.draft, publication } }
      : previous);
    refresh();
  }

  function entranceChanged(deliveryId: string, value: EntranceReviewData) {
    const { entrance, addressKey } = value;
    if (!entrance) return;
    const useEntrance = (job: RouteJob): RouteJob => job.deliveryId === deliveryId && job.addressKey === addressKey
      ? jobWithEntrance(job, entrance) : job;
    setCatalogs((previous) => previous && { ...previous, jobs: previous.jobs.map(useEntrance) });
    setLoadedRoute((previous) => previous?.record
      ? { ...previous, record: { ...previous.record, draft: { ...previous.record.draft, jobs: previous.record.draft.jobs.map(useEntrance) } } }
      : previous);
    refresh();
  }

  return <>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <PageHeadingTitle title={t('title')} topic="routes" />
      {catalogs ? <div className="flex min-w-0 flex-1 flex-wrap items-end justify-end gap-2">
        <div className="min-w-40 flex-1 sm:max-w-80">
          <RouteDraftSelect value={selectedId} revision={revision} selectedDraft={selectedRoute} onChange={selectDraft} />
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => selectDraft('')}>{t('newDraft')}</Button>
        <Button type="button" variant="outline"
          className="shrink-0 border-info-foreground/50 bg-info px-3 text-sm font-semibold text-info-foreground hover:border-info-foreground hover:bg-info"
          disabled={loadedRevision !== revision} onClick={refresh}>
          <svg aria-hidden="true" className="size-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 11a8 8 0 1 0-2 6m2-12v6h-6" />
          </svg>
          {t('refresh')}
        </Button>
      </div> : null}
    </div>
    {catalogError ? <Notice tone="error">{errorMessage(catalogError, locale)}</Notice> : null}
    {catalogs ? <>
      {current?.error ? <Notice tone="error">{errorMessage(current.error, locale)}</Notice> : null}
      {record?.publication ? <PublishedRoute key={selectedId} publication={record.publication} revision={revision}
        catalogs={{ participants: catalogs.participants, crews: catalogs.crews, vehicles: catalogs.vehicles, points: catalogs.list.points }}
        onOpenDelivery={onOpenDelivery} />
        : !selectedId || record ? <RouteEditor key={editorKey} catalogs={catalogs} revision={revision} route={record?.draft}
          initialJobs={editorKey === 0 && !initialDraftId ? initialJobs : undefined} onSaved={saved} onEntranceChanged={entranceChanged}
          onPublished={published} publicationStatusFailed={Boolean(current?.error)} onOpenDelivery={onOpenDelivery} />
          : !current?.error ? <div className="rounded-lg border border-border bg-card"><Pending>{t('loadingRoute')}</Pending></div> : null}
    </> : !catalogError ? <Pending /> : <Empty title={t('unavailable')} />}
  </>;
}

function RouteEditor({ catalogs, revision, route, initialJobs = [], onSaved, onEntranceChanged, onPublished, publicationStatusFailed, onOpenDelivery }: {
  catalogs: Catalogs;
  revision: number;
  route?: RouteDraft;
  initialJobs?: readonly RouteJob[];
  onSaved: (draft: RouteDraft) => void;
  onEntranceChanged: (deliveryId: string, value: EntranceReviewData) => void;
  onPublished: (publication: PublicationDetail) => void;
  publicationStatusFailed: boolean;
  onOpenDelivery?: (deliveryId: string) => void;
}) {
  const t = useTranslations('routes');
  const publicationText = useTranslations('routePublication');
  const locale = useLocale();
  const fieldPrefix = useId();
  const crewFieldId = `${fieldPrefix}-crew`;
  const vehicleFieldId = `${fieldPrefix}-vehicle`;
  const participantsFieldId = `${fieldPrefix}-participants`;
  const preparationId = `${fieldPrefix}-preparation`;
  const paneId = `${fieldPrefix}-pane`;
  const nameInput = useRef<HTMLInputElement>(null);
  const departureField = useRef<HTMLDivElement>(null);
  const nearbyPanel = useRef<HTMLDivElement>(null);
  const detailsPanel = useRef<HTMLDivElement>(null);
  const stopsPanel = useRef<HTMLDivElement>(null);
  const addStopsButton = useRef<HTMLButtonElement>(null);
  const routeSettings = useRef<HTMLButtonElement>(null);
  const resourceSettings = useRef<HTMLButtonElement>(null);
  const manualSettings = useRef<HTMLButtonElement>(null);
  const [firstInboxStop] = useState(() => initialJobs[0]);
  const initialName = firstInboxStop ? t('builderInboxName', { picking: firstInboxStop.pickingName }).slice(0, 120) : '';
  const [mobilePaneOpen, setMobilePaneOpen] = useState(Boolean(firstInboxStop));
  const [pane, setPane] = useState<RoutePane>(firstInboxStop ? 'map' : 'add');
  const [mapOpened, setMapOpened] = useState(Boolean(firstInboxStop));
  const [settings, setSettings] = useState('');
  const [manualOpen, setManualOpen] = useState('');
  const [fields, setFields] = useState(() => draftFields(catalogs, route, initialJobs, initialName));
  const [addedJobs, setAddedJobs] = useState<RouteJob[]>(() => [...initialJobs]);
  const [comparison, setComparison] = useState<RouteComparison | null>(null);
  const [proposed, setProposed] = useState(false);
  const [selectedPoint, setSelectedPoint] = useState<string>('');
  const pointsChosen = useRef(Boolean(route));
  const requestId = useRef<{ key: string; id: string } | null>(null);
  const geometryKey = JSON.stringify([
    fields.startPointId, fields.endPointId,
    ...fields.stops.map(({ deliveryId, pin }) => [deliveryId, pin]),
  ]);
  const [previewState, setPreviewState] = useState<{ key: string; geometryKey: string; revision: number; value?: RoutePreview; error?: unknown; errorKey?: string; errorRevision?: number }>(
    () => ({ key: '', geometryKey, revision, value: route }),
  );
  const latestPreviewJobs = previewState.revision === revision && !previewState.error ? previewState.value?.jobs ?? [] : [];
  const jobs = new Map([...addedJobs, ...(route?.jobs ?? []), ...catalogs.jobs, ...latestPreviewJobs].map((job) => [job.deliveryId, job]));
  // Retain the selected visit's work while Refresh updates the catalog and its coordinates.
  // Otherwise the unbound catalog briefly replaces it and collapses the open work details.
  if (previewState.revision !== revision) {
    for (const stop of fields.stops) {
      const previous = previewState.value?.jobs.find((job) => job.deliveryId === stop.deliveryId && job.appointmentId === stop.appointmentId);
      const current = jobs.get(stop.deliveryId);
      if (!stop.appointmentId || !previous || !current) continue;
      const option = current.appointmentOptions?.find(({ id }) => id === stop.appointmentId);
      jobs.set(stop.deliveryId, { ...current, workBasis: 'appointment', appointmentId: stop.appointmentId,
        remaining: previous.remaining, suggestedWorkMinutes: previous.suggestedWorkMinutes,
        workReviewReason: !option ? 'appointment_unavailable' : option.needsReview ? 'scope_outdated' : previous.workReviewReason });
    }
  }
  const { points } = catalogs.list;
  const referencePoints = [previewState.value?.locations?.start, previewState.value?.locations?.end, route?.locations?.start, route?.locations?.end];
  const pointIds = [fields.startPointId, ...fields.stops.map((stop) => stop.deliveryId), fields.endPointId];
  const legs = pointIds.slice(1).map((to, index) => ({ from: pointIds[index] ?? '', to })).filter((leg) => leg.from && leg.to);
  const manualEstimates = fields.estimates
    .filter(({ fromPointId, toPointId, minutes }) => pointIds.includes(fromPointId) && pointIds.includes(toPointId) && minutes.trim())
    .map((leg) => ({ ...leg, minutes: Number(leg.minutes) }));
  const stopPins = new Map(fields.stops.map(({ deliveryId, pin }) => {
    const job = jobs.get(deliveryId);
    const superseded = routeJobHasStoredPoint(job) || (job?.addressKey && pin?.addressKey !== job.addressKey);
    return [deliveryId, parseRoutePin(superseded ? undefined : pin)];
  }));
  const input = routeDraftInputSchema.safeParse({
    ...fields, crewId: fields.crewId || null, vehicleId: fields.vehicleId || null,
    stops: fields.stops.map(({ deliveryId, appointmentId, workMinutes, workDurationSource, workFingerprint, customerWindow }) => {
      const pin = stopPins.get(deliveryId);
      return { deliveryId, appointmentId, workMinutes: workMinutes === '' ? null : Number(workMinutes), workDurationSource, workFingerprint, customerWindow, pin: pin?.success ? pin.data : undefined };
    }), manualEstimates,
  });
  const inputValid = input.success && [...stopPins.values()].every(({ success }) => success);
  const saveKey = input.success && inputValid ? JSON.stringify(input.data) : '';
  const previewKey = saveKey;
  useEffect(() => {
    if (!previewKey) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void apiRequest('/routes/preview', routePreviewSchema, { method: 'POST', body: previewKey, signal: controller.signal }).then((value) => {
        if (!controller.signal.aborted) setPreviewState({ key: previewKey, geometryKey, revision, value });
      }, (error: unknown) => {
        if (!controller.signal.aborted) setPreviewState((previous) => ({ ...previous, errorKey: previewKey, errorRevision: revision, error }));
      });
    }, 180);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [previewKey, geometryKey, revision]);

  const pointName = (id: string) => {
    const job = jobs.get(id);
    return points.find((point) => point.id === id)?.name ?? referencePoints.find((point) => point?.id === id)?.name ?? (job ? [job.customerName, job.pickingName].filter(Boolean).join(' · ') : t('unknownStop'));
  };
  const previewCurrent = !!previewKey && previewState.key === previewKey && previewState.revision === revision;
  const previewFailureCurrent = previewState.errorKey === previewKey && previewState.errorRevision === revision;
  const comparisonCurrent = comparison?.inputKey === saveKey && comparison.revision === revision
    && comparison.previewFingerprint === previewState.value?.feasibility?.fingerprint && previewCurrent && !previewState.error
    && comparison.result.deliveryIds.length === fields.stops.length && new Set(comparison.result.deliveryIds).size === fields.stops.length
    && comparison.result.deliveryIds.every((id) => fields.stops.some(({ deliveryId }) => deliveryId === id));
  const showingProposed = proposed && comparisonCurrent && !!comparison.result.suggested;
  const workspacePreview = showingProposed ? comparison.result.suggested ?? undefined : previewState.value;
  const workspaceIds = showingProposed ? comparison.result.deliveryIds : fields.stops.map(({ deliveryId }) => deliveryId);
  const pointContextsCurrent = previewCurrent && !previewState.error && inputValid && previewState.geometryKey === geometryKey;
  const effectivePoints = new Map((pointContextsCurrent ? workspacePreview?.pointContexts ?? [] : []).map(({ pointId, point }) => [pointId, point]));
  const locationPoint = (kind: 'start' | 'end', id: string) => {
    const location = pointContextsCurrent ? workspacePreview?.locations?.[kind] : undefined;
    return effectivePoints.has(id) ? effectivePoints.get(id) ?? null : location?.unloadingEntrance?.point ?? location?.point ?? points.find((point) => point.id === id) ?? null;
  };
  const mapPoints: RouteCanvasPoint[] = [
    { key: 'start', pointId: fields.startPointId, badge: 'S', label: pointName(fields.startPointId), point: locationPoint('start', fields.startPointId), kind: 'start' },
    ...workspaceIds.map((deliveryId, index): RouteCanvasPoint => {
      const job = jobs.get(deliveryId);
      const parsed = stopPins.get(deliveryId);
      const pin = parsed?.success && parsed.data?.addressKey === job?.addressKey ? parsed.data : undefined;
      const point = routeJobHasStoredPoint(job) ? job?.point ?? null : pin ?? job?.point ?? null;
      return { key: deliveryId, pointId: deliveryId, badge: String(index + 1), label: [`${index + 1}. ${job?.customerName ?? t('unknownStop')} · ${job?.pickingName ?? ''}`, job?.demoLabel].filter(Boolean).join(' · '), demoLabel: job?.demoLabel,
        point: effectivePoints.has(deliveryId) ? effectivePoints.get(deliveryId) ?? null : point, kind: 'stop' };
    }),
    { key: 'return', pointId: fields.endPointId, badge: 'R', label: pointName(fields.endPointId), point: locationPoint('end', fields.endPointId), kind: 'return' },
  ];
  const previewJobs = new Map(previewState.value?.jobs.map((job) => [job.deliveryId, job]));
  const matchingGeometry = previewState.geometryKey === geometryKey && fields.stops.every(({ deliveryId }) => {
    const previous = previewJobs.get(deliveryId);
    const current = jobs.get(deliveryId);
    return previous?.addressKey === current?.addressKey
      && routeJobHasStoredPoint(previous) === routeJobHasStoredPoint(current)
      && previous?.point?.latitude === current?.point?.latitude && previous?.point?.longitude === current?.point?.longitude;
  });
  const manualContextReady = matchingGeometry && previewState.revision === revision;

  function updateManual(from: string, to: string, minutes: string) {
    const fromContext = previewState.value?.pointContexts.find(({ pointId }) => pointId === from);
    const toContext = previewState.value?.pointContexts.find(({ pointId }) => pointId === to);
    if (!manualContextReady || !fromContext || !toContext) return;
    const context = {
      from: { point: fromContext.point, addressKey: fromContext.addressKey },
      to: { point: toContext.point, addressKey: toContext.addressKey },
    };
    setFields((previous) => ({ ...previous, estimates: [
      ...previous.estimates.filter((leg) => leg.fromPointId !== from || leg.toPointId !== to),
      ...(minutes ? [{ fromPointId: from, toPointId: to, minutes, context }] : []),
    ] }));
  }

  function update<K extends keyof RouteFields>(key: K, value: RouteFields[K]) {
    setFields((previous) => ({ ...previous, [key]: value }));
  }

  function addStops(candidates: readonly RouteJob[]) {
    const currentIds = new Set(fields.stops.map(({ deliveryId }) => deliveryId));
    const jobsToAdd = new Map<string, RouteJob>();
    for (const job of candidates) {
      if (currentIds.size + jobsToAdd.size >= 30) break;
      if (!currentIds.has(job.deliveryId) && !jobsToAdd.has(job.deliveryId)) jobsToAdd.set(job.deliveryId, job);
    }
    const additions = [...jobsToAdd.values()];
    if (additions.length === 0) return;

    setAddedJobs((previous) => [...previous.filter((job) => !jobsToAdd.has(job.deliveryId)), ...additions]);
    const useNearestPoint = !route && !pointsChosen.current;
    setFields((previous) => {
      const appended = additions.filter(({ deliveryId }) => !previous.stops.some((stop) => stop.deliveryId === deliveryId))
        .slice(0, Math.max(0, 30 - previous.stops.length));
      const first = appended[0];
      if (!first) return previous;
      const nearest = useNearestPoint && previous.stops.length === 0 ? nearestRoutePoint(points, first.point) : undefined;
      const stops = appended.map(estimatedStopFields);
      return {
        ...previous,
        ...(nearest ? { startPointId: nearest.id, endPointId: nearest.id } : {}),
        stops: [...previous.stops, ...stops],
      };
    });
  }

  function moveStop(index: number, direction: -1 | 1) {
    const stops = [...fields.stops];
    const stop = stops[index];
    if (!stop || !stops[index + direction]) return;
    stops.splice(index, 1);
    stops.splice(index + direction, 0, stop);
    update('stops', stops);
  }

  function reorderStop(fromId: string, toId: string) {
    setFields((previous) => {
      const from = previous.stops.findIndex(({ deliveryId }) => deliveryId === fromId);
      const to = previous.stops.findIndex(({ deliveryId }) => deliveryId === toId);
      const item = previous.stops[from];
      if (!item || to < 0 || from === to) return previous;
      const stops = [...previous.stops]; stops.splice(from, 1); stops.splice(to, 0, item);
      return { ...previous, stops };
    });
  }

  function changeAppointment(deliveryId: string, appointmentId: string) {
    const job = jobs.get(deliveryId);
    const option = job?.appointmentOptions?.find(({ id }) => id === appointmentId);
    const unbound = catalogs.jobs.find((candidate) => candidate.deliveryId === deliveryId);
    const estimate = appointmentId ? option?.suggestedWorkMinutes : unbound?.suggestedWorkMinutes;
    setFields((previous) => ({ ...previous, stops: previous.stops.map((stop) => stop.deliveryId !== deliveryId ? stop : {
      ...stop, appointmentId: appointmentId || undefined,
      workMinutes: stop.workDurationSource === 'manual' ? stop.workMinutes : estimate?.toString() ?? '',
      workFingerprint: undefined,
    }) }));
  }

  function changeCoordinate(deliveryId: string, axis: 'latitude' | 'longitude', value: string) {
    const addressKey = jobs.get(deliveryId)?.addressKey;
    if (!addressKey) return;
    setFields((previous) => ({
      ...previous,
      stops: previous.stops.map((stop) => {
        if (stop.deliveryId !== deliveryId) return stop;
        const pin = stop.pin?.addressKey === addressKey ? stop.pin : { addressKey, latitude: '', longitude: '' };
        return { ...stop, pin: { ...pin, [axis]: value } };
      }),
    }));
  }

  function entranceSaved(deliveryId: string, value: EntranceReviewData) {
    const { entrance, addressKey } = value;
    if (!entrance) return;
    setAddedJobs((previous) => previous.map((job) => job.deliveryId === deliveryId && job.addressKey === addressKey
      ? jobWithEntrance(job, entrance) : job));
    setPreviewState((previous) => ({ ...previous, geometryKey: '', value: undefined }));
    onEntranceChanged(deliveryId, value);
  }

  function openPane(next: RoutePane) {
    setPane(next);
    setMobilePaneOpen(true);
    if (next === 'map') setMapOpened(true);
  }

  function openNearby() {
    openPane('add');
    requestAnimationFrame(() => nearbyPanel.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus());
  }

  function openStopDetails(id: string, focus?: 'invalid' | 'work') {
    setSelectedPoint(id);
    openPane('details');
    requestAnimationFrame(() => {
      const panel = detailsPanel.current;
      const target = focus === 'work' ? panel?.querySelector('[data-route-work-choice]')?.closest('[data-slot=combobox]')?.querySelector<HTMLElement>('[role=combobox]')
        : focus === 'invalid' ? panel?.querySelector<HTMLInputElement>('input[aria-invalid="true"]:not([aria-hidden="true"]), input:invalid:not([aria-hidden="true"])')
        : undefined;
      const disclosure = target?.closest('details');
      if (disclosure) disclosure.open = true;
      (target ?? panel)?.focus();
    });
  }

  function showStops() {
    setMobilePaneOpen(false);
    requestAnimationFrame(() => {
      const row = pane !== 'add' && selectedStop
        ? stopsPanel.current?.querySelector<HTMLButtonElement>(`[data-route-stop-row="${selectedStop.deliveryId}"] [data-route-stop-select]`)
        : null;
      (row ?? addStopsButton.current)?.focus();
    });
  }

  function reviewParticipants() {
    setSettings('availability');
    requestAnimationFrame(() => document.getElementById(participantsFieldId)?.focus());
  }

  function reviewInvalidSettings() {
    const path = input.success ? ['stops'] : input.error.issues[0]?.path ?? [];
    const section = path[0];
    if (section === 'stops') {
      const stop = typeof path[1] === 'number' ? fields.stops[path[1]]
        : fields.stops.find(({ deliveryId }) => !stopPins.get(deliveryId)?.success);
      if (stop) openStopDetails(stop.deliveryId, 'invalid');
      else {
        setMobilePaneOpen(false);
        requestAnimationFrame(() => stopsPanel.current?.focus());
      }
      return;
    }
    if (section === 'manualEstimates') {
      openPane('map');
      setManualOpen('estimates');
      requestAnimationFrame(() => manualSettings.current?.focus());
      return;
    }
    const availability = section === 'planning';
    setSettings(availability ? 'availability' : 'route');
    requestAnimationFrame(() => (availability ? resourceSettings.current : routeSettings.current)?.focus());
  }

  const visitBlocker = fields.stops.find(({ deliveryId, appointmentId }) => routeStopRequiresAppointment(jobs.get(deliveryId), appointmentId));
  const needsInboxResources = !!firstInboxStop && !route;
  const crewRequired = needsInboxResources && !fields.crewId;
  const vehicleRequired = needsInboxResources && !fields.vehicleId;

  async function save() {
    if (!input.success || !saveKey || visitBlocker || crewRequired || vehicleRequired) return;
    if (!requestId.current || requestId.current.key !== saveKey) requestId.current = { key: saveKey, id: crypto.randomUUID() };
    const result = route
      ? await mutate(`/routes/${route.id}`, routeDraftSchema, { ...input.data, version: route.version }, 'PATCH')
      : await mutate('/routes', routeDraftSchema, { ...input.data, requestId: requestId.current.id });
    setPreviewState({ key: previewKey, geometryKey, revision, value: result });
    onSaved(result);
    return result.version;
  }

  const selectedIds = fields.stops.map((stop) => stop.deliveryId);
  const visiblePreview = previewState.value;
  const previewStale = !previewCurrent || !inputValid || !!previewState.error;
  const vehicleConflicts = fields.vehicleId && !previewStale
    ? visiblePreview?.feasibility?.findings.filter((finding) =>
      finding.severity === 'conflict' && finding.resourceId === `vehicle:${fields.vehicleId}`) ?? []
    : [];
  const vehicleName = catalogs.vehicles.find(({ id }) => id === fields.vehicleId)?.name;
  const savedInput = route ? routeDraftInputSchema.safeParse({
    ...route,
    planning: route.planning ? routePlanningWithoutDriver(route.planning) : undefined,
  }) : null;
  const publicationDirty = !inputValid || !savedInput?.success || JSON.stringify(savedInput.data) !== saveKey;
  const localRoadMode = catalogs.list.roadRoutingProvider === 'osrm' || previewState.value?.road?.provider === 'osrm';
  const firstStop = fields.stops[0];
  const selectedStop = fields.stops.find(({ deliveryId }) => deliveryId === selectedPoint) ?? firstStop;
  const selectedKey = mapPoints.some(({ key }) => key === selectedPoint) ? selectedPoint : firstStop?.deliveryId ?? 'start';
  const nearbyAnchor = fields.stops.map(({ deliveryId }) => jobs.get(deliveryId)).find((job) => job?.point);
  const saveBlocker = !selectedIds.length ? 'builderNeedsStops'
    : !fields.name.trim() ? 'builderNeedsName'
    : !fields.departAt ? 'builderNeedsDeparture'
    : crewRequired ? 'builderNeedsCrew'
    : vehicleRequired ? 'builderNeedsVehicle'
    : visitBlocker ? 'builderNeedsVisit'
    : !inputValid ? 'builderNeedsSettings' : null;

  function focusSaveBlocker() {
    switch (saveBlocker) {
      case 'builderNeedsStops': openNearby(); break;
      case 'builderNeedsName': nameInput.current?.focus(); break;
      case 'builderNeedsDeparture': departureField.current?.querySelector('button')?.focus(); break;
      case 'builderNeedsCrew': document.getElementById(crewFieldId)?.focus(); break;
      case 'builderNeedsVehicle': document.getElementById(vehicleFieldId)?.focus(); break;
      case 'builderNeedsVisit': if (visitBlocker) openStopDetails(visitBlocker.deliveryId, 'work'); break;
      case 'builderNeedsSettings': reviewInvalidSettings(); break;
    }
  }

  return <><ActionForm dataVersion={route?.version} onResetDraft={() => setFields(draftFields(catalogs, route, initialJobs, initialName))}
    submitLabel={t('save')} successMessage={t('saved')} submitDisabled={!inputValid || !publicationDirty || !!visitBlocker || crewRequired || vehicleRequired} showSubmissionError onSubmit={save}
    actionsClassName="sticky bottom-0 z-20 mt-4 rounded-lg border border-border bg-background px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-lg [&_.form-actions]:mt-0 [&_.form-actions]:gap-2 [&_.form-actions>button]:min-h-11 [&_.form-actions>button]:shrink-0"
    actionsContent={<div className="mr-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <span className="whitespace-nowrap text-sm font-medium">{t('builderStopCount', { count: selectedIds.length })}</span>
      {saveBlocker ? <Button type="button" size="sm" variant="ghost" className="h-auto min-w-0 whitespace-normal px-1 text-left underline underline-offset-2" onClick={focusSaveBlocker}>{saveBlocker === 'builderNeedsVisit' ? t(saveBlocker, { position: visitBlocker ? fields.stops.indexOf(visitBlocker) + 1 : 0, name: (visitBlocker && jobs.get(visitBlocker.deliveryId)?.pickingName) ?? t('unknownStop') }) : t(saveBlocker)}</Button>
        : <span className="text-xs text-muted-foreground" role="status">{t(publicationDirty ? 'builderChanges' : 'builderSaved')}</span>}
      {route && !publicationDirty ? <a className={buttonVariants({ variant: 'ghost', size: 'sm' }) + ' h-auto whitespace-normal px-1 text-left underline underline-offset-2'} href={`#${preparationId}`}>{publicationText('goToPreparation')}</a> : null}
    </div>}>
    <div className="@container grid min-w-0 gap-3 [&_.field]:my-0 [&_.field]:min-w-0 [&_:focus]:scroll-mb-28">
      <Card className="grid min-w-0 gap-3 p-3">
        <h2 className="sr-only">{t('setup')}</h2>
        {needsInboxResources ? <p className="text-xs text-muted-foreground">{t('builderInboxSetup')}</p> : null}
        <div className="grid min-w-0 grid-cols-2 items-start gap-2 @min-[46rem]:grid-cols-4">
          <Field label={t('name')}><Input ref={nameInput} value={fields.name} maxLength={120} required onChange={(event) => update('name', event.target.value)} /></Field>
          <div ref={departureField}><DateTimeInput name="departAt" label={t('departure')} initialInstant={route?.departAt} onInstantChange={(value) => update('departAt', value)} /></div>
            <Field label={t('crew')}><Combobox id={crewFieldId} required={needsInboxResources} value={fields.crewId} onChange={(event) => update('crewId', event.target.value)}><option value="">{t('unassigned')}</option>{catalogs.crews.filter((crew) => crew.enabled || crew.id === fields.crewId).map((crew) => <option key={crew.id} value={crew.id}>{crew.name}</option>)}</Combobox></Field>
            <Field label={t('vehicle')}><Combobox id={vehicleFieldId} required={needsInboxResources} value={fields.vehicleId} onChange={(event) => update('vehicleId', event.target.value)}><option value="">{t('unassigned')}</option>{catalogs.vehicles.filter((vehicle) => (vehicle.enabled && vehicle.operationalStatus === 'available') || vehicle.id === fields.vehicleId).map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.name}</option>)}</Combobox></Field>
        </div>
        {vehicleConflicts.length ? <Card className="grid gap-2 border-destructive/30 bg-destructive/5 p-3 sm:p-4">
          <h2 className="text-sm font-semibold">{publicationText('vehicleConflict', { vehicle: vehicleName ?? t('vehicle') })}</h2>
          <ul className="grid gap-1 text-sm">
            {vehicleConflicts.map(({ code, message, startsAt, endsAt }, index) => <li key={`${code}-${index}`}>
              <p>{message}</p>
              {startsAt && endsAt ? <p className="text-xs text-muted-foreground">{formatDateTime(startsAt, locale)} → {formatDateTime(endsAt, locale)}</p> : null}
            </li>)}
          </ul>
          <Button type="button" size="sm" variant="outline" className="justify-self-start" aria-controls={vehicleFieldId}
            onClick={() => document.getElementById(vehicleFieldId)?.focus()}>{publicationText('reviewVehicle')}</Button>
        </Card> : null}
      </Card>
      <Tabs.Root value={pane} activationMode="manual" onValueChange={(value) => {
        if (value === 'add' || value === 'details' || value === 'map') openPane(value);
      }} className="grid min-w-0 items-start gap-3 @min-[46rem]:grid-cols-[minmax(17rem,0.8fr)_minmax(0,1.2fr)]">
        <div ref={stopsPanel} tabIndex={-1}
          className={mobilePaneOpen ? 'hidden min-w-0 @min-[46rem]:sticky @min-[46rem]:top-2 @min-[46rem]:block' : 'min-w-0 @min-[46rem]:sticky @min-[46rem]:top-2'}>
          <RouteStops stops={fields.stops} jobs={jobs} selectedId={selectedStop?.deliveryId} onSelect={openStopDetails} onMove={moveStop} onReorder={reorderStop}
            onRemove={(id) => update('stops', fields.stops.filter((stop) => stop.deliveryId !== id))}
            headerAction={<Button ref={addStopsButton} type="button" size="sm" variant="outline" className="@min-[46rem]:hidden" aria-controls={paneId} aria-expanded={mobilePaneOpen} onClick={openNearby}>{t('builderAddStops')}</Button>} />
        </div>
        <div id={paneId} className={mobilePaneOpen ? 'grid min-w-0 gap-2' : 'hidden min-w-0 gap-2 @min-[46rem]:grid'}>
          <Button type="button" size="sm" variant="ghost" className="justify-self-start @min-[46rem]:hidden" onClick={showStops}>← {t('builderBackToStops')}</Button>
          <Tabs.List aria-label={t('builderWorkspace')} className="grid min-w-0 grid-cols-3 gap-1 rounded-lg border border-border bg-muted/40 p-1">
            {([
              { value: 'add', label: t('builderAddStops') },
              { value: 'details', label: t('builderStopDetails') },
              { value: 'map', label: t('builderMapTiming') },
            ] satisfies { value: RoutePane; label: string }[]).map(({ value, label }) => <Tabs.Trigger key={value} value={value}
              className="min-h-9 min-w-0 break-words rounded-md px-2 py-1 text-xs font-medium text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm">
              {label}
            </Tabs.Trigger>)}
          </Tabs.List>
          <Tabs.Content value="add" forceMount hidden={pane !== 'add'} className="min-w-0 data-[state=inactive]:hidden" ref={nearbyPanel}>
            <NearbyWork jobs={catalogs.jobs} revision={revision} selectedIds={selectedIds} defaultAnchor={nearbyAnchor} onAdd={addStops}
              dayWork={{ input: input.success && inputValid ? input.data : null, anchor: nearbyAnchor ?? (firstStop ? jobs.get(firstStop.deliveryId) : undefined), onApply: addStops }} />
          </Tabs.Content>
          <Tabs.Content value="details" forceMount hidden={pane !== 'details'} tabIndex={-1} className="min-w-0 data-[state=inactive]:hidden" ref={detailsPanel}>
            {selectedStop ? <RouteStopDetails key={selectedStop.deliveryId} stop={selectedStop} job={jobs.get(selectedStop.deliveryId)}
              position={fields.stops.indexOf(selectedStop) + 1} stopCount={fields.stops.length}
              onMoveToPosition={(position) => {
                const target = fields.stops[position - 1];
                if (target) reorderStop(selectedStop.deliveryId, target.deliveryId);
              }}
              onAppointment={changeAppointment} onCoordinate={changeCoordinate} onEntranceSaved={entranceSaved}
              onDuration={(id, workMinutes) => update('stops', fields.stops.map((stop) => stop.deliveryId === id ? { ...stop, workMinutes, workDurationSource: workMinutes ? 'manual' : 'unknown', workFingerprint: jobs.get(id)?.workFingerprint } : stop))}
              onDurationSource={(id, workDurationSource) => update('stops', fields.stops.map((stop) => stop.deliveryId === id ? { ...stop, workDurationSource, workMinutes: workDurationSource === 'unknown' ? '' : workDurationSource === 'remaining_estimate' ? jobs.get(id)?.suggestedWorkMinutes?.toString() ?? '' : stop.workMinutes, workFingerprint: jobs.get(id)?.workFingerprint } : stop))}
              onReview={(id) => update('stops', fields.stops.map((stop) => stop.deliveryId === id ? { ...stop, workFingerprint: jobs.get(id)?.workFingerprint } : stop))}
              onWindow={(id, customerWindow) => update('stops', fields.stops.map((stop) => stop.deliveryId === id ? { ...stop, customerWindow } : stop))} /> : <Card className="p-4 text-sm text-muted-foreground">{t('builderChooseStop')}</Card>}
          </Tabs.Content>
          <Tabs.Content value="map" forceMount hidden={pane !== 'map'} className="min-w-0 data-[state=inactive]:hidden">
            {mapOpened ? <div className="grid min-w-0 gap-3">
              <RouteWorkspace name={fields.name} resources={[catalogs.crews.find(({ id }) => id === fields.crewId)?.name ?? t('unassigned'), catalogs.vehicles.find(({ id }) => id === fields.vehicleId)?.name ?? t('unassigned')].join(' · ')}
              points={mapPoints} jobs={jobs} preview={workspacePreview} stale={previewStale} proposed={showingProposed} canCompare={!!comparisonCurrent && !!comparison?.result.suggested}
              roadLoading={!!previewKey && !previewCurrent && !previewFailureCurrent}
              onProposed={setProposed} selectedKey={selectedKey} onSelect={setSelectedPoint} showStopList={false} onOpenDelivery={onOpenDelivery} />
              <div><RouteOrderSuggestion input={input.success && inputValid ? input.data : null} revision={revision} preview={visiblePreview} previewStale={previewStale} pointName={pointName} onComparison={(value) => { setComparison(value); setProposed(false); }} onApply={(ids) => {
                const stopsById = new Map(fields.stops.map((stop) => [stop.deliveryId, stop]));
                const reordered = ids.flatMap((id) => { const stop = stopsById.get(id); return stop ? [stop] : []; });
                if (reordered.length === fields.stops.length) { update('stops', reordered); setProposed(false); }
              }} /></div>
              <RouteTimeline compact preview={visiblePreview} pointName={pointName} stale={previewStale}
                loading={!!previewKey && !previewCurrent && !previewFailureCurrent}
                roadLoading={false}
                onRoadRetry={() => undefined}
                error={previewFailureCurrent ? previewState.error : undefined}
              />
              {fields.stops.length ? <Accordion type="single" collapsible value={manualOpen} onValueChange={setManualOpen} className="rounded-lg border border-border bg-card">
                <AccordionItem value="estimates">
                  <AccordionTrigger ref={manualSettings}>{t('manual')}</AccordionTrigger>
                  <AccordionContent forceMount hidden={manualOpen !== 'estimates'} className="data-[state=closed]:hidden">
                    <p className="mt-2 text-xs text-muted-foreground">{t('manualHelp')}</p>
                    {!manualContextReady ? <p className="mt-2 text-xs text-muted-foreground" role="status">{t('manualAwaitingPoints')}</p> : null}
                    <div className="mt-4 grid gap-3 sm:grid-cols-2">{legs.map(({ from, to }) => {
                      const manual = fields.estimates.find((leg) => leg.fromPointId === from && leg.toPointId === to);
                      const warning = previewCurrent ? previewState.value?.warnings.find((entry) => entry.fromPointId === from && entry.toPointId === to) : undefined;
                      return <div key={legKey(from, to)} className="grid content-start gap-2"><Field label={t('leg', { from: pointName(from), to: pointName(to) })}><Input
                        type="number" min={0} max={1440} step={1} disabled={!manualContextReady} value={manual?.minutes ?? ''}
                        onChange={(event) => updateManual(from, to, event.target.value)}
                      /></Field>{warning && manual ? <div className="grid gap-2"><p className="text-xs text-warning-foreground">{t(warning.code === 'manual_estimate_stale' ? 'manualStale' : 'manualUnverified')}</p><Button type="button" variant="outline" size="sm" disabled={!manualContextReady} onClick={() => updateManual(from, to, manual.minutes)}>{t('confirmManualPoints')}</Button></div> : null}</div>;
                    })}</div>
                  </AccordionContent>
                </AccordionItem>
              </Accordion> : null}
            </div> : null}
          </Tabs.Content>
        </div>
      </Tabs.Root>
      <Accordion type="single" collapsible value={settings} onValueChange={setSettings} className="rounded-lg border border-border bg-card">
        <AccordionItem value="route">
          <AccordionTrigger ref={routeSettings}>{t('builderSetupDetails')}</AccordionTrigger>
          <AccordionContent forceMount hidden={settings !== 'route'} className="data-[state=closed]:hidden">
            <div className="grid gap-3">
              <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('start')}><Combobox required value={fields.startPointId} onChange={(event) => { pointsChosen.current = true; update('startPointId', event.target.value); }}>{!points.some((point) => point.id === fields.startPointId) ? <option value={fields.startPointId} disabled>{pointName(fields.startPointId)} · {t('unavailable')}</option> : null}{points.map((point) => <option key={point.id} value={point.id}>{point.name}</option>)}</Combobox></Field>
            <Field label={t('returnWarehouse')}><Combobox required value={fields.endPointId} onChange={(event) => { pointsChosen.current = true; update('endPointId', event.target.value); }}>{!points.some((point) => point.id === fields.endPointId) ? <option value={fields.endPointId} disabled>{pointName(fields.endPointId)} · {t('unavailable')}</option> : null}{points.map((point) => <option key={point.id} value={point.id}>{point.name}</option>)}</Combobox></Field>
            </div>
          <p className="text-xs text-muted-foreground">{t('pointHelp')}</p>
          <div className="grid gap-2 rounded-md border border-info-foreground/30 bg-info p-3">
            {localRoadMode ? <p className="text-xs text-muted-foreground">{t('roadModeInfo')}</p> : <><label className="flex cursor-pointer items-start gap-2 text-sm font-medium"><Input className="mt-0.5" type="checkbox" checked={fields.useLocalEstimates} onChange={(event) => update('useLocalEstimates', event.target.checked)} />{t('localEstimates')}</label>
              <p className="text-xs text-muted-foreground">{t('localEstimateHelp')}</p></>}
            <p className="text-xs text-muted-foreground">{t('draftOnly')}</p>
          </div>
            </div>
          </AccordionContent>
        </AccordionItem>
        <AccordionItem value="availability" className="border-t border-border">
          <AccordionTrigger ref={resourceSettings}>{t('builderResourceChecks')}</AccordionTrigger>
          <AccordionContent forceMount hidden={settings !== 'availability'} className="data-[state=closed]:hidden">
            <div className="grid min-w-0 gap-3 @min-[46rem]:grid-cols-2">
              <RouteResourceFields participantsFieldId={participantsFieldId} value={fields.planning} onChange={(value) => update('planning', value)} participants={catalogs.participants} crew={catalogs.crews.find((crew) => crew.id === fields.crewId)} />
              <RouteFeasibility preview={visiblePreview} stale={previewStale} pointName={pointName} />
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  </ActionForm><RoutePublication preparationId={preparationId} participantsFieldId={participantsFieldId} onReviewParticipants={reviewParticipants} route={route} dirty={publicationDirty || publicationStatusFailed} revision={revision} participants={catalogs.participants} onPublished={onPublished} onOpenDelivery={onOpenDelivery} vehicleName={catalogs.vehicles.find((vehicle) => vehicle.id === route?.vehicleId)?.name} /></>;
}

