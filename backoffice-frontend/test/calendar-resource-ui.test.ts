import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement, useCallback, useState } from 'react';
import { resourceCalendarPreferencesSchema, type ResourceCalendarPreferences, type ResourceCalendarVisit } from '../src/lib/calendar-resources';
import { calendarPeriodDays, calendarPeriodRange } from '../src/lib/calendar-period';
import { ApiFixture, button, click, domHarness, editInput, settle, waitFor } from './refresh-fixtures';
import { resourceData, resourceDay, resourceFrom, resourcePersonId, resourceRoute, resourceRouteId, resourceRow, resourceTo, resourceVisit, resourceVisitId } from './calendar-resources-fixtures';

const props = { from: resourceFrom, to: resourceTo, days: [resourceDay], mode: 'month' as const, refreshKey: 0, onOpenVisit: () => undefined };

void test('Month resource day opens exact shifts, breaks and saved visit team; route and visit use their original identities', async () => {
  const api = new ApiFixture(); const initial = api.defer('/calendar/resources'); const page = await domHarness(api);
  const visits: ResourceCalendarVisit[] = []; const routes: string[] = [];
  try {
    const { CalendarResourceView } = await import('../src/components/calendar-resource-view');
    await page.render(createElement(CalendarResourceView, { ...props, onOpenVisit: (visit) => visits.push(visit), onOpenRoute: (id) => routes.push(id) }));
    await waitFor(() => initial.called, 'resource GET'); await act(async () => { initial.reply(resourceData()); });
    await waitFor(() => page.container.textContent?.includes('Synthetic Matteo') === true, 'resource row');
    const inspect = page.container.querySelector('button[aria-label="Inspect Synthetic Matteo on 18 Nov"]'); assert.ok(inspect instanceof HTMLButtonElement);
    await click(inspect);
    const details = page.container.querySelector('section[aria-label="Synthetic Matteo · 18 November 2026"]'); assert.ok(details);
    assert.equal(page.dom.window.document.activeElement, details.querySelector('h3'), 'The opened day is announced through its focused heading');
    assert.match(details.textContent ?? '', /Saved visit team/); assert.match(details.textContent ?? '', /Break/); assert.match(details.textContent ?? '', /Return overdue/);
    assert.equal(details.querySelector('[data-resource-event-type="shift"] button'), null, 'Read-only shift details do not pretend to be an action');
    const visit = details.querySelector('[data-resource-event-type="visit"] button'); assert.ok(visit instanceof HTMLButtonElement); await click(visit);
    assert.deepEqual(visits, [resourceVisit()]);
    const route = details.querySelector('[data-resource-event-type="route"] button'); assert.ok(route instanceof HTMLButtonElement); await click(route);
    assert.deepEqual(routes, [resourceRouteId]);
    const scroll = page.container.querySelector('.calendar-resource-board'); assert.ok(scroll instanceof HTMLElement); scroll.scrollLeft = 430;
    await click(button(details, '×'));
    assert.equal(page.dom.window.document.activeElement, inspect, 'Closing restores keyboard focus to the connected initiating day');
    assert.equal(scroll.scrollLeft, 430, 'Closing details preserves the resource view position');
    assert.equal(api.calls.some(({ method }) => method !== 'GET'), false);
  } finally { await page.close(); }
});

void test('a published route is a planned reservation and is not described as already awaiting return', async () => {
  const api = new ApiFixture(); const initial = api.defer('/calendar/resources'); const page = await domHarness(api);
  try {
    const { CalendarResourceView } = await import('../src/components/calendar-resource-view');
    await page.render(createElement(CalendarResourceView, props)); await waitFor(() => initial.called, 'published route GET');
    await act(async () => { initial.reply(resourceData([resourceRow([resourceRoute({ status: 'published', endsAt: '2026-11-18T13:15:00Z', returnOverdue: false, occupiesUntilActualReturn: false })])])); });
    await waitFor(() => page.container.textContent?.includes('Synthetic Matteo') === true, 'published route row');
    const inspect = page.container.querySelector('button[aria-label="Inspect Synthetic Matteo on 18 Nov"]'); assert.ok(inspect instanceof HTMLButtonElement); await click(inspect);
    const details = page.container.querySelector('section[aria-label="Synthetic Matteo · 18 November 2026"]'); assert.ok(details);
    assert.match(details.textContent ?? '', /Planned reservation/); assert.equal(details.textContent?.includes('Awaiting actual return'), false);
    const route = details.querySelector('[data-resource-event-type="route"] button'); assert.ok(route instanceof HTMLButtonElement); assert.equal(route.disabled, true, 'No route callback is an unavailable action, not a noop');
  } finally { await page.close(); }
});

void test('Refresh keeps search draft, selected day and scroll through failure and Retry', async () => {
  const api = new ApiFixture(); const initial = api.defer('/calendar/resources'); const page = await domHarness(api);
  try {
    const { CalendarResourceView } = await import('../src/components/calendar-resource-view');
    const render = (refreshKey: number) => page.render(createElement(CalendarResourceView, { ...props, refreshKey }));
    await render(0); await waitFor(() => initial.called, 'initial resource GET'); await act(async () => { initial.reply(resourceData()); });
    const inspect = page.container.querySelector('button[aria-label="Inspect Synthetic Matteo on 18 Nov"]'); assert.ok(inspect instanceof HTMLButtonElement); await click(inspect);
    const search = page.container.querySelector('input[type="search"]'); assert.ok(search instanceof HTMLInputElement); await editInput(search, 'Unsaved search text');
    const scroll = page.container.querySelector('.calendar-resource-board'); assert.ok(scroll instanceof HTMLElement); scroll.scrollLeft = 417; scroll.scrollTop = 250;
    const failed = api.defer('/calendar/resources'); await render(1); await waitFor(() => failed.called, 'resource Refresh');
    assert.equal(page.container.querySelector('.calendar-resource-board'), scroll);
    assert.match(page.container.textContent ?? '', /Synthetic Matteo · 18 November 2026/);
    await act(async () => { failed.reply({ message: 'Temporary occupancy failure' }, 503); });
    await waitFor(() => page.container.textContent?.includes('Temporary occupancy failure') === true, 'resource error');
    assert.equal(search.value, 'Unsaved search text'); assert.equal(scroll.scrollLeft, 417); assert.equal(scroll.scrollTop, 250);
    const retry = api.defer('/calendar/resources'); await click(button(page.container, 'Retry')); await waitFor(() => retry.called, 'retry GET'); await act(async () => { retry.reply(resourceData()); });
    await waitFor(() => !page.container.textContent?.includes('Temporary occupancy failure'), 'successful retry');
    assert.equal(page.container.querySelector('.calendar-resource-board'), scroll); assert.equal(search.value, 'Unsaved search text');
    assert.equal(scroll.scrollLeft, 417); assert.equal(scroll.scrollTop, 250);
  } finally { await page.close(); }
});

void test('inactive resource view cancels old requests and does not let a stale person response replace vehicles', async () => {
  const api = new ApiFixture(); const people = api.defer('/calendar/resources'); const page = await domHarness(api);
  try {
    const { CalendarResourceView } = await import('../src/components/calendar-resource-view');
    await page.render(createElement(CalendarResourceView, { ...props, active: false })); await settle(); assert.equal(api.calls.length, 0);
    await page.render(createElement(CalendarResourceView, props)); await waitFor(() => people.called, 'people GET');
    const vehicles = api.defer('/calendar/resources'); await click(button(page.container, 'Vehicles')); await waitFor(() => vehicles.called, 'vehicle GET');
    const vehicle = { ...resourceRow([]), kind: 'vehicle' as const, name: 'Synthetic delivery van', plate: 'DEMO-CT-01', operationalStatus: 'maintenance' as const };
    await act(async () => { vehicles.reply(resourceData([vehicle])); }); await waitFor(() => page.container.textContent?.includes('Synthetic delivery van') === true, 'vehicle response');
    await act(async () => { people.reply(resourceData()); }); await settle();
    assert.equal(page.container.textContent?.includes('Synthetic Matteo'), false); assert.match(page.container.textContent ?? '', /Maintenance/);
    assert.equal(api.calls[0]?.signal?.aborted, true);
  } finally { await page.close(); }
});

void test('server page clamp is persisted and cannot resurrect an old page after later Refresh', async () => {
  const api = new ApiFixture(); const initial = api.defer('/calendar/resources'); const clamped = api.defer('/calendar/resources'); const page = await domHarness(api);
  let remembered = resourceCalendarPreferencesSchema.parse({ kind: 'person', search: '', busyOnly: false, page: 4 });
  try {
    const { CalendarResourceView } = await import('../src/components/calendar-resource-view');
    function Fixture({ refreshKey }: { refreshKey: number }) {
      const [preferences, setPreferences] = useState(remembered);
      const changed = useCallback((next: ResourceCalendarPreferences) => { remembered = next; setPreferences(next); }, []);
      return createElement(CalendarResourceView, { ...props, refreshKey, preferences, onPreferencesChange: changed });
    }
    await page.render(createElement(Fixture, { refreshKey: 0 })); await waitFor(() => initial.called, 'page four GET');
    assert.equal(new URLSearchParams(api.calls[0]?.search).get('page'), '4');
    await act(async () => { initial.reply(resourceData()); }); await waitFor(() => clamped.called, 'clamped page one GET'); await act(async () => { clamped.reply(resourceData()); });
    await waitFor(() => remembered.page === 1, 'persisted page one');
    const refreshed = api.defer('/calendar/resources'); await page.render(createElement(Fixture, { refreshKey: 1 })); await waitFor(() => refreshed.called, 'later GET');
    const last = api.calls.at(-1); assert.ok(last); assert.equal(new URLSearchParams(last.search).get('page'), '1');
    await act(async () => { refreshed.reply({ ...resourceData(), total: 31 }); }); await settle(); assert.equal(remembered.page, 1);
  } finally { await page.close(); }
});

void test('Month positioning follows explicit date intent, preserves Refresh/visit scroll and defers hidden-view measurements', async () => {
  const page = await domHarness(new ApiFixture());
  const prototype = page.dom.window.HTMLElement.prototype;
  const priorLeft = Object.getOwnPropertyDescriptor(prototype, 'offsetLeft'); const priorWidth = Object.getOwnPropertyDescriptor(prototype, 'offsetWidth');
  Object.defineProperty(prototype, 'offsetLeft', { configurable: true, get: function(this: HTMLElement) { return this.getAttribute('data-resource-column-day') === resourceDay ? 1510 : this.getAttribute('data-resource-column-day') === '2026-11-19' ? 1606 : 0; } });
  Object.defineProperty(prototype, 'offsetWidth', { configurable: true, get: function(this: HTMLElement) { return this.tagName === 'TH' ? 180 : 0; } });
  try {
    const { CalendarResourceBoard } = await import('../src/components/calendar-resource-board');
    const days = calendarPeriodDays(resourceDay, 'month'); const range = calendarPeriodRange(days);
    const data = { ...resourceData(), ...range };
    const render = (focusDay: string, stamp: string, active = true, selectedAppointmentId?: string) => page.render(createElement(CalendarResourceBoard, { data: { ...data, asOf: stamp }, days, mode: 'month', focusDay, active, selectedAppointmentId, loading: false, onPageChange: () => undefined, onInspectDay: () => undefined, onOpenVisit: () => undefined }));
    await render(resourceDay, '2026-11-18T14:00:00Z');
    const scroll = page.container.querySelector('.calendar-resource-board'); assert.ok(scroll instanceof HTMLElement); assert.equal(scroll.scrollLeft, 1306);
    scroll.scrollLeft = 417; await render(resourceDay, '2026-11-18T14:01:00Z', true, resourceVisitId); assert.equal(scroll.scrollLeft, 417);
    await render('2026-11-19', '2026-11-18T14:01:00Z', false, resourceVisitId); assert.equal(scroll.scrollLeft, 417, 'Hidden views do not measure or mark the new anchor as positioned');
    await render('2026-11-19', '2026-11-18T14:01:00Z', true, resourceVisitId); assert.equal(scroll.scrollLeft, 1402, 'An explicit date change repositions when the view becomes active');
    assert.ok(page.container.querySelector(`[data-resource-id="${resourcePersonId}"]`));
  } finally {
    if (priorLeft) Object.defineProperty(prototype, 'offsetLeft', priorLeft); else Reflect.deleteProperty(prototype, 'offsetLeft');
    if (priorWidth) Object.defineProperty(prototype, 'offsetWidth', priorWidth); else Reflect.deleteProperty(prototype, 'offsetWidth');
    await page.close();
  }
});
