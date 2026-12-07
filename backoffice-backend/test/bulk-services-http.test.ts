import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { z } from 'zod';
import { rows } from '../src/database/database';
import { createDelivery, DeliverySchema, type Delivery } from '../src/domain/model';
import { BulkServiceApplyResult, BulkServicePreviewResult } from '../src/operations/bulk-service-contracts';
import { DeliveryDetail, lifecycleFixture } from './support/route-lifecycle-fixture';

const previewPath = '/deliveries/bulk-services/preview';
const applyPath = '/deliveries/bulk-services/apply';
const service = 'delivery_installation_collection' as const;

void test('bulk preview and apply preserve exact overrides, quantities, visit history and protected deliveries', async () => {
  const h = await lifecycleFixture();
  try {
    const f = await h.fixture({ count: 8 });
    const [explicit, quantities, reserved, legacy, closed, sourceReview, unchanged, performed] = f.deliveries;
    assert.ok(explicit && quantities && reserved && legacy && closed && sourceReview && unchanged && performed);
    const patch = async (delivery: Delivery, suffix: string, change: Record<string, unknown>) =>
      DeliveryDetail.parse(await h.ok(`/deliveries/${delivery.id}/${suffix}`, { method: 'PATCH', body: { version: delivery.version, ...change } })).delivery;
    const overwrite = async (delivery: Delivery) => {
      const validated = DeliverySchema.parse(delivery);
      await h.database.source.query('UPDATE delivery SET data=$2::jsonb WHERE id=$1', [validated.id, JSON.stringify(validated)]);
    };
    await patch(explicit, 'services', { sourceLineId: 31, service: 'installation_only' });
    await patch(quantities, 'work-quantities', { sourceLineId: 31, quantities: { deliveryMilli: 1000, installationMilli: 0, collectionMilli: 0 },
      reason: 'One item is already at the customer' });
    await patch(unchanged, 'services', { defaultService: service });
    await overwrite({ ...closed, completedAt: new Date().toISOString() });
    await overwrite({ ...sourceReview, sourceReview: true });

    const book = async (delivery: Delivery) => {
      const detail = DeliveryDetail.parse(await h.ok(`/deliveries/${delivery.id}/appointments`, { method: 'POST', body: {
        version: delivery.version, requestId: randomUUID(), startsAt: new Date(Date.now() - 3_600_000).toISOString(),
        endsAt: new Date(Date.now() + 3_600_000).toISOString(),
        workLines: [{ sourceLineId: 31, deliveryMilli: 2000, installationMilli: 0, collectionMilli: 0 }],
      } }));
      const visit = detail.delivery.appointments[0];
      assert.ok(visit);
      return { delivery: detail.delivery, visit };
    };
    const reservedBefore = (await book(reserved)).delivery;
    const legacyBooked = await book(legacy);
    delete legacyBooked.visit.workScope;
    await overwrite(legacyBooked.delivery);

    const performedBooked = await book(performed);
    const visitPath = `/deliveries/${performed.id}/appointments/${performedBooked.visit.id}`;
    const assigned = DeliveryDetail.parse(await h.ok(`${visitPath}/assign`, { method: 'POST', body: {
      version: performedBooked.delivery.version, requestId: randomUUID(), crewIds: [f.crew.id], templateIds: [f.template.id],
    } }));
    await h.ok(`${visitPath}/responsible`, { method: 'PATCH', body: { version: assigned.delivery.version, participantId: f.participant.id } });
    await h.confirm(performed.id, performedBooked.visit.id);
    await h.start(performedBooked.visit.id, f.cookie);
    await h.finish(performedBooked.visit.id, f.cookie, [{ sourceLineId: 31, deliveredMilli: 2000 }]);
    const performedBefore = (await h.detail(performed.id)).delivery;
    assert.ok(performedBefore.appointments[0]?.results[0]?.customerSignature);

    const missing = randomUUID();
    const ids = f.deliveries.map(({ id }) => id);
    const pre = { service, deliveryIds: [...ids, missing] };
    assert.equal((await h.request(previewPath, { method: 'POST', body: pre, cookie: '' })).status, 401);
    assert.equal((await h.request(previewPath, { method: 'POST', body: pre, cookie: f.cookie })).status, 401);
    assert.equal((await h.request(previewPath, { method: 'POST', body: pre, origin: 'https://other.example.test' })).status, 403);
    assert.equal((await h.request(previewPath, { method: 'POST', body: { service, deliveryIds: [explicit.id, explicit.id.toUpperCase()] } })).status, 400);
    const before = await Promise.all(ids.map((id) => h.detail(id)));
    const preview = BulkServicePreviewResult.parse(await h.ok(previewPath, { method: 'POST', body: pre }));
    assert.deepEqual(preview.items.map(({ id }) => id), pre.deliveryIds);
    assert.deepEqual(preview.items.map(({ status, reason }) => [status, reason]), [
      ['eligible', null], ['eligible', null], ['eligible', null], ['blocked', 'protected'], ['blocked', 'closed'],
      ['blocked', 'source_review'], ['unchanged', 'no_changes'], ['eligible', null], ['blocked', 'not_found'],
    ]);
    assert.equal(preview.items.at(-1)?.version, null);
    assert.deepEqual(preview.items.map(({ lines }) => lines[0]?.reason), [
      'override', 'configured_quantities', 'work_protected', 'work_protected', 'delivery_blocked',
      'delivery_blocked', 'same_service', 'work_protected', undefined,
    ]);
    assert.equal(preview.items[0]?.lines[0]?.productName, preview.items[0]?.lines[1]?.productName);
    assert.notEqual(preview.items[0]?.lines[0]?.orderName, preview.items[0]?.lines[1]?.orderName);
    assert.deepEqual(await Promise.all(ids.map((id) => h.detail(id))), before, 'Preview writes no data or history');

    const deliveries = preview.items.flatMap(({ id, version, status }) => status === 'eligible' && version !== null ? [{ id, version }] : []);
    const command = { service, deliveries, requestId: randomUUID() };
    assert.equal((await h.request(applyPath, { method: 'POST', body: command, cookie: f.cookie })).status, 401);
    const applied = BulkServiceApplyResult.parse(await h.ok(applyPath, { method: 'POST', body: command }));
    assert.deepEqual(new Set(applied.updatedIds), new Set([explicit.id, quantities.id, reserved.id, performed.id]));
    assert.deepEqual(BulkServiceApplyResult.parse(await h.ok(applyPath, { method: 'POST', body: { ...command, deliveries: [...deliveries].reverse() } })), applied);
    assert.equal((await h.request(applyPath, { method: 'POST', body: command, cookie: h.adminCookie })).status, 409);
    assert.equal((await h.request(applyPath, { method: 'POST', body: { ...command, service: 'collection_only', deliveries: [{ id: unchanged.id, version: 2 }] } })).status, 409);

    const after = await Promise.all(ids.map((id) => h.detail(id)));
    for (const [index, original] of before.entries()) {
      const updated = after[index];
      assert.ok(updated);
      if (!applied.updatedIds.includes(original.delivery.id)) {
        assert.deepEqual(updated, original);
        continue;
      }
      assert.equal(updated.delivery.version, original.delivery.version + 1);
      assert.deepEqual(updated.delivery.source, original.delivery.source);
      assert.deepEqual(updated.lineServices.map((line) => line.service), [original.lineServices[0]?.service, service]);
      const events = updated.history.filter(({ action, details }) => action === 'services.updated' &&
        z.object({ bulkRequestId: z.string() }).safeParse(details).data?.bulkRequestId === command.requestId);
      assert.equal(events.length, 1);
      assert.equal(events[0]?.actorName, 'DEMO operator');
    }
    assert.deepEqual(after[1]?.delivery.servicePlan?.requiredQuantities, before[1]?.delivery.servicePlan?.requiredQuantities);
    assert.deepEqual(after[2]?.delivery.appointments, reservedBefore.appointments);
    assert.deepEqual(after[7]?.delivery.appointments, performedBefore.appointments);

    // Unknown service with recorded exact work requires individual review even when no active visit remains.
    const restored = await h.detail(performed.id);
    delete restored.delivery.servicePlan;
    restored.delivery.source.serviceType = null;
    await overwrite(restored.delivery);
    const unknownPreview = BulkServicePreviewResult.parse(await h.ok(previewPath, { method: 'POST', body: { service, deliveryIds: [performed.id] } }));
    assert.equal(unknownPreview.items[0]?.status, 'blocked');
    assert.equal(unknownPreview.items[0]?.lines[0]?.reason, 'work_protected');
  } finally {
    await h.close();
  }
});

void test('bulk apply rolls back valid deliveries when a later row is stale or no longer eligible', async () => {
  const h = await lifecycleFixture();
  try {
    const fixture = await h.fixture();
    const [first, second] = fixture.deliveries.sort((left, right) => left.id.localeCompare(right.id));
    assert.ok(first && second);
    const before = await h.detail(first.id);
    const selections = [first, second].map(({ id, version }) => ({ id, version }));
    const command = { service, deliveries: selections, requestId: randomUUID() };
    const edited = DeliveryDetail.parse(await h.ok(`/deliveries/${second.id}/services`, { method: 'PATCH', body: { version: second.version, defaultService: service } }));
    assert.equal((await h.request(applyPath, { method: 'POST', body: command })).status, 409);
    assert.deepEqual(await h.detail(first.id), before);
    assert.equal((await h.request(applyPath, { method: 'POST', body: { ...command, requestId: randomUUID(),
      deliveries: [{ id: first.id, version: first.version }, { id: second.id, version: edited.delivery.version }] } })).status, 409);
    assert.deepEqual(await h.detail(first.id), before);

    const latest = { ...command, requestId: randomUUID(), deliveries: [{ id: first.id, version: first.version }] };
    const outcomes = await Promise.all([latest, { ...latest, requestId: randomUUID() }].map((body) => h.request(applyPath, { method: 'POST', body })));
    assert.deepEqual(outcomes.map(({ status }) => status).sort(), [200, 409]);
    assert.equal((await h.detail(first.id)).delivery.version, first.version + 1);
  } finally {
    await h.close();
  }
});

void test('the whole 900-Picking selection fits one real preview and apply', async () => {
  const h = await lifecycleFixture();
  try {
    const seed = await h.fixture({ count: 1 });
    const [example] = seed.deliveries;
    assert.ok(example);
    const deliveries = Array.from({ length: 900 }, (_, index) => {
      const pickingId = 10_000 + index;
      return createDelivery({ ...example.source, pickingId, pickingName: `DEMO/BULK/${pickingId}`, serviceType: null }, randomUUID());
    });
    await h.database.source.query(`INSERT INTO delivery(id,source_instance,source_id,version,data)
      SELECT (entry->>'id')::uuid,$1,(entry->'source'->>'pickingId')::integer,1,entry
      FROM jsonb_array_elements($2::jsonb) AS entries(entry)`, [h.schema, JSON.stringify(deliveries)]);
    const ids = deliveries.map(({ id }) => id);
    const preview = BulkServicePreviewResult.parse(await h.ok(previewPath, { method: 'POST', body: { service, deliveryIds: ids } }));
    assert.equal(preview.items.length, deliveries.length);
    assert.ok(preview.items.every(({ status, lines }) => status === 'eligible' && lines.every(({ currentService, change }) => currentService === null && change === 'will_change')));
    const command = { service, requestId: randomUUID(), deliveries: deliveries.map(({ id, version }) => ({ id, version })) };
    const applied = BulkServiceApplyResult.parse(await h.ok(applyPath, { method: 'POST', body: command }));
    assert.deepEqual(new Set(applied.updatedIds), new Set(ids));
    const [counts] = await rows(h.database.source.manager, z.object({ updated: z.number(), sourceUnchanged: z.number() }), `SELECT
      count(*) FILTER(WHERE version=2 AND data->'servicePlan'->>'defaultService'=$2)::integer AS updated,
      count(*) FILTER(WHERE data->'source'->>'serviceType' IS NULL)::integer AS "sourceUnchanged"
      FROM delivery WHERE id=ANY($1::uuid[])`, [ids, service]);
    assert.deepEqual(counts, { updated: 900, sourceUnchanged: 900 });
    assert.equal((await h.detail(example.id)).delivery.version, 1);
  } finally {
    await h.close();
  }
});
