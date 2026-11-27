import { z } from 'zod';
import { distanceKm } from './calculation';
import { RoutePointCoordinatesSchema, type RoutePointCoordinates } from './contracts';
import { readBoundedProviderJson } from './google-http';
import { decodeRoadPolyline, encodeRoadPolyline } from './road-geometry';

export const OsrmBaseUrlSchema = z.string().url().refine((value) => {
  const url = new URL(value);
  return url.protocol === 'http:' && ['osrm', 'localhost', '127.0.0.1', '[::1]', 'host.docker.internal'].includes(url.hostname)
    && url.username === '' && url.password === '' && url.pathname === '/' && url.search === '' && url.hash === '';
}, 'OSRM must use the configured local routing service origin');
const Points = z.array(RoutePointCoordinatesSchema).min(2).max(32);
const metric = z.number().nonnegative().max(50_000_000);
const seconds = z.number().nonnegative().max(604_800);
const geometry = z.string().min(1).max(500_000);
const Waypoint = z.object({ location: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]), distance: metric });
const Step = z.object({ geometry });
const Route = z.object({ distance: metric, duration: seconds, geometry,
  legs: z.array(z.object({ distance: metric, duration: seconds, steps: z.array(Step).min(1).max(10_000) })).min(1).max(31) });
const Result = z.object({ code: z.literal('Ok'), data_version: z.string().max(200).optional(), routes: z.array(Route).length(1), waypoints: z.array(Waypoint).min(2).max(32) });
const Failure = z.object({ code: z.string() });
type FailureReason = 'unavailable' | 'no_route' | 'snap_too_far';
export class LocalRoadError extends Error {
  constructor(readonly reason: FailureReason) { super('Local road calculation could not be completed'); }
}
type Options = { fetch?: typeof fetch; signal?: AbortSignal; maxSnapMeters?: number };

async function requestJson(url: URL, options: Options): Promise<unknown> {
  try {
    const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
    const response = await (options.fetch ?? fetch)(url, { signal, redirect: 'error', cache: 'no-store' });
    if (response.status !== 200 && response.status !== 400) { await response.body?.cancel(); throw new LocalRoadError('unavailable'); }
    const payload = await readBoundedProviderJson(response, 8 * 1024 * 1024);
    const code = Failure.safeParse(payload);
    if (code.success && code.data.code === 'NoRoute') throw new LocalRoadError('no_route');
    if (code.success && code.data.code === 'NoSegment') throw new LocalRoadError('snap_too_far');
    if (!response.ok || !code.success || code.data.code !== 'Ok') throw new LocalRoadError('unavailable');
    return payload;
  } catch (error: unknown) {
    if (error instanceof LocalRoadError) throw error;
    throw new LocalRoadError('unavailable');
  }
}
function routeUrl(base: string, points: readonly RoutePointCoordinates[], service: 'route' | 'table') {
  const origin = OsrmBaseUrlSchema.parse(base);
  const coordinates = Points.parse(points).map(({ longitude, latitude }) => `${longitude},${latitude}`).join(';');
  return new URL(`/${service}/v1/driving/${coordinates}`, origin);
}
function near(left: RoutePointCoordinates | undefined, right: RoutePointCoordinates) {
  if (!left || distanceKm(left, right) * 1000 > 10) throw new LocalRoadError('unavailable');
}
function snapped(waypoints: z.infer<typeof Waypoint>[], points: readonly RoutePointCoordinates[], maxSnapMeters: number) {
  if (waypoints.length !== points.length) throw new LocalRoadError('unavailable');
  return waypoints.map((waypoint, index) => {
    const point = points[index];
    if (!point) throw new LocalRoadError('unavailable');
    const snappedPoint = { latitude: waypoint.location[1], longitude: waypoint.location[0] };
    const snapDistanceMeters = distanceKm(point, snappedPoint) * 1000;
    if (snapDistanceMeters > maxSnapMeters || waypoint.distance > maxSnapMeters) throw new LocalRoadError('snap_too_far');
    return { snappedPoint, snapDistanceMeters: Math.max(snapDistanceMeters, waypoint.distance) };
  });
}

export async function computeOsrmRoute(base: string, points: readonly RoutePointCoordinates[], options: Options = {}) {
  const url = routeUrl(base, points, 'route');
  url.search = new URLSearchParams({ alternatives: 'false', steps: 'true', overview: 'full', geometries: 'polyline', continue_straight: 'false', generate_hints: 'false' }).toString();
  const parsed = Result.safeParse(await requestJson(url, options));
  if (!parsed.success) throw new LocalRoadError('unavailable');
  const route = parsed.data.routes[0];
  if (!route || route.legs.length !== points.length - 1) throw new LocalRoadError('unavailable');
  const waypoints = snapped(parsed.data.waypoints, points, options.maxSnapMeters ?? 500);
  try {
    const whole = decodeRoadPolyline(route.geometry);
    const first = waypoints[0]; const last = waypoints.at(-1);
    if (!first || !last) throw new LocalRoadError('unavailable');
    near(whole[0], first.snappedPoint); near(whole.at(-1), last.snappedPoint);
    let pointCount = whole.length;
    const legs = route.legs.map((leg, index) => {
      const coordinates: RoutePointCoordinates[] = [];
      for (const step of leg.steps) {
        const decoded = decodeRoadPolyline(step.geometry);
        pointCount += decoded.length;
        if (pointCount > 100_000) throw new LocalRoadError('unavailable');
        if (coordinates.length) near(decoded[0], coordinates.at(-1) ?? first.snappedPoint);
        coordinates.push(...(coordinates.length ? decoded.slice(1) : decoded));
      }
      const from = waypoints[index]; const to = waypoints[index + 1];
      if (!from || !to) throw new LocalRoadError('unavailable');
      near(coordinates[0], from.snappedPoint); near(coordinates.at(-1), to.snappedPoint);
      if (coordinates.length === 1) coordinates.push({ ...(coordinates[0] ?? from.snappedPoint) });
      return { distanceMeters: leg.distance, durationSeconds: leg.duration, encodedPolyline: encodeRoadPolyline(coordinates) };
    });
    if (legs.reduce((sum, leg) => sum + leg.encodedPolyline.length, 0) > 500_000) throw new LocalRoadError('unavailable');
    const distance = legs.reduce((sum, leg) => sum + leg.distanceMeters, 0);
    const duration = legs.reduce((sum, leg) => sum + leg.durationSeconds, 0);
    if (Math.abs(distance - route.distance) > Math.max(2, route.distance * .001)
      || Math.abs(duration - route.duration) > Math.max(2, route.duration * .001)) throw new LocalRoadError('unavailable');
    return { distanceMeters: route.distance, durationSeconds: route.duration, encodedPolyline: route.geometry,
      dataVersion: parsed.data.data_version ?? null, legs, waypoints };
  } catch (error: unknown) { if (error instanceof LocalRoadError) throw error; throw new LocalRoadError('unavailable'); }
}

export async function computeOsrmMatrix(base: string, points: readonly RoutePointCoordinates[], options: Options = {}) {
  const url = routeUrl(base, points, 'table');
  url.search = 'annotations=duration&generate_hints=false';
  const parsed = z.object({ code: z.literal('Ok'), durations: z.array(z.array(seconds.nullable()).max(32)).max(32),
    sources: z.array(Waypoint).max(32), destinations: z.array(Waypoint).max(32) }).safeParse(await requestJson(url, options));
  if (!parsed.success || parsed.data.durations.length !== points.length || parsed.data.durations.some((row) => row.length !== points.length)) throw new LocalRoadError('unavailable');
  snapped(parsed.data.sources, points, options.maxSnapMeters ?? 500);
  snapped(parsed.data.destinations, points, options.maxSnapMeters ?? 500);
  return parsed.data.durations;
}
