import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { deliveryListSchema, type DeliveryList } from '../src/lib/contracts';
import { deliveryPageHref, readDeliveryPage, type DeliveryPageLocation } from '../src/lib/delivery-page-navigation';
import { canOpenInboxPlan, nextInboxPicking } from '../src/lib/inbox-planning-sequence';
import { ApiFixture, button, click, deliveryId, detailFixture, domHarness, editInput, hasToast, listFixture, waitFor } from './refresh-fixtures';

const issueId = '50000000-0000-4000-8000-000000000003';
const appointmentId = '50000000-0000-4000-8000-000000000004';
const resultId = '50000000-0000-4000-8000-000000000005';

function readLink(href: string) {
  const url = new URL(href, 'http://backoffice.test');
  return readDeliveryPage((key) => url.searchParams.get(key));
}

void test('a delivery link round-trips the exact focus and booking intent across tabs', () => {
  const location: DeliveryPageLocation = { id: deliveryId, tab: 'files', openBooking: true,
    focus: { issueId, appointmentId, resultId, sourceLineId: 19 } };
  const href = deliveryPageHref(location, 'section=decisions&view=inbox&plan=0&line=33');
  assert.deepEqual(readLink(href), location);
  assert.equal(deliveryPageHref(null, new URL(href, 'http://backoffice.test').search), '/?section=decisions&view=inbox');

  const nearby: DeliveryPageLocation = { id: deliveryId, tab: 'overview', openNearbyWork: true };
  const nearbyHref = deliveryPageHref(nearby, 'view=inbox');
  const nearbyUrl = new URL(nearbyHref, 'http://backoffice.test');
  assert.equal(nearbyUrl.searchParams.get('nearby'), '1');
  assert.deepEqual(readLink(nearbyHref), { ...nearby, focus: undefined, openBooking: false });
  assert.equal(deliveryPageHref(null, nearbyUrl.search), '/?view=inbox');
});

void test('delivery links reject untrusted identities and ignore invalid focus or tabs', () => {
  assert.equal(readLink('/?delivery=https%3A%2F%2Fexample.test&detailTab=history'), null);
  assert.deepEqual(readLink(`/?delivery=${deliveryId}&detailTab=arbitrary&issue=bad&line=-4&plan=yes&nearby=yes`), {
    id: deliveryId, tab: 'overview', focus: undefined, openBooking: false,
  });
  assert.deepEqual(readLink(`/?delivery=${deliveryId}&detailTab=history&nearby=1`), {
    id: deliveryId, tab: 'history', focus: undefined, openBooking: false,
  });
  assert.equal(readDeliveryPage(() => [deliveryId]), null);
});

function item(id: string, status: 'inbox' | 'planned' = 'inbox') {
  const base = listFixture().items[0];
  assert.ok(base);
  return deliveryListSchema.shape.items.element.parse({ ...base, id,
    source: { ...base.source, pickingName: `DEMO/${id.slice(-2)}` },
    planning: { status, activeVisits: [], remainingWorkEstimate: { minutes: null, sourceMinutes: null, basis: 'unknown' } },
  });
}

function page(number: number, items: DeliveryList['items'], total: number, pageSize = 2): DeliveryList {
  return { ...listFixture(), items, total, page: number, pageSize };
}

void test('Book and next crosses a page boundary and re-finds an anchor shifted after booking', async () => {
  const preceding = item(issueId, 'planned');
  const first = item(deliveryId);
  const second = item(appointmentId);
  const third = item(resultId);
  const original = new Map([[1, page(1, [preceding, first], 4)], [2, page(2, [second, third], 4)]]);
  const afterFirstSave = new Map([[1, page(1, [preceding, second], 3)], [2, page(2, [third], 3)]]);
  function read(pages: Map<number, DeliveryList>) {
    return (number: number) => {
      const result = pages.get(number);
      assert.ok(result, `Unexpected request for page ${number}`);
      return Promise.resolve(result);
    };
  }
  assert.deepEqual(await nextInboxPicking(first.id, 1, read(original), () => Promise.resolve(true)),
    { kind: 'found', next: { id: second.id, picking: 'DEMO/04', page: 2 } });
  assert.deepEqual(await nextInboxPicking(second.id, 2, read(afterFirstSave), () => Promise.resolve(true)),
    { kind: 'found', next: { id: third.id, picking: 'DEMO/05', page: 2 } });
});

void test('Book and next only presents a still-plannable candidate after the current Picking', async () => {
  const earlier = item(issueId);
  const current = item(deliveryId);
  const notBookable = item(appointmentId);
  const alreadyPlanned = item(resultId, 'planned');
  const checked: string[] = [];
  const result = await nextInboxPicking(current.id, 1, () => Promise.resolve(page(1, [earlier, current, notBookable, alreadyPlanned], 4, 4)),
    (id) => { checked.push(id); return Promise.resolve(false); });
  assert.deepEqual(result, { kind: 'none', reason: 'end' });
  assert.deepEqual(checked, [notBookable.id]);
  assert.equal(canOpenInboxPlan(alreadyPlanned), false);
});

void test('Book and next distinguishes a missing anchor from exhausting the checked window', async () => {
  const first = item(deliveryId);
  const later = [item(issueId), item(appointmentId), item(resultId),
    item('50000000-0000-4000-8000-000000000006'), item('50000000-0000-4000-8000-000000000007')];
  const checks: string[] = [];
  const cannotBook = (id: string) => { checks.push(id); return Promise.resolve(false); };
  const result = await nextInboxPicking(first.id, 1, () => Promise.resolve(page(1, [first, ...later], 6, 10)), cannotBook);
  assert.deepEqual(result, { kind: 'none', reason: 'checked-window' });
  assert.deepEqual(checks, later.slice(0, 4).map(({ id }) => id));
  assert.deepEqual(await nextInboxPicking(first.id, 2,
    (number) => Promise.resolve(page(number, later, 5, 10)),
    () => { throw new Error('A missing anchor must not suggest a different Picking.'); }),
  { kind: 'none', reason: 'anchor-missing' });
});

void test('Book and next reports the end when exactly four detail checks cover the remaining rows', async () => {
  const first = item(deliveryId);
  const remaining = [item(issueId), item(appointmentId), item(resultId), item('50000000-0000-4000-8000-000000000006')];
  const result = await nextInboxPicking(first.id, 1,
    () => Promise.resolve(page(1, [first, ...remaining], 5, 10)), () => Promise.resolve(false));
  assert.deepEqual(result, { kind: 'none', reason: 'end' });
});

void test('Retry keeps the form and Book & next reports the actual saved Picking and time', async () => {
  const api = new ApiFixture();
  const first = item(deliveryId);
  const second = item(appointmentId);
  api.list = page(1, [first, second], 2, 10);
  api.detail.delivery.source.pickingName = first.source.pickingName;
  const mounted = await domHarness(api);
  const window = mounted.dom.window;
  window.scrollTo = () => undefined;
  try {
    const { Backoffice } = await import('../src/components/backoffice');
    await mounted.render(createElement(Backoffice));
    const plan = mounted.container.querySelector('a[aria-label="Plan visit for DEMO/01"]');
    assert.ok(plan instanceof window.HTMLAnchorElement);

    const initial = api.defer('/deliveries', 'GET', '?view=inbox&page=1');
    await act(async () => { plan.click(); });
    await waitFor(() => initial.called && mounted.container.querySelector('#delivery-plan-form form') !== null, 'initial candidate check');
    const form = mounted.container.querySelector('#delivery-plan-form form');
    assert.ok(form instanceof window.HTMLFormElement);
    const startsAt = form.querySelector('input[type="datetime-local"][data-booking-field="startsAt"]');
    const endsAt = form.querySelector('input[type="datetime-local"][data-booking-field="endsAt"]');
    assert.ok(startsAt instanceof window.HTMLInputElement);
    assert.ok(endsAt instanceof window.HTMLInputElement);
    await editInput(startsAt, '2026-12-03T10:00');
    await editInput(endsAt, '2026-12-03T11:00');
    const checkText = () => Array.from(form.querySelectorAll('[role="status"]'), (entry) => entry.textContent).join(' ');
    assert.match(checkText(), /Checking for the next Picking/);
    assert.equal(Array.from(form.querySelectorAll('button')).some((entry) => entry.textContent === 'Book & next'), false);

    await act(async () => { initial.reply({ message: 'Temporary test failure' }, 503); });
    assert.match(checkText(), /Could not check the next Picking/);
    const retry = button(form, 'Retry next Picking check');
    assert.equal(retry.type, 'button');
    const secondCheck = api.defer('/deliveries', 'GET', '?view=inbox&page=1');
    const eligibleDetail = api.defer(`/deliveries/${second.id}`);
    await click(retry);
    await waitFor(() => secondCheck.called, 'candidate recheck');
    assert.match(checkText(), /Checking for the next Picking/);
    assert.equal(window.document.activeElement?.getAttribute('role'), 'status');

    await act(async () => { secondCheck.reply(api.list); });
    await waitFor(() => eligibleDetail.called, 'eligible Picking details');
    const candidate = detailFixture();
    candidate.delivery.id = second.id;
    candidate.delivery.source.pickingName = second.source.pickingName;
    await act(async () => { eligibleDetail.reply(candidate); });
    await waitFor(() => checkText().includes('Next Picking: DEMO/04'), 'matching candidate');
    assert.equal(button(form, 'Book & next').type, 'submit');
    assert.equal(mounted.container.querySelector('#delivery-plan-form form'), form);
    assert.equal(api.calls.some(({ method }) => method !== 'GET'), false);

    const booking = api.defer(`/deliveries/${first.id}/appointments`, 'POST');
    const nextDeliveryPage = api.defer(`/deliveries/${second.id}`);
    const receipt = 'Visit booked for DEMO/01 from 03 Dec 2026, 10:00 UTC+01:00 to 03 Dec 2026, 11:00 UTC+01:00.';
    await click(button(form, 'Book & next'));
    assert.equal(booking.called, true);
    assert.equal(hasToast(mounted.container, receipt), false);
    assert.equal(new URL(window.location.href).searchParams.get('delivery'), first.id);

    api.list = page(1, [second], 1, 10);
    await act(async () => { booking.reply({ ...api.detail, delivery: { ...api.detail.delivery, version: 2 } }); });
    await waitFor(() => nextDeliveryPage.called && hasToast(mounted.container, receipt), 'confirmed booking and next delivery');
    assert.equal(new URL(window.location.href).searchParams.get('delivery'), second.id);
    assert.equal(mounted.container.querySelectorAll('[data-sonner-toast][data-type="success"]').length, 1);
    assert.equal(api.calls.filter(({ method }) => method === 'POST').length, 1);
    await act(async () => { nextDeliveryPage.reply(candidate); });

    const back = Array.from(mounted.container.querySelectorAll('button')).find((element) => element.textContent?.includes('Back to Inbox to plan'));
    assert.ok(back);
    await click(back);
    await waitFor(() => window.location.search === '', 'return to Inbox');
  } finally { await mounted.close(); }
});
