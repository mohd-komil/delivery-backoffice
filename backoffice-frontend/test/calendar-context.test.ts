import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarContextSchema, readCalendarContext, writeCalendarContext, type CalendarContext } from '../src/lib/calendar-context';

const firstOperator = '50000000-0000-4000-8000-000000000001';
const secondOperator = '50000000-0000-4000-8000-000000000002';
const appointmentId = '50000000-0000-4000-8000-000000000003';
const crewId = '50000000-0000-4000-8000-000000000004';
const fallback: CalendarContext = {
  anchor: '2026-11-23', mode: 'month', layout: 'grid', filters: { customerName: '' },
  selectedDay: null, selectedAppointmentId: null, agendaPage: 1, gridScrollLeft: 0, gridScrollTop: 0,
};
class MemoryStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}
function storedKey(storage: MemoryStorage) {
  const key = storage.values.keys().next().value;
  assert.ok(key);
  return key;
}
function writeEnvelope(storage: MemoryStorage, context: unknown, change: Record<string, unknown> = {}) {
  assert.equal(writeCalendarContext(storage, firstOperator, fallback), true);
  storage.setItem(storedKey(storage), JSON.stringify({ version: 1, operatorId: firstOperator, context, ...change }));
}

void test('calendar preferences restore the exact visit, mode, filters, page and grid position for their operator only', () => {
  const storage = new MemoryStorage();
  const context: CalendarContext = {
    anchor: '2026-11-29', mode: 'week', layout: 'agenda',
    filters: { city: 'Catania', province: 'CT', postalCode: '095131', crewId, crewName: 'Catania Uno', customerName: 'Test customer' },
    selectedDay: '2026-11-25', selectedAppointmentId: appointmentId, agendaPage: 4, gridScrollLeft: 231, gridScrollTop: 480,
  };
  assert.equal(writeCalendarContext(storage, firstOperator, context), true);
  assert.deepEqual(readCalendarContext(storage, firstOperator, fallback), context);
  assert.equal(readCalendarContext(storage, secondOperator, fallback), fallback);
  assert.equal(readCalendarContext(storage, undefined, fallback), fallback);
  assert.equal(writeCalendarContext(storage, undefined, context), false);
  const before = storage.values.size;
  assert.equal(writeCalendarContext(storage, '../other-user', context), false);
  assert.equal(storage.values.size, before);
  const envelope: unknown = JSON.parse(storage.getItem(storedKey(storage)) ?? 'null');
  assert.equal(typeof envelope, 'object');
  assert.ok(storedKey(storage).endsWith(firstOperator));
});

void test('resource filters and page restore for the operator without accepting fetched occupancy or unbounded input', () => {
  const storage = new MemoryStorage();
  const context: CalendarContext = { ...fallback, layout: 'resources', resources: { kind: 'vehicle', search: 'DEMO-CT', busyOnly: true, page: 2 } };
  assert.equal(writeCalendarContext(storage, firstOperator, context), true);
  assert.deepEqual(readCalendarContext(storage, firstOperator, fallback), context);
  assert.equal(readCalendarContext(storage, secondOperator, fallback), fallback);
  for (const resources of [
    { kind: 'vehicle', search: 'x'.repeat(201), busyOnly: true, page: 1 },
    { kind: 'person', search: '', busyOnly: true, page: 0 },
    { kind: 'crew', search: '', busyOnly: false, page: 1 },
    { kind: 'person', search: '', busyOnly: false, page: 1, events: [{ note: 'Not a UI preference' }] },
  ]) {
    writeEnvelope(storage, { ...context, resources });
    assert.equal(readCalendarContext(storage, firstOperator, fallback), fallback);
  }
});

void test('Not provided and All geography choices remain distinct, and scroll defaults support an earlier v1 preference', () => {
  const storage = new MemoryStorage();
  const context: CalendarContext = { ...fallback, filters: { customerName: '', city: null, province: undefined, postalCode: null, crewId: null } };
  assert.equal(writeCalendarContext(storage, firstOperator, context), true);
  const restored = readCalendarContext(storage, firstOperator, fallback);
  assert.equal(restored.filters.city, null);
  assert.equal(restored.filters.postalCode, null);
  assert.equal(restored.filters.crewId, null);
  assert.equal(restored.filters.province, undefined);
  assert.equal(Object.hasOwn(restored.filters, 'province'), false);
  writeEnvelope(storage, { anchor: '2026-11-23', mode: 'month', layout: 'grid', filters: { customerName: '' }, selectedDay: null, selectedAppointmentId: null, agendaPage: 1 });
  assert.equal(readCalendarContext(storage, firstOperator, fallback).gridScrollLeft, 0);
  assert.equal(readCalendarContext(storage, firstOperator, fallback).gridScrollTop, 0);
});

void test('impossible dates, unbounded strings, invalid identities, pages, offsets and unknown stored fields fall back safely', () => {
  const storage = new MemoryStorage();
  for (const change of [
    { anchor: '2026-02-30' }, { anchor: '2026-13-01' }, { anchor: '23/11/2026' }, { selectedDay: '2026-04-31' },
    { selectedAppointmentId: 'invalid' }, { mode: 'year' }, { layout: 'map' }, { agendaPage: 0 }, { agendaPage: 100_001 },
    { gridScrollLeft: -1 }, { gridScrollTop: 2.5 }, { gridScrollTop: 10_000_001 },
    { filters: { customerName: 'x'.repeat(251) } }, { filters: { customerName: '', crewId: 'invalid' } },
    { filters: { customerName: '', postalCode: 95131 } }, { filters: { customerName: '', extra: 'untrusted' } },
    { extra: { token: 'must not persist' } },
  ]) {
    writeEnvelope(storage, { ...fallback, ...change });
    assert.equal(readCalendarContext(storage, firstOperator, fallback), fallback);
  }
  writeEnvelope(storage, { ...fallback, anchor: '2028-02-29', selectedDay: '2028-02-29' });
  assert.equal(readCalendarContext(storage, firstOperator, fallback).anchor, '2028-02-29');
  assert.equal(calendarContextSchema.safeParse({ ...fallback, gridScrollTop: NaN }).success, false);
  assert.equal(calendarContextSchema.safeParse({ ...fallback, gridScrollTop: Infinity }).success, false);
});

void test('corrupted, oversized, prototype-bearing and foreign envelopes are never trusted', () => {
  const storage = new MemoryStorage();
  assert.equal(writeCalendarContext(storage, firstOperator, fallback), true);
  const key = storedKey(storage);
  for (const value of ['{bad JSON', 'null', '[]', 'x'.repeat(8193), '{"__proto__":{"polluted":true}}']) {
    storage.setItem(key, value);
    assert.equal(readCalendarContext(storage, firstOperator, fallback), fallback);
  }
  writeEnvelope(storage, fallback, { version: 2 });
  assert.equal(readCalendarContext(storage, firstOperator, fallback), fallback);
  writeEnvelope(storage, fallback, { operatorId: secondOperator });
  assert.equal(readCalendarContext(storage, firstOperator, fallback), fallback);
  writeEnvelope(storage, fallback);
  const envelope = storage.getItem(key); assert.ok(envelope);
  storage.setItem(key, envelope.replace('"context":{', '"context":{"__proto__":{"polluted":true},'));
  assert.equal(readCalendarContext(storage, firstOperator, fallback), fallback);
  assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
});

void test('unavailable storage and separate tabs cannot break calendar work or replace another tab’s live object', () => {
  const blockedRead: Pick<Storage, 'getItem'> = { getItem() { throw new Error('Storage blocked'); } };
  const blockedWrite: Pick<Storage, 'setItem'> = { setItem() { throw new Error('Storage full'); } };
  const blockedMethod: Pick<Storage, 'getItem'> = { get getItem(): Storage['getItem'] { throw new Error('Access blocked'); } };
  assert.equal(readCalendarContext(undefined, firstOperator, fallback), fallback);
  assert.equal(readCalendarContext(null, firstOperator, fallback), fallback);
  assert.equal(readCalendarContext(blockedRead, firstOperator, fallback), fallback);
  assert.equal(readCalendarContext(blockedMethod, firstOperator, fallback), fallback);
  assert.equal(writeCalendarContext(undefined, firstOperator, fallback), false);
  assert.equal(writeCalendarContext(blockedWrite, firstOperator, fallback), false);

  const storage = new MemoryStorage();
  const firstTab = { ...fallback, anchor: '2026-11-24' };
  assert.equal(writeCalendarContext(storage, firstOperator, firstTab), true);
  const secondTab = readCalendarContext(storage, firstOperator, fallback);
  assert.equal(writeCalendarContext(storage, firstOperator, { ...secondTab, layout: 'agenda' }), true);
  assert.equal(firstTab.layout, 'grid', 'Storage helpers do not mutate the active context in another tab');
  assert.equal(readCalendarContext(storage, firstOperator, fallback).layout, 'agenda', 'A new tab restores the most recently saved preference');
  secondTab.filters.customerName = 'Another unsaved tab';
  assert.equal(readCalendarContext(storage, firstOperator, fallback).filters.customerName, '', 'Returned parsed values are detached from storage');
});
