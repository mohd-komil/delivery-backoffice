import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { DeliveryGeographySchema } from '../domain/delivery-geography';
import { GeoPointSchema, IdSchema } from '../domain/model';
import { DeliveryMapQuerySchema, selectDeliveryList } from '../operations/delivery-list';
import { DeliveryStore } from '../operations/store';
import { DeliveryAreaSchema } from '../operations/delivery-area';
import { DeliveryPoints } from '../operations/delivery-points';
import { GeocodingMetadataSchema } from './geocoding-contracts';
import { DestinationDemoLabelSchema } from '../domain/destination-address';
import { AddressGeocoding } from './geocoding';
import { MissingMapPointReasonSchema, missingMapPointReason, normalizedMapSearch } from './missing-map-point';

const DeliveryMapJobSchema = z.object({
  deliveryId: IdSchema,
  pickingName: z.string(),
  orderNames: z.array(z.string()),
  customerName: z.string(),
  address: z.string().nullable(),
  geography: DeliveryGeographySchema,
}).strict();
export const DeliveryMapMarkerSchema = DeliveryMapJobSchema.extend({
  point: GeoPointSchema,
  pointSource: z.enum(['confirmed_entrance', 'public_demo', 'geocoded', 'reference']),
  demoLabel: DestinationDemoLabelSchema.nullable().optional(),
  geocoding: GeocodingMetadataSchema.optional(),
});
export const DeliveryMapMissingJobSchema = DeliveryMapJobSchema.extend({ missingReason: MissingMapPointReasonSchema });
export const DeliveryMapSchema = z.object({
  total: z.number().int().nonnegative(),
  mappedCount: z.number().int().nonnegative(),
  missingCount: z.number().int().nonnegative(),
  markers: z.array(DeliveryMapMarkerSchema),
  missingCoordinates: z.array(DeliveryMapMissingJobSchema).max(10),
  missingPage: z.number().int().positive(),
  missingPageSize: z.literal(10),
  missingTotal: z.number().int().nonnegative(),
  area: DeliveryAreaSchema,
}).strict();

@Injectable()
export class DeliveryMap {
  constructor(
    @Inject(DeliveryStore) private readonly store: DeliveryStore,
    @Inject(DeliveryPoints) private readonly points: DeliveryPoints,
    @Inject(AddressGeocoding) private readonly geocoding: AddressGeocoding,
  ) {}

  async get(input: unknown): Promise<z.infer<typeof DeliveryMapSchema>> {
    const query = DeliveryMapQuerySchema.parse(input);
    const all = await this.store.all();
    const points = await this.points.effectiveFor(all);
    const { filtered, area } = selectDeliveryList(all, query, points);
    const markers: z.infer<typeof DeliveryMapMarkerSchema>[] = [];
    const missing: { job: z.infer<typeof DeliveryMapJobSchema>; delivery: typeof all[number] }[] = [];
    for (const { delivery, geography } of filtered) {
      const { source } = delivery;
      const job = {
        deliveryId: delivery.id, pickingName: source.pickingName,
        orderNames: (source.salesOrders ?? [{ id: source.saleOrderId, name: source.saleOrderName }]).map(({ name }) => name),
        customerName: source.customer.name, address: source.customer.address, geography,
      };
      const point = points.get(delivery.id);
      if (!point) {
        missing.push({ job, delivery });
        continue;
      }
      markers.push({ ...job, ...point });
    }
    const search = normalizedMapSearch(query.missingSearch ?? '');
    const matchingMissing = search ? missing.filter(({ job }) => normalizedMapSearch([
      job.pickingName, ...job.orderNames, job.customerName, job.address,
      job.geography.city, job.geography.province, job.geography.postalCode,
    ].filter((value) => value !== null).join(' ')).includes(search)) : missing;
    const missingPage = Math.min(query.missingPage, Math.max(1, Math.ceil(matchingMissing.length / 10)));
    const page = matchingMissing.slice((missingPage - 1) * 10, missingPage * 10);
    // Resolve only one page of cached states. Reading the map never initiates geocoding.
    const states = await this.geocoding.getMany(page.map(({ delivery }) => delivery));
    const missingCoordinates = page.map(({ job }) => ({ ...job, missingReason: missingMapPointReason(states.get(job.deliveryId)) }));
    return { total: filtered.length, mappedCount: markers.length, missingCount: missing.length, markers, missingCoordinates,
      missingPage, missingPageSize: 10, missingTotal: matchingMissing.length, area };
  }
}
