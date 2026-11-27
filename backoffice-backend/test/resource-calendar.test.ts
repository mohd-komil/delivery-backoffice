import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ResourceCalendarQuerySchema, ResourceCalendarSchema } from '../src/operations/resource-calendar-contracts';
import { CrewSchema } from '../src/operations/contracts';
import { RouteOperationsSchema } from '../src/routing/lifecycle-contracts';
import { DeliveryDetail, lifecycleFixture } from './support/route-lifecycle-fixture';

void test('resource calendar bounds accept a complete Rome Month over autumn DST and reject unbounded input', () => {
  const range = { from: '2026-09-27T22:00:00Z', to: '2026-11-08T23:00:00Z' };
  assert.equal(Date.parse(range.to) - Date.parse(range.from), 42 * 86400000 + 3600000);
  assert.equal(ResourceCalendarQuerySchema.safeParse(range).success, true);
  assert.equal(ResourceCalendarQuerySchema.safeParse({ ...range, to: '2026-11-10T23:00:00Z' }).success, false);
  assert.equal(ResourceCalendarQuerySchema.safeParse({ ...range, from: range.to }).success, false);
  assert.equal(ResourceCalendarQuerySchema.safeParse({ ...range, pageSize: '51' }).success, false);
  assert.equal(ResourceCalendarQuerySchema.safeParse({ ...range, busyOnly: 'yes' }).success, false);
  assert.equal(ResourceCalendarQuerySchema.safeParse({ ...range, ignored: true }).success, false);
});

void test('resource calendar keeps exact assignment snapshots, standalone vehicle loading/return bounds and private availability boundaries', async () => {
  const h = await lifecycleFixture();
  try {
    const f = await h.fixture({ count: 1 }); const delivery = f.deliveries[0]; assert.ok(delivery);
    const day = '2026-11-24';
    let current = DeliveryDetail.parse(await h.ok(`/deliveries/${delivery.id}/appointments`, { method: 'POST', body: {
      version: delivery.version, requestId: randomUUID(), startsAt: `${day}T09:00:00Z`, endsAt: `${day}T10:00:00Z`, workLines: f.workLines,
    } }));
    const appointment = current.delivery.appointments[0]; assert.ok(appointment);
    const endpoint = `/deliveries/${delivery.id}/appointments/${appointment.id}`;
    current = DeliveryDetail.parse(await h.ok(`${endpoint}/assign`, { method: 'POST', body: {
      version: current.delivery.version, requestId: randomUUID(), crewIds: [f.crew.id], templateIds: [f.template.id],
      staffing: [{ crewId: f.crew.id, participantIds: [f.participant.id, f.colleague.id] }],
    } }));
    current = DeliveryDetail.parse(await h.ok(`${endpoint}/transport`, { method: 'POST', body: {
      version: current.delivery.version, requestId: randomUUID(), vehicleId: f.vehicle.id,
      reserveFrom: `${day}T08:00:00Z`, reserveTo: `${day}T12:00:00Z`, driver: { kind: 'none' },
    } }));
    for (const [kind, startsAt, endsAt] of [
      ['shift', `${day}T07:00:00Z`, `${day}T18:00:00Z`], ['break', `${day}T12:00:00Z`, `${day}T13:00:00Z`],
      ['absence', `${day}T17:00:00Z`, `${day}T18:00:00Z`],
    ]) await h.ok('/planning/calendar', { method: 'POST', body: {
      requestId: randomUUID(), personId: f.participant.id, kind, startsAt, endsAt, timeZone: 'Europe/Rome',
      sourceReference: 'PRIVATE ROSTER SOURCE', note: 'PRIVATE PERSONAL NOTE', reason: 'DEMO resource calendar coverage',
    } });
    const crew = CrewSchema.parse(await h.ok(`/crews/${f.crew.id}`, { method: 'PATCH', body: {
      version: f.crew.version, name: 'DEMO changed regular roster', classification: f.crew.classification, area: f.crew.area,
      enabled: true, participantIds: [],
    } }));
    assert.equal(crew.people.length, 0);
    const params = new URLSearchParams({ from: `${day}T00:00:00Z`, to: '2026-11-25T00:00:00Z', search: f.participant.name, pageSize: '1' });
    assert.equal((await h.request(`/calendar/resources?${params}`, { cookie: '' })).status, 401);
    assert.equal((await h.request(`/calendar/resources?${params}`, { cookie: f.cookie })).status, 401, 'Crew cookie does not authorize a Backoffice resource directory');
    const reply = await h.request(`/calendar/resources?${params}`);
    assert.equal(reply.status, 200); assert.equal(reply.headers.get('cache-control'), 'private, no-store');
    const response = ResourceCalendarSchema.parse(reply.data);
    const person = response.resources[0]; assert.ok(person);
    assert.equal(person.id, f.participant.id); assert.deepEqual(person.crewNames, []); assert.equal(person.operationalStatus, null);
    const visit = person.events.find((event) => event.type === 'visit'); assert.ok(visit?.type === 'visit');
    assert.equal(visit.appointmentId, appointment.id); assert.equal(visit.deliveryId, delivery.id);
    assert.deepEqual(visit.crewNames, [f.crew.name]); assert.equal(visit.occupiesResource, true);
    assert.equal(visit.confirmationState, 'awaitingCustomerConfirmation');
    assert.deepEqual(person.events.filter(({ type }) => type !== 'visit').map(({ type }) => type), ['shift', 'break', 'absence']);
    assert.equal(JSON.stringify(response).includes('PRIVATE'), false);
    const vehicleParams = new URLSearchParams({ from: `${day}T08:15:00Z`, to: `${day}T08:45:00Z`, kind: 'vehicle', busyOnly: 'true' });
    const vehicles = ResourceCalendarSchema.parse(await h.ok(`/calendar/resources?${vehicleParams}`));
    assert.equal(vehicles.total, 1); assert.equal(vehicles.resources[0]?.operationalStatus, 'available');
    const vehicleVisit = vehicles.resources[0]?.events[0]; assert.ok(vehicleVisit?.type === 'visit');
    assert.equal(vehicleVisit.busyFrom, `${day}T08:00:00.000Z`); assert.equal(vehicleVisit.busyUntil, `${day}T12:00:00.000Z`);
    assert.equal(vehicleVisit.startsAt, `${day}T09:00:00.000Z`);
    await h.ok(`${endpoint}/cancel`, { method: 'POST', body: { version: current.delivery.version, reason: 'DEMO cancelled visit releases its resource projection' } });
    assert.equal(ResourceCalendarSchema.parse(await h.ok(`/calendar/resources?${vehicleParams}`)).total, 0);
    params.set('pageSize', '51'); assert.equal((await h.request(`/calendar/resources?${params}`)).status, 400);
  } finally { await h.close(); }
});

void test('one route hold per resource covers every stop, stays open after estimated return, and releases only after actual return plus buffer', async (context) => {
  const h = await lifecycleFixture();
  try {
    const f = await h.fixture({ count: 2, buffer: 15 }); const published = await h.publish(f);
    const range = { from: new Date(Date.parse(f.draft.departAt) - 3600000).toISOString(), to: new Date(Date.parse(f.draft.departAt) + 86400000).toISOString() };
    const params = new URLSearchParams({ ...range, search: f.participant.name });
    const planned = ResourceCalendarSchema.parse(await h.ok(`/calendar/resources?${params}`));
    const plannedPerson = planned.resources[0]; assert.ok(plannedPerson);
    assert.equal(plannedPerson.events.filter(({ type }) => type === 'route').length, 1);
    assert.equal(plannedPerson.events.filter(({ type }) => type === 'visit').length, 2);
    assert.equal(plannedPerson.events.filter((event) => event.type === 'visit' && event.occupiesResource).length, 0, 'Child appointments do not double count their enclosing route');
    const route = plannedPerson.events.find((event) => event.type === 'route'); assert.ok(route?.type === 'route');
    assert.equal(route.draftId, published.id); assert.notEqual(route.endsAt, null); assert.equal(route.actualReturnAt, null);
    for (const stop of published.stops) await h.confirm(stop.deliveryId, stop.appointmentId);
    let operations = RouteOperationsSchema.parse(await h.ok(`/routes/${published.id}/depart`, { method: 'POST', body: { version: published.version, requestId: randomUUID(), reason: 'DEMO resource occupancy departure' } }));
    const returnAt = operations.review.timeline.returnAt; assert.ok(returnAt);
    context.mock.timers.enable({ apis: ['Date'], now: Date.parse(returnAt) + 60 * 60000 });
    const lateFrom = new Date(Date.parse(returnAt) + 30 * 60000).toISOString();
    const lateTo = new Date(Date.parse(returnAt) + 86400000).toISOString();
    const futureParams = new URLSearchParams({ from: lateFrom, to: lateTo, search: f.participant.name, busyOnly: 'true' });
    const late = ResourceCalendarSchema.parse(await h.ok(`/calendar/resources?${futureParams}`));
    const lateHold = late.resources[0]?.events.find((event) => event.type === 'route'); assert.ok(lateHold?.type === 'route');
    assert.equal(lateHold.endsAt, null); assert.equal(lateHold.returnOverdue, true); assert.equal(lateHold.occupiesUntilActualReturn, true);
    assert.equal(late.resources[0]?.events.filter(({ type }) => type === 'visit').length, 0, 'The hold survives even outside all appointment intervals');
    const actualReturnedAt = new Date(Date.now() - 60000).toISOString();
    operations = RouteOperationsSchema.parse(await h.ok(`/routes/${published.id}/return`, { method: 'POST', body: {
      version: operations.version, requestId: randomUUID(), actualReturnedAt,
    } }));
    assert.equal(operations.status, 'returned');
    const after = ResourceCalendarSchema.parse(await h.ok(`/calendar/resources?${futureParams}`));
    const returned = after.resources[0]?.events.find((event) => event.type === 'route'); assert.ok(returned?.type === 'route');
    assert.equal(returned.actualReturnAt, actualReturnedAt); assert.equal(returned.returnOverdue, false);
    assert.equal(returned.endsAt, new Date(Date.parse(actualReturnedAt) + 15 * 60000).toISOString());
    futureParams.set('from', returned.endsAt ?? '');
    const released = ResourceCalendarSchema.parse(await h.ok(`/calendar/resources?${futureParams}`));
    assert.equal(released.total, 0, 'The exact buffer end is a half-open boundary, not another minute of occupancy');
    context.mock.timers.reset();
  } finally { context.mock.timers.reset(); await h.close(); }
});
