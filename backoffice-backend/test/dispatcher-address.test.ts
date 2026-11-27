import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createDelivery } from '../src/domain/model';
import { deliveryDispatcherCases } from '../src/dispatcher/projections';
import { GeocodingResponseSchema } from '../src/routing/geocoding';

const delivery = createDelivery({ pickingId: 1, pickingName: 'ADDRESS/TEST/1', saleOrderId: 1, saleOrderName: 'SO/1',
  sourceState: 'assigned', salesTeam: 'Synthetic address test',
  customer: { id: 1, name: 'Synthetic customer', address: 'Via Roma 19', city: 'Messina', country: 'IT',
    phones: [], email: null, contact: null },
  items: [{ sourceLineId: 31, productId: 7, name: 'Synthetic chair', quantity: 2, uom: 'unit',
    description: null, configuration: null, ambient: null, notes: null, photoUrl: null }],
  serviceType: 'delivery_only', estimatedMinutes: 30, notes: null }, randomUUID());
const base = GeocodingResponseSchema.parse({ provider: 'geoapify', configured: true, addressKey: 'a'.repeat(64), deliveryVersion: 1,
  recordVersion: null, status: 'not_requested', reason: null, retryAt: null, candidate: null, acceptance: null });

void test('dispatcher address actions preserve cache reasons and case identity without claiming a lookup is available', () => {
  const scenarios = [
    { status: 'invalid_address', reason: 'placeholder_address', expected: 'address_placeholder_address', title: 'Correct the placeholder address' },
    { status: 'invalid_address', reason: 'missing_address', expected: 'address_incomplete_address', title: 'Complete the delivery address' },
    { status: 'not_requested', reason: null, expected: 'address_not_requested', title: 'Locate the delivery address' },
    { status: 'pending', reason: null, expected: 'address_pending', title: 'Wait for the address lookup' },
    { status: 'review_required', reason: null, expected: 'address_review_required', title: 'Review the suggested map point' },
    { status: 'not_found', reason: null, expected: 'address_not_found', title: 'Verify an address that was not found' },
    { status: 'failed', reason: 'provider_unavailable', expected: 'address_failed', title: 'Retry the address lookup' },
    { status: 'not_configured', reason: 'unconfigured', expected: 'address_not_configured', title: 'Configure address lookup' },
    { status: 'invalid_address', reason: 'source_review', expected: 'address_source_review', title: 'Review the source address' },
  ] as const;
  const keys = new Set<string>();
  const fingerprints = new Set<string>();
  for (const scenario of scenarios) {
    const state = { ...base, status: scenario.status, reason: scenario.reason };
    const item = deliveryDispatcherCases(delivery, false, new Map(), state).find(({ kind }) => kind === 'address_review');
    assert.ok(item);
    assert.deepEqual(item.reasons, [scenario.expected]);
    assert.equal(item.title, scenario.title);
    keys.add(item.key); fingerprints.add(item.fingerprint);
    assert.equal(deliveryDispatcherCases(delivery, true, new Map(), state).some(({ kind }) => kind === 'address_review'), false);
  }
  assert.equal(keys.size, 1, 'Changing the diagnosis must not create another coordination identity');
  assert.equal(fingerprints.size, scenarios.length, 'A changed next action must invalidate stale coordination facts');
  const before = deliveryDispatcherCases(delivery, false, new Map(), { ...base, status: 'review_required', recordVersion: 1 })[0];
  const after = deliveryDispatcherCases(delivery, false, new Map(), { ...base, status: 'review_required', recordVersion: 2 })[0];
  assert.equal(before?.key, after?.key);
  assert.notEqual(before?.fingerprint, after?.fingerprint, 'An updated suggested point requires another factual review');
});
