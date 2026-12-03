import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement, useState } from 'react';
import type { DeliveryTab } from '../src/lib/contracts';
import { ApiFixture, deliveryId, domHarness, editInput, user, waitFor } from './refresh-fixtures';

void test('standalone delivery tabs support the keyboard and retain the inline booking draft', async () => {
  const fixture = await domHarness(new ApiFixture());
  try {
    const { DeliveryPanel } = await import('../src/components/delivery-panel');
    function PlanningPage() {
      const [tab, setTab] = useState<DeliveryTab>('visits');
      return createElement(DeliveryPanel, {
        id: deliveryId, user, initialTab: tab, onClose: () => undefined, onChanged: () => undefined,
        page: { backLabel: 'Back to Inbox', onTabChange: setTab, openBooking: true,
          bookingNavigation: { returnToInbox: () => undefined } },
      });
    }
    await fixture.render(createElement(PlanningPage));
    const { document } = fixture.dom.window;
    const visitTab = fixture.container.querySelector('[role="tab"][data-delivery-section="visits"]');
    const issuesTab = fixture.container.querySelector('[role="tab"][data-delivery-section="issues"]');
    assert.ok(visitTab instanceof HTMLButtonElement);
    assert.ok(issuesTab instanceof HTMLButtonElement);
    await waitFor(() => fixture.container.querySelector('#delivery-plan-form form') !== null, 'inline form');
    const form = fixture.container.querySelector('#delivery-plan-form form');
    assert.ok(form instanceof HTMLFormElement);
    const startsAt = form.querySelector('input[data-booking-field="startsAt"]');
    assert.ok(startsAt instanceof HTMLInputElement);
    await editInput(startsAt, '2026-12-04T10:00');
    assert.equal(fixture.container.querySelectorAll('[role="tab"]').length, 5);
    const buttons = Array.from(fixture.container.querySelectorAll('button'));
    assert.equal(buttons.filter((button) => button.textContent?.trim() === 'Book & return').length, 1);
    assert.equal(buttons.some((button) => button.textContent?.trim() === 'Book visit'), false);

    await act(async () => {
      visitTab.focus();
      visitTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    await waitFor(() => document.activeElement === issuesTab, 'focus on the next detail tab');
    assert.equal(visitTab.getAttribute('aria-selected'), 'true', 'Arrow keys move focus before activation');
    await act(async () => { issuesTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    assert.equal(issuesTab.getAttribute('aria-selected'), 'true');
    const visitsPanel = form.closest('[role="tabpanel"]');
    assert.ok(visitsPanel instanceof HTMLElement);
    assert.equal(visitsPanel.hidden, true);

    await act(async () => {
      visitTab.focus();
      visitTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    assert.equal(visitTab.getAttribute('aria-selected'), 'true');
    assert.equal(visitsPanel.hidden, false);
    assert.equal(fixture.container.querySelector('#delivery-plan-form form'), form);
    assert.equal(startsAt.value, '2026-12-04T10:00');
  } finally { await fixture.close(); }
});
