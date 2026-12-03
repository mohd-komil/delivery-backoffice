import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { routeDraftInputSchema, routePreviewSchema, routeWorkMinutes, routeJobSchema } from '../src/lib/route-drafts';
import { ApiFixture, button, click, domHarness, waitFor } from './refresh-fixtures';

const first = '50000000-0000-4000-8000-000000000061';
const second = '50000000-0000-4000-8000-000000000062';
const at = '2026-11-15T08:00:00.000Z';
const input = routeDraftInputSchema.parse({ name: 'Test order', departAt: at, crewId: null, vehicleId: null,
  startPointId: 'warehouse', endPointId: 'warehouse', useLocalEstimates: true,
  stops: [{ deliveryId: first, workMinutes: 20 }, { deliveryId: second, workMinutes: 30 }], manualEstimates: [] });
function preview(fingerprint = 'a'.repeat(64)) {
  return routePreviewSchema.parse({ jobs: [], pointContexts: [], warnings: [],
    feasibility: { status: 'feasible_estimate', checkedAt: at, fingerprint, findings: [], workDurations: [] },
    timeline: { departAt: at, startPointId: 'warehouse', endPointId: 'warehouse', returnDepartAt: at, returnAt: at,
      stops: [], returnTravelMinutes: 20, returnTravelSource: 'local_demo', travelMinutes: 60, workMinutes: 50, waitingMinutes: 0, totalMinutes: 110 } });
}

void test('unknown duration stays unknown, instead of inventing thirty minutes', () => {
  const job = routeJobSchema.parse({ deliveryId: first, pickingName: 'DEMO', orderNames: [], customerName: 'Demo', address: null, city: null,
    point: null, distanceKm: null, suggestedWorkMinutes: null, planningStatus: 'unplanned', remaining: [] });
  assert.equal(routeWorkMinutes(job), null);
  assert.equal(routeDraftInputSchema.parse({ ...input, stops: [{ deliveryId: first, workMinutes: null, workDurationSource: 'unknown' }] }).stops[0]?.workMinutes, null);
});

void test('whole-trip checks distinguish a ready road from an uncalculated draft in every language', async () => {
  const api = new ApiFixture(); const page = await domHarness(api);
  const roadPreview = routePreviewSchema.parse({ ...preview(), road: { status: 'ready', provider: 'osrm', encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' } });
  try {
    const { RouteFeasibility } = await import('../src/components/route-planning-controls');
    for (const locale of ['en', 'it', 'ru', 'uz'] as const) {
      await page.render(createElement(RouteFeasibility, { stale: false, pointName: (id: string) => id }), locale);
      const uncalculated = page.container.textContent ?? '';
      assert.doesNotMatch(uncalculated, /not road calculations|non calcoli stradali|без дорожных расчётов|yo‘llar bo‘yicha hisoblanmagan/);
      await page.render(createElement(RouteFeasibility, { preview: roadPreview, stale: false, pointName: (id: string) => id }), locale);
      assert.match(page.container.textContent ?? '', /road network|rete stradale|дорожной сети|ko‘cha tarmog‘i/);
      assert.match(page.container.textContent ?? '', /manual|manuali|ручное|qo‘lda/i);
    }
    assert.equal(api.calls.length, 0);
  } finally { await page.close(); }
});

void test('an unchanged OSRM order still identifies the comparison as road based', async () => {
  const api = new ApiFixture();
  const current = { ...preview(), road: { status: 'ready', provider: 'osrm', encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' } };
  api.defer('/routes/suggest-order', 'POST').reply({ status: 'no_improvement_found', objective: 'travel_minutes', current, suggested: null,
    deliveryIds: [first, second], travelMinutesSaved: 0, totalMinutesSaved: 0, evaluatedOrders: 2 });
  const page = await domHarness(api);
  try {
    const { RouteOrderSuggestion } = await import('../src/components/route-order-suggestion');
    await page.render(createElement(RouteOrderSuggestion, { input, preview: preview(), previewStale: false, revision: 0, pointName: (id: string) => id, onApply: () => undefined }));
    await click(button(page.container, 'Suggest stop order'));
    await waitFor(() => page.container.textContent?.includes('No better order was found') === true, 'no improvement');
    assert.match(page.container.textContent ?? '', /Travel follows the routing service’s road network/);
    assert.doesNotMatch(page.container.textContent ?? '', /not road calculations/);
  } finally { await page.close(); }
});

void test('an uncalculated comparison shows one status and groups repeated findings by stop', async () => {
  const baseline = preview();
  const sharedFinding = { severity: 'unknown', code: 'crew_missing', message: 'Select a crew for the complete trip.' };
  const stopFinding = { severity: 'unknown', code: 'customer_window', message: 'Confirm the customer window.' };
  const incomplete = routePreviewSchema.parse({ ...baseline,
    feasibility: { ...baseline.feasibility, status: 'insufficient_data', findings: [sharedFinding,
      { ...stopFinding, deliveryId: second }, { ...stopFinding, deliveryId: first }] },
    timeline: { ...baseline.timeline, returnDepartAt: null, returnAt: null, returnTravelMinutes: null,
      returnTravelSource: null, travelMinutes: null, workMinutes: null, waitingMinutes: null, totalMinutes: null,
      stops: [first, second].map((deliveryId) => ({ deliveryId, fromPointId: 'warehouse', travelStartAt: null,
        travelMinutes: null, travelSource: null, eta: null, workStartAt: null, workEndAt: null, workMinutes: null,
        waitMinutes: null, late: null, windowStart: null, windowEnd: null, windowStatus: 'none' })) },
  });
  const api = new ApiFixture();
  api.defer('/routes/suggest-order', 'POST').reply({ status: 'insufficient_data', objective: 'travel_minutes', current: incomplete,
    suggested: null, deliveryIds: [first, second], travelMinutesSaved: null, totalMinutesSaved: null, evaluatedOrders: 1 });
  const page = await domHarness(api);
  try {
    const { RouteOrderSuggestion } = await import('../src/components/route-order-suggestion');
    await page.render(createElement(RouteOrderSuggestion, { input, preview: routePreviewSchema.parse({ ...incomplete,
      feasibility: { ...incomplete.feasibility, findings: [sharedFinding] } }),
    previewStale: false, revision: 0, pointName: (id: string) => id, onApply: () => undefined }));
    await click(button(page.container, 'Suggest stop order'));
    await waitFor(() => page.container.textContent?.includes('Schedule not calculated') === true, 'compact comparison');
    assert.doesNotMatch(page.container.textContent ?? '', /ETA|Waiting|Work ends|—|Select a crew/);
    const findings = page.container.querySelector('details');
    assert.ok(findings);
    assert.equal(findings.open, false);
    assert.equal(findings.querySelectorAll('li').length, 1);
    assert.match(findings.querySelector('li')?.textContent ?? '', /Confirm the customer window\.Stops 1, 2/);
  } finally { await page.close(); }
});

for (const changed of [false, true]) {
  void test(`proposed order requires explicit apply and fresh constraints (changed=${String(changed)})`, async () => {
    const api = new ApiFixture();
    api.defer('/routes/suggest-order', 'POST').reply({ status: 'suggested', objective: 'travel_minutes', current: preview(), suggested: preview(),
      deliveryIds: [second, first], travelMinutesSaved: 12, totalMinutesSaved: 12, evaluatedOrders: 2 });
    api.defer('/routes/preview', 'POST').reply(preview(changed ? 'b'.repeat(64) : undefined));
    const page = await domHarness(api);
    const applied: string[][] = [];
    try {
      const { RouteOrderSuggestion } = await import('../src/components/route-order-suggestion');
      await page.render(createElement(RouteOrderSuggestion, { input, preview: preview(), previewStale: false, revision: 0, pointName: (id: string) => id, onApply: (ids: string[]) => { applied.push(ids); } }));
      await click(button(page.container, 'Suggest stop order'));
      await waitFor(() => page.container.textContent?.includes('A shorter valid order') === true, 'comparison');
      assert.deepEqual(applied, [], 'Suggestion never changes the draft automatically');
      await click(button(page.container, 'Apply proposed order'));
      await waitFor(() => api.calls.filter((call) => call.pathname === '/routes/preview').length === 1, 'freshness check');
      if (changed) {
        await waitFor(() => page.dom.window.document.body.textContent?.includes('The draft or its data changed') === true, 'stale warning');
        assert.deepEqual(applied, []);
      } else {
        await waitFor(() => applied.length === 1, 'explicit application');
        assert.deepEqual(applied, [[second, first]]);
      }
      assert.equal(api.calls.some((call) => call.pathname.includes('/appointments') || call.method === 'PATCH'), false);
    } finally { await page.close(); }
  });
}
