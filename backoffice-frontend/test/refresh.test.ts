import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { z } from 'zod';
import { workLineSchema, appointmentSchema, calendarSchema, crewSchema, importSchema, templateSchema, userSchema } from '../src/lib/contracts';
import { routeDraftSchema } from '../src/lib/route-drafts';
import { ApiFixture, button, click, deliveryId, detailFixture, dialogWithTitle, domHarness, editInput, hasToast, listFixture, openVisitBooking, settle, user, waitFor } from './refresh-fixtures';

void test('dashboard refresh retains its table during pending/failure and the newest view response wins', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  try {
    const { Backoffice } = await import('../src/components/backoffice');
    await page.render(createElement(Backoffice));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('.delivery-table') !== null, 'initial dashboard data');
    const table = document.querySelector('.delivery-table');
    const row = table?.querySelector('tbody tr');
    assert.ok(table);
    assert.ok(row);
    const pending = api.defer('/deliveries');
    await click(button(document, '↻ Refresh'));
    assert.equal(pending.called, true);
    assert.equal(document.querySelector('.delivery-table'), table);
    assert.equal(table.querySelector('tbody tr'), row);
    assert.equal(table.isConnected, true);
    await act(async () => { pending.reply({ message: 'DEMO refresh unavailable' }, 503); });
    await waitFor(() => document.body.textContent?.includes('DEMO refresh unavailable') === true, 'dashboard refresh error');
    assert.match(document.body.textContent ?? '', /Previously loaded data is still shown/);
    assert.equal(document.querySelector('.delivery-table'), table);
    assert.match(table.textContent ?? '', /DEMO\/OUT\/REFRESH/);

    const older = api.defer('/deliveries', 'GET', '?view=inbox&page=1');
    await click(button(document, '↻ Refresh'));
    assert.equal(older.called, true);
    const newer = api.defer('/deliveries', 'GET', '?view=planned&page=1');
    const planned = Array.from(document.querySelectorAll('nav[aria-label="Delivery views"] button')).find((entry) => entry.textContent?.includes('Planned'));
    assert.ok(planned instanceof page.dom.window.HTMLButtonElement);
    await click(planned);
    assert.equal(newer.called, true);
    await act(async () => { newer.reply(listFixture('DEMO/OUT/NEWEST')); });
    await waitFor(() => table.textContent?.includes('DEMO/OUT/NEWEST') === true, 'newest dashboard response');
    await act(async () => { older.reply(listFixture('DEMO/OUT/STALE')); });
    await settle();
    assert.equal(document.querySelector('.delivery-table'), table);
    assert.match(table.textContent ?? '', /DEMO\/OUT\/NEWEST/);
    assert.doesNotMatch(table.textContent ?? '', /DEMO\/OUT\/STALE/);
    assert.equal(planned.classList.contains('active'), true);
  } finally { await page.close(); }
});

void test('Routes navigation keeps the selected draft in the URL and opens it after reload', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const id = '50000000-0000-4000-8000-000000000091';
  const instant = '2026-12-07T08:00:00.000Z';
  const name = 'DEMO · Reopen saved route';
  const point = { id: 'demo-depot', name: 'Demo depot', latitude: 38, longitude: 15 };
  const draft = routeDraftSchema.parse({
    id, name, version: 1, createdAt: instant, updatedAt: instant, departAt: instant, crewId: null, vehicleId: null,
    startPointId: point.id, endPointId: point.id, manualEstimates: [], stops: [{ deliveryId, workMinutes: 25 }],
    jobs: [], pointContexts: [], warnings: [],
    timeline: { departAt: instant, startPointId: point.id, endPointId: point.id, stops: [], returnDepartAt: null, returnAt: null,
      returnTravelMinutes: null, returnTravelSource: null, travelMinutes: null, workMinutes: 25, waitingMinutes: null, totalMinutes: null },
  });
  const drafts = [{ id, name, departAt: instant, version: 1, stopCount: 1, updatedAt: instant }];
  function routeCatalog() {
    api.defer('/routes').reply({ drafts, points: [point] });
    api.defer('/routes/jobs').reply({ jobs: [], anchorHasCoordinates: null });
    const load = api.defer('/routes/' + id);
    load.reply(draft);
    api.defer('/routes/preview', 'POST').reply(draft);
    return load;
  }
  const first = routeCatalog();
  api.defer('/routes/catalogue', 'GET', '?page=1&pageSize=10').reply({
    drafts, pagination: { page: 1, pageSize: 10, total: 1, totalPages: 1 }, totalDrafts: 1,
  });

  const page = await domHarness(api);
  const resizeOriginal = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  const scrollOriginal = Object.getOwnPropertyDescriptor(page.dom.window.HTMLElement.prototype, 'scrollIntoView');
  class TestResizeObserver implements ResizeObserver {
    disconnect() {}
    observe() {}
    unobserve() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: TestResizeObserver });
  Object.defineProperty(page.dom.window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} });
  try {
    const { default: HomePage } = await import('../src/app/page');
    const { document, history, location } = page.dom.window;
    const params = () => new URLSearchParams(location.search);
    const openFromAddress = async () => {
      await page.render(await HomePage({ searchParams: Promise.resolve(Object.fromEntries(params())) }));
    };
    history.replaceState(null, '', '/?section=deliveries&view=assigned');
    const historyLength = history.length;
    await openFromAddress();
    await waitFor(() => document.querySelectorAll('nav[aria-label="Delivery views"] button[aria-current="page"]').length > 0, 'assigned delivery navigation');
    assert.match(document.querySelector('nav[aria-label="Delivery views"] button[aria-current="page"]')?.textContent ?? '', /Assigned/);
    const routes = document.querySelector<HTMLButtonElement>('button[aria-label="Routes"]');
    assert.ok(routes);
    await click(routes);
    assert.equal(params().get('section'), 'routes');
    assert.equal(params().get('view'), 'assigned');
    assert.equal(params().get('routeDraft'), null);
    await waitFor(() => document.querySelector('[aria-label="Route draft"]') !== null, 'route selector');
    const selector = document.querySelector('[aria-label="Route draft"]');
    assert.ok(selector instanceof HTMLButtonElement);
    await click(selector);
    const result = () => Array.from(document.querySelectorAll<HTMLElement>('[cmdk-item]')).find((item) => item.textContent?.includes(name));
    await waitFor(() => result() !== undefined, 'saved route search result');
    const option = result();
    assert.ok(option);
    await act(async () => { option.click(); });
    await waitFor(() => first.called && params().get('routeDraft') === id, 'selected route and address');
    assert.equal(history.length, historyLength);

    await page.render(null);
    const reloaded = routeCatalog();
    await openFromAddress();
    await waitFor(() => reloaded.called && document.querySelector('[aria-label="Route draft"]')?.textContent?.includes(name) === true, 'saved route reopened by URL');
    assert.equal(params().get('routeDraft'), id);
    await click(button(document, 'New draft'));
    assert.equal(params().get('section'), 'routes');
    assert.equal(params().get('routeDraft'), null);
    assert.equal(history.length, historyLength);
  } finally {
    if (resizeOriginal) Object.defineProperty(globalThis, 'ResizeObserver', resizeOriginal); else Reflect.deleteProperty(globalThis, 'ResizeObserver');
    if (scrollOriginal) Object.defineProperty(page.dom.window.HTMLElement.prototype, 'scrollIntoView', scrollOriginal);
    else Reflect.deleteProperty(page.dom.window.HTMLElement.prototype, 'scrollIntoView');
    page.dom.window.history.replaceState(null, '', '/');
    await page.close();
  }
});

void test('delivery header replaces loading labels even when a browser translator has replaced their text nodes', async () => {
  const api = new ApiFixture();
  const pending = api.defer(`/deliveries/${deliveryId}`);
  const page = await domHarness(api);
  try {
    const { DeliveryPanel } = await import('../src/components/delivery-panel');
    await page.render(createElement(DeliveryPanel, { id: deliveryId, user, onClose: () => undefined, onChanged: () => undefined }));
    const panel = page.dom.window.document.querySelector('.delivery-panel');
    assert.ok(panel);
    const title = panel.querySelector('header h2');
    const orders = panel.querySelector('.panel-identity .muted');
    assert.equal(title?.textContent, 'Loading delivery');
    assert.equal(orders?.textContent, 'Source picking');
    for (const label of [title?.querySelector('span') ?? title, orders]) {
      const text = label?.firstChild;
      assert.ok(text instanceof page.dom.window.Text);
      const translated = page.dom.window.document.createElement('font');
      translated.textContent = text.textContent;
      text.replaceWith(translated);
    }

    await act(async () => { pending.reply(api.detail); });
    await waitFor(() => title?.textContent === 'DEMO/OUT/REFRESH', 'loaded Picking title');
    assert.equal(panel.querySelector('header h2'), title, 'The dialog name and focus target stay mounted');
    assert.equal(panel.querySelector('.panel-identity .muted')?.textContent, 'DEMO/SO/REFRESH');
    assert.equal(panel.getAttribute('translate'), 'no', 'The portaled drawer has its own translation boundary');
  } finally { await page.close(); }
});

void test('delivery refresh preserves DOM, draft text, scroll and expanded sections across revisions', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  try {
    const { DeliveryPanel } = await import('../src/components/delivery-panel');
    await page.render(createElement(DeliveryPanel, { id: deliveryId, user, onClose: () => undefined, onChanged: () => undefined }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('textarea[name="notes"]') !== null, 'delivery instructions');
    const panel = document.querySelector('.delivery-panel');
    const body = document.querySelector('.panel-body');
    const notes = document.querySelector('textarea[name="notes"]');
    assert.ok(panel);
    assert.ok(body instanceof page.dom.window.HTMLElement);
    assert.ok(notes instanceof page.dom.window.HTMLTextAreaElement);
    const form = notes.closest('form');
    assert.ok(form);
    await click(button(panel, 'Overview'));
    await editInput(notes, 'Unsaved operator draft');
    body.scrollTop = 410;
    const sameRevision = api.defer(`/deliveries/${deliveryId}`);
    await click(button(panel, '↻ Refresh'));
    assert.equal(document.querySelector('.panel-body'), body);
    assert.equal(document.querySelector('textarea[name="notes"]'), notes);
    assert.equal(notes.value, 'Unsaved operator draft');
    assert.equal(body.scrollTop, 410);
    await act(async () => { sameRevision.reply(detailFixture(2, 'DEMO refreshed customer')); });
    await waitFor(() => panel.textContent?.includes('DEMO refreshed customer') === true, 'refresh with an unrelated update');
    assert.equal(document.querySelector('textarea[name="notes"]'), notes);
    assert.equal(notes.value, 'Unsaved operator draft');
    assert.equal(body.scrollTop, 410);
    assert.doesNotMatch(form.textContent ?? '', /Use latest data/);

    const newRevision = api.defer(`/deliveries/${deliveryId}`);
    await click(button(panel, '↻ Refresh'));
    const changed = detailFixture(3, 'DEMO newer customer');
    changed.delivery.instructions.notes = 'Newer saved instructions';
    changed.delivery.instructions.parking = 'Use the loading bay';
    await act(async () => { newRevision.reply(changed); });
    await waitFor(() => panel.textContent?.includes('DEMO newer customer') === true, 'new server revision');
    assert.equal(document.querySelector('.panel-body'), body);
    assert.equal(document.querySelector('textarea[name="notes"]'), notes);
    assert.equal(notes.value, 'Unsaved operator draft');
    assert.equal(body.scrollTop, 410);
    assert.match(form.textContent ?? '', /current input has been kept/);
    const mutationCount = api.calls.filter((call) => call.method === 'PATCH').length;
    await act(async () => { form.dispatchEvent(new page.dom.window.Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
    assert.equal(api.calls.filter((call) => call.method === 'PATCH').length, mutationCount, 'A refresh must not silently adopt a new version for an old draft');
    assert.match(form.textContent ?? '', /record changed while this form was open/);
    await click(button(form, 'Use latest data'));
    const latestNotes = document.querySelector('textarea[name="notes"]');
    assert.equal(latestNotes, notes);
    assert.equal(notes.value, 'Unsaved operator draft');
    assert.equal(form.querySelector('input[name="parking"]')?.getAttribute('value'), 'Use the loading bay');
    assert.doesNotMatch(form.textContent ?? '', /Use latest data/);
    const save = api.defer(`/deliveries/${deliveryId}/instructions`, 'PATCH');
    await act(async () => { form.dispatchEvent(new page.dom.window.Event('submit', { bubbles: true, cancelable: true })); });
    assert.equal(save.called, true);
    const call = api.calls.find((entry) => entry.pathname.endsWith('/instructions') && entry.method === 'PATCH');
    assert.deepEqual(z.object({ version: z.number(), notes: z.string(), parking: z.string() }).parse(call?.body), { version: 3, notes: 'Unsaved operator draft', parking: 'Use the loading bay' });
    changed.delivery.version = 4;
    changed.delivery.instructions.notes = 'Unsaved operator draft';
    await act(async () => { save.reply(changed); });
    await waitFor(() => hasToast(document, 'Saved'), 'rebased instructions saved');

    const issues = button(panel, 'Issues & returns');
    assert.equal(issues.getAttribute('aria-expanded'), 'false');
    await click(issues);
    assert.equal(issues.getAttribute('aria-expanded'), 'true');
    const registration = Array.from(panel.querySelectorAll('details')).find((entry) => entry.querySelector('summary')?.textContent === 'Register an issue as operator');
    assert.ok(registration);
    registration.open = true;
    const description = registration.querySelector('textarea[name="description"]');
    assert.ok(description instanceof page.dom.window.HTMLTextAreaElement);
    await act(async () => { description.value = 'Unsaved issue description'; description.dispatchEvent(new page.dom.window.Event('input', { bubbles: true })); });
    body.scrollTop = 275;
    const issueRefresh = api.defer(`/deliveries/${deliveryId}`);
    await click(button(panel, '↻ Refresh'));
    assert.equal(registration.open, true);
    assert.equal(description.isConnected, true);
    await act(async () => { issueRefresh.reply(detailFixture(5, 'DEMO refreshed while viewing issues')); });
    await waitFor(() => panel.textContent?.includes('DEMO refreshed while viewing issues') === true, 'issue-section refresh');
    assert.equal(registration.isConnected, true);
    assert.equal(registration.open, true);
    assert.equal(description.value, 'Unsaved issue description');
    assert.equal(body.scrollTop, 275);
    assert.equal(button(panel, 'Issues & returns'), issues);
    assert.equal(issues.getAttribute('aria-expanded'), 'true');
    const failed = api.defer(`/deliveries/${deliveryId}`);
    await click(button(panel, '↻ Refresh'));
    await act(async () => { failed.reply({ message: 'DEMO detail unavailable' }, 503); });
    await waitFor(() => panel.querySelector('[role="alert"]')?.textContent?.includes('DEMO detail unavailable') === true, 'detail refresh failure');
    assert.equal(document.querySelector('.panel-body'), body);
    assert.equal(issues.getAttribute('aria-expanded'), 'true');
    assert.equal(registration.open, true);
    assert.equal(description.value, 'Unsaved issue description');
    assert.equal(body.scrollTop, 275);
  } finally { await page.close(); }
});

void test('a late refresh cannot overwrite a committed delivery mutation or reset its form', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  let changes = 0;
  try {
    const { DeliveryPanel } = await import('../src/components/delivery-panel');
    await page.render(createElement(DeliveryPanel, { id: deliveryId, user, onClose: () => undefined, onChanged: () => { changes++; } }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('textarea[name="notes"]') !== null, 'delivery form');
    const panel = document.querySelector('.delivery-panel');
    const body = document.querySelector('.panel-body');
    const notes = document.querySelector('textarea[name="notes"]');
    assert.ok(panel);
    assert.ok(body instanceof page.dom.window.HTMLElement);
    assert.ok(notes instanceof page.dom.window.HTMLTextAreaElement);
    const form = notes.closest('form');
    assert.ok(form);
    await click(button(panel, 'Overview'));
    await editInput(notes, 'Mutation draft');
    const mutation = api.defer(`/deliveries/${deliveryId}/instructions`, 'PATCH');
    await act(async () => { form.dispatchEvent(new page.dom.window.Event('submit', { bubbles: true, cancelable: true })); });
    assert.equal(mutation.called, true);
    const staleRefresh = api.defer(`/deliveries/${deliveryId}`);
    await click(button(panel, '↻ Refresh'));
    assert.equal(staleRefresh.called, true);
    const committed = detailFixture(3, 'DEMO mutation committed');
    committed.delivery.instructions.notes = 'Mutation draft';
    await act(async () => { mutation.reply(committed); });
    await waitFor(() => panel.textContent?.includes('DEMO mutation committed') === true, 'committed mutation response');
    assert.equal(changes, 1);
    await act(async () => { staleRefresh.reply(detailFixture(2, 'DEMO stale refresh')); });
    await settle();
    assert.equal(document.querySelector('.panel-body'), body);
    assert.equal(document.querySelector('textarea[name="notes"]'), notes);
    assert.equal(notes.value, 'Mutation draft');
    assert.match(panel.textContent ?? '', /DEMO mutation committed/);
    assert.doesNotMatch(panel.textContent ?? '', /DEMO stale refresh/);
    assert.equal(body.getAttribute('aria-busy'), 'false');
    await waitFor(() => hasToast(document, 'Saved'), 'committed save toast');
    assert.doesNotMatch(form.textContent ?? '', /\bSaved\b/);
    const toaster = document.querySelector('[data-sonner-toaster]');
    assert.ok(toaster);
    assert.equal(toaster.closest('[aria-hidden="true"]'), null, 'The live toast stays exposed while the dialog is open');
  } finally { await page.close(); }
});

void test('calendar refresh retains the grid, current day mode, anchor date, bookings and scroll on success/failure', { concurrency: false }, async () => {
  const api = new ApiFixture();
  api.calendar = calendarSchema.parse([{ deliveryId, pickingName: 'DEMO calendar booking', customerName: 'DEMO calendar customer',
    appointment: { id: '50000000-0000-4000-8000-000000000010', startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      status: 'booked', cancellationReason: null, returnRequestId: null, assignments: [], results: [] } }]);
  const page = await domHarness(api);
  try {
    const { Calendar } = await import('../src/components/calendar');
    await page.render(createElement(Calendar, { refreshKey: 0, onOpen: () => undefined }));
    const document = page.dom.window.document;
    await click(button(document, 'Day'));
    await waitFor(() => !button(document, '↻ Refresh').disabled, 'day calendar load');
    const scroll = document.querySelector('.calendar-scroll');
    const grid = document.querySelector('.calendar-grid');
    const event = document.querySelector('.calendar-event');
    const date = document.querySelector('#calendar-date');
    assert.ok(scroll instanceof page.dom.window.HTMLElement);
    assert.ok(grid);
    assert.ok(event);
    assert.ok(date instanceof page.dom.window.HTMLInputElement);
    const anchor = date.value;
    scroll.scrollTop = 615;
    const pending = api.defer('/calendar');
    await click(button(document, '↻ Refresh'));
    assert.equal(document.querySelector('.calendar-grid'), grid);
    assert.equal(document.querySelector('.calendar-event'), event);
    assert.equal(scroll.scrollTop, 615);
    await act(async () => { pending.reply(api.calendar); });
    await waitFor(() => !button(document, '↻ Refresh').disabled, 'calendar refresh response');
    assert.equal(document.querySelector('.calendar-scroll'), scroll);
    assert.equal(document.querySelector('.calendar-grid'), grid);
    assert.equal(document.querySelector('.calendar-event'), event);
    assert.equal(scroll.scrollTop, 615);
    assert.equal(date.value, anchor);
    assert.equal(button(document, 'Day').classList.contains('active'), true);
    const failed = api.defer('/calendar');
    await click(button(document, '↻ Refresh'));
    await act(async () => { failed.reply({ message: 'DEMO calendar unavailable' }, 503); });
    await waitFor(() => document.body.textContent?.includes('DEMO calendar unavailable') === true, 'calendar refresh failure');
    assert.equal(document.querySelector('.calendar-grid'), grid);
    assert.equal(document.querySelector('.calendar-event'), event);
    assert.equal(scroll.scrollTop, 615);
    assert.equal(date.value, anchor);
    assert.match(document.body.textContent ?? '', /Previously loaded bookings are still displayed/);
  } finally { await page.close(); }
});

void test('directory refresh retains mounted crew rows and an open crew draft when the server revision changes', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const crew = crewSchema.parse({ id: '50000000-0000-4000-8000-000000000020', version: 1, name: 'DEMO initial crew', classification: 'indoor', area: 'Messina', enabled: true,
    people: [{ id: '50000000-0000-4000-8000-000000000021', name: 'DEMO participant', external: false }] });
  api.crews = [crew];
  api.templates = [templateSchema.parse({ id: '50000000-0000-4000-8000-000000000022', version: 1, title: 'DEMO task', severity: 'low', order: 1, checklist: ['DEMO check'], enabled: true, requiredSkillIds: [] })];
  const page = await domHarness(api);
  try {
    const { Directory } = await import('../src/components/directory');
    await page.render(createElement(Directory, { user: userSchema.parse({ ...user, role: 'admin' }) }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('.crews-table tbody tr') !== null, 'crew directory');
    const row = document.querySelector('.crews-table tbody tr');
    const region = document.querySelector('.crews-table-region');
    assert.ok(row);
    assert.ok(region);
    const refresh = button(document, '↻ Refresh');
    const manageCrew = Array.from(document.querySelectorAll('button')).find((candidate) => candidate.getAttribute('aria-label') === `Manage crew ${crew.name}`);
    assert.ok(manageCrew);
    await click(manageCrew);
    const editor = document.querySelector('.dialog');
    const name = editor?.querySelector('input[name="name"]');
    assert.ok(editor instanceof page.dom.window.HTMLElement);
    assert.ok(name instanceof page.dom.window.HTMLInputElement);
    await act(async () => { name.value = 'Unsaved crew draft'; name.dispatchEvent(new page.dom.window.Event('input', { bubbles: true })); });
    editor.scrollTop = 190;
    const next = api.defer('/crews');
    await click(refresh);
    assert.equal(document.querySelector('.crews-table tbody tr'), row);
    assert.equal(document.querySelector('.dialog'), editor);
    assert.equal(name.value, 'Unsaved crew draft');
    await act(async () => { next.reply([{ ...crew, version: 2, name: 'DEMO updated server crew' }]); });
    await waitFor(() => row.textContent?.includes('DEMO updated server crew') === true, 'updated directory revision');
    assert.equal(document.querySelector('.crews-table-region'), region);
    assert.equal(document.querySelector('.crews-table tbody tr'), row);
    assert.equal(document.querySelector('.dialog'), editor);
    assert.equal(editor.querySelector('input[name="name"]'), name);
    assert.equal(name.value, 'Unsaved crew draft');
    assert.equal(editor.scrollTop, 190);
    assert.match(editor.textContent ?? '', /draft and its original version are preserved/);
    const failed = api.defer('/crews');
    await click(refresh);
    await act(async () => { failed.reply({ message: 'DEMO directory unavailable' }, 503); });
    await waitFor(() => document.body.textContent?.includes('DEMO directory unavailable') === true, 'directory failure');
    assert.equal(document.querySelector('.crews-table-region'), region);
    assert.equal(document.querySelector('.dialog'), editor);
    assert.equal(name.value, 'Unsaved crew draft');
    assert.equal(editor.scrollTop, 190);
  } finally { await page.close(); }
});

void test('source-sync refresh retains expanded diagnostics and loaded rows during pending/failure', { concurrency: false }, async () => {
  const api = new ApiFixture();
  api.imports = [importSchema.parse({ id: '50000000-0000-4000-8000-000000000030', status: 'succeeded', startedAt: '2026-11-03T08:00:00Z',
    finishedAt: '2026-11-03T08:00:01Z', processed: 20, error: null, details: ['DEMO diagnostics'] })];
  const page = await domHarness(api);
  try {
    const { Backoffice } = await import('../src/components/backoffice');
    await page.render(createElement(Backoffice));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('.delivery-table') !== null, 'workspace');
    const sourceSync = Array.from(document.querySelectorAll('nav[aria-label="Backoffice sections"] button')).find((entry) => entry.textContent?.includes('Source sync'));
    assert.ok(sourceSync instanceof page.dom.window.HTMLButtonElement);
    await click(sourceSync);
    await waitFor(() => document.querySelector('details summary')?.textContent === 'Run details', 'source-sync diagnostics');
    const diagnostics = document.querySelector('details');
    const row = diagnostics?.closest('tr');
    assert.ok(diagnostics);
    assert.ok(row);
    diagnostics.open = true;
    const refreshHistory = button(document, '↻ Refresh history');
    const pending = api.defer('/imports');
    await click(refreshHistory);
    assert.equal(diagnostics.open, true);
    assert.equal(row.isConnected, true);
    await act(async () => { pending.reply(api.imports); });
    await waitFor(() => !refreshHistory.disabled, 'source-sync refresh');
    assert.equal(document.querySelector('details'), diagnostics);
    assert.equal(diagnostics.open, true);
    const failed = api.defer('/imports');
    await click(refreshHistory);
    await act(async () => { failed.reply({ message: 'DEMO source-sync unavailable' }, 503); });
    await waitFor(() => document.body.textContent?.includes('DEMO source-sync unavailable') === true, 'source-sync failure');
    assert.equal(document.querySelector('details'), diagnostics);
    assert.equal(diagnostics.open, true);
    assert.equal(row.isConnected, true);
  } finally { await page.close(); }
});

void test('source-sync polls import progress and updates an expanded row in place', { concurrency: false }, async (context) => {
  const api = new ApiFixture();
  const running = importSchema.parse({
    id: '50000000-0000-4000-8000-000000000032', status: 'running', startedAt: '2026-11-03T08:00:00Z',
    finishedAt: null, processed: 107, error: null, details: ['Initial import trace'],
  });
  api.imports = [running];
  const page = await domHarness(api);
  try {
    const { Backoffice } = await import('../src/components/backoffice');
    await page.render(createElement(Backoffice));
    const { window } = page.dom;
    const { document } = window;
    await waitFor(() => document.querySelector('.delivery-table') !== null, 'workspace');
    const nav = document.querySelector('nav[aria-label="Backoffice sections"]');
    assert.ok(nav);
    const sourceSync = Array.from(nav.querySelectorAll('button')).find((entry) => entry.textContent?.includes('Source sync'));
    assert.ok(sourceSync);

    // Control only the page's polling timers so UI and React timers keep their normal lifecycle.
    const schedule = window.setTimeout.bind(window);
    const cancel = window.clearTimeout.bind(window);
    const timers = new Map<number, { delay: number; callback: () => void }>();
    let nextTimerId = -1;
    context.mock.method(window, 'setTimeout', (callback: () => void, delay?: number, ...args: unknown[]) => {
      if (delay !== 2_000 && delay !== 10_000) return schedule(callback, delay, ...args);
      const id = nextTimerId--;
      timers.set(id, { delay, callback });
      return id;
    });
    context.mock.method(window, 'clearTimeout', (id?: number) => {
      if (id === undefined || !timers.delete(id)) cancel(id);
    });
    async function firePoll(delay: number) {
      const [next] = timers;
      assert.ok(next);
      assert.equal(timers.size, 1);
      const [id, timer] = next;
      assert.equal(timer.delay, delay);
      timers.delete(id);
      await act(async () => { timer.callback(); });
    }

    await click(sourceSync);
    const diagnostics = document.querySelector('details');
    const row = diagnostics?.closest('tr');
    assert.ok(diagnostics);
    assert.ok(row);
    diagnostics.open = true;
    assert.equal(row.cells[2]?.textContent, 'running');
    assert.equal(row.cells[3]?.textContent, '107');

    const pending = api.defer('/imports');
    await firePoll(2_000);
    assert.equal(pending.called, true);
    assert.equal(timers.size, 0, 'The next poll waits for the current request');
    assert.equal(diagnostics.open, true);
    assert.equal(row.cells[3]?.textContent, '107');

    await act(async () => { pending.reply([{ ...running, processed: 315, details: ['Import still running'] }]); });
    assert.equal(row.cells[3]?.textContent, '315');
    assert.match(diagnostics.textContent ?? '', /Import still running/);
    api.imports = [{ ...running, status: 'succeeded', finishedAt: '2026-11-03T08:00:15Z', processed: 784, details: ['Import finished'] }];
    await firePoll(2_000);
    assert.equal(row.cells[2]?.textContent, 'succeeded');
    assert.equal(row.cells[3]?.textContent, '784');
    assert.equal(document.querySelector('details'), diagnostics);
    assert.equal(diagnostics.open, true);
    assert.match(diagnostics.textContent ?? '', /Import finished/);
    assert.deepEqual(Array.from(timers.values(), (timer) => timer.delay), [10_000]);
  } finally { await page.close(); }
});

void test('source sync reports the import outcome even when the command returns HTTP success', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  try {
    const { Backoffice } = await import('../src/components/backoffice');
    await page.render(createElement(Backoffice));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('.delivery-table') !== null, 'workspace');
    const sourceSync = Array.from(document.querySelectorAll('nav[aria-label="Backoffice sections"] button')).find((entry) => entry.textContent?.includes('Source sync'));
    assert.ok(sourceSync instanceof page.dom.window.HTMLButtonElement);
    await click(sourceSync);
    const runImport = button(document, '⇄ Run import');
    await waitFor(() => !runImport.disabled, 'ready import command');
    const response = api.defer('/imports', 'POST');
    const failedImport = importSchema.parse({ id: '50000000-0000-4000-8000-000000000031', status: 'failed', startedAt: '2026-11-03T08:00:00Z', finishedAt: '2026-11-03T08:00:01Z', processed: 0, error: 'DEMO import failed', details: ['DEMO diagnostics'] });
    await click(runImport);
    assert.equal(response.called, true);
    api.imports = [failedImport];
    await act(async () => { response.reply(failedImport, 201); });
    await waitFor(() => hasToast(document, 'Import failed', 'error'), 'failed import toast');
    assert.equal(hasToast(document, 'Import completed'), false);
    await waitFor(() => document.querySelector('tbody tr')?.textContent?.includes('DEMO import failed') === true, 'persistent import diagnostics');
  } finally { await page.close(); }
});

void test('primary booking keeps its receipt and time draft when the next action changes', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  const bookingBody = z.object({ version: z.number().int().positive(), requestId: z.uuid(), startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }), returnRequestId: z.uuid().optional(), workLines: z.array(workLineSchema).min(1) }).strict();
  try {
    const { DeliveryPanel } = await import('../src/components/delivery-panel');
    const render = (refreshKey: number) => page.render(createElement(DeliveryPanel, { id: deliveryId, user, refreshKey, onClose: () => undefined, onChanged: () => undefined }));
    await render(0);
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('textarea[name="notes"]') !== null, 'loaded delivery');
    const panel = document.querySelector('.delivery-panel');
    assert.ok(panel);
    const primaryAction = panel.querySelector('[data-drawer-primary="book"]');
    assert.ok(primaryAction);
    const bookingForm = await openVisitBooking(document, primaryAction);
    const bookingDialog = dialogWithTitle(document, 'Book a new appointment');
    const start = bookingForm.querySelector('input[data-booking-field="startsAt"]');
    assert.ok(start instanceof page.dom.window.HTMLInputElement);
    async function fillAndSubmit(day: string) {
      const startsAt = bookingForm.querySelector('input[data-booking-field="startsAt"]');
      const endsAt = bookingForm.querySelector('input[data-booking-field="endsAt"]');
      assert.ok(startsAt instanceof page.dom.window.HTMLInputElement);
      assert.ok(endsAt instanceof page.dom.window.HTMLInputElement);
      await editInput(startsAt, `${day}T09:00`);
      await editInput(endsAt, `${day}T10:00`);
      await act(async () => {
        bookingForm.dispatchEvent(new page.dom.window.Event('submit', { bubbles: true, cancelable: true }));
      });
    }
    const firstResponse = api.defer(`/deliveries/${deliveryId}/appointments`, 'POST');
    await fillAndSubmit('2026-11-05');
    assert.equal(firstResponse.called, true);
    const firstCall = api.calls.find((call) => call.pathname === `/deliveries/${deliveryId}/appointments` && call.method === 'POST');
    assert.ok(firstCall);
    const first = bookingBody.parse(firstCall.body);
    assert.equal(first.version, 1);
    await act(async () => { firstResponse.reply({ message: 'DEMO response lost; server outcome is uncertain' }, 503); });
    await waitFor(() => hasToast(document, 'DEMO response lost; server outcome is uncertain', 'error'), 'uncertain booking failure');
    const retryResponse = api.defer(`/deliveries/${deliveryId}/appointments`, 'POST');
    await fillAndSubmit('2026-11-05');
    assert.equal(retryResponse.called, true);
    const retryCall = api.calls.filter((call) => call.pathname === `/deliveries/${deliveryId}/appointments` && call.method === 'POST').at(-1);
    assert.ok(retryCall);
    assert.deepEqual(bookingBody.parse(retryCall.body), first, 'An exact uncertain retry must keep the original request receipt and payload');
    await act(async () => { retryResponse.reply({ message: 'DEMO response still uncertain' }, 503); });
    await waitFor(() => hasToast(document, 'DEMO response still uncertain', 'error'), 'second uncertain response');

    const refreshed = detailFixture(2);
    const earlierBooking = appointmentSchema.parse({ id: '50000000-0000-4000-8000-000000000040', startsAt: first.startsAt, endsAt: first.endsAt,
      status: 'booked', cancellationReason: null, returnRequestId: null, assignments: [], results: [] });
    refreshed.delivery.appointments = [earlierBooking];
    refreshed.lineServices = refreshed.lineServices?.map((line) => ({ ...line, reservedDeliveryMilli: 250, availableDeliveryMilli: 750 }));
    refreshed.progress = 'planned'; refreshed.views = ['planned']; refreshed.coverage = { assigned: 0, total: 1 };
    const refreshResponse = api.defer(`/deliveries/${deliveryId}`);
    await render(1);
    await act(async () => { refreshResponse.reply(refreshed); });
    await waitFor(() => bookingForm.textContent?.includes('Use latest data') === true, 'new server revision and preserved old draft');
    assert.equal(panel.querySelector('[data-drawer-primary="assign"]'), primaryAction);
    assert.equal(start.isConnected, true);
    assert.equal(start.value, '2026-11-05T09:00');
    await click(button(bookingForm, 'Use latest data'));
    const resetStart = bookingForm.querySelector('input[data-booking-field="startsAt"]');
    assert.equal(resetStart, start);
    assert.equal(start.value, '2026-11-05T09:00');
    const newResponse = api.defer(`/deliveries/${deliveryId}/appointments`, 'POST');
    await fillAndSubmit('2026-11-06');
    assert.equal(newResponse.called, true);
    const latestCall = api.calls.filter((call) => call.pathname === `/deliveries/${deliveryId}/appointments` && call.method === 'POST').at(-1);
    assert.ok(latestCall);
    const latest = bookingBody.parse(latestCall.body);
    assert.equal(latest.version, 2);
    assert.notEqual(latest.requestId, first.requestId, 'Explicitly accepting a fresh server version must start a new booking intent');
    assert.equal(latest.startsAt, '2026-11-06T08:00:00.000Z');
    const duringSave = api.defer(`/deliveries/${deliveryId}`);
    await render(2);
    const concurrentRevision = { ...refreshed, delivery: { ...refreshed.delivery, version: 3 },
      lineServices: refreshed.lineServices?.map((line) => ({ ...line, reservedDeliveryMilli: 500, availableDeliveryMilli: 500 })) };
    await act(async () => { duringSave.reply(concurrentRevision); });
    await waitFor(() => bookingForm.textContent?.includes('Use latest data') === true, 'new revision while booking response is pending');
    const guardedReset = button(bookingForm, 'Use latest data');
    assert.equal(guardedReset.disabled, true, 'A pending receipt must not be reset while its request is still unresolved');
    const callsBeforeDuplicate = api.calls.filter((call) => call.method === 'POST').length;
    await act(async () => { bookingForm.dispatchEvent(new page.dom.window.Event('submit', { bubbles: true, cancelable: true })); });
    assert.equal(api.calls.filter((call) => call.method === 'POST').length, callsBeforeDuplicate, 'Programmatic duplicate submits must not issue a second pending command');
    await act(async () => { newResponse.reply({ message: 'DEMO pending command failed' }, 503); });
    await waitFor(() => !guardedReset.disabled, 'pending command settled');
    await click(guardedReset);
    const finalResponse = api.defer(`/deliveries/${deliveryId}/appointments`, 'POST');
    await fillAndSubmit('2026-11-07');
    assert.equal(finalResponse.called, true);
    const finalCall = api.calls.filter((call) => call.pathname === `/deliveries/${deliveryId}/appointments` && call.method === 'POST').at(-1);
    assert.ok(finalCall);
    const finalBody = bookingBody.parse(finalCall.body);
    assert.equal(finalBody.version, 3);
    assert.notEqual(finalBody.requestId, latest.requestId);
    const saved = detailFixture(4);
    saved.delivery.appointments = [earlierBooking, appointmentSchema.parse({ ...earlierBooking, id: '50000000-0000-4000-8000-000000000041', startsAt: finalBody.startsAt, endsAt: finalBody.endsAt })];
    saved.progress = 'planned'; saved.views = ['planned']; saved.coverage = { assigned: 0, total: 2 };
    await act(async () => { finalResponse.reply(saved); });
    await waitFor(() => hasToast(document, 'Saved'), 'new booking confirmation');
    assert.equal(bookingDialog.isConnected, false, 'Successful booking closes only its dialog');
    assert.equal(panel.isConnected, true);
  } finally { await page.close(); }
});

