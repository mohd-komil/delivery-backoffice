import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement, useState } from 'react';
import type { DeliveryFocus, DeliveryTab } from '../src/lib/contracts';
import { en } from '../src/i18n/messages/calendar-workspace';
import { monthApiFixture } from './calendar-month-fixtures';
import { ApiFixture, button, click, deliveryId, domHarness, editInput, settle, user, waitFor } from './refresh-fixtures';

function compactMedia(page: Awaited<ReturnType<typeof domHarness>>) {
  class Query extends page.dom.window.EventTarget implements MediaQueryList {
    readonly matches = true;
    onchange: MediaQueryList['onchange'] = null;
    constructor(readonly media: string) { super(); }
    addListener(): void { /* The compact reduced-motion preference is fixed for this fixture. */ }
    removeListener(): void { /* No preference changes occur in this fixture. */ }
  }
  Object.defineProperty(page.dom.window, 'matchMedia', { configurable: true, value: (query: string) => new Query(query) });
}

async function chooseNovember(page: Awaited<ReturnType<typeof domHarness>>) {
  const document = page.dom.window.document;
  await waitFor(() => !button(document, '↻ Refresh').disabled, 'initial calendar');
  const month = document.querySelector('#calendar-month'); assert.ok(month instanceof HTMLInputElement);
  await editInput(month, '2026-11');
  await waitFor(() => !button(document, '↻ Refresh').disabled, 'November calendar');
}

void test('compact inspector traps its own interaction, Escape and outside click dismiss it and return focus', async () => {
  const page = await domHarness(new ApiFixture()); compactMedia(page); let closed = 0;
  try {
    const { CalendarInspectionPanel } = await import('../src/components/calendar-inspection-panel');
    function Fixture() {
      const [open, setOpen] = useState(false);
      return createElement('div', null,
        createElement('button', { onClick: () => setOpen(true) }, 'Inspect day'),
        open ? createElement(CalendarInspectionPanel, { title: en.visitPreview, active: true, selectionKey: '2026-11-03', onClose: () => { closed++; setOpen(false); } }, createElement('p', null, 'Selected day')) : null);
    }
    await page.render(createElement(Fixture));
    const document = page.dom.window.document; const trigger = button(page.container, 'Inspect day');
    await act(async () => { trigger.focus(); }); await click(trigger);
    await waitFor(() => document.querySelector('[role="dialog"]') !== null, 'compact inspector');
    assert.equal(document.activeElement?.textContent, en.visitPreview, 'The static inspector title receives focus');
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await waitFor(() => document.querySelector('[role="dialog"]') === null, 'Escape dismissal');
    assert.equal(closed, 1); await waitFor(() => document.activeElement === trigger, 'focus returns after Escape');
    await click(trigger); await settle();
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true, cancelable: true }));
      document.body.dispatchEvent(new MouseEvent('pointerup', { button: 0, bubbles: true, cancelable: true }));
      document.body.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true, cancelable: true }));
    });
    await waitFor(() => document.querySelector('[role="dialog"]') === null, 'outside dismissal');
    assert.equal(closed, 2); await waitFor(() => document.activeElement === trigger, 'focus returns after outside click');
  } finally { await page.close(); }
});

void test('compact calendar opens the exact visit in one drawer, then restores grid focus and scroll on close', async () => {
  const api = monthApiFixture(); api.detail.delivery.appointments = api.calendar.map(({ appointment }) => appointment);
  const page = await domHarness(api); compactMedia(page);
  try {
    const { Calendar } = await import('../src/components/calendar');
    const { DeliveryPanel } = await import('../src/components/delivery-panel');
    function Fixture() {
      const [opened, setOpened] = useState<{ id: string; tab?: DeliveryTab; focus?: DeliveryFocus } | null>(null);
      return createElement('div', null,
        opened ? createElement(DeliveryPanel, { id: opened.id, user, initialTab: opened.tab, initialFocus: opened.focus, onChanged: () => undefined, onClose: () => setOpened(null) }) : null,
        createElement(Calendar, { refreshKey: 0, active: opened === null, onOpen: (id, tab, focus) => setOpened({ id, tab, focus }) }));
    }
    await page.render(createElement(Fixture)); const document = page.dom.window.document;
    await chooseNovember(page);
    const date = document.querySelector('.calendar-month td[data-date="2026-11-03"]'); assert.ok(date);
    const event = date.querySelector('button.calendar-month-event'); assert.ok(event instanceof HTMLButtonElement);
    const appointmentId = event.dataset.appointmentId; assert.ok(appointmentId);
    const grid = document.querySelector('.calendar-month-scroll'); assert.ok(grid instanceof HTMLElement);
    await act(async () => { grid.scrollLeft = 240; grid.dispatchEvent(new Event('scroll', { bubbles: true })); });
    for (const dismissal of ['button', 'Escape'] as const) {
      const pending = api.defer(`/deliveries/${deliveryId}`);
      await act(async () => { event.focus(); }); await click(event);
      await waitFor(() => pending.called, 'drawer loading the delivery');
      const details = document.querySelector('.delivery-panel'); assert.ok(details, 'The drawer appears while its details are loading');
      assert.deepEqual(Array.from(document.querySelectorAll('[role="dialog"]')), [details]);
      assert.equal(document.querySelector('section[aria-label="Visit preview"]'), null);
      await act(async () => { pending.reply(api.detail); });
      await waitFor(() => document.activeElement?.id === `visit-${appointmentId}`, 'exact appointment focus');
      const close = details.querySelector('button[aria-label="Close delivery details"]'); assert.ok(close instanceof HTMLButtonElement);
      assert.equal(close.closest('[aria-hidden="true"]'), null, 'The Close action remains accessible on repeated openings');
      const requests = api.calls.length; await settle(); assert.equal(api.calls.length, requests, 'The inactive calendar does not poll');
      if (dismissal === 'button') await click(close);
      else await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
      await waitFor(() => document.querySelector('[role="dialog"]') === null, 'return to the calendar');
      await waitFor(() => !button(document, '↻ Refresh').disabled && document.activeElement === event, 'focus returns to the calendar event');
      assert.equal(document.querySelector('.calendar-month-scroll'), grid);
      assert.equal(event.getAttribute('aria-pressed'), 'true');
      assert.equal(button(page.container, 'Month').getAttribute('aria-pressed'), 'true');
      assert.equal(grid.scrollLeft, 240, 'Closing the drawer retains the calendar position');
    }
    assert.equal(api.calls.some(({ method }) => method !== 'GET'), false);
  } finally { await page.close(); }
});

void test('compact Calendar shows Refresh failure and Retry without reopening the selected visit', async () => {
  const api = monthApiFixture(); api.detail.delivery.appointments = api.calendar.map(({ appointment }) => appointment);
  const page = await domHarness(api); compactMedia(page);
  try {
    const { Calendar } = await import('../src/components/calendar');
    const opened: Array<string | null | undefined> = [];
    const render = (refreshKey: number) => page.render(createElement(Calendar, { refreshKey, onOpen: (_id, _tab, focus) => opened.push(focus?.appointmentId) }));
    await render(0); const document = page.dom.window.document;
    await chooseNovember(page);
    const event = document.querySelector('.calendar-month td[data-date="2026-11-03"] button.calendar-month-event'); assert.ok(event instanceof HTMLButtonElement);
    await click(event);
    const appointmentId = event.dataset.appointmentId; assert.ok(appointmentId);
    assert.deepEqual(opened, [appointmentId]);
    const failed = api.defer('/calendar'); await render(1);
    await act(async () => { failed.reply({ message: 'Temporary calendar failure' }, 503); });
    await waitFor(() => page.container.textContent?.includes('Temporary calendar failure') === true, 'calendar refresh error');
    await click(button(page.container, 'Retry'));
    await waitFor(() => !button(document, '↻ Refresh').disabled, 'calendar retry');
    assert.equal(event.getAttribute('aria-pressed'), 'true');
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.deepEqual(opened, [appointmentId]);
    assert.equal(button(page.container, 'Month').getAttribute('aria-pressed'), 'true');
    assert.equal(api.calls.some(({ method }) => method !== 'GET'), false);
  } finally { await page.close(); }
});

void test('compact return restores fractional scroll after native focus cleanup and cancels obsolete restoration when the selection changes', async () => {
  const page = await domHarness(new ApiFixture()); compactMedia(page);
  const frames = new Map<number, FrameRequestCallback>(); let sequence = 0;
  const requestFrame: Window['requestAnimationFrame'] = (callback) => { const id = ++sequence; frames.set(id, callback); return id; };
  const cancelFrame: Window['cancelAnimationFrame'] = (id) => { frames.delete(id); };
  Object.defineProperty(page.dom.window, 'requestAnimationFrame', { configurable: true, value: requestFrame });
  Object.defineProperty(page.dom.window, 'cancelAnimationFrame', { configurable: true, value: cancelFrame });
  try {
    const { CalendarInspectionPanel } = await import('../src/components/calendar-inspection-panel');
    const render = (active: boolean, selectionKey = 'first') => page.render(createElement(CalendarInspectionPanel, { title: en.visitPreview, active, selectionKey, onClose: () => undefined }, createElement('p', null, 'Selected visit')));
    await render(true); const inspector = page.dom.window.document.querySelector('[role="dialog"]'); assert.ok(inspector instanceof HTMLElement);
    inspector.scrollTop = 751.25;
    await act(async () => { inspector.dispatchEvent(new Event('scroll', { bubbles: false })); });
    await render(false); await render(true);
    inspector.scrollTop = 0;
    await act(async () => { inspector.dispatchEvent(new Event('scroll', { bubbles: false })); });
    assert.ok(frames.size > 0, 'The browser-focus restoration has a cancellable animation-frame step');
    await act(async () => { const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback(0); });
    assert.equal(inspector.scrollTop, 751.25, 'Late native focus scrolling cannot reset the remembered inspector position');
    inspector.scrollTop = 320.5;
    await render(false); await render(true); await render(true, 'second');
    await act(async () => { const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback(0); });
    assert.equal(inspector.scrollTop, 0, 'A former selection cannot restore its scroll over a newly selected visit');
  } finally { await page.close(); }
});
