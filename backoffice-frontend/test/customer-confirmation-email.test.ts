import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { PublicVisitConfirmation } from '../src/components/public-visit-confirmation';
import { VisitCustomerConfirmation } from '../src/components/visit-customer-confirmation';
import { appointmentSchema } from '../src/lib/contracts';
import { confirmationTokenFromFragment, emailConfirmationAuditKey, publicConfirmationRequest } from '../src/lib/customer-confirmation';
import { messagesForLocale } from '../src/i18n/messages';
import { ApiFixture, button, click, deliveryId, domHarness, waitFor } from './refresh-fixtures';

const token = 'c'.repeat(86);
const visit = { pickingName: 'DEMO/EMAIL/01', startsAt: '2026-11-20T09:00:00Z', endsAt: '2026-11-20T11:00:00Z', timeZone: 'Europe/Rome' };
const appointment = appointmentSchema.parse({
  id: '88000000-0000-4000-8000-000000000060', startsAt: visit.startsAt, endsAt: visit.endsAt,
  status: 'booked', cancellationReason: null, returnRequestId: null, results: [],
  assignments: [{ id: '88000000-0000-4000-8000-000000000061', crewId: '88000000-0000-4000-8000-000000000062', crewName: 'DEMO crew', people: [], tasks: [] }],
});

void test('public confirmation token transport excludes cookies, URLs, referrers and caching; response is validated', async () => {
  assert.equal(confirmationTokenFromFragment(`#token=${token}`), token);
  assert.equal(confirmationTokenFromFragment('#token=bad'), null);
  assert.equal(confirmationTokenFromFragment('#token=%3Cscript%3E'), null);
  const previous = globalThis.fetch;
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  try {
    globalThis.fetch = (input, init) => {
      calls.push({ url: String(input), init });
      return Promise.resolve(Response.json({ status: 'pending', visit }));
    };
    await publicConfirmationRequest('preview', token, new AbortController().signal);
    const call = calls[0]; assert.ok(call);
    assert.equal(new URL(call.url).search, '');
    assert.equal(new URL(call.url).hash, '');
    assert.ok(call.url.endsWith('/public/visit-confirmation/preview'));
    assert.equal(call.init?.credentials, 'omit'); assert.equal(call.init?.cache, 'no-store');
    assert.equal(call.init?.redirect, 'error'); assert.equal(call.init?.referrerPolicy, 'no-referrer');
    const body: unknown = JSON.parse(String(call.init?.body));
    assert.deepEqual(body, { token });
    globalThis.fetch = () => Promise.resolve(Response.json({ status: 'pending', visit: { ...visit, startsAt: 'tomorrow' } }));
    await assert.rejects(publicConfirmationRequest('preview', token, new AbortController().signal), /unexpected response/u);
  } finally { globalThis.fetch = previous; }
});

void test('opening the customer link only previews; explicit confirmation is single-flight and token is cleared from the address', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const preview = api.defer('/public/visit-confirmation/preview', 'POST');
  const confirm = api.defer('/public/visit-confirmation/confirm', 'POST');
  const page = await domHarness(api);
  try {
    page.dom.window.history.replaceState(null, '', `/#token=${token}`);
    await page.render(createElement(PublicVisitConfirmation));
    assert.equal(preview.called, true); assert.equal(confirm.called, false);
    assert.equal(page.dom.window.location.hash, '');
    assert.equal(page.dom.window.localStorage.length, 0);
    await act(async () => { preview.reply({ status: 'pending', visit }); });
    await waitFor(() => page.container.textContent?.includes(visit.pickingName) === true, 'customer invitation preview');
    assert.match(page.container.textContent ?? '', /20 Nov 2026, 10:00 UTC\+01:00/u);
    const action = button(page.container, 'Confirm date and time');
    await click(action);
    assert.equal(action.disabled, true);
    await act(async () => { action.click(); });
    assert.equal(api.calls.filter((call) => call.pathname.endsWith('/confirm')).length, 1);
    await act(async () => { confirm.reply({ status: 'confirmed', visit }); });
    await waitFor(() => page.container.textContent?.includes('Your visit is confirmed') === true, 'confirmed customer invitation');
    assert.equal(page.container.querySelector('button')?.textContent?.includes('Confirm date and time'), false);
  } finally { await page.close(); }
});

void test('customer can safely retry a failed confirmation by checking the invitation again', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const preview = api.defer('/public/visit-confirmation/preview', 'POST');
  const confirm = api.defer('/public/visit-confirmation/confirm', 'POST');
  const retry = api.defer('/public/visit-confirmation/preview', 'POST');
  const page = await domHarness(api);
  try {
    page.dom.window.history.replaceState(null, '', `/#token=${token}`);
    await page.render(createElement(PublicVisitConfirmation));
    await act(async () => { preview.reply({ status: 'pending', visit }); });
    await waitFor(() => page.container.textContent?.includes('Confirm date and time') === true, 'preview ready');
    await click(button(page.container, 'Confirm date and time'));
    await act(async () => { confirm.reply({}, 503); });
    await waitFor(() => page.container.querySelector('[role="alert"]') !== null, 'retryable connection error');
    await click(button(page.container, 'Try again'));
    assert.equal(retry.called, true);
    await act(async () => { retry.reply({ status: 'confirmed', visit }); });
    await waitFor(() => page.container.textContent?.includes('Your visit is confirmed') === true, 'confirmed result after lost reply');
    assert.equal(api.calls.filter((call) => call.pathname.endsWith('/confirm')).length, 1);
  } finally { await page.close(); }
});

void test('invalid customer links show a useful state without making a request', { concurrency: false }, async () => {
  const api = new ApiFixture(); const page = await domHarness(api);
  try {
    await page.render(createElement(PublicVisitConfirmation));
    assert.match(page.container.textContent ?? '', /This invitation is not valid/u);
    assert.equal(api.calls.length, 0);
  } finally { await page.close(); }
});

void test('expired invitations remain read-only and understandable in all four languages', { concurrency: false }, async () => {
  for (const locale of ['en', 'it', 'ru', 'uz'] as const) {
    const api = new ApiFixture(); const preview = api.defer('/public/visit-confirmation/preview', 'POST');
    const page = await domHarness(api);
    try {
      page.dom.window.history.replaceState(null, '', `/#token=${token}`);
      await page.render(createElement(PublicVisitConfirmation), locale);
      await act(async () => { preview.reply({ status: 'expired', visit: null }); });
      const messages = messagesForLocale(locale).customerConfirmation;
      await waitFor(() => page.container.textContent?.includes(messages.expired) === true, `${locale} expired invitation`);
      assert.equal(api.calls.length, 1);
      assert.equal(Array.from(page.container.querySelectorAll('button')).some((action) => action.textContent === messages.confirm), false);
    } finally { await page.close(); }
  }
});

void test('uncertain resend failures retain the invitation request identity for explicit retry', { concurrency: false }, async () => {
  const api = new ApiFixture(); const page = await domHarness(api);
  const status = api.defer(`/deliveries/${deliveryId}/appointments/${appointment.id}/confirmation-email`);
  const requests: string[] = [];
  const onResend = (requestId: string) => {
    requests.push(requestId);
    return requests.length === 1 ? Promise.reject(new TypeError('Network failure')) : Promise.resolve(2);
  };
  try {
    await page.render(createElement(VisitCustomerConfirmation, { appointment, deliveryId, version: 1, onResend }));
    await act(async () => { status.reply({ state: 'send_failed', recipient: 'customer@example.test', sentAt: null, expiresAt: null, confirmedAt: null, canResend: true, nextRetryAt: null, error: null }); });
    await waitFor(() => page.container.textContent?.includes('Send a new invitation') === true, 'resend available');
    await click(button(page.container, 'Send a new invitation'));
    await waitFor(() => !button(page.container, 'Send a new invitation').disabled, 'retry available');
    await click(button(page.container, 'Send a new invitation'));
    assert.equal(requests.length, 2); assert.equal(requests[0], requests[1]);
  } finally { await page.close(); }
});

void test('Backoffice displays email delivery status, uses the resend command and keeps manual confirmation separate', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const path = `/deliveries/${deliveryId}/appointments/${appointment.id}/confirmation-email`;
  const status = api.defer(path);
  const page = await domHarness(api);
  let resends = 0; let manual = 0;
  try {
    await page.render(createElement(VisitCustomerConfirmation, { appointment, deliveryId, version: 1, onResend: () => { resends += 1; return Promise.resolve(2); }, onConfirm: () => { manual += 1; return Promise.resolve(2); } }));
    await act(async () => { status.reply({ state: 'send_failed', recipient: 'customer@example.test', sentAt: null, expiresAt: null, confirmedAt: null, canResend: true, nextRetryAt: null, error: 'Internal provider detail' }); });
    await waitFor(() => page.container.textContent?.includes('The invitation could not be sent') === true, 'mail delivery status');
    assert.match(page.container.textContent ?? '', /customer@example.test/u);
    assert.doesNotMatch(page.container.textContent ?? '', /Internal provider detail/u);
    await click(button(page.container, 'Send a new invitation'));
    assert.equal(resends, 1); assert.equal(manual, 0);
    assert.match(page.container.textContent ?? '', /Record confirmation manually/u);
  } finally { await page.close(); }
});

void test('email confirmation is accepted without a fake staff ID and is identified separately in History', { concurrency: false }, async () => {
  const confirmation = { confirmedAt: '2026-11-19T12:00:00Z', source: 'email_link', invitationId: '88000000-0000-4000-8000-000000000065', confirmedBy: { email: 'customer@example.test', name: 'Customer' } };
  const parsed = appointmentSchema.parse({ ...appointment, customerConfirmation: confirmation });
  assert.equal(emailConfirmationAuditKey('appointment.customer_confirmed', { source: 'email_link' }), 'auditConfirmed');
  assert.equal(emailConfirmationAuditKey('appointment.customer_confirmed', { source: 'operator' }), null);
  const api = new ApiFixture(); const page = await domHarness(api);
  try {
    await page.render(createElement(VisitCustomerConfirmation, { appointment: parsed }));
    assert.match(page.container.textContent ?? '', /Confirmed by the customer via email/u);
    assert.doesNotMatch(page.container.textContent ?? '', /Recorded by/u);
    assert.equal(api.calls.length, 0, 'History does not fetch or mutate invitations');
  } finally { await page.close(); }
});
