'use client';

import { useState } from 'react';
import type { RouteJob, RoutePreview } from '@/lib/route-drafts';
import type { RouteOperations } from '@/lib/route-operations';
import type { RouteCanvasPoint } from '@/lib/route-leaflet-map';
import { RouteWorkspace } from './route-workspace';

/** Authorized operation data supplies points and the frozen published schedule. */
export function PublishedRouteWorkspace({ data, stale, onOpenDelivery }: { data: RouteOperations; stale: boolean; onOpenDelivery?: (id: string) => void }) {
  const [selected, setSelected] = useState('');
  const stops = [...data.stops].sort((first, second) => first.sequence - second.sequence);
  const jobs = new Map<string, RouteJob>(stops.map((stop) => [stop.deliveryId, {
    deliveryId: stop.deliveryId, pickingName: stop.pickingName, customerName: stop.customerName, address: stop.address, city: stop.city,
    orderNames: [...new Set(data.lines.filter(({ appointmentId }) => appointmentId === stop.appointmentId).map(({ orderName }) => orderName))],
    point: stop.entrance, entranceConfirmed: !stop.demoLabel && stop.pointSource === 'confirmed_entrance', geocoding: stop.demoLabel ? undefined : stop.geocoding, pointSource: stop.pointSource, demoLabel: stop.demoLabel,
    distanceKm: null, suggestedWorkMinutes: data.review.timeline.stops.find(({ deliveryId }) => deliveryId === stop.deliveryId)?.workMinutes ?? null,
    planningStatus: stop.confirmationStatus === 'customer_confirmed' ? 'confirmed' : 'booked', workBasis: 'appointment', appointmentId: stop.appointmentId,
    remaining: (stop.workScope?.lines ?? []).map((line) => ({
      sourceLineId: line.sourceLineId, productName: line.sourceItem.name, uom: line.sourceItem.uom,
      orderName: data.lines.find(({ appointmentId, sourceLineId }) => appointmentId === stop.appointmentId && sourceLineId === line.sourceLineId)?.orderName ?? null,
      deliveryMilli: line.deliveryMilli, installationMilli: line.installationMilli, collectionMilli: line.collectionMilli,
    })),
  }]));
  const locationPoint = (kind: 'start' | 'end') => {
    const resource = data.resources[kind];
    if (resource.point !== undefined) return resource.point;
    const snapshot = data.review.locations?.[kind];
    return snapshot?.unloadingEntrance?.point ?? snapshot?.point ?? null;
  };
  const points: RouteCanvasPoint[] = [
    { key: 'start', pointId: data.draft.startPointId, kind: 'start', badge: 'S', label: data.resources.start.name, point: locationPoint('start') },
    ...stops.map((stop): RouteCanvasPoint => ({ key: stop.deliveryId, pointId: stop.deliveryId, kind: 'stop', badge: String(stop.sequence),
      label: [`${stop.sequence}. ${stop.customerName} · ${stop.pickingName}`, stop.demoLabel].filter(Boolean).join(' · '), point: stop.entrance, demoLabel: stop.demoLabel,
      progress: stop.reported || stop.status === 'completed' ? 'completed' : stop.appointmentId === data.nextAppointmentId ? 'next' : 'pending' })),
    { key: 'return', pointId: data.draft.endPointId, kind: 'return', badge: 'R', label: data.resources.end.name, point: locationPoint('end'), progress: data.runtime.returned ? 'completed' : 'pending' },
  ];
  const preview: RoutePreview = { timeline: data.review.timeline, jobs: [...jobs.values()], pointContexts: [], warnings: [], feasibility: data.review.feasibility, road: data.road ?? data.review.road };
  const selectedKey = points.some(({ key }) => key === selected) ? selected : stops[0]?.deliveryId ?? 'start';
  return <RouteWorkspace readOnly routeVersion={data.version} name={data.name} resources={`${data.resources.crew.name} · ${data.resources.vehicle.name}`} points={points} jobs={jobs}
    preview={preview} stale={stale} proposed={false} canCompare={false} selectedKey={selectedKey} onSelect={setSelected} onOpenDelivery={onOpenDelivery} />;
}
