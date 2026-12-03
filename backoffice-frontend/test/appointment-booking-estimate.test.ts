import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { z } from 'zod';
import { workLineSchema } from '../src/lib/contracts';
import { ApiFixture, button, click, domHarness, editInput } from './refresh-fixtures';

const submittedBooking = z.object({
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  workLines: z.array(workLineSchema),
});

void test('the complete-work estimate fills an overnight end only on request and keeps the end editable for a partial visit', async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  try {
    const { AppointmentBookingForm } = await import('../src/components/appointment-booking-form');
    const commands: Array<{ path: string; body: unknown }> = [];
    const render = (minutes: number) => page.render(createElement(AppointmentBookingForm, {
      delivery: api.detail.delivery,
      lineServices: api.detail.lineServices,
      remainingWorkEstimate: { minutes, sourceMinutes: null, basis: 'local_operation_rates' },
      command: async (path, body) => {
        commands.push({ path, body });
        return 2;
      },
    }));
    await render(90);
    const form = button(page.container, 'Book appointment').closest('form');
    assert.ok(form instanceof HTMLFormElement);
    const startsAt = form.querySelector('input[data-booking-field="startsAt"]');
    function endInput() {
      const input = form?.querySelector('input[data-booking-field="endsAt"]');
      assert.ok(input instanceof HTMLInputElement);
      return input;
    }
    const deliveryQuantity = form.querySelector('tr[data-work-line="10"] input[aria-label^="Delivery ·"]');
    assert.ok(startsAt instanceof HTMLInputElement && deliveryQuantity instanceof HTMLInputElement);
    const applyLabel = 'Use estimate for end time';
    const estimateCanBeApplied = () => Array.from(form.querySelectorAll('button'))
      .some((candidate) => candidate.textContent?.trim() === applyLabel && !candidate.disabled);

    assert.match(form.textContent ?? '', /Estimated work time: ≈ 90 min/);
    assert.equal(estimateCanBeApplied(), false);
    await editInput(startsAt, '2026-12-03T23:30');
    assert.equal(endInput().value, '', 'Choosing a start does not fill the end automatically');
    const apply = button(form, applyLabel);
    assert.equal(apply.type, 'button');
    await click(apply);
    assert.equal(endInput().value, '2026-12-04T01:00');
    assert.match(form.textContent ?? '', /End time set from the estimate\. You can edit it\./);

    await render(120);
    assert.equal(endInput().value, '2026-12-04T01:00', 'An updated estimate keeps the entered end time');
    assert.match(form.textContent ?? '', /The start time or estimate changed\. Review the end time\./);
    await editInput(startsAt, '2026-12-03T23:40');
    assert.equal(endInput().value, '2026-12-04T01:00');
    await editInput(deliveryQuantity, '0.5');
    assert.match(form.textContent ?? '', /Estimate for all remaining work: ≈ 120 min/);
    assert.equal(estimateCanBeApplied(), false);
    assert.equal(endInput().value, '2026-12-04T01:00');
    await editInput(endInput(), '2026-12-04T00:50');
    assert.equal(commands.length, 0, 'Working with an estimate does not book the visit');

    await click(button(form, 'Book appointment'));
    assert.equal(commands.length, 1);
    const submitted = commands[0];
    assert.ok(submitted);
    assert.equal(submitted.path, '/appointments');
    assert.deepEqual(submittedBooking.parse(submitted.body), {
      startsAt: '2026-12-03T22:40:00.000Z',
      endsAt: '2026-12-03T23:50:00.000Z',
      workLines: [{ sourceLineId: 10, deliveryMilli: 500, installationMilli: 0, collectionMilli: 0 }],
    });
  } finally { await page.close(); }
});
