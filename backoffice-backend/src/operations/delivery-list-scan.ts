import { z } from 'zod';
import { deliveryGeography } from '../domain/delivery-geography';
import { ViewSchema, type Delivery, type DeliveryView } from '../domain/model';
import { deriveViews } from '../domain/rules';
import { areaBounds } from './delivery-area';
import { DeliveryListSchema, geographyFacets, matchingGeographyFacets, operationalGeographyFacets, selectDeliveryList, type DeliveryListQuery } from './delivery-list';
import type { EffectiveDeliveryPoint } from './delivery-points';
import { DeliveryFilterFacetsSchema, type FilterCrew } from './delivery-view-filters';

type GeographyFacets = z.infer<typeof DeliveryListSchema.shape.geographyFacets>;
type ActivityFacets = z.infer<typeof DeliveryFilterFacetsSchema>;

/** Facet counters retain only distinct choices, never full delivery aggregates. */
class GeographyCounters {
  private readonly cities = new Map<string | null, GeographyFacets['cities'][number]>();
  private readonly provinces = new Map<string | null, GeographyFacets['provinces'][number]>();
  private readonly postalCodes = new Map<string | null, GeographyFacets['postalCodes'][number]>();

  add(facets: GeographyFacets) {
    for (const field of ['cities', 'provinces', 'postalCodes'] as const) {
      for (const entry of facets[field]) {
        const key = entry.value?.toLowerCase() ?? null;
        const previous = this[field].get(key);
        if (previous) previous.count += entry.count;
        else this[field].set(key, { ...entry });
      }
    }
  }

  values(): GeographyFacets {
    const sorted = (values: Iterable<GeographyFacets['cities'][number]>) => [...values].sort((left, right) => {
      if (left.value === null) return right.value === null ? 0 : 1;
      if (right.value === null) return -1;
      return left.value.localeCompare(right.value, 'en', { sensitivity: 'base' });
    });
    return { cities: sorted(this.cities.values()), provinces: sorted(this.provinces.values()), postalCodes: sorted(this.postalCodes.values()) };
  }
}

/** Applies the authoritative domain filters per bounded batch, retaining one requested page. */
export class DeliveryListScan {
  private readonly counts = new Map<DeliveryView, number>(ViewSchema.options.map((view) => [view, 0]));
  private readonly geography = new GeographyCounters();
  private readonly matchingGeography = new GeographyCounters();
  private readonly crews = new Map<string, ActivityFacets['crews'][number]>();
  private readonly issueTypes = new Map<ActivityFacets['issueTypes'][number]['value'], number>();
  private readonly returnStatuses = new Map<ActivityFacets['returnStatuses'][number]['value'], number>();
  private readonly selected: ReturnType<typeof selectDeliveryList>['filtered'] = [];
  private total = 0;
  private missingCoordinates = 0;

  constructor(private readonly query: DeliveryListQuery, private readonly directory: readonly FilterCrew[]) {
    this.add([], new Map());
  }

  add(deliveries: readonly Delivery[], points?: ReadonlyMap<string, EffectiveDeliveryPoint>) {
    for (const delivery of deliveries) {
      for (const view of deriveViews(delivery)) this.counts.set(view, (this.counts.get(view) ?? 0) + 1);
    }
    const { filtered, area, facetGeographies, filterFacets } = selectDeliveryList(deliveries, this.query, points, this.directory);
    const operational = this.query.view !== undefined && this.query.view !== 'inbox';
    const catalogue = operational ? deliveries.map(deliveryGeography) : facetGeographies;
    this.geography.add(operational ? operationalGeographyFacets(catalogue, facetGeographies, this.query) : geographyFacets(facetGeographies, this.query));
    this.matchingGeography.add(matchingGeographyFacets(catalogue, this.query));
    for (const crew of filterFacets.crews) {
      const key = crew.id.toLowerCase();
      const existing = this.crews.get(key);
      if (existing) existing.count += crew.count;
      else this.crews.set(key, { ...crew });
    }
    for (const { value, count } of filterFacets.issueTypes) this.issueTypes.set(value, (this.issueTypes.get(value) ?? 0) + count);
    for (const { value, count } of filterFacets.returnStatuses) this.returnStatuses.set(value, (this.returnStatuses.get(value) ?? 0) + count);
    this.missingCoordinates += area?.excludedMissingCoordinates ?? 0;
    const offset = (this.query.page - 1) * 10;
    const start = Math.max(0, offset - this.total);
    const remaining = 10 - this.selected.length;
    if (remaining > 0) this.selected.push(...filtered.slice(start, start + remaining));
    this.total += filtered.length;
  }

  result() {
    const bounds = areaBounds(this.query);
    return {
      selected: this.selected, total: this.total, page: this.query.page, pageSize: 10 as const,
      counts: DeliveryListSchema.shape.counts.parse(Object.fromEntries(this.counts)),
      geographyFacets: this.geography.values(), matchingGeographyFacets: this.matchingGeography.values(),
      filterFacets: {
        crews: [...this.crews.values()].sort((left, right) => left.name.localeCompare(right.name, 'en') || left.id.localeCompare(right.id)),
        issueTypes: [...this.issueTypes].map(([value, count]) => ({ value, count })),
        returnStatuses: [...this.returnStatuses].map(([value, count]) => ({ value, count })),
      },
      area: bounds ? { bounds, excludedMissingCoordinates: this.missingCoordinates } : null,
    };
  }
}
