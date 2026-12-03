import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { z } from 'zod';
import { detailSchema, workLineSchema, appointmentSchema, type Delivery } from '../src/lib/contracts';
import { ApiFixture, button, click, deliveryId, domHarness, editInput, openVisitBooking, user, waitFor } from './refresh-fixtures';

const originId = '54000000-0000-4000-8000-000000000001';
const returnId = '54000000-0000-4000-8000-000000000002';
const otherReturnId = '54000000-0000-4000-8000-000000000003';
const plannedReturnId = '54000000-0000-4000-8000-000000000004';
const resolvedReturnId = '54000000-0000-4000-8000-000000000005';
const bookingBody = z.object({ version: z.number().int().positive(), requestId: z.uuid(), startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }), returnRequestId: z.uuid().optional(), workLines: z.array(workLineSchema).min(1) }).strict();

function request(id: string, status: Delivery['returnRequests'][number]['status'], reason: string): Delivery['returnRequests'][number] {
  return { id, status, reason, originAppointmentId: originId, remainingWork: `DEMO remaining work for ${reason}`,
    notes: `DEMO notes for ${reason}`, photoIds: [], issueIds: [], appointmentId: null,
    createdAt: '2026-11-10T10:00:00.000Z', resolvedAt: null, resolution: null };
}

function setupApi(requests: Delivery['returnRequests']): ApiFixture {
  const api = new ApiFixture();
  api.detail.delivery.returnRequests = requests;
  api.detail.delivery.appointments = [appointmentSchema.parse({ id: originId, startsAt: '2026-11-09T08:00:00.000Z', endsAt: '2026-11-09T09:00:00.000Z',
    status: 'completed', cancellationReason: null, returnRequestId: null, assignments: [], results: [] })];
  return api;
}

async function openBooking(api: ApiFixture) {
  const page = await domHarness(api);
  try {
    const { DeliveryPanel } = await import('../src/components/delivery-panel');
    const render = (refreshKey: number) => page.render(createElement(DeliveryPanel, {
      id: deliveryId, user, refreshKey, onClose: () => undefined, onChanged: () => undefined,
    }));
    await render(0);
    const document = page.dom.window.document;
    const panel = document.querySelector('.delivery-panel');
    assert.ok(panel);
    await waitFor(() => panel.querySelector('textarea[name="notes"]') !== null, 'loaded delivery');
    await click(button(panel, 'Visits & tasks'));
    const form = await openVisitBooking(document);
    let refreshKey = 0;
    return { page, form, refresh: () => render(++refreshKey) };
  } catch (error: unknown) { await page.close(); throw error; }
}

function input(scope: ParentNode, selector: string): HTMLInputElement {
  const element = scope.querySelector(selector);
  assert.ok(element instanceof HTMLInputElement);
  return element;
}

function returnSelect(form: HTMLFormElement): HTMLSelectElement {
  const element = form.querySelector('select[name="returnRequestId"]');
  assert.ok(element instanceof HTMLSelectElement);
  return element;
}

async function chooseReturn(form: HTMLFormElement): Promise<void> {
  const radio = input(form, 'input[type="radio"][value="return"]');
  assert.equal(radio.disabled, false);
  await act(async () => { radio.click(); });
  assert.equal(radio.checked, true);
}

async function fillTime(form: HTMLFormElement): Promise<void> {
  await editInput(input(form, 'input[data-booking-field="startsAt"]'), '2026-11-11T10:00');
  await editInput(input(form, 'input[data-booking-field="endsAt"]'), '2026-11-11T11:00');
}

async function submit(form: HTMLFormElement): Promise<void> {
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
}

void test('inline Book & next keeps the draft on conflict and navigates only after the booking succeeds', { concurrency: false }, async () => {
  const api = setupApi([]);
  const page = await domHarness(api);
  try {
    const { AppointmentBookingForm } = await import('../src/components/appointment-booking-form');
    const { mutate } = await import('../src/lib/api');
    const actions: string[] = [];
    const renderBooking = (delivery: Delivery) => page.render(createElement(AppointmentBookingForm, {
      delivery,
      lineServices: api.detail.lineServices,
      command: async (path, data) => (await mutate(`/deliveries/${delivery.id}${path}`, detailSchema, data)).delivery.version,
      navigation: { returnToInbox: () => actions.push('inbox'), next: { picking: 'DEMO/NEXT', open: () => actions.push('next') } },
    }));
    await renderBooking(api.detail.delivery);
    const form = button(page.container, 'Book & return').closest('form');
    assert.ok(form instanceof HTMLFormElement);
    assert.match(form.textContent ?? '', /Next Picking: DEMO\/NEXT/);
    await fillTime(form);
    const path = `/deliveries/${deliveryId}/appointments`;
    const failed = api.defer(path, 'POST');
    await click(button(form, 'Book & next'));
    assert.equal(failed.called, true);
    assert.deepEqual(actions, []);
    assert.equal(button(form, 'Book & return').disabled, true);
    await act(async () => { failed.reply({ message: 'DEMO booking conflict' }, 409); });
    await waitFor(() => (form.textContent ?? '').includes('DEMO booking conflict'), 'booking conflict');
    assert.deepEqual(actions, []);
    assert.equal(input(form, 'input[data-booking-field="startsAt"]').value, '2026-11-11T10:00');

    const retry = api.defer(path, 'POST');
    await click(button(form, 'Book & next'));
    assert.equal(retry.called, true);
    const payloads = api.calls.filter(({ pathname, method }) => pathname === path && method === 'POST').map(({ body }) => bookingBody.parse(body));
    assert.equal(payloads.length, 2);
    assert.deepEqual(payloads[1], payloads[0]);
    await act(async () => { retry.reply({ ...api.detail, delivery: { ...api.detail.delivery, version: 2 } }); });
    await waitFor(() => actions.length === 1, 'next delivery');
    assert.deepEqual(actions, ['next']);

    await renderBooking({ ...api.detail.delivery, id: '54000000-0000-4000-8000-000000000006' });
    const nextForm = button(page.container, 'Book & return').closest('form');
    assert.ok(nextForm instanceof HTMLFormElement);
    assert.notEqual(nextForm, form);
    assert.equal(input(nextForm, 'input[data-booking-field="startsAt"]').value, '');
  } finally { await page.close(); }
});

void test('inline Book & return submits and returns from a filtered Inbox with no next candidate', { concurrency: false }, async () => {
  const api = setupApi([]);
  const page = await domHarness(api);
  try {
    const { AppointmentBookingForm } = await import('../src/components/appointment-booking-form');
    let returned = false;
    await page.render(createElement(AppointmentBookingForm, {
      delivery: api.detail.delivery,
      lineServices: api.detail.lineServices,
      command: async () => 2,
      navigation: { returnToInbox: () => { returned = true; } },
    }));
    const form = button(page.container, 'Book & return').closest('form');
    assert.ok(form instanceof HTMLFormElement);
    assert.equal(form.querySelector('button[name="alternateSubmit"]'), null);
    await fillTime(form);
    await click(button(form, 'Book & return'));
    assert.equal(returned, true);
  } finally { await page.close(); }
});

void test('regular bookings omit a return link and planned or resolved requests cannot be reused', { concurrency: false }, async () => {
  const api = setupApi([request(plannedReturnId, 'planned', 'Already planned'), request(resolvedReturnId, 'resolved', 'Already resolved')]);
  const { page, form } = await openBooking(api);
  try {
    assert.equal(input(form, 'input[type="radio"][value="regular"]').checked, true);
    assert.equal(input(form, 'input[type="radio"][value="return"]').disabled, true);
    assert.equal(form.querySelector('select[name="returnRequestId"]'), null);
    assert.match(form.textContent ?? '', /Create a request in Issues & returns first/);
    await fillTime(form);
    const response = api.defer(`/deliveries/${deliveryId}/appointments`, 'POST');
    await click(button(form, 'Book appointment'));
    assert.equal(response.called, true);
    const call = api.calls.find((candidate) => candidate.method === 'POST');
    assert.ok(call);
    const body = bookingBody.parse(call.body);
    assert.equal(body.returnRequestId, undefined);
    assert.equal(body.startsAt, '2026-11-11T09:00:00.000Z');
    await act(async () => { response.reply({ message: 'DEMO temporary failure' }, 503); });
  } finally { await page.close(); }
});

void test('a single pending return is selected automatically and shows its remaining work before linking the booking', { concurrency: false }, async () => {
  const api = setupApi([request(returnId, 'requested', 'Install the delivered chair'), request(plannedReturnId, 'planned', 'Already planned'), request(resolvedReturnId, 'resolved', 'Already resolved')]);
  const { page, form } = await openBooking(api);
  try {
    await fillTime(form);
    await chooseReturn(form);
    const select = returnSelect(form);
    assert.equal(select.value, returnId);
    assert.deepEqual(Array.from(select.options).map((option) => option.value), ['', returnId]);
    const preview = form.querySelector('.booking-return-preview');
    assert.ok(preview);
    assert.match(preview.textContent ?? '', /DEMO remaining work for Install the delivered chair/);
    assert.match(preview.textContent ?? '', /DEMO notes for Install the delivered chair/);
    assert.match(preview.textContent ?? '', /Previous visit:/);
    assert.equal(input(form, 'input[data-booking-field="startsAt"]').value, '2026-11-11T10:00', 'Changing purpose preserves the entered schedule');
    const response = api.defer(`/deliveries/${deliveryId}/appointments`, 'POST');
    await click(button(form, 'Book appointment'));
    assert.equal(response.called, true);
    const call = api.calls.find((candidate) => candidate.method === 'POST');
    assert.ok(call);
    assert.equal(bookingBody.parse(call.body).returnRequestId, returnId);
    await act(async () => { response.reply({ message: 'DEMO temporary failure' }, 503); });
    await act(async () => { input(form, 'input[type="radio"][value="regular"]').click(); });
    assert.equal(new FormData(form).get('returnRequestId'), '', 'A regular visit never submits a previously selected return link');
    assert.equal(form.querySelector('.booking-return-preview'), null);
  } finally { await page.close(); }
});

void test('return booking follows unrelated changes and keeps the chosen return and schedule when applying relevant changes', { concurrency: false }, async () => {
  const api = setupApi([request(returnId, 'requested', 'Install the delivered chair'), request(otherReturnId, 'requested', 'Collect packaging')]);
  const { page, form, refresh } = await openBooking(api);
  try {
    await fillTime(form);
    await chooseReturn(form);
    const select = returnSelect(form);
    assert.equal(select.value, '');
    await act(async () => { assert.equal(form.checkValidity(), false); });
    await submit(form);
    assert.equal(api.calls.some((call) => call.method === 'POST'), false);
    assert.match(form.textContent ?? '', /Choose a return request/);
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
    assert.ok(setter);
    await act(async () => { setter.call(select, otherReturnId); select.dispatchEvent(new Event('change', { bubbles: true })); });
    assert.equal(form.checkValidity(), true);
    assert.match(form.querySelector('.booking-return-preview')?.textContent ?? '', /DEMO remaining work for Collect packaging/);
    const start = input(form, 'input[data-booking-field="startsAt"]');
    const detailResponse = api.defer(`/deliveries/${deliveryId}`);
    await refresh();
    await act(async () => { detailResponse.reply({ ...api.detail, delivery: { ...api.detail.delivery, version: 2 } }); });
    assert.doesNotMatch(form.textContent ?? '', /Use latest data/);
    const booking = api.defer(`/deliveries/${deliveryId}/appointments`, 'POST');
    await submit(form);
    assert.equal(booking.called, true);
    const firstAttempt = bookingBody.parse(api.calls.find((call) => call.method === 'POST')?.body);
    assert.equal(firstAttempt.version, 2);
    await act(async () => { booking.reply({ message: 'DEMO temporary failure' }, 503); });

    const relevant = api.defer(`/deliveries/${deliveryId}`);
    const returnRequests = api.detail.delivery.returnRequests.map((entry) => entry.id === otherReturnId ? { ...entry, notes: 'DEMO updated packing notes' } : entry);
    await refresh();
    await act(async () => { relevant.reply({ ...api.detail, delivery: { ...api.detail.delivery, version: 3, returnRequests } }); });
    await waitFor(() => form.textContent?.includes('Use latest data') === true, 'changed return details');
    assert.equal(returnSelect(form), select, 'Refreshing does not replace the return selector');
    assert.equal(select.value, otherReturnId);
    assert.equal(input(form, 'input[data-booking-field="startsAt"]'), start, 'Refreshing does not replace the date picker');
    assert.equal(start.value, '2026-11-11T10:00');
    await submit(form);
    assert.equal(api.calls.filter((call) => call.method === 'POST').length, 1, 'The relevant change must be acknowledged before submitting');
    await click(button(form, 'Use latest data'));
    assert.equal(input(form, 'input[type="radio"][value="return"]').checked, true);
    assert.equal(returnSelect(form), select);
    assert.equal(select.value, otherReturnId);
    assert.equal(start.value, '2026-11-11T10:00');
    assert.match(form.querySelector('.booking-return-preview')?.textContent ?? '', /DEMO updated packing notes/);
    const retry = api.defer(`/deliveries/${deliveryId}/appointments`, 'POST');
    await submit(form);
    assert.equal(retry.called, true);
    const submitted = bookingBody.parse(api.calls.filter((call) => call.method === 'POST').at(-1)?.body);
    assert.equal(submitted.returnRequestId, otherReturnId);
    assert.equal(submitted.version, 3);
    assert.equal(submitted.startsAt, firstAttempt.startsAt);
    assert.notEqual(submitted.requestId, firstAttempt.requestId);
    await act(async () => { retry.reply({ message: 'DEMO temporary failure' }, 503); });
  } finally { await page.close(); }
});

void test('a booking visible after an uncertain request prevents a duplicate and permits a genuinely different interval', { concurrency: false }, async () => {
  const api = setupApi([]);
  const { page, form, refresh } = await openBooking(api);
  try {
    await fillTime(form);
    const path = `/deliveries/${deliveryId}/appointments`;
    const booking = api.defer(path, 'POST');
    await submit(form);
    assert.equal(booking.called, true);
    const sent = bookingBody.parse(api.calls.find((call) => call.method === 'POST')?.body);
    await act(async () => { booking.reply({ message: 'DEMO response lost', code: 'UNAVAILABLE' }, 503); });
    const lines = sent.workLines.map((line) => {
      const sourceItem = api.detail.delivery.source.items.find((item) => item.sourceLineId === line.sourceLineId);
      const service = api.detail.lineServices?.find((item) => item.sourceLineId === line.sourceLineId)?.service;
      assert.ok(sourceItem && service);
      return { ...line, sourceItem, service };
    });
    const recorded = appointmentSchema.parse({ id: plannedReturnId, startsAt: sent.startsAt, endsAt: sent.endsAt, status: 'booked',
      cancellationReason: null, returnRequestId: null, assignments: [], results: [], workScope: {
        revision: 1, sourceFingerprint: 'a'.repeat(64), confirmedAt: sent.startsAt, confirmedBy: { id: user.id, name: user.name }, lines,
      } });
    const refreshRead = api.defer(`/deliveries/${deliveryId}`);
    await refresh();
    await act(async () => { refreshRead.reply({ ...api.detail, delivery: { ...api.detail.delivery, version: 2, appointments: [...api.detail.delivery.appointments, recorded] } }); });
    await submit(form);
    assert.equal(api.calls.filter((entry) => entry.method === 'POST').length, 1);
    await waitFor(() => form.textContent?.includes('A visit matching the previous attempt is already listed.') === true, 'matching booking notice');
    await editInput(input(form, 'input[data-booking-field="startsAt"]'), '2026-11-12T10:00');
    await editInput(input(form, 'input[data-booking-field="endsAt"]'), '2026-11-12T11:00');
    const different = api.defer(path, 'POST');
    await submit(form);
    assert.equal(different.called, true);
    const submitted = bookingBody.parse(api.calls.filter((entry) => entry.method === 'POST').at(-1)?.body);
    assert.notEqual(submitted.startsAt, sent.startsAt);
    assert.notEqual(submitted.requestId, sent.requestId);
    assert.equal(submitted.version, 2);
    await act(async () => { different.reply({ message: 'DEMO temporary failure' }, 503); });
  } finally { await page.close(); }
});
