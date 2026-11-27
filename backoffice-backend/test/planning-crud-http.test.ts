import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { z } from 'zod';
import { rows } from '../src/database/database';
import { CalendarDetailSchema, CalendarListSchema } from '../src/planning/calendar-contracts';
import { PlanningDeleteResultSchema } from '../src/planning/catalogue-deletion';
import { PlanningLocationDetailSchema, PlanningLocationsSchema } from '../src/planning/location-contracts';
import { TimeStandardDetailSchema, TimeStandardSchema } from '../src/planning/time-standard-contracts';
import { RouteDetailSchema } from '../src/routing/http-contracts';
import { DeliveryDetail, ErrorCode, lifecycleFixture } from './support/route-lifecycle-fixture';

const locationFields = {
  name: 'Unused test warehouse', kind: 'warehouse',
  address: { street: 'Test street 1', city: 'Catania', province: 'CT', postalCode: '95100', country: 'IT' },
  point: { latitude: 37.51, longitude: 15.08 }, unloadingEntrance: null, coordinateSource: 'manual',
  verification: 'operator_confirmed', enabled: true, demo: false,
};
const standardFields = {
  name: 'Test delivery standard', service: 'delivery_only', unit: 'unit', category: null,
  rates: { deliveryMinutesPerUnit: 10, installationMinutesPerUnit: null, collectionMinutesPerUnit: null },
  basis: 'elapsed_team_minutes', assumptions: 'Two people, no travel', exclusions: 'Travel', examples: 'One chair',
  sourceReference: 'Isolated test observation', status: 'confirmed', enabled: true,
};
const reason = 'Remove an unused test reference';
const Meta = z.object({ id: z.string(), version: z.number().int(), deletedAt: z.string().optional() });
const ReadState = z.object({ canDelete: z.boolean(), deleteBlockers: z.array(z.string()), history: z.array(z.unknown()),
  entry: z.unknown().optional(), location: z.unknown().optional(), item: z.unknown().optional() });

void test('all planning catalogues delete unused records with real guards, actor-bound receipts and retained immutable history', async (context) => {
  const h = await lifecycleFixture();
  try {
    const f = await h.fixture({ count: 1 });
    const calendarFields = { personId: f.participant.id, kind: 'shift', startsAt: f.draft.departAt,
      endsAt: new Date(Date.parse(f.draft.departAt) + 8 * 60 * 60_000).toISOString(), timeZone: 'Europe/Rome',
      sourceReference: 'Isolated roster', note: 'Unused shift' };
    for (const definition of [
      { catalogue: 'locations', key: 'location', fields: locationFields },
      { catalogue: 'calendar', key: 'entry', fields: calendarFields },
      { catalogue: 'time-standards', key: 'item', fields: standardFields },
    ] as const) {
      await context.test(definition.catalogue, async () => {
        const collection = `/planning/${definition.catalogue}`;
        const createCommand = { ...definition.fields, requestId: randomUUID(), reason: 'Create isolated reference' };
        const created: unknown = await h.ok(collection, { method: 'POST', body: createCommand });
        const createdRecord = definition.catalogue === 'time-standards' ? Meta.parse(created) : Meta.parse(ReadState.parse(created)[definition.key]);
        const path = `${collection}/${createdRecord.id}`;
        const before = ReadState.parse(await h.ok(path));
        assert.equal(before.canDelete, true); assert.deepEqual(before.deleteBlockers, []);
        if (definition.catalogue !== 'time-standards') {
          const scope = definition.catalogue === 'locations' ? 'locations' : 'participant_calendar';
          // An owned receipt is shaped like a pre-feature response to verify additive rollout compatibility.
          await h.database.source.query("UPDATE planning_catalogue_command SET response=response-'canDelete'-'deleteBlockers' WHERE scope=$1 AND record_id=$2 AND request_id=$3", [scope, createdRecord.id, createCommand.requestId]);
          const replay = ReadState.parse(await h.ok(collection, { method: 'POST', body: createCommand }));
          assert.equal(replay.canDelete, false); assert.deepEqual(replay.deleteBlockers, []);
          assert.equal(ReadState.parse(await h.ok(path)).canDelete, true, 'Fresh detail computes current capability');
        }
        let command = { version: createdRecord.version, requestId: randomUUID(), reason };
        assert.equal((await h.request(path, { method: 'DELETE', cookie: '', body: command })).status, 401);
        assert.equal((await h.request(path, { method: 'DELETE', cookie: f.cookie, body: command })).status, 401);
        assert.equal((await h.request(path, { method: 'DELETE', origin: 'https://untrusted.example.test', body: command })).status, 403);
        for (const invalid of [{ ...command, reason: '' }, { ...command, deletedAt: new Date().toISOString() }]) {
          assert.equal((await h.request(path, { method: 'DELETE', body: invalid })).status, 400);
        }
        assert.equal((await h.request(path, { method: 'DELETE', body: { ...command, version: 99 } })).status, 409);
        const alternate = { ...command, requestId: randomUUID() };
        const competing = await Promise.all([h.request(path, { method: 'DELETE', body: command }), h.request(path, { method: 'DELETE', body: alternate })]);
        assert.deepEqual(competing.map(({ status }) => status).sort(), [200, 409]);
        const successful = competing.find(({ status }) => status === 200); assert.ok(successful);
        if (competing[0]?.status !== 200) command = alternate;
        const deleted = PlanningDeleteResultSchema.parse(successful.data);
        assert.deepEqual(deleted, { id: createdRecord.id, version: createdRecord.version + 1, deleted: true });
        assert.deepEqual(await h.ok(`${collection}/${createdRecord.id.toUpperCase()}`,
          { method: 'DELETE', body: { ...command, requestId: command.requestId.toUpperCase() } }), deleted);
        assert.equal((await h.request(path, { method: 'DELETE', body: command, cookie: h.adminCookie })).status, 409);
        assert.equal((await h.request(path, { method: 'DELETE', body: { ...command, reason: 'Changed retry' } })).status, 409);
        const detail = ReadState.parse(await h.ok(path));
        const current = Meta.parse(detail[definition.key]);
        assert.ok(current.deletedAt); assert.equal(current.version, deleted.version);
        assert.equal(detail.canDelete, false); assert.deepEqual(detail.deleteBlockers, ['deleted']);
        assert.equal(detail.history.length, before.history.length + 1);
        assert.deepEqual(detail.history.slice(1), before.history);
        const restore = await h.request(path, { method: 'PATCH', body: { ...definition.fields,
          ...(definition.catalogue === 'calendar' ? { archived: false } : {}),
          version: current.version, requestId: randomUUID(), reason: 'Try to restore deleted reference' } });
        assert.equal(restore.status, 409); assert.equal(ErrorCode.parse(restore.data).code, 'PLANNING_REFERENCE_DELETED');
        const repeated = await h.request(path, { method: 'DELETE', body: { ...command, version: current.version, requestId: randomUUID() } });
        assert.equal(ErrorCode.parse(repeated.data).code, 'PLANNING_REFERENCE_DELETED');
        const listed: unknown = await h.ok(collection + (definition.catalogue === 'calendar'
          ? `?startsAt=${encodeURIComponent(calendarFields.startsAt)}&endsAt=${encodeURIComponent(calendarFields.endsAt)}&status=all` : ''));
        const ids = definition.catalogue === 'locations' ? PlanningLocationsSchema.parse(listed).locations.map(({ id }) => id)
          : definition.catalogue === 'calendar' ? CalendarListSchema.parse(listed).entries.map(({ id }) => id)
            : z.array(TimeStandardSchema).parse(listed).map(({ id }) => id);
        assert.ok(!ids.includes(current.id));
        if (definition.catalogue === 'locations') {
          assert.equal((await h.request('/routes/preview', { method: 'POST', body: { ...f.draft, startPointId: current.id } })).status, 409);
          assert.equal((await h.request('/routes', { method: 'POST', body: { ...f.draft, startPointId: current.id, requestId: randomUUID() } })).status, 409);
        }
        if (definition.catalogue === 'time-standards') {
          const delivery = f.deliveries[0]; assert.ok(delivery);
          const reply = await h.request(`/deliveries/${delivery.id}/work-times/standard`, { method: 'POST', body: {
            version: delivery.version, requestId: randomUUID(), sourceLineId: 31, standardId: current.id, standardVersion: current.version, reason } });
          assert.equal(ErrorCode.parse(reply.data).code, 'PLANNING_REFERENCE_DELETED');
        }
      });
    }
  } finally { await h.close(); }
});

void test('location and participant-calendar draft dependencies block deletion; unrelated dated entries remain removable', async () => {
  const h = await lifecycleFixture();
  try {
    const f = await h.fixture({ count: 1 });
    const location = PlanningLocationDetailSchema.parse(await h.ok('/planning/locations', { method: 'POST', body: {
      ...locationFields, requestId: randomUUID(), reason: 'Draft endpoint' } }));
    const shiftFields = { personId: f.participant.id, kind: 'shift', startsAt: f.draft.departAt,
      endsAt: new Date(Date.parse(f.draft.departAt) + 8 * 60 * 60_000).toISOString(), timeZone: 'Europe/Rome',
      sourceReference: 'Isolated roster', note: '' };
    const shift = CalendarDetailSchema.parse(await h.ok('/planning/calendar', { method: 'POST', body: { ...shiftFields, requestId: randomUUID(), reason } }));
    assert.ok(f.draft.planning);
    const saved = RouteDetailSchema.parse(await h.ok('/routes', { method: 'POST', body: { ...f.draft,
      startPointId: location.location.id, planning: { ...f.draft.planning, availabilityMode: 'shared_calendar' }, requestId: randomUUID() } }));
    for (const path of [`/planning/locations/${location.location.id}`, `/planning/calendar/${shift.entry.id}`]) {
      const detail = ReadState.parse(await h.ok(path)); assert.equal(detail.canDelete, false); assert.deepEqual(detail.deleteBlockers, ['referenced']);
      const result = await h.request(path, { method: 'DELETE', body: { version: 1, requestId: randomUUID(), reason } });
      assert.equal(result.status, 409); assert.equal(ErrorCode.parse(result.data).code, 'PLANNING_REFERENCE_IN_USE');
    }
    const future = CalendarDetailSchema.parse(await h.ok('/planning/calendar', { method: 'POST', body: { ...shiftFields,
      startsAt: new Date(Date.parse(shiftFields.startsAt) + 60 * 86400000).toISOString(),
      endsAt: new Date(Date.parse(shiftFields.endsAt) + 60 * 86400000).toISOString(), requestId: randomUUID(), reason } }));
    assert.equal(future.canDelete, true);
    await h.ok(`/planning/calendar/${future.entry.id}`, { method: 'DELETE', body: { version: 1, requestId: randomUUID(), reason } });
    assert.equal(RouteDetailSchema.parse(await h.ok(`/routes/${saved.id}`)).version, saved.version);
  } finally { await h.close(); }
});

void test('applied standards remain protected by delivery History after a manual rate edit removes current provenance', async () => {
  const h = await lifecycleFixture();
  try {
    const f = await h.fixture({ count: 1 }); const delivery = f.deliveries[0]; assert.ok(delivery);
    const standard = TimeStandardSchema.parse(await h.ok('/planning/time-standards', { method: 'POST', body: {
      ...standardFields, requestId: randomUUID(), reason } }));
    const applied = DeliveryDetail.parse(await h.ok(`/deliveries/${delivery.id}/work-times/standard`, { method: 'POST', body: {
      version: delivery.version, requestId: randomUUID(), sourceLineId: 31, standardId: standard.id, standardVersion: standard.version, reason } }));
    const before = structuredClone(applied.history);
    await h.ok(`/deliveries/${delivery.id}/work-times`, { method: 'PATCH', body: {
      version: applied.delivery.version, sourceLineId: 31, ...standardFields.rates, deliveryMinutesPerUnit: 15 } });
    const detail = TimeStandardDetailSchema.parse(await h.ok(`/planning/time-standards/${standard.id}`));
    assert.equal(detail.canDelete, false);
    const rejected = await h.request(`/planning/time-standards/${standard.id}`, { method: 'DELETE', body: { version: standard.version, requestId: randomUUID(), reason } });
    assert.equal(ErrorCode.parse(rejected.data).code, 'PLANNING_REFERENCE_IN_USE');
    const current = await h.detail(delivery.id);
    assert.equal(current.delivery.servicePlan?.timeEstimates?.[0]?.timeStandard, undefined);
    assert.deepEqual(current.history.slice(-before.length), before);
  } finally { await h.close(); }
});

void test('published calendar/location snapshots remain protected even after current draft references are replaced', async () => {
  const h = await lifecycleFixture();
  try {
    const f = await h.fixture({ count: 1 });
    const location = PlanningLocationDetailSchema.parse(await h.ok('/planning/locations', { method: 'POST', body: { ...locationFields, requestId: randomUUID(), reason } }));
    f.draft.startPointId = location.location.id;
    assert.ok(f.draft.planning); f.draft.planning.availabilityMode = 'shared_calendar';
    const shifts: Array<z.infer<typeof CalendarDetailSchema>['entry']> = [];
    for (const participant of [f.participant, f.colleague]) {
      const shift = CalendarDetailSchema.parse(await h.ok('/planning/calendar', { method: 'POST', body: {
        personId: participant.id, kind: 'shift', startsAt: new Date(Date.parse(f.draft.departAt) - 3600000).toISOString(),
        endsAt: new Date(Date.parse(f.draft.departAt) + 8 * 3600000).toISOString(), timeZone: 'Europe/Rome',
        sourceReference: 'Publication test roster', note: '', requestId: randomUUID(), reason } }));
      shifts.push(shift.entry);
    }
    const published = await h.publish(f);
    const frozen = await h.ok(`/routes/${published.id}/revisions/1`);
    // Only the owned fixture's draft is changed to prove independent publication/history checks.
    await h.database.source.query("UPDATE route_draft SET data=jsonb_set(jsonb_set(data,'{startPointId}',to_jsonb('demo-start-catania'::text)),'{planning,availabilityMode}',to_jsonb('manual'::text)) WHERE id=$1", [published.id]);
    for (const path of [`/planning/locations/${location.location.id}`, ...shifts.map(({ id }) => `/planning/calendar/${id}`)]) {
      const rejected = await h.request(path, { method: 'DELETE', body: { version: 1, requestId: randomUUID(), reason } });
      assert.equal(ErrorCode.parse(rejected.data).code, 'PLANNING_REFERENCE_IN_USE');
    }
    assert.deepEqual(await h.ok(`/routes/${published.id}/revisions/1`), frozen);
    const [count] = await rows(h.database.source.manager, z.object({ count: z.number() }), 'SELECT count(*)::int AS count FROM planning_location_event WHERE location_id=$1', [location.location.id]);
    assert.equal(count?.count, 1, 'A rejected deletion creates no history revision');
  } finally { await h.close(); }
});

void test('deletion at the history limit rejects atomically instead of making retained history unreadable', async () => {
  const h = await lifecycleFixture();
  try {
    const f = await h.fixture({ count: 1 });
    for (const reference of [
      { catalogue: 'locations', table: 'planning_location', events: 'planning_location_event', foreignKey: 'location_id', key: 'location', snapshot: '{snapshot,version}', fields: locationFields },
      { catalogue: 'time-standards', table: 'planning_time_standard', events: 'planning_time_standard_event', foreignKey: 'standard_id', key: 'item', snapshot: '{after,version}', fields: standardFields },
      { catalogue: 'calendar', table: 'planning_calendar_entry', events: 'planning_calendar_event', foreignKey: 'entry_id', key: 'entry', snapshot: '{entry,version}', fields: {
        personId: f.participant.id, kind: 'shift', startsAt: f.draft.departAt,
        endsAt: new Date(Date.parse(f.draft.departAt) + 3600000).toISOString(), timeZone: 'Europe/Rome', sourceReference: 'Isolated roster', note: '',
      } },
    ] as const) {
      const created: unknown = await h.ok(`/planning/${reference.catalogue}`, { method: 'POST', body: { ...reference.fields, requestId: randomUUID(), reason } });
      const record = reference.catalogue === 'time-standards' ? Meta.parse(created) : Meta.parse(ReadState.parse(created)[reference.key]);
      // Build only this fixture's valid retained revisions; these identifiers are fixed application-owned table names.
      await h.database.source.query(`INSERT INTO ${reference.events}(${reference.foreignKey},version,payload)
        SELECT $1,step.version,jsonb_set(jsonb_set(original.payload,'{version}',to_jsonb(step.version)),'${reference.snapshot}',to_jsonb(step.version))
        FROM ${reference.events} original CROSS JOIN generate_series(2,1000) AS step(version)
        WHERE original.${reference.foreignKey}=$1 AND original.version=1`, [record.id]);
      await h.database.source.query(`UPDATE ${reference.table} SET version=1000,data=jsonb_set(data,'{version}','1000'::jsonb) WHERE id=$1`, [record.id]);
      const path = `/planning/${reference.catalogue}/${record.id}`;
      const before = ReadState.parse(await h.ok(path)); assert.equal(before.history.length, 1000);
      const rejected = await h.request(path, { method: 'DELETE', body: { version: 1000, requestId: randomUUID(), reason } });
      assert.equal(rejected.status, 409); assert.match(ErrorCode.parse(rejected.data).code, /HISTORY_LIMIT$/);
      assert.deepEqual(ReadState.parse(await h.ok(path)), before);
    }
  } finally { await h.close(); }
});
