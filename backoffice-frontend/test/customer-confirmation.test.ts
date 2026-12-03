import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { appointmentSchema } from '../src/lib/contracts';
import { ApiFixture, button, click, deliveryId, domHarness, user, waitFor } from './refresh-fixtures';

void test('the visit displays the saved customer confirmation and retains it in cancelled visit history', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const staffedVisit = appointmentSchema.parse({
    id: '88000000-0000-4000-8000-000000000060',
    startsAt: '2026-11-10T08:00:00Z',
    endsAt: '2026-11-10T10:00:00Z',
    status: 'booked',
    cancellationReason: null,
    returnRequestId: null,
    assignments: [{
      id: '88000000-0000-4000-8000-000000000061',
      crewId: '88000000-0000-4000-8000-000000000062',
      crewName: 'DEMO confirmation crew',
      people: [{ id: '88000000-0000-4000-8000-000000000063', name: 'DEMO confirmation worker', external: false }],
      tasks: [],
    }],
    results: [],
  });
  const unstaffedVisit = appointmentSchema.parse({ ...staffedVisit, id: '88000000-0000-4000-8000-000000000064', assignments: [] });
  api.detail.delivery.appointments = [staffedVisit, unstaffedVisit];

  const page = await domHarness(api);
  try {
    const { DeliveryPanel } = await import('../src/components/delivery-panel');
    await page.render(createElement(DeliveryPanel, { id: deliveryId, user, onClose: () => undefined, onChanged: () => undefined }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('.delivery-drawer-content') !== null, 'delivery details');
    await click(button(document, 'Visits & tasks'));

    const unstaffedChoice = document.querySelector(`button[data-appointment-id="${unstaffedVisit.id}"]`);
    const staffedChoice = document.querySelector(`button[data-appointment-id="${staffedVisit.id}"]`);
    assert.ok(unstaffedChoice instanceof HTMLButtonElement);
    assert.ok(staffedChoice instanceof HTMLButtonElement);
    await click(unstaffedChoice);
    assert.equal(document.querySelector('.visit-card [role="region"][aria-label="Customer confirmation"]'), null, 'An unstaffed visit does not offer customer confirmation');
    await click(staffedChoice);
    const section = document.querySelector('.visit-card [role="region"][aria-label="Customer confirmation"]');
    assert.ok(section);
    assert.match(section.textContent ?? '', /Awaiting customer confirmation/);
    const manual = button(section, 'Record confirmation manually');
    assert.equal(manual.getAttribute('aria-expanded'), 'false');
    await click(manual);
    assert.equal(manual.getAttribute('aria-expanded'), 'true');
    assert.match(section.textContent ?? '', /customer has confirmed directly with the delivery office/);
    const action = button(section, 'Record customer confirmation');
    const path = `/deliveries/${deliveryId}/appointments/${staffedVisit.id}/confirm-customer`;
    const response = api.defer(path, 'POST');
    await click(action);
    assert.deepEqual(api.calls.filter((call) => call.method !== 'GET').map((call) => ({ path: call.pathname, body: call.body })), [{ path, body: { version: 1 } }]);
    assert.match(section.textContent ?? '', /Awaiting customer confirmation/);
    assert.doesNotMatch(section.textContent ?? '', /Customer confirmed/);
    assert.equal(action.disabled, true);

    const confirmedVisit = appointmentSchema.parse({
      ...staffedVisit,
      customerConfirmation: { confirmedAt: '2026-11-04T09:15:00Z', confirmedBy: { id: user.id, name: user.name } },
    });
    api.detail.delivery = { ...api.detail.delivery, version: 2, appointments: [confirmedVisit, unstaffedVisit] };
    await act(async () => { response.reply(api.detail); });
    await waitFor(() => section.textContent?.includes('Customer confirmed') === true, 'saved customer confirmation');
    assert.match(section.textContent ?? '', /Recorded by DEMO operator · 04 Nov 2026, 10:15 UTC\+01:00/);
    assert.equal(section.querySelector('button'), null, 'A recorded confirmation has no duplicate action');

    api.detail.delivery = {
      ...api.detail.delivery,
      version: 3,
      appointments: [{ ...confirmedVisit, status: 'cancelled', cancellationReason: 'DEMO cancellation after customer agreed' }, unstaffedVisit],
    };
    await click(button(document, '↻ Refresh'));
    await waitFor(() => !staffedChoice.isConnected && unstaffedChoice.getAttribute('aria-pressed') === 'true', 'cancelled visit removed and another booking selected');
    await click(button(document, 'History'));
    const historical = document.querySelector('.detail-tab-history [role="region"][aria-label="Customer confirmation"]');
    assert.ok(historical);
    assert.match(historical.textContent ?? '', /Customer confirmed.*Recorded by DEMO operator/s);
    assert.equal(historical.querySelector('button'), null);
  } finally { await page.close(); }
});
