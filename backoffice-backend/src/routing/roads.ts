import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import type { RoutePointContext, RoutePointCoordinates, RouteTravelEstimate } from './contracts';
import { GoogleRoads } from './google-maps';
import { LocalRoadError, OsrmBaseUrlSchema, computeOsrmMatrix, computeOsrmRoute } from './osrm';
import { ComputedRoadSchema, type RouteRoad } from './road-contracts';

const Settings = z.object({
  ROAD_ROUTING_PROVIDER: z.enum(['none', 'osrm', 'google']).optional(),
  OSRM_BASE_URL: OsrmBaseUrlSchema.optional(),
  ROAD_ROUTING_DATA_VERSION: z.string().trim().min(1).max(200).optional(),
  ROAD_ROUTING_MAX_SNAP_METERS: z.coerce.number().min(0).max(5000).default(500),
});
const optionsToken = Symbol('RoadRoutingOptions');
type Options = { settings: unknown; fetch?: typeof fetch; now?: () => number };
type Matrix = (number | null)[][];
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
function fingerprint(value: unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

@Injectable()
export class RoadRouting {
  private readonly settings: z.infer<typeof Settings>;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private readonly routes = new Map<string, { value: RouteRoad; expires: number; bytes: number }>();
  private readonly matrices = new Map<string, { value: Matrix; expires: number }>();
  private readonly pending = new Map<string, Promise<RouteRoad>>();
  private active = 0;

  constructor(@Inject(GoogleRoads) private readonly google: GoogleRoads,
    @Optional() @Inject(optionsToken) options?: Options) {
    this.settings = Settings.parse(options ? options.settings : process.env);
    this.fetch = options?.fetch ?? fetch;
    this.now = options?.now ?? Date.now;
  }

  get localEnabled() { return this.settings.ROAD_ROUTING_PROVIDER === 'osrm'; }
  get googleEnabled() { return !this.localEnabled && this.settings.ROAD_ROUTING_PROVIDER !== 'none'; }
  get configured() { return this.localEnabled ? this.settings.OSRM_BASE_URL !== undefined : this.googleEnabled && this.google.configured; }
  get provider() { return this.localEnabled ? 'osrm' as const : this.googleEnabled && this.google.configured ? 'google' as const : null; }

  async calculate(chain: readonly string[], coordinates: ReadonlyMap<string, RoutePointCoordinates>,
    contexts: ReadonlyMap<string, RoutePointContext> = new Map(), saved?: RouteRoad): Promise<RouteRoad> {
    // Publication evidence keeps its graph version; only its ordered destination context must still match.
    const snapshot = ComputedRoadSchema.safeParse(saved);
    if (snapshot.success && snapshot.data.provider === 'osrm' && snapshot.data.waypoints.length === chain.length
      && snapshot.data.legs.length === chain.length - 1 && snapshot.data.waypoints.every((waypoint, index) => {
        const id = chain[index]; const point = id ? coordinates.get(id) : undefined;
        return point && waypoint.pointId === id && waypoint.point.latitude === point.latitude && waypoint.point.longitude === point.longitude
          && (waypoint.addressKey ?? null) === (id ? contexts.get(id)?.addressKey ?? null : null)
          && (index === 0 || snapshot.data.legs[index - 1]?.toPointId === id)
          && (index === chain.length - 1 || snapshot.data.legs[index]?.fromPointId === id);
      })) return snapshot.data;
    const provider = this.localEnabled ? 'osrm' as const : 'google' as const;
    if (!this.configured) return { status: 'unconfigured', provider };
    if (chain.length < 2 || chain.length > (provider === 'osrm' ? 32 : 27)) return { status: 'too_many_stops', provider };
    const points: RoutePointCoordinates[] = [];
    for (const id of chain) { const point = coordinates.get(id); if (!point) return { status: 'missing_coordinates', provider }; points.push(point); }
    const key = fingerprint({ provider, dataVersion: this.settings.ROAD_ROUTING_DATA_VERSION ?? null,
      points: chain.map((pointId, index) => ({ pointId, point: points[index], addressKey: contexts.get(pointId)?.addressKey ?? null })) });
    const cached = this.routes.get(key);
    if (cached && cached.expires > this.now()) return cached.value;
    const pending = this.pending.get(key);
    if (pending) return pending;
    const task = this.compute(provider, chain, points, key, contexts).then((value) => {
      const bytes = JSON.stringify(value).length * 2;
      const expires = this.now() + (value.status === 'ready' ? 30 * 60_000 : 5000);
      this.routes.delete(key);
      if (bytes <= MAX_CACHE_BYTES) this.routes.set(key, { value, expires, bytes });
      let total = [...this.routes.values()].reduce((sum, entry) => sum + entry.bytes, 0);
      while (this.routes.size > 128 || total > MAX_CACHE_BYTES) {
        const oldest = this.routes.keys().next().value;
        if (oldest === undefined) break;
        total -= this.routes.get(oldest)?.bytes ?? 0; this.routes.delete(oldest);
      }
      return value;
    }).finally(() => { this.pending.delete(key); });
    this.pending.set(key, task);
    return task;
  }

  private async compute(provider: 'osrm' | 'google', chain: readonly string[], points: RoutePointCoordinates[], key: string,
    contexts: ReadonlyMap<string, RoutePointContext>): Promise<RouteRoad> {
    if (this.active >= 4) return { status: 'unavailable', provider };
    this.active++;
    try {
      if (provider === 'google') {
        const value = await this.google.compute(points);
        return { status: 'ready', encodedPolyline: value.encodedPolyline, provider, pointsFingerprint: key,
          calculatedAt: new Date(this.now()).toISOString(), geometryEncoding: 'polyline5', attribution: 'Google Maps',
          dataVersion: null };
      }
      const base = this.settings.OSRM_BASE_URL;
      if (!base) return { status: 'unconfigured', provider };
      const value = await computeOsrmRoute(base, points, { fetch: this.fetch, maxSnapMeters: this.settings.ROAD_ROUTING_MAX_SNAP_METERS });
      return ComputedRoadSchema.parse({ ...value, status: 'ready', provider, pointsFingerprint: key,
        dataVersion: this.settings.ROAD_ROUTING_DATA_VERSION ?? value.dataVersion,
        calculatedAt: new Date(this.now()).toISOString(), geometryEncoding: 'polyline5', attribution: '© OpenStreetMap contributors',
        legs: value.legs.map((leg, index) => ({ ...leg, fromPointId: chain[index], toPointId: chain[index + 1] })),
        waypoints: value.waypoints.map((waypoint, index) => ({ ...waypoint, pointId: chain[index], point: points[index], addressKey: contexts.get(chain[index] ?? '')?.addressKey ?? null })),
      });
    } catch (error: unknown) {
      return { status: error instanceof LocalRoadError ? error.reason : 'unavailable', provider };
    } finally { this.active--; }
  }

  async matrix(chain: readonly string[], coordinates: ReadonlyMap<string, RoutePointCoordinates>): Promise<RouteTravelEstimate[] | null> {
    const base = this.settings.OSRM_BASE_URL;
    if (!this.localEnabled || !base) return null;
    const ids = [...new Set(chain)];
    const points = ids.map((id) => coordinates.get(id));
    if (points.some((point) => point === undefined)) return null;
    const known = points.filter((point) => point !== undefined);
    const key = fingerprint({ dataVersion: this.settings.ROAD_ROUTING_DATA_VERSION, ids, points: known });
    const cached = this.matrices.get(key);
    let values = cached && cached.expires > this.now() ? cached.value : undefined;
    if (!values) {
      if (this.active >= 4) return null;
      this.active++;
      try {
        values = await computeOsrmMatrix(base, known, { fetch: this.fetch, maxSnapMeters: this.settings.ROAD_ROUTING_MAX_SNAP_METERS });
        this.matrices.set(key, { value: values, expires: this.now() + 30 * 60_000 });
        while (this.matrices.size > 32) { const oldest = this.matrices.keys().next().value; if (oldest === undefined) break; this.matrices.delete(oldest); }
      } catch { return null; } finally { this.active--; }
    }
    const estimates: RouteTravelEstimate[] = [];
    for (const [fromIndex, fromPointId] of ids.entries()) for (const [toIndex, toPointId] of ids.entries()) {
      const duration = values[fromIndex]?.[toIndex];
      if (fromIndex !== toIndex && duration !== null && duration !== undefined) estimates.push({ fromPointId, toPointId, minutes: Math.ceil(duration / 60), source: 'osrm' });
    }
    return estimates;
  }
}
