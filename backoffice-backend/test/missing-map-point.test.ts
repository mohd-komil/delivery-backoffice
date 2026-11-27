import assert from 'node:assert/strict';
import test from 'node:test';
import { GeocodingResponseSchema } from '../src/routing/geocoding';
import { missingMapPointReason, normalizedMapSearch } from '../src/routing/missing-map-point';

const base = GeocodingResponseSchema.parse({
  provider: 'geoapify', configured: true, addressKey: 'a'.repeat(64), deliveryVersion: 1,
  recordVersion: null, status: 'not_requested', reason: null, retryAt: null, candidate: null, acceptance: null,
});

void test('map reasons preserve cached outcomes and use safe review fallback for unusable accepted or changed points', () => {
  for (const status of ['not_requested', 'pending', 'review_required', 'not_found', 'failed', 'not_configured'] as const) {
    assert.equal(missingMapPointReason({ ...base, status }), status);
  }
  assert.equal(missingMapPointReason({ ...base, status: 'invalid_address', reason: 'placeholder_address' }), 'placeholder_address');
  assert.equal(missingMapPointReason({ ...base, status: 'invalid_address', reason: 'missing_address' }), 'incomplete_address');
  assert.equal(missingMapPointReason({ ...base, status: 'invalid_address', reason: 'source_review' }), 'source_review');
  assert.equal(missingMapPointReason({ ...base, status: 'accepted' }), 'review_required');
  assert.equal(missingMapPointReason({ ...base, status: 'invalid_address', reason: 'unrecognized-provider-reason' }), 'review_required');
  assert.equal(missingMapPointReason({ ...base, status: 'rate_limited' }), 'failed');
  assert.equal(missingMapPointReason({ ...base, status: 'quota_exceeded' }), 'failed');
  assert.equal(missingMapPointReason(undefined), 'review_required');
});

void test('missing-point search compares case and diacritics without altering non-Latin text', () => {
  assert.equal(normalizedMapSearch('ÀCIREALE'), 'acireale');
  assert.equal(normalizedMapSearch('СИЦИЛИЯ'), 'сицилия');
  assert.equal(normalizedMapSearch('Via Garibaldi 19 / SO045'), 'via garibaldi 19 / so045');
});
