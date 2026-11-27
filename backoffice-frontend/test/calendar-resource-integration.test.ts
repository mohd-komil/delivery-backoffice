import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { readCalendarContext, writeCalendarContext, type CalendarContext } from '../src/lib/calendar-context';
import { resourceCalendarSchema } from '../src/lib/calendar-resources';
import type { DeliveryFocus, DeliveryTab } from '../src/lib/contracts';
import { monthApiFixture, monthParticipantId } from './calendar-month-fixtures';
import { button, click, domHarness, editInput, settle, user, waitFor } from './refresh-fixtures';

const initial: CalendarContext = {
  anchor: '2026-11-03', mode: 'day', layout: 'resources', filters: { customerName: 'A different customer' },
  selectedDay: null, selectedAppointmentId: null, agendaPage: 1, gridScrollLeft: 0, gridScrollTop: 0,
};

void test('resource-only visits open their exact delivery and retain resource context through Refresh and source activation', async () => {
  const api = monthApiFixture();
  api.detail.delivery.appointments = api.calendar.map(({ appointment }) => appointment);
  const visit = api.calendar[0]; assert.ok(visit);
  api.calendar = [];
  const routeId = '86000000-0000-4000-8000-000000000001';
  const page = await domHarness(api);
  const fetchResource = resourceCalendarSchema.parse({
    from: '2026-11-02T23:00:00.000Z', to: '2026-11-03T23:00:00.000Z', asOf: '2026-11-03T12:00:00.000Z',
    page: 1, pageSize: 10, total: 1,
    resources: [{ id: monthParticipantId, kind: 'person', name: 'Saved person name', enabled: true, crewNames: ['Regular crew'], plate: null, operationalStatus: null, events: [
      { id: 'shift-example', type: 'shift', startsAt: '2026-11-03T07:00:00Z', endsAt: '2026-11-03T17:00:00Z' },
      { id: 'break-example', type: 'break', startsAt: '2026-11-03T11:30:00Z', endsAt: '2026-11-03T12:00:00Z' },
      { id: `route:${routeId}`, type: 'route', routeId, draftId: routeId, routeName: 'DEMO route', status: 'returning',
        startsAt: '2026-11-03T06:30:00Z', endsAt: null, plannedReturnAt: '2026-11-03T11:00:00Z', actualReturnAt: null,
        bufferMinutes: 10, returnOverdue: true, occupiesUntilActualReturn: true },
      { id: `visit:${visit.appointment.id}`, type: 'visit', appointmentId: visit.appointment.id, deliveryId: visit.deliveryId,
        pickingName: visit.pickingName, customerName: visit.customerName, crewNames: ['Saved Catania crew'], status: 'booked',
        startsAt: visit.appointment.startsAt, endsAt: visit.appointment.endsAt, busyFrom: visit.appointment.startsAt,
        busyUntil: visit.appointment.endsAt, routeId, occupiesResource: false, confirmationState: 'awaitingCustomerConfirmation' },
    ] }],
  });
  const delegate = globalThis.fetch;
  const resourceCalls: Array<{ query: string; signal: AbortSignal | null }> = [];
  const pendingRefresh: { reply?: (response: Response) => void } = {};
  let deferNext = false;
  globalThis.fetch = async (input, options) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname.replace(/^\/api/, '') !== '/calendar/resources') return delegate(input, options);
    resourceCalls.push({ query: url.search, signal: options?.signal ?? null });
    if (deferNext) { deferNext = false; return new Promise<Response>((resolve) => { pendingRefresh.reply = resolve; }); }
    return Response.json(fetchResource);
  };
  const opened: Array<{ id: string; tab: DeliveryTab | undefined; focus: DeliveryFocus | undefined }> = [];
  const routes: string[] = [];
  try {
    const { Calendar } = await import('../src/components/calendar');
    assert.equal(writeCalendarContext(page.dom.window.localStorage, user.id, initial), true);
    const render = (active: boolean) => page.render(createElement(Calendar, { userId: user.id, refreshKey: 0, active,
      onOpen: (id, tab, focus) => opened.push({ id, tab, focus }), onOpenRoute: (id) => routes.push(id) }));
    await render(true);
    await waitFor(() => page.container.querySelector('[data-resource-id]') !== null, 'resource row');
    assert.equal(button(page.container, 'Resources').getAttribute('aria-pressed'), 'true');
    assert.equal(page.container.querySelector('[aria-label="Filter appointments"]'), null, 'Geographical filters do not silently limit resource visits');
    assert.ok(page.container.textContent?.includes('Return overdue'));
    const visitButton = page.container.querySelector('[data-resource-event-type="visit"] button');
    assert.ok(visitButton instanceof HTMLButtonElement); await waitFor(() => !visitButton.disabled, 'resource visit action');
    await click(visitButton);
    assert.deepEqual(opened, [{ id: visit.deliveryId, tab: 'visits', focus: { appointmentId: visit.appointment.id, sourceLineId: null, issueId: null } }]);
    assert.equal(page.container.querySelector('section[aria-label="Visit preview"]'), null);
    const routeButton = page.container.querySelector('button[aria-label="Open route"]'); assert.ok(routeButton instanceof HTMLButtonElement);
    await click(routeButton); assert.deepEqual(routes, [routeId]);

    const search = page.container.querySelector('input[type="search"]'); assert.ok(search instanceof HTMLInputElement);
    await editInput(search, 'Unsubmitted resource search');
    const row = page.container.querySelector('[data-resource-id]'); assert.ok(row);
    deferNext = true; await click(button(page.container, '↻ Refresh'));
    await waitFor(() => pendingRefresh.reply !== undefined, 'pending resource refresh');
    assert.equal(page.container.querySelector('[data-resource-id]'), row);
    assert.equal(search.value, 'Unsubmitted resource search');
    assert.ok(pendingRefresh.reply);
    pendingRefresh.reply(Response.json(fetchResource));
    await settle();

    await render(false); const readCount = resourceCalls.length; await settle(); await render(false); await settle();
    assert.equal(resourceCalls.length, readCount, 'Hidden resource calendar does not read');
    await render(true);
    await waitFor(() => resourceCalls.length > readCount, 'source return revalidation');
    assert.equal(page.container.querySelector('[data-resource-id]'), row);
    assert.equal(search.value, 'Unsubmitted resource search');
    assert.equal(readCalendarContext(page.dom.window.localStorage, user.id, initial).layout, 'resources');
    assert.equal(api.calls.every(({ method }) => method === 'GET'), true);
  } finally { await page.close(); }
});
