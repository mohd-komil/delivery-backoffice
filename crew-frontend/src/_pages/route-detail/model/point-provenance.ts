import type { RouteStop } from '@/shared/api/route-contracts';

/** A stored DEMO label overrides other source metadata, including legacy entrance flags. */
export function routeStopDemoLabel(stop: Pick<RouteStop, 'demoLabel' | 'pointSource'>, fallback: string): string | null {
  return stop.demoLabel ?? (stop.pointSource === 'public_demo' ? fallback : null);
}
