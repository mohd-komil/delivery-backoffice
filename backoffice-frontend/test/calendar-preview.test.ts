import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { appointmentSchema, detailSchema, type CalendarEntry } from '../src/lib/contracts';
import { en, it, ru, uz } from '../src/i18n/messages/calendar-workspace';
import { monthApiFixture } from './calendar-month-fixtures';
import { ApiFixture, button, click, deliveryId, detailFixture, domHarness, waitFor } from './refresh-fixtures';

function previewFixture() {
  const api = monthApiFixture();
  const firstEntry = api.calendar[0]; const secondEntry = api.calendar[1];
  assert.ok(firstEntry && secondEntry);
  const detail = detailFixture(); const originalItem = detail.delivery.source.items[0]; const originalLine = detail.lineServices?.[0];
  assert.ok(originalItem && originalLine);
  const firstItem = { ...originalItem, name: 'Same wardrobe · SAME-SKU', sku: 'SAME-SKU', quantity: 4, saleOrderId: 11 };
  const secondItem = { ...firstItem, sourceLineId: 20, saleOrderId: 22 };
  detail.delivery.source = { ...detail.delivery.source, pickingName: 'PICKING TWO ORDERS', saleOrderId: 11, saleOrderName: 'ORDER FIRST',
    salesOrders: [{ id: 11, name: 'ORDER FIRST' }, { id: 22, name: 'ORDER SECOND' }], items: [firstItem, secondItem] };
  const baseScope = { revision: 1, sourceFingerprint: 'a'.repeat(64), confirmedAt: '2026-11-01T09:00:00Z', confirmedBy: { id: '72000000-0000-4000-8000-000000000001', name: 'Francesca' } };
  const first = appointmentSchema.parse({ ...firstEntry.appointment, workScope: { ...baseScope, lines: [{ sourceLineId: 20, sourceItem: secondItem, service: 'delivery_installation', deliveryMilli: 4000, installationMilli: 1000, collectionMilli: 0 }] } });
  const second = appointmentSchema.parse({ ...secondEntry.appointment, workScope: { ...baseScope, lines: [{ sourceLineId: 10, sourceItem: firstItem, service: 'installation_only', deliveryMilli: 0, installationMilli: 1000, collectionMilli: 0, customerStockConfirmed: true }] } });
  detail.delivery.appointments = [first, second];
  detail.lineServices = [
    { ...originalLine, sourceLineId: 10, service: 'delivery_installation', totalDeliveryMilli: 4000, totalInstallationMilli: 2000, remainingDeliveryMilli: 4000, remainingInstallationMilli: 2000 },
    { ...originalLine, sourceLineId: 20, service: 'delivery_installation', totalDeliveryMilli: 4000, totalInstallationMilli: 2000, remainingDeliveryMilli: 4000, remainingInstallationMilli: 2000 },
  ];
  api.detail = detailSchema.parse(detail);
  const entries: CalendarEntry[] = [first, second].map((appointment) => ({ deliveryId, pickingName: 'PICKING TWO ORDERS', customerName: 'Synthetic customer', appointment }));
  return { api, entries, first, second };
}

void test('Agenda paginates ten rows and selects an exact appointment when one Picking has multiple visits', async () => {
  const api = monthApiFixture(); const base = api.calendar[0]; assert.ok(base);
  const entries = Array.from({ length: 11 }, (_, index) => ({ ...base, pickingName: 'ONE PICKING', appointment: { ...base.appointment, id: `76000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}` } }));
  const selected: string[] = []; const page = await domHarness(api);
  try {
    const { CalendarAgenda } = await import('../src/components/calendar-agenda');
    await page.render(createElement(CalendarAgenda, { entries, onSelect: (id) => { selected.push(id); }, resetKey: 'November' }));
    assert.equal(page.container.querySelectorAll('tbody tr').length, 10);
    assert.ok(page.container.textContent?.includes('Saved person name'), 'Actual people, rather than current crew defaults, are visible');
    await click(button(page.container, 'Next'));
    assert.equal(page.container.querySelectorAll('tbody tr').length, 1);
    const select = page.container.querySelector('tbody button'); assert.ok(select instanceof HTMLButtonElement);
    await click(select); assert.deepEqual(selected, [entries[10]?.appointment.id]);
    assert.equal(api.calls.length, 0, 'Agenda only presents the validated calendar response');
  } finally { await page.close(); }
});

void test('the day panel includes cross-midnight visits but excludes visits ending exactly at Rome midnight', async () => {
  const api = monthApiFixture(); const page = await domHarness(api); const selected: string[] = [];
  try {
    const { CalendarDayPanel } = await import('../src/components/calendar-day-panel');
    await page.render(createElement(CalendarDayPanel, { day: '2026-11-03', entries: api.calendar, selectedAppointmentId: null, onSelect: (id) => { selected.push(id); }, onClose: () => undefined }));
    assert.equal(page.container.querySelectorAll('tbody tr').length, 5);
    assert.equal(page.container.textContent?.includes('DEMO/OUT/MIDNIGHT-END'), false);
    assert.ok(page.container.textContent?.includes('DEMO/OUT/CROSSES-MIDNIGHT'));
    const row = page.container.querySelector('tbody tr'); const pick = row?.querySelector('button'); assert.ok(pick instanceof HTMLButtonElement);
    await click(pick); assert.equal(selected[0], api.calendar[0]?.appointment.id);
    assert.equal(api.calls.length, 0);
  } finally { await page.close(); }
});

void test('one preview retains exact same-SKU order and visit identity, separates booked work from remainder and opens the selected visit', async () => {
  const { api, entries, first, second } = previewFixture(); const entry = entries[0]; const next = entries[1]; assert.ok(entry && next);
  const page = await domHarness(api); const selected: string[] = []; const opened: CalendarEntry[] = [];
  try {
    const { CalendarVisitPreview } = await import('../src/components/calendar-visit-preview');
    const render = (entry: CalendarEntry) => page.render(createElement(CalendarVisitPreview, { entry, entries, onSelect: (id) => { selected.push(id); }, onClose: () => undefined, onOpenVisit: (value) => { opened.push(value); } }));
    await render(entry);
    await waitFor(() => !button(page.container, en.manageVisit).disabled, 'selected visit detail');
    const preview = page.container.querySelector('section[aria-label="Visit preview"]'); assert.ok(preview);
    const booked = Array.from(preview.querySelectorAll('caption')).find(({ textContent }) => textContent === en.workForVisit)?.closest('table'); assert.ok(booked);
    assert.ok(booked.textContent?.includes('ORDER SECOND')); assert.equal(booked.textContent?.includes('ORDER FIRST'), false);
    assert.ok(booked.textContent?.includes('Delivery: 4')); assert.ok(booked.textContent?.includes('Installation: 1'));
    const remaining = preview.querySelector('details'); assert.ok(remaining); assert.ok(remaining.textContent?.includes('Installation: 2'));
    await click(button(preview, en.manageVisit)); assert.equal(opened[0]?.appointment.id, first.id);
    const nextButton = preview.querySelector('button[aria-label="Next visit"]'); assert.ok(nextButton instanceof HTMLButtonElement);
    await click(nextButton); assert.deepEqual(selected, [second.id]);
    const requestCount = api.calls.length;
    await render(next);
    assert.equal(page.container.querySelector('section[aria-label="Visit preview"]'), preview, 'The same preview stays mounted');
    const nextBooked = Array.from(preview.querySelectorAll('caption')).find(({ textContent }) => textContent === en.workForVisit)?.closest('table'); assert.ok(nextBooked);
    assert.ok(nextBooked.textContent?.includes('ORDER FIRST')); assert.equal(nextBooked.textContent?.includes('ORDER SECOND'), false);
    await click(button(preview, en.manageVisit)); assert.equal(opened[1]?.appointment.id, second.id);
    assert.equal(api.calls.length, requestCount, 'Both visits reuse their already-loaded exact delivery detail');
    assert.ok(preview.textContent?.includes(en.scheduleNotEta)); assert.equal(api.calls.some(({ method }) => method !== 'GET'), false);
  } finally { await page.close(); }
});

void test('preview Refresh retains its open remainder and mounted DOM, while removed appointments cannot open another visit', async () => {
  const { api, entries } = previewFixture(); const entry = entries[0]; assert.ok(entry);
  const page = await domHarness(api); let opened = false;
  try {
    const { CalendarVisitPreview } = await import('../src/components/calendar-visit-preview');
    await page.render(createElement(CalendarVisitPreview, { entry, entries, onSelect: () => undefined, onClose: () => undefined, onOpenVisit: () => { opened = true; } }));
    await waitFor(() => !button(page.container, en.manageVisit).disabled, 'initial preview');
    const preview = page.container.querySelector('section[aria-label="Visit preview"]'); const remaining = preview?.querySelector('details'); assert.ok(remaining);
    await act(async () => { remaining.open = true; });
    const read = api.defer(`/deliveries/${deliveryId}`);
    await click(button(page.container, en.refreshPreview));
    assert.equal(page.container.querySelector('section[aria-label="Visit preview"]'), preview); assert.equal(remaining.open, true);
    await act(async () => { read.reply(api.detail); });
    await waitFor(() => !button(page.container, en.manageVisit).disabled, 'refreshed preview');
    assert.equal(preview?.querySelector('details'), remaining); assert.equal(remaining.open, true);
    api.detail.delivery.appointments = api.detail.delivery.appointments.filter(({ id }) => id !== entry.appointment.id);
    await click(button(page.container, en.refreshPreview));
    await waitFor(() => page.container.textContent?.includes(en.appointmentRemoved) === true, 'removed visit notice');
    assert.equal(button(page.container, en.manageVisit).disabled, true); assert.equal(opened, false);
  } finally { await page.close(); }
});

void test('aborted older delivery reads cannot leak into another selected preview and invisible previews do not fetch', async () => {
  const { api, entries } = previewFixture(); const entry = entries[0]; assert.ok(entry);
  const otherId = '78000000-0000-4000-8000-000000000001';
  const otherEntry = { ...entry, deliveryId: otherId, pickingName: 'OTHER PICKING', customerName: 'Other customer' };
  const otherDetail = detailSchema.parse({ ...api.detail, delivery: { ...api.detail.delivery, id: otherId, source: { ...api.detail.delivery.source, pickingName: 'OTHER PICKING', customer: { ...api.detail.delivery.source.customer, name: 'Other customer', address: 'Other address 9' } } } });
  const oldRead = api.defer(`/deliveries/${deliveryId}`); const nextRead = api.defer(`/deliveries/${otherId}`);
  const page = await domHarness(api);
  try {
    const { CalendarVisitPreview } = await import('../src/components/calendar-visit-preview');
    const render = (entry: CalendarEntry, active = true) => page.render(createElement(CalendarVisitPreview, { entry, entries: [entry], active, onSelect: () => undefined, onClose: () => undefined, onOpenVisit: () => undefined }));
    await render(entry, false); assert.equal(api.calls.length, 0);
    await render(entry); await render(otherEntry);
    await act(async () => { nextRead.reply(otherDetail); });
    await waitFor(() => page.container.textContent?.includes('Other address 9') === true, 'new selected delivery');
    await act(async () => { oldRead.reply(api.detail); });
    assert.ok(page.container.textContent?.includes('Other address 9')); assert.equal(page.container.textContent?.includes('Synthetic Street 1'), false);
    const before = api.calls.length; await render(otherEntry, false); assert.equal(api.calls.length, before);
  } finally { await page.close(); }
});

void test('calendar workspace states provide usable labels in English, Italian, Russian and Uzbek', async () => {
  const page = await domHarness(new ApiFixture());
  try {
    const { CalendarVisitPreview } = await import('../src/components/calendar-visit-preview');
    for (const [locale, labels] of [['en', en], ['it', it], ['ru', ru], ['uz', uz]] as const) {
      await page.render(createElement(CalendarVisitPreview, { entry: null, entries: [], onSelect: () => undefined, onClose: () => undefined, onOpenVisit: () => undefined }), locale);
      assert.ok(page.container.textContent?.includes(labels.noSelection)); assert.ok(page.container.textContent?.includes(labels.panelHint));
    }
  } finally { await page.close(); }
});
