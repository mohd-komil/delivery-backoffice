'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { CrewRoute } from '@/shared/api/route-contracts';
import { formatVisitDate } from '@/shared/lib/visit-display';
import { formatLocale } from '@/shared/i18n/config';
import { Icon } from '@/shared/ui/icon';
import { mountRouteMap, type RouteLeafletMap, type RouteMapLabels } from '../lib/leaflet-map';
import { routeMapNodes, type RouteMapNode, type RouteRoadView } from '../model/map';
import { routeStopDemoLabel } from '../model/point-provenance';
import { RouteMapPointPreview } from './route-map-point';

export function RouteMap({ route, road, children }: { route: CrewRoute; road: RouteRoadView; children?: ReactNode }) {
  const t = useTranslations('routes');
  const common = useTranslations('crew');
  const locale = useLocale();
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<RouteLeafletMap | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading');
  const [tileError, setTileError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [generation, setGeneration] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const nodes = useMemo(() => routeMapNodes(route), [route]);
  const mapped = nodes.filter((node) => node.point);
  const missing = nodes.filter((node) => !node.point);
  const nodeLabel = useCallback((node: RouteMapNode) => {
    if (!node.stop) return `${t(node.kind === 'start' ? 'mapStart' : 'returnDestination')} · ${node.name}`;
    const state = node.id === route.nextAppointmentId ? t('nextStop')
      : node.stop.skipped ? t('skipped') : node.stop.status === 'completed' ? common('completed')
        : node.stop.status === 'failed' ? common('attemptFailureTitle') : node.stop.status === 'cancelled' ? t('cancelledStop') : '';
    return [t('stopNumber', { number: node.stop.sequence }), state, routeStopDemoLabel(node.stop, t('demoPoint')), node.name, node.stop.address, node.stop.city].filter(Boolean).join(' · ');
  }, [t, common, route.nextAppointmentId]);
  const labels = useMemo<RouteMapLabels>(() => ({ node: nodeLabel, start: '↑', end: '↩' }), [nodeLabel]);
  const selected = nodes.find((node) => node.id === selectedId);
  const hasPoints = mapped.length > 0;
  const number = new Intl.NumberFormat(formatLocale(locale), { maximumFractionDigits: 1 });

  useEffect(() => {
    const element = container.current;
    if (!element || !hasPoints) return;
    let disposed = false;
    void import('leaflet').then((leaflet) => {
      if (disposed) return;
      map.current = mountRouteMap(element, leaflet, setSelectedId, setTileError);
      setTileError(false);
      setPhase('ready');
      setGeneration((value) => value + 1);
    }).catch(() => { if (!disposed) setPhase('error'); });
    return () => { disposed = true; map.current?.destroy(); map.current = null; };
  }, [retry, hasPoints]);

  useEffect(() => {
    if (phase !== 'ready') return;
    map.current?.update(nodes, road, route.nextAppointmentId, route.version, labels);
  }, [phase, generation, nodes, road, route.nextAppointmentId, route.version, labels]);

  useEffect(() => {
    if (phase !== 'ready') return;
    map.current?.select(selectedId);
  }, [phase, generation, nodes, labels, selectedId]);

  return <section className="route-map-section" aria-label={t('mapTitle')}>
    <div className="route-map-frame panel">
      {hasPoints ? <>
        <div ref={container} className="route-map-canvas" role="region" aria-label={t('mapTitle')} aria-describedby="route-map-help" tabIndex={0} />
        <div className="route-map-toolbar">
          <button type="button" className="button button-secondary" disabled={phase !== 'ready'} onClick={() => map.current?.fit()}><Icon name="map" size={16} />{t('mapFit')}</button>
          <div className="route-map-zoom">
            <button type="button" className="button button-secondary" disabled={phase !== 'ready'} aria-label={t('mapZoomIn')} onClick={() => map.current?.zoom(1)}>+</button>
            <button type="button" className="button button-secondary" disabled={phase !== 'ready'} aria-label={t('mapZoomOut')} onClick={() => map.current?.zoom(-1)}>−</button>
          </div>
        </div>
        {phase !== 'ready' ? <div className="route-map-loading" role="status"><p>{t(phase === 'error' ? 'mapLoadError' : 'mapLoading')}</p>
          {phase === 'error' ? <button type="button" className="button button-secondary" onClick={() => { setPhase('loading'); setRetry((value) => value + 1); }}>{t('mapRetry')}</button> : null}
        </div> : null}
        <a className="route-map-attribution" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>
      </> : <div className="route-map-empty"><Icon name="pin" size={28} /><p>{t('mapNoPoints')}</p></div>}
    </div>
    <div className="route-map-caption">
      <p id="route-map-help">{road.state === 'ready'
        ? <><span className="route-map-line-key route-map-line-road" aria-hidden="true" />{t('roadSource', { provider: road.provider === 'osrm' ? 'OSRM' : 'Google Maps', minutes: Math.ceil(road.durationSeconds / 60) })}</>
        : t(`road_${road.state}`)}</p>
      {road.state === 'ready' ? <p>{t('roadEstimateHint')}</p> : null}
      {tileError ? <div className="grid justify-items-start gap-1"><p role="status" className="text-[var(--warning-fg)]">{t('mapTilesError')}</p>
        <button type="button" className="button button-secondary" onClick={() => map.current?.retryTiles()}>{t('mapRetry')}</button></div> : null}
      <p className="sr-only">{t('mapKeyboard')}</p>
    </div>
    {children}
    {road.state === 'ready' ? <details className="text-xs text-muted">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">{t('roadDetails')}</summary>
      <div className="grid gap-1 pb-2 [overflow-wrap:anywhere]">
        <p>{t('roadDistance', { distance: number.format(road.distanceMeters / 1000) })}</p>
        {road.nextLeg ? <p>{t('roadNextLeg', { distance: number.format(road.nextLeg.distanceMeters / 1000), minutes: Math.ceil(road.nextLeg.durationSeconds / 60) })}</p> : null}
        <p>{t('roadCalculated', { time: formatVisitDate(road.calculatedAt, locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) })}</p>
        {road.dataVersion ? <p>{t('roadDataset', { version: road.dataVersion })}</p> : null}
        {road.attribution ? <p>{road.attribution}</p> : null}
        <p>{t('roadPlanHint')}</p>
      </div>
    </details> : null}
    <div className="route-map-endpoints">
      {nodes.filter((node) => node.kind !== 'stop').map((node) => <button key={node.id} type="button" aria-pressed={selectedId === node.id}
        className="route-map-endpoint" onClick={() => setSelectedId(node.id)}>
        <Icon name={node.kind === 'start' ? 'truck' : 'return'} size={16} /><span><span className="text-xs text-muted">{t(node.kind === 'start' ? 'mapStart' : 'returnDestination')}</span><strong>{node.name}</strong></span>
        {!node.point ? <span className="text-xs text-muted">{t('mapPointMissing')}</span> : null}
      </button>)}
    </div>
    {selected ? <RouteMapPointPreview selected={selected} route={route} onClose={() => setSelectedId(null)} /> : null}
    {missing.length ? <p className="text-xs text-muted">{t('mapMissingCount', { count: missing.length })}</p> : null}
    {route.stops.some((stop) => stop.geocoding && !routeStopDemoLabel(stop, t('demoPoint'))) ? <p className="route-map-provider"><a href="https://www.geoapify.com/" target="_blank" rel="noopener noreferrer">Powered by Geoapify</a>
      {[...new Set(route.stops.flatMap((stop) => stop.geocoding && !routeStopDemoLabel(stop, t('demoPoint')) ? [stop.geocoding.attribution] : []))].map((text) => <span key={text}>{text}</span>)}
    </p> : null}
  </section>;
}
