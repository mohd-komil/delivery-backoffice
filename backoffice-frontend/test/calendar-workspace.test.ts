import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { appointmentSchema, type CalendarEntry, type DeliveryFocus, type DeliveryTab } from '../src/lib/contracts';
import { readCalendarContext, writeCalendarContext, type CalendarContext } from '../src/lib/calendar-context';
import { en as workspaceText } from '../src/i18n/messages/calendar-workspace';
import { ApiFixture, button, click, deliveryId, domHarness, editInput, settle, user, waitFor } from './refresh-fixtures';

const crewId = '82000000-0000-4000-8000-000000000001';
const secondOperator = '82000000-0000-4000-8000-000000000002';
const initial: CalendarContext = { anchor: '2026-11-03', mode: 'month', layout: 'grid', filters: { customerName: '' },
  selectedDay: null, selectedAppointmentId: null, agendaPage: 1, gridScrollLeft: 0, gridScrollTop: 0 };
type Page = Awaited<ReturnType<typeof domHarness>>;

function fixture(count = 12) {
  const api = new ApiFixture();
  api.calendar = Array.from({ length: count }, (_, index): CalendarEntry => {
    const suffix = String(index + 1).padStart(12, '0');
    const startsAt = new Date(Date.parse('2026-11-03T07:00:00Z') + index * 30 * 60000).toISOString();
    return {
      deliveryId, pickingName: 'DEMO/OUT/CALENDAR-CONTEXT', customerName: 'Giulia Rossi',
      geography: { city: 'Catania', province: 'CT', postalCode: '95131', source: 'odoo' },
      appointment: appointmentSchema.parse({ id: `83000000-0000-4000-8000-${suffix}`, startsAt,
        endsAt: new Date(Date.parse(startsAt) + 20 * 60000).toISOString(), status: 'booked', cancellationReason: null, returnRequestId: null, results: [],
        assignments: [{ id: `84000000-0000-4000-8000-${suffix}`, crewId, crewName: 'Catania Uno',
          people: [{ id: '85000000-0000-4000-8000-000000000001', name: 'Matteo Ferraro', external: false }], tasks: [] }],
      }),
    };
  });
  api.detail.delivery.source.pickingName = 'DEMO/OUT/CALENDAR-CONTEXT';
  api.detail.delivery.source.customer.name = 'Giulia Rossi';
  api.detail.delivery.source.customer.address = 'Private example address never stored as a calendar preference';
  api.detail.delivery.appointments = api.calendar.map(({ appointment }) => appointment);
  api.calendarFilterCatalog = {
    destinations: [{ city: 'Catania', province: 'CT', postalCode: '95131', count: 12 }],
    crews: [{ id: crewId, name: 'Catania Uno', enabled: true }],
  };
  return api;
}
async function ready(page: Page) {
  await waitFor(() => !button(page.container, '↻ Refresh').disabled, 'calendar ready');
}
function month(page: Page) {
  const found = page.container.querySelector('.calendar-month'); assert.ok(found instanceof HTMLElement); return found;
}
function grid(page: Page) {
  const found = page.container.querySelector('.calendar-month-scroll, .calendar-scroll'); assert.ok(found instanceof HTMLElement); return found;
}
function monthVisit(page: Page, appointmentId: string) {
  const found = month(page).querySelector(`button[data-appointment-id="${appointmentId}"]`); assert.ok(found instanceof HTMLButtonElement); return found;
}
function search(page: Page) {
  const found = page.container.querySelector('input[type="search"]'); assert.ok(found instanceof HTMLInputElement); return found;
}
function agendaPagination(page: Page) {
  const found = page.container.querySelector('nav[aria-label="Agenda pagination"]'); assert.ok(found instanceof HTMLElement); return found;
}
async function scrollGrid(page: Page, left: number, top: number) {
  await act(async () => { grid(page).scrollLeft = left; grid(page).scrollTop = top; grid(page).dispatchEvent(new Event('scroll', { bubbles: true })); });
}
function preferences(page: Page) { return readCalendarContext(page.dom.window.localStorage, user.id, initial); }

void test('Calendar restores the selected visit, Month filters and scroll without opening a panel, and keeps the Agenda page through remount', async () => {
  const api = fixture(); const page = await domHarness(api);
  const second = api.calendar[1]; const last = api.calendar[11]; assert.ok(second && last);
  const saved: CalendarContext = { ...initial, filters: { customerName: 'Giulia', city: 'Catania', province: 'CT', postalCode: '95131', crewId, crewName: 'Catania Uno' },
    selectedDay: '2026-11-03', selectedAppointmentId: second.appointment.id, gridScrollLeft: 275, gridScrollTop: 49 };
  const opened: Array<{ id: string; tab: DeliveryTab | undefined; focus: DeliveryFocus | undefined }> = [];
  try {
    const { Calendar } = await import('../src/components/calendar');
    assert.equal(writeCalendarContext(page.dom.window.localStorage, user.id, saved), true);
    const render = () => page.render(createElement(Calendar, { refreshKey: 0, userId: user.id, onOpen: (id, tab, focus) => { opened.push({ id, tab, focus }); } }));
    await render(); await ready(page);
    assert.equal(button(page.container, 'Month').getAttribute('aria-pressed'), 'true');
    assert.equal(search(page).value, 'Giulia');
    assert.equal(grid(page).scrollLeft, 275); assert.equal(grid(page).scrollTop, 49);
    assert.equal(monthVisit(page, second.appointment.id).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(opened, [], 'Restoring preferences must not open the drawer');
    assert.equal(page.container.querySelector('aside'), null, 'Old preferences must not revive the inspector');
    await click(monthVisit(page, second.appointment.id));
    assert.deepEqual(opened, [{ id: deliveryId, tab: 'visits', focus: { appointmentId: second.appointment.id, sourceLineId: null, issueId: null } }]);

    await click(button(page.container, workspaceText.agendaView));
    await click(button(agendaPagination(page), 'Next'));
    assert.ok(agendaPagination(page).textContent?.includes('Page 2 of 2'));
    const lastButton = page.container.querySelector(`.calendar-agenda-region tr[data-appointment-id="${last.appointment.id}"] button`);
    assert.ok(lastButton instanceof HTMLButtonElement); await click(lastButton);
    assert.deepEqual(opened.at(-1), { id: deliveryId, tab: 'visits', focus: { appointmentId: last.appointment.id, sourceLineId: null, issueId: null } });
    assert.equal(opened.length, 2);
    assert.equal(preferences(page).selectedAppointmentId, last.appointment.id);
    assert.equal(preferences(page).agendaPage, 2);
    assert.equal(preferences(page).layout, 'agenda');
    await page.render(createElement('div')); await render(); await ready(page);
    assert.equal(button(page.container, workspaceText.agendaView).getAttribute('aria-pressed'), 'true');
    assert.ok(agendaPagination(page).textContent?.includes('Page 2 of 2'));
    assert.equal(page.container.querySelector(`.calendar-agenda-region tr[data-appointment-id="${last.appointment.id}"] button`)?.getAttribute('aria-pressed'), 'true');
    assert.equal(opened.length, 2);
    assert.equal(search(page).value, 'Giulia');
    await click(button(page.container, workspaceText.gridView));
    assert.equal(grid(page).scrollLeft, 275); assert.equal(grid(page).scrollTop, 49);
    const raw = page.dom.window.localStorage.getItem(page.dom.window.localStorage.key(0) ?? ''); assert.ok(raw);
    assert.equal(raw.includes('Private example address'), false);
    assert.equal(raw.includes('Saved server instructions'), false);
    assert.equal(raw.includes('Matteo Ferraro'), false);
    assert.equal(raw.includes('"appointments"'), false);
  } finally { await page.close(); }
});

void test('Calendar keeps its mounted Month, input, selected visit and scroll while Delivery Details is open', async () => {
  const api = fixture(2); const page = await domHarness(api); const second = api.calendar[1]; assert.ok(second);
  try {
    const { Calendar } = await import('../src/components/calendar');
    assert.equal(writeCalendarContext(page.dom.window.localStorage, user.id, initial), true);
    const render = (active: boolean) => page.render(createElement(Calendar, { refreshKey: 0, userId: user.id, active, onOpen: () => undefined }));
    await render(true); await ready(page);
    await editInput(search(page), 'Giulia Ros');
    await scrollGrid(page, 214, 67);
    const event = monthVisit(page, second.appointment.id); await click(event);
    const originalMonth = month(page); const originalSearch = search(page);
    const reads = api.calls.length;
    await render(false); await settle(); await render(false); await settle();
    assert.equal(api.calls.length, reads, 'Inactive Calendar does not fetch');
    assert.equal(month(page), originalMonth); assert.equal(search(page), originalSearch);
    assert.equal(originalSearch.value, 'Giulia Ros'); assert.equal(grid(page).scrollLeft, 214); assert.equal(grid(page).scrollTop, 67);
    await render(true); await ready(page);
    assert.equal(month(page), originalMonth); assert.equal(search(page), originalSearch);
    assert.equal(monthVisit(page, second.appointment.id), event);
    assert.equal(event.getAttribute('aria-pressed'), 'true');
    assert.equal(search(page).value, 'Giulia Ros'); assert.equal(grid(page).scrollLeft, 214); assert.equal(grid(page).scrollTop, 67);
    assert.equal(preferences(page).selectedAppointmentId, second.appointment.id);
    assert.equal(api.calls.every(({ method }) => method === 'GET'), true);
  } finally { await page.close(); }
});

void test('Calendar persists Week and Day modes with scroll, isolates another operator and clamps an emptied Agenda page permanently', async () => {
  const api = fixture(); const page = await domHarness(api);
  try {
    const { Calendar } = await import('../src/components/calendar');
    assert.equal(writeCalendarContext(page.dom.window.localStorage, user.id, initial), true);
    const render = (operator = user.id) => page.render(createElement(Calendar, { refreshKey: 0, userId: operator, onOpen: () => undefined }));
    await render(); await ready(page);
    for (const mode of ['Week', 'Day'] as const) {
      await click(button(page.container, mode)); await ready(page);
      await scrollGrid(page, 31, 318);
      await page.render(createElement('div')); await render(); await ready(page);
      assert.equal(button(page.container, mode).getAttribute('aria-pressed'), 'true');
      assert.equal(grid(page).scrollLeft, 31); assert.equal(grid(page).scrollTop, 318);
    }
    await click(button(page.container, workspaceText.agendaView));
    await click(button(agendaPagination(page), 'Next'));
    assert.ok(agendaPagination(page).textContent?.includes('Page 2 of 2'));
    api.calendar = api.calendar.slice(0, 2);
    await click(button(page.container, '↻ Refresh')); await ready(page);
    assert.ok(agendaPagination(page).textContent?.includes('Page 1 of 1'));
    assert.equal(preferences(page).agendaPage, 1);
    const more = fixture().calendar; api.calendar = more;
    await click(button(page.container, '↻ Refresh')); await ready(page);
    assert.ok(agendaPagination(page).textContent?.includes('Page 1 of 2'));
    await page.render(createElement('div')); await render(secondOperator); await ready(page);
    assert.equal(button(page.container, 'Month').getAttribute('aria-pressed'), 'true');
    assert.equal(button(page.container, workspaceText.gridView).getAttribute('aria-pressed'), 'true');
    assert.equal(search(page).value, '');
    assert.equal(page.container.querySelector('section[aria-label="Visit preview"]'), null);
  } finally { await page.close(); }
});
