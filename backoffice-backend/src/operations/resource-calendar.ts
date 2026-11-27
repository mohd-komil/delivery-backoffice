import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { rows } from '../database/database';
import { PERSON_NAME_SQL } from '../database/person-name';
import { IdSchema } from '../domain/model';
import { DeliveryStore } from './store';
import { ResourceCalendarQuerySchema, ResourceCalendarRowSchema, ResourceCalendarSchema, type ResourceCalendarEvent } from './resource-calendar-contracts';

/** Exact assignment snapshots establish visit identity, independently of today's crew roster. */
const VISITS_SQL = `visits AS (
  SELECT a.id,a.delivery_id,a.starts_at,a.ends_at,a.status,v.data,
    d.data->'source'->>'pickingName' AS picking_name,d.data->'source'->'customer'->>'name' AS customer_name,
    (SELECT s.route_id FROM route_stop s JOIN route_publication p ON p.id=s.route_id
      WHERE s.appointment_id=a.id AND s.active AND p.status<>'cancelled' LIMIT 1) AS route_id
  FROM appointment a JOIN delivery d ON d.id=a.delivery_id
  JOIN LATERAL jsonb_array_elements(d.data->'appointments') v(data) ON v.data->>'id'=a.id::text
  WHERE a.status<>'cancelled' AND (a.starts_at<$2::timestamptz AND a.ends_at>$1::timestamptz OR EXISTS (
    SELECT 1 FROM transport_reservation t WHERE t.appointment_id=a.id AND t.starts_at<$2::timestamptz AND t.ends_at>$1::timestamptz))
), visit_resources AS (
  SELECT 'person:'||(person->>'id') AS resource,v.id,v.starts_at AS busy_from,v.ends_at AS busy_until
  FROM visits v CROSS JOIN LATERAL jsonb_array_elements(v.data->'assignments') assignment
    CROSS JOIN LATERAL jsonb_array_elements(assignment->'people') person
  UNION ALL
  SELECT 'vehicle:'||(allocation->'vehicle'->>'id'),v.id,
    (allocation->>'reserveFrom')::timestamptz,(allocation->>'reserveTo')::timestamptz
  FROM visits v CROSS JOIN LATERAL jsonb_array_elements(COALESCE(v.data->'transportAllocations','[]'::jsonb)) allocation
  WHERE allocation->>'status'='active'
  UNION ALL
  SELECT 'person:'||(allocation->'driver'->'person'->>'id'),v.id,
    (allocation->>'reserveFrom')::timestamptz,(allocation->>'reserveTo')::timestamptz
  FROM visits v CROSS JOIN LATERAL jsonb_array_elements(COALESCE(v.data->'transportAllocations','[]'::jsonb)) allocation
  WHERE allocation->>'status'='active' AND allocation->'driver'->>'kind'='participant'
), visit_links AS (
  SELECT resource,id,min(busy_from) AS busy_from,max(busy_until) AS busy_until FROM visit_resources GROUP BY resource,id
)`;

/** Route rows survive completed/skipped stops. Only an actual return closes a departed hold. */
const ROUTES_SQL = `route_holds AS (
  SELECT r.resource,p.id AS route_id,COALESCE(p.data->'draft'->>'name',d.data->>'name') AS name,p.status,r.buffer_minutes,
    r.starts_at-make_interval(mins=>r.buffer_minutes) AS starts_at,
    CASE WHEN p.runtime->'returned'->>'actualReturnedAt' IS NULL THEN r.ends_at
      ELSE COALESCE((p.data->'review'->'timeline'->>'returnAt')::timestamptz,r.ends_at) END AS planned_return_at,
    (p.runtime->'returned'->>'actualReturnedAt')::timestamptz AS actual_return_at,
    CASE WHEN p.status<>'published' AND p.runtime->'returned'->>'actualReturnedAt' IS NULL THEN NULL
      ELSE COALESCE((p.runtime->'returned'->>'actualReturnedAt')::timestamptz,r.ends_at)+make_interval(mins=>r.buffer_minutes) END AS ends_at
  FROM route_reservation r JOIN route_publication p ON p.id=r.route_id JOIN route_draft d ON d.id=p.id
  WHERE p.status<>'cancelled'
)`;
const RESOURCE_BASE_SQL = `WITH ${VISITS_SQL},${ROUTES_SQL}, resources AS (
  SELECT p.id,'person'::text AS kind,${PERSON_NAME_SQL} AS name,p.enabled,NULL::text AS plate,NULL::text AS operational_status,
    COALESCE((SELECT jsonb_agg(c.name ORDER BY c.name,c.id) FROM crew_member m JOIN crew c ON c.id=m.crew_id WHERE m.person_id=p.id),'[]'::jsonb) AS crew_names
  FROM person p
  UNION ALL SELECT v.id,'vehicle',v.name,v.enabled,v.plate,v.operational_status,'[]'::jsonb FROM vehicle v
), matching AS (
  SELECT r.* FROM resources r WHERE r.kind=$3 AND ($4='' OR strpos(lower(r.name||' '||COALESCE(r.plate,'')||' '||r.crew_names::text),lower($4))>0)
  AND (NOT $5::boolean OR EXISTS (SELECT 1 FROM visit_links l JOIN visits v ON v.id=l.id
    WHERE l.resource=r.kind||':'||r.id::text AND l.busy_from<$2::timestamptz AND l.busy_until>$1::timestamptz)
    OR EXISTS (SELECT 1 FROM route_holds h WHERE h.resource=r.kind||':'||r.id::text
      AND h.starts_at<$2::timestamptz AND (h.ends_at IS NULL OR h.ends_at>$1::timestamptz)))
)`;
const ResourceRecordSchema = ResourceCalendarRowSchema.omit({ events: true }).extend({ crewNames: z.array(z.string()) });
const CountSchema = z.object({ total: z.coerce.number().int().nonnegative() });
const VisitRecordSchema = z.object({
  resource: z.string(), id: IdSchema, deliveryId: IdSchema, startsAt: z.date(), endsAt: z.date(),
  busyFrom: z.date(), busyUntil: z.date(), status: z.enum(['booked', 'in_progress', 'completed', 'failed']),
  pickingName: z.string(), customerName: z.string(), crewNames: z.array(z.string()), routeId: IdSchema.nullable(), confirmed: z.boolean(), staffed: z.boolean(),
});
const RouteRecordSchema = z.object({
  resource: z.string(), routeId: IdSchema, name: z.string(), status: z.enum(['published', 'in_progress', 'returning', 'returned', 'closed']),
  startsAt: z.date(), endsAt: z.date().nullable(), plannedReturnAt: z.date(), actualReturnAt: z.date().nullable(), bufferMinutes: z.number().int().min(0).max(240),
});
const AvailabilityRecordSchema = z.object({ resource: z.string(), id: IdSchema, type: z.enum(['shift', 'break', 'absence']), startsAt: z.date(), endsAt: z.date() });
const MAX_EVENTS_PER_PAGE = 10000;

function checkLimit(records: readonly unknown[]) {
  if (records.length > MAX_EVENTS_PER_PAGE) throw new ConflictException('Resource calendar exceeds 10000 events for this page. Narrow the period, search or page size.');
}

@Injectable()
export class ResourceCalendar {
  constructor(@Inject(DeliveryStore) private readonly store: DeliveryStore) {}

  async get(input: unknown) {
    const query = ResourceCalendarQuerySchema.parse(input);
    return this.store.readSnapshot(async (manager) => {
      const asOf = new Date().toISOString();
      const parameters = [query.from, query.to, query.kind, query.search, query.busyOnly];
      const [count] = await rows(manager, CountSchema, `${RESOURCE_BASE_SQL} SELECT count(*) AS total FROM matching`, parameters);
      const total = count?.total ?? 0;
      const page = Math.min(query.page, Math.max(1, Math.ceil(total / query.pageSize)));
      const resources = await rows(manager, ResourceRecordSchema, `${RESOURCE_BASE_SQL}
        SELECT id,kind,name,enabled,plate,operational_status AS "operationalStatus",crew_names AS "crewNames" FROM matching ORDER BY lower(name),id LIMIT $6 OFFSET $7`,
      [...parameters, query.pageSize, (page - 1) * query.pageSize]);
      const events = await this.events(manager, query.from, query.to, resources.map(({ id, kind }) => `${kind}:${id}`), asOf);
      return ResourceCalendarSchema.parse({ from: query.from, to: query.to, asOf, page, pageSize: query.pageSize, total,
        resources: resources.map((resource) => ({ ...resource, events: events.get(`${resource.kind}:${resource.id}`) ?? [] })) });
    });
  }

  private async events(manager: EntityManager, from: string, to: string, resources: string[], asOf: string) {
    const events = new Map<string, ResourceCalendarEvent[]>();
    if (!resources.length) return events;
    const visitRecords = await rows(manager, VisitRecordSchema, `WITH ${VISITS_SQL}
      SELECT l.resource,v.id,v.delivery_id AS "deliveryId",v.starts_at AS "startsAt",v.ends_at AS "endsAt",v.status,
        l.busy_from AS "busyFrom",l.busy_until AS "busyUntil",v.picking_name AS "pickingName",v.customer_name AS "customerName",v.route_id AS "routeId",
        v.data ? 'customerConfirmation' AS confirmed,jsonb_array_length(v.data->'assignments')>0 AS staffed,
        COALESCE((SELECT jsonb_agg(DISTINCT assignment->>'crewName') FROM jsonb_array_elements(v.data->'assignments') assignment
          WHERE l.resource LIKE 'vehicle:%' OR EXISTS (SELECT 1 FROM jsonb_array_elements(assignment->'people') person
            WHERE 'person:'||(person->>'id')=l.resource)),'[]'::jsonb) AS "crewNames"
      FROM visit_links l JOIN visits v ON v.id=l.id WHERE l.resource=ANY($3::text[])
        AND l.busy_from<$2::timestamptz AND l.busy_until>$1::timestamptz
      ORDER BY v.starts_at,v.id,l.resource LIMIT 10001`, [from, to, resources]);
    checkLimit(visitRecords);
    const routeRecords = await rows(manager, RouteRecordSchema, `WITH ${ROUTES_SQL}
      SELECT resource,route_id AS "routeId",name,status,starts_at AS "startsAt",ends_at AS "endsAt",planned_return_at AS "plannedReturnAt",
        actual_return_at AS "actualReturnAt",buffer_minutes AS "bufferMinutes" FROM route_holds
      WHERE resource=ANY($3::text[]) AND starts_at<$2::timestamptz AND (ends_at IS NULL OR ends_at>$1::timestamptz)
      ORDER BY starts_at,route_id,resource LIMIT 10001`, [from, to, resources]);
    checkLimit(routeRecords);
    const availabilityRecords = await rows(manager, AvailabilityRecordSchema, `SELECT 'person:'||person_id::text AS resource,id,kind AS type,
      starts_at AS "startsAt",ends_at AS "endsAt" FROM planning_calendar_entry
      WHERE ('person:'||person_id::text)=ANY($3::text[]) AND NOT archived AND NOT data ? 'deletedAt'
        AND starts_at<$2::timestamptz AND ends_at>$1::timestamptz ORDER BY starts_at,id LIMIT 10001`, [from, to, resources]);
    checkLimit(availabilityRecords);
    checkLimit([...visitRecords, ...routeRecords, ...availabilityRecords]);
    const add = (resource: string, event: ResourceCalendarEvent) => {
      const current = events.get(resource) ?? []; current.push(event); events.set(resource, current);
    };
    for (const record of visitRecords) add(record.resource, {
      id: `visit:${record.id}`, type: 'visit', appointmentId: record.id, deliveryId: record.deliveryId,
      startsAt: record.startsAt.toISOString(), endsAt: record.endsAt.toISOString(), busyFrom: record.busyFrom.toISOString(), busyUntil: record.busyUntil.toISOString(),
      pickingName: record.pickingName, customerName: record.customerName, crewNames: record.crewNames, status: record.status, routeId: record.routeId,
      confirmationState: record.status === 'booked' && record.staffed ? record.confirmed ? 'customerConfirmed' : 'awaitingCustomerConfirmation' : null,
      occupiesResource: record.routeId === null && (record.status === 'booked' || record.status === 'in_progress'),
    });
    for (const record of routeRecords) add(record.resource, {
      id: `route:${record.routeId}`, type: 'route', routeId: record.routeId, draftId: record.routeId, routeName: record.name, status: record.status,
      startsAt: record.startsAt.toISOString(), endsAt: record.endsAt?.toISOString() ?? null,
      plannedReturnAt: record.plannedReturnAt.toISOString(), actualReturnAt: record.actualReturnAt?.toISOString() ?? null,
      bufferMinutes: record.bufferMinutes, occupiesUntilActualReturn: record.endsAt === null,
      returnOverdue: record.endsAt === null && Date.parse(asOf) > record.plannedReturnAt.getTime(),
    });
    for (const record of availabilityRecords) add(record.resource, {
      id: record.id, type: record.type, startsAt: record.startsAt.toISOString(), endsAt: record.endsAt.toISOString(),
    });
    for (const items of events.values()) items.sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt) || left.id.localeCompare(right.id));
    return events;
  }
}
