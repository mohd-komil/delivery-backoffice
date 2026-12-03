'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { mountRouteLeafletMap, type RouteCanvasPoint } from '@/lib/route-leaflet-map';
import { routeRoadPaths, type RouteRoad } from '@/lib/route-road';
import { Button } from './ui/button';
import { DemoPointLabel } from './demo-point-label';

export function RouteWorkspaceMap({ points, selectedKey, onSelect, road, roadLoading = false, routeVersion, compact = false }: { points: RouteCanvasPoint[]; selectedKey: string; onSelect: (key: string) => void; road?: RouteRoad | null; roadLoading?: boolean; routeVersion?: number; compact?: boolean }) {
  const t = useTranslations('routes');
  const format = useFormatter();
  const entrance = useTranslations('entranceReview');
  const canvas = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<ReturnType<typeof mountRouteLeafletMap> | null>(null);
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [tileFailure, setTileFailure] = useState(false);
  const select = useEffectEvent(onSelect);
  const hasStops = points.some(({ kind }) => kind === 'stop');
  const demoLabels = [...new Set(points.flatMap(({ demoLabel }) => demoLabel ? [demoLabel] : []))];
  const versionMatches = routeVersion === undefined || road?.status !== 'ready' || road.routeVersion === undefined || road.routeVersion === routeVersion;
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let active = true;
    let mounted: ReturnType<typeof mountRouteLeafletMap> | undefined;
    void import('leaflet').then((leaflet) => {
      if (!active) return;
      mounted = mountRouteLeafletMap(element, leaflet, select, (value) => { if (active) setTileFailure(value); });
      setMap(mounted);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; mounted?.destroy(); };
  }, [retry]);
  useEffect(() => {
    if (!map || failed) return;
    try { map.update(points, selectedKey, !hasStops || roadLoading || !versionMatches ? null : road); }
    catch {
      let active = true;
      queueMicrotask(() => { if (active) setFailed(true); });
      return () => { active = false; };
    }
  }, [map, points, selectedKey, road, roadLoading, failed, versionMatches, hasStops]);
  const loading = !map && !failed;
  const missing = points.filter(({ point }) => !point).length;
  const readyRoad = hasStops && !roadLoading && versionMatches && road?.status === 'ready' && routeRoadPaths(road, points) ? road : null;
  const statusKey = roadLoading ? 'roadCalculating' : missing > 0 || road?.status === 'missing_coordinates' ? 'roadMissingPoints' : road?.status === 'ready' && !readyRoad ? 'roadGeometryInvalid'
    : road?.status === 'no_route' ? 'roadNoRoute' : road?.status === 'snap_too_far' ? 'roadSnapTooFar' : road?.status === 'too_many_stops' ? 'roadTooManyPoints'
      : road?.status === 'unconfigured' ? 'roadServiceUnconfigured' : 'roadUnavailableHere';
  const snapDistance = readyRoad?.waypoints?.reduce((maximum, waypoint) => Math.max(maximum, waypoint.snapDistanceMeters), 0) ?? 0;
  return <section className="min-w-0" aria-label={t('workspaceMap')} data-road-status={!hasStops ? 'empty' : readyRoad ? 'ready' : roadLoading ? 'loading' : road?.status === 'ready' ? 'invalid_geometry' : road?.status ?? 'unavailable'}>
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
      <h3 className="text-sm font-semibold">{t('workspaceMap')}</h3>
      <div className="flex gap-1"><Button type="button" size="sm" className="min-h-11" variant="outline" disabled={!map || failed} onClick={() => map?.fit()}>{t('fitRoute')}</Button>
        <Button type="button" size="sm" className="min-h-11 min-w-11" variant="outline" aria-label={t('mapZoomIn')} disabled={!map || failed} onClick={() => map?.zoomIn()}>+</Button>
        <Button type="button" size="sm" className="min-h-11 min-w-11" variant="outline" aria-label={t('mapZoomOut')} disabled={!map || failed} onClick={() => map?.zoomOut()}>−</Button></div>
    </div>
    <div className="relative">
      <div ref={canvas} role="region" aria-label={t('workspaceMap')} inert={loading || failed} className="route-workspace-map h-[340px] w-full sm:h-[440px] xl:h-[500px]" />
      {loading || failed ? <div className="absolute inset-0 z-[500] grid place-content-center gap-3 bg-muted/95 p-4 text-center"><p role={failed ? 'alert' : 'status'} className="text-sm">{t(failed ? 'workspaceMapError' : 'workspaceMapLoading')}</p>
        {failed ? <Button type="button" variant="outline" onClick={() => { setMap(null); setFailed(false); setRetry((value) => value + 1); }}>{t('retryDrafts')}</Button> : null}</div> : null}
    </div>
    {hasStops ? <div className="grid min-w-0 grid-cols-1 gap-2 border-t border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {readyRoad ? <><div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-medium text-foreground"><span>{readyRoad.provider === 'osrm' ? 'OSRM · OpenStreetMap' : readyRoad.provider === 'google' ? 'Google Routes' : t('roadRecordedGeometry')}</span>
        {readyRoad.distanceMeters !== undefined ? <span>{t('roadDistance', { km: format.number(readyRoad.distanceMeters / 1000, { maximumFractionDigits: 1 }) })}</span> : null}
        {readyRoad.durationSeconds !== undefined ? <span>{t('roadDuration', { minutes: format.number(readyRoad.durationSeconds / 60, { maximumFractionDigits: 1 }) })}</span> : null}</div>
        <p>{t('roadNetworkHelp')}</p>
        {snapDistance > 0 ? <p>{t('roadSnapHelp', { meters: format.number(snapDistance, { maximumFractionDigits: 0 }) })}</p> : null}
        {readyRoad.dataVersion || readyRoad.calculatedAt ? <p>{[readyRoad.dataVersion, readyRoad.calculatedAt ? format.dateTime(new Date(readyRoad.calculatedAt), { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Rome' }) : null].filter(Boolean).join(' · ')}</p> : null}
        {readyRoad.attribution ? <p>{readyRoad.attribution}</p> : null}</> : <p role="status">{compact && missing > 0 ? t('mapScheduleMissingPoints', { count: missing }) : t(statusKey)}</p>}
      {!compact && missing > 0 ? <p role="status">{t('mapMissingPoints', { count: missing })}</p> : null}
      {tileFailure ? <p role="status" className="text-warning-foreground">{t('workspaceTilesError')}</p> : null}</div> : null}
    {demoLabels.length > 0 ? compact ? <details className="border-t border-border bg-warning/30 px-4 py-2 text-xs">
      <summary className="cursor-pointer rounded-sm py-1 font-medium text-warning-foreground focus-visible:outline-2 focus-visible:outline-ring">{t('mapDemoPoints', { count: demoLabels.length })}</summary>
      <p className="mt-1">{entrance('demoHelp')}</p>
      <ul className="mt-2 grid gap-1">{demoLabels.map((label) => <li key={label}><DemoPointLabel label={label} /></li>)}</ul>
    </details> : <div className="grid gap-1 border-t border-border bg-warning/30 px-4 py-3 text-xs"><p>{entrance('demoHelp')}</p>{demoLabels.map((label) => <DemoPointLabel key={label} label={label} />)}</div> : null}
  </section>;
}
