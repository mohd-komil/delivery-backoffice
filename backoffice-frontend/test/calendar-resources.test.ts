import assert from 'node:assert/strict';
import test from 'node:test';
import { resourceCalendarPreferencesSchema, resourceCalendarQuery, resourceCalendarSchema, resourceDaySummary, resourceEventsOnDay, resourceIntervalOnDay } from '../src/lib/calendar-resources';
import { resourceData, resourceDay, resourceFrom, resourceRoute, resourceRow, resourceTo, resourceVisit } from './calendar-resources-fixtures';

void test('resource response validates private boundary and exact appointment fields without accepting extra availability notes', () => {
  assert.equal(resourceCalendarSchema.safeParse(resourceData()).success, true);
  const data = resourceData();
  assert.equal(resourceCalendarSchema.safeParse({ ...data, resources: [{ ...resourceRow(), events: [{ id: 'shift', type: 'shift', startsAt: resourceFrom, endsAt: resourceTo, note: 'Private personnel note' }] }] }).success, false);
  assert.equal(resourceCalendarSchema.safeParse({ ...data, resources: [{ ...resourceRow(), events: [{ ...resourceVisit(), appointmentId: 'not-an-appointment' }] }] }).success, false);
});

void test('resource preferences are bounded and query values are encoded with the fixed ten-row size', () => {
  assert.equal(resourceCalendarPreferencesSchema.safeParse({ kind: 'person', search: '', busyOnly: false, page: 0 }).success, false);
  assert.equal(resourceCalendarPreferencesSchema.safeParse({ kind: 'vehicle', search: 'x'.repeat(201), busyOnly: false, page: 1 }).success, false);
  const query = new URLSearchParams(resourceCalendarQuery(resourceFrom, resourceTo, { kind: 'vehicle', search: ' Team & plate + ', busyOnly: true, page: 2 }));
  assert.equal(query.get('pageSize'), '10'); assert.equal(query.get('page'), '2'); assert.equal(query.get('search'), 'Team & plate +'); assert.equal(query.get('busyOnly'), 'true');
});

void test('overdue route stays reserved after its estimated return and child visits are not counted twice', () => {
  const row = resourceRow([resourceRoute(), resourceVisit()]);
  const summary = resourceDaySummary(row, resourceDay);
  assert.equal(summary.reservedMinutes, 16 * 60, '08:00 Rome departure to the end of the day stays reserved');
  assert.equal(summary.visitCount, 1); assert.equal(summary.awaitingReturn, true); assert.equal(summary.overdueReturn, true);
  assert.equal(resourceDaySummary(row, '2026-11-19').reservedMinutes, 24 * 60, 'The following day is not silently freed');
});

void test('actual return plus server buffer and overlapping standalone intervals are combined once', () => {
  const returned = resourceRoute({ status: 'returned', actualReturnAt: '2026-11-18T12:00:00Z', endsAt: '2026-11-18T12:15:00Z', occupiesUntilActualReturn: false, returnOverdue: false });
  const row = resourceRow([returned, resourceVisit(), resourceVisit({ id: 'standalone:two', routeId: null, occupiesResource: true,
    startsAt: '2026-11-18T12:00:00Z', endsAt: '2026-11-18T13:00:00Z', busyFrom: '2026-11-18T12:00:00Z', busyUntil: '2026-11-18T13:30:00Z' })]);
  const summary = resourceDaySummary(row, resourceDay);
  assert.equal(summary.reservedMinutes, 390, '07:00Z–13:30Z is one six-and-a-half-hour union');
  assert.equal(summary.awaitingReturn, false);
  assert.equal(resourceDaySummary(row, '2026-11-19').reservedMinutes, 0);
});

void test('shifts and breaks do not create vehicle or person booking hours, and missing shifts remain unknown', () => {
  const onlyAvailability = resourceRow().events.filter((event) => event.type === 'shift' || event.type === 'break');
  const summary = resourceDaySummary(resourceRow(onlyAvailability), resourceDay);
  assert.equal(summary.reservedMinutes, 0); assert.equal(summary.hasShift, true); assert.equal(summary.breakCount, 1);
  assert.equal(resourceDaySummary(resourceRow([]), resourceDay).hasShift, false);
});

void test('midnight ends do not spill into the next day; vehicle reservation extensions remain inspectable', () => {
  assert.equal(resourceIntervalOnDay('2026-11-17T20:00:00Z', resourceFrom, resourceDay), null);
  const extended = resourceVisit({ occupiesResource: true, routeId: null, startsAt: '2026-11-19T08:00:00Z', endsAt: '2026-11-19T09:00:00Z', busyFrom: '2026-11-18T22:00:00Z', busyUntil: '2026-11-19T10:00:00Z' });
  assert.equal(resourceEventsOnDay([extended], resourceDay).length, 1);
  assert.equal(resourceDaySummary(resourceRow([extended]), resourceDay).reservedMinutes, 60);
});

void test('Rome daylight-saving days use real elapsed minutes for summaries and lane geometry', () => {
  const autumn = resourceIntervalOnDay('2026-10-24T22:00:00Z', '2026-10-25T23:00:00Z', '2026-10-25');
  assert.ok(autumn); assert.equal((autumn.end - autumn.start) / 60000, 1500); assert.equal(autumn.width, 100);
  const spring = resourceIntervalOnDay('2026-03-28T23:00:00Z', '2026-03-29T22:00:00Z', '2026-03-29');
  assert.ok(spring); assert.equal((spring.end - spring.start) / 60000, 1380); assert.equal(spring.width, 100);
});
