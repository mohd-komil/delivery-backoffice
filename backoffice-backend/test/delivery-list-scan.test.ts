import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { AppModule, configureApplication } from '../src/app';
import { applicationUrl, config } from '../src/config';
import { applicationMigrations, Database, makeDataSource, rows } from '../src/database/database';
import { AppointmentSchema, createDelivery, type Delivery } from '../src/domain/model';
import { planVisitWork } from '../src/domain/rules';
import { hashPassword } from '../src/identity/password';
import { DeliveryListQuerySchema, DeliveryListSchema } from '../src/operations/delivery-list';
import { DeliveryListScan } from '../src/operations/delivery-list-scan';
import { ParticipantCalendarSchema } from '../src/operations/contracts';
import { DeliveryStore } from '../src/operations/store';
import { RouteJobsSchema } from '../src/routing/http-contracts';

function example(index: number): Delivery {
  return { ...createDelivery({
    pickingId: index, pickingName: `LARGE/${String(index).padStart(5, '0')}`, saleOrderId: index, saleOrderName: `SO/${index}`,
    sourceState: 'assigned', salesTeam: 'DEMO',
    customer: { id: index, name: `DEMO ${index}`, address: `Via Example ${index}`, city: index === 6005 ? 'Final City' : 'Catania',
      province: index === 6005 ? 'FC' : 'CT', postalCode: index === 6005 ? '99999' : '95121', country: 'IT', phones: [], email: null, contact: null },
    items: [{ sourceLineId: index, productId: 1, name: 'DEMO same SKU', description: null, quantity: 2, uom: 'unit',
      configuration: null, ambient: null, notes: null, photoUrl: null }],
    serviceType: 'delivery_only', estimatedMinutes: 30, notes: null,
  }, randomUUID()), routePoint: { latitude: 37.5 + index / 1_000_000, longitude: 15.08 } };
}

void test('bounded list aggregation keeps page 601, complete counts and independent geography choices', () => {
  const scan = new DeliveryListScan(DeliveryListQuerySchema.parse({ page: 601 }), []);
  for (let start = 1; start <= 6005; start += 250) {
    scan.add(Array.from({ length: Math.min(250, 6006 - start) }, (_, offset) => example(start + offset)));
  }
  const result = scan.result();
  assert.equal(result.total, 6005);
  assert.equal(result.counts.inbox, 6005);
  assert.deepEqual(result.selected.map(({ delivery }) => delivery.source.pickingId), [6001, 6002, 6003, 6004, 6005]);
  assert.deepEqual(result.geographyFacets.cities, [{ value: 'Catania', count: 6004 }, { value: 'Final City', count: 1 }]);
  assert.deepEqual(result.geographyFacets.provinces, [{ value: 'CT', count: 6004 }, { value: 'FC', count: 1 }]);
  assert.deepEqual(result.matchingGeographyFacets.postalCodes, [{ value: '95121', count: 6004 }, { value: '99999', count: 1 }]);
});

void test('empty operational view retains selectable crew directory and dependent geography counts across batches', () => {
  const crew = { id: randomUUID(), name: 'DEMO Crew' };
  const empty = new DeliveryListScan(DeliveryListQuerySchema.parse({ view: 'assigned' }), [crew]);
  assert.deepEqual(empty.result().filterFacets.crews, [{ ...crew, count: 0 }]);
  const scan = new DeliveryListScan(DeliveryListQuerySchema.parse({ view: 'assigned', city: 'Final City' }), [crew]);
  scan.add([example(1)]);
  scan.add([example(6005)]);
  assert.equal(scan.result().total, 0);
  assert.deepEqual(scan.result().geographyFacets.provinces, [{ value: 'FC', count: 0 }]);
  assert.deepEqual(scan.result().filterFacets.crews, [{ ...crew, count: 0 }]);
});

void test('operational crew facets keep cross-batch counts while selected crew and geography restrict only matching deliveries', () => {
  const alpha = { id: randomUUID(), name: 'Alpha' };
  const beta = { id: randomUUID(), name: 'Beta' };
  const withCrew = (index: number, crew: typeof alpha) => {
    const delivery = example(index);
    delivery.appointments.push(AppointmentSchema.parse({ id: randomUUID(), status: 'booked', startsAt: '2031-01-01T09:00:00Z', endsAt: '2031-01-01T10:00:00Z',
      cancellationReason: null, returnRequestId: null, assignments: [{ id: randomUUID(), crewId: crew.id, crewName: crew.name,
        people: [{ id: randomUUID(), name: 'DEMO Participant', external: false }], tasks: [{ id: randomUUID(), templateId: randomUUID(),
          title: 'DEMO Work', severity: 'low', order: 1, checklist: [{ id: randomUUID(), label: 'DEMO Check', done: false, waiver: null }] }] }], results: [] }));
    return delivery;
  };
  const scan = new DeliveryListScan(DeliveryListQuerySchema.parse({ view: 'assigned', crewId: alpha.id, city: 'Catania' }), [alpha, beta]);
  scan.add([withCrew(1, alpha), withCrew(6005, alpha)]);
  scan.add([withCrew(2, beta)]);
  const result = scan.result();
  assert.equal(result.total, 1);
  assert.equal(result.counts.assigned, 3);
  assert.deepEqual(result.selected.map(({ delivery }) => delivery.source.pickingId), [1]);
  assert.deepEqual(result.filterFacets.crews, [{ ...alpha, count: 1 }, { ...beta, count: 1 }]);
  assert.deepEqual(result.geographyFacets.cities, [{ value: 'Catania', count: 1 }, { value: 'Final City', count: 1 }]);
  assert.deepEqual(result.geographyFacets.provinces, [{ value: 'CT', count: 1 }]);
});

class LargeDatabase extends Database {
  override readonly source: DataSource;
  constructor(schema: string) {
    super();
    this.source = new DataSource({ type: 'postgres', url: applicationUrl(true), schema, entities: [], migrations: applicationMigrations,
      synchronize: false, logging: false, extra: { options: `-c search_path=${schema}`, application_name: schema } });
  }
}

void test('authenticated list, calendar and Nearby read after row 5000 through real PostgreSQL and a consistent scan snapshot', async (context) => {
  const schema = `delivery_large_${randomUUID().replaceAll('-', '')}`;
  assert.match(schema, /^delivery_large_[0-9a-f]{32}$/);
  const control = makeDataSource(true);
  const database = new LargeDatabase(schema);
  const password = randomBytes(24).toString('base64url');
  let created = false;
  let app: NestExpressApplication | undefined;
  let base = '';
  let cookie = '';
  const participantId = randomUUID();
  const finalDelivery = example(6005);
  const appointment = AppointmentSchema.parse({ id: randomUUID(), status: 'booked', startsAt: '2031-01-01T09:00:00Z', endsAt: '2031-01-01T10:00:00Z',
    cancellationReason: null, returnRequestId: null, assignments: [{ id: randomUUID(), crewId: randomUUID(), crewName: 'DEMO Crew',
      people: [{ id: participantId, name: 'DEMO Participant', external: false }], tasks: [{ id: randomUUID(), templateId: randomUUID(),
        title: 'DEMO Work', severity: 'low', order: 1, checklist: [{ id: randomUUID(), label: 'DEMO Check', done: false, waiver: null }] }] }], results: [] });
  appointment.workScope = planVisitWork(finalDelivery, [{ sourceLineId: 6005, deliveryMilli: 1000, installationMilli: 0, collectionMilli: 0 }],
    { id: randomUUID(), name: 'DEMO Planner', role: 'operator' }, '2030-12-31T08:00:00Z');
  finalDelivery.appointments.push(appointment);
  async function request(path: string, expected = 200, session = cookie) {
    const reply = await fetch(`${base}/api${path}`, { headers: { Origin: config().FRONTEND_ORIGIN, Cookie: session } });
    const value: unknown = await reply.json();
    assert.equal(reply.status, expected, JSON.stringify(value));
    return value;
  }
  try {
    await control.initialize();
    assert.equal((await rows(control.manager, z.object({ name: z.literal('delivery_backoffice_test') }), 'SELECT current_database() AS name')).length, 1);
    await control.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    await database.source.initialize();
    await database.source.runMigrations({ transaction: 'all' });
    for (let start = 1; start <= 6005; start += 250) {
      const batch = Array.from({ length: Math.min(250, 6006 - start) }, (_, offset) => start + offset === 6005 ? finalDelivery : example(start + offset));
      await database.source.query(`INSERT INTO delivery(id,source_instance,source_id,version,data)
        SELECT (entry->>'id')::uuid,$1,(entry->'source'->>'pickingId')::integer,(entry->>'version')::integer,entry
        FROM jsonb_array_elements($2::jsonb) entry`, [schema, JSON.stringify(batch)]);
    }
    await database.source.query(`INSERT INTO person(id,first_name,last_name,external,enabled) VALUES($1,'DEMO','Participant',false,true)`, [participantId]);
    await database.source.query(`INSERT INTO app_user(id,email,name,role,password_hash) VALUES($1,'large@example.test','DEMO Operator','operator',$2)`,
      [randomUUID(), await hashPassword(password)]);
    await database.source.destroy();
    const module = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(Database).useValue(database).compile();
    app = module.createNestApplication<NestExpressApplication>({ logger: false, bodyParser: false });
    configureApplication(app);
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { Origin: config().FRONTEND_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'large@example.test', password }) });
    assert.equal(login.status, 201);
    const session = login.headers.get('set-cookie')?.split(';')[0];
    assert.ok(session);
    cookie = session;

    await context.test('last unfiltered page and targeted geography filters include the final record with full counts', async () => {
      const last = DeliveryListSchema.parse(await request('/deliveries?page=601'));
      assert.equal(last.total, 6005);
      assert.equal(last.counts.inbox, 6004);
      assert.equal(last.counts.assigned, 1);
      assert.deepEqual(last.items.map(({ source }) => source.pickingId), [6001, 6002, 6003, 6004, 6005]);
      assert.equal(last.items.at(-1)?.id, finalDelivery.id);
      const search = DeliveryListSchema.parse(await request('/deliveries?search=LARGE%2F06005'));
      assert.equal(search.total, 1);
      assert.equal(search.items[0]?.id, finalDelivery.id);
      const filtered = DeliveryListSchema.parse(await request('/deliveries?city=Final%20City&province=FC&postalCode=99999'));
      assert.equal(filtered.total, 1);
      assert.equal(filtered.items[0]?.id, finalDelivery.id);
      assert.deepEqual(filtered.geographyFacets.provinces, [{ value: 'FC', count: 1 }]);
      assert.deepEqual(filtered.matchingGeographyFacets.postalCodes, [{ value: '99999', count: 1 }]);
    });
    await context.test('bulk service selection uses the Inbox filters across pages and never truncates an oversized group', async () => {
      const selectionSchema = z.object({ deliveryIds: z.array(z.string().uuid()), total: z.number(), limit: z.number() }).strict();
      const path = '/deliveries/bulk-services/selection';
      const filters = 'city=Catania&province=CT&postalCode=95121&search=LARGE%2F059';
      const matches = selectionSchema.parse(await request(`${path}?${filters}`));
      const list = DeliveryListSchema.parse(await request(`/deliveries?view=inbox&${filters}&page=10`));
      assert.equal(matches.total, 100);
      assert.equal(new Set(matches.deliveryIds).size, matches.total);
      assert.deepEqual(matches.deliveryIds.slice(-10), list.items.map(({ id }) => id));
      assert.deepEqual(selectionSchema.parse(await request(`${path}?city=Catania`)), {
        deliveryIds: [], total: 6004, limit: 1000,
      });
      assert.equal(selectionSchema.parse(await request(`${path}?city=Final%20City`)).total, 0, 'Assigned work is outside Inbox');
      await request(`${path}?view=assigned`, 400);
      await request(path, 401, '');
    });
    await context.test('database interval/participant selection finds the final appointment and excludes unrelated intervals', async () => {
      const interval = 'from=2031-01-01T08%3A00%3A00Z&to=2031-01-01T12%3A00%3A00Z';
      const calendar = z.array(z.object({ deliveryId: z.string().uuid(), appointment: AppointmentSchema })).parse(await request(`/calendar?${interval}`));
      assert.deepEqual(calendar.map(({ deliveryId }) => deliveryId), [finalDelivery.id]);
      const personal = ParticipantCalendarSchema.parse(await request(`/participants/${participantId}/calendar?${interval}`));
      assert.equal(personal.entries.length, 1);
      assert.equal(personal.entries[0]?.deliveryId, finalDelivery.id);
      const empty = await request('/calendar?from=2032-01-01T08%3A00%3A00Z&to=2032-01-01T12%3A00%3A00Z');
      assert.deepEqual(empty, []);
    });
    await context.test('route search and Nearby preserve a late anchor and find late matching work', async () => {
      const search = RouteJobsSchema.parse(await request('/routes/jobs?search=LARGE%2F06005'));
      assert.equal(search.jobs.length, 1);
      assert.equal(search.jobs[0]?.deliveryId, finalDelivery.id);
      const nearby = RouteJobsSchema.parse(await request(`/routes/jobs?anchorId=${finalDelivery.id}&radiusKm=1&search=LARGE%2F06004`));
      assert.equal(nearby.anchorJob?.deliveryId, finalDelivery.id);
      assert.equal(nearby.anchorHasCoordinates, true);
      assert.equal(nearby.jobs.length, 1);
      assert.equal(nearby.jobs[0]?.pickingName, 'LARGE/06004');
      assert.equal(nearby.jobs[0]?.distanceKm, 0);
    });
    await context.test('keyset pages share a repeatable-read snapshot while another connection inserts a late row', async () => {
      const store = app?.get(DeliveryStore);
      assert.ok(store);
      const duplicateSourceNumber = example(1000);
      await database.source.query('INSERT INTO delivery(id,source_instance,source_id,version,data) VALUES($1,$2,1000,1,$3::jsonb)',
        [duplicateSourceNumber.id, `${schema}_second_source`, JSON.stringify(duplicateSourceNumber)]);
      const scannedIds = new Set<string>();
      let visited = 0;
      let inserted = false;
      await store.readSnapshot(async (manager) => {
        await store.scan(manager, async (batch) => {
          assert.ok(batch.length <= 250);
          visited += batch.length;
          for (const delivery of batch) {
            assert.equal(scannedIds.has(delivery.id), false, 'Source-id ties cannot repeat or omit a UUID');
            scannedIds.add(delivery.id);
          }
          if (!inserted) {
            inserted = true;
            const added = example(6006);
            await control.query(`INSERT INTO "${schema}".delivery(id,source_instance,source_id,version,data) VALUES($1,$2,6006,1,$3::jsonb)`,
              [added.id, schema, JSON.stringify(added)]);
          }
        });
      });
      assert.equal(visited, 6006);
      assert.equal(scannedIds.has(duplicateSourceNumber.id), true);
      assert.equal((await store.all()).length, 6007);
    });
    await request('/deliveries', 401, '');
  } finally {
    if (app) await app.close();
    if (database.source.isInitialized) await database.source.destroy();
    if (created) await control.query(`DROP SCHEMA "${schema}" CASCADE`);
    if (control.isInitialized) await control.destroy();
  }
});
