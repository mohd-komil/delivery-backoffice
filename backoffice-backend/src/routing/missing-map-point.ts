import { z } from 'zod';
import type { GeocodingResponse } from './geocoding';

export const MissingMapPointReasonSchema = z.enum([
  'placeholder_address', 'incomplete_address', 'not_requested', 'pending', 'review_required',
  'not_found', 'failed', 'not_configured', 'source_review',
]);

/** Reuse the geocoding cache view, including its address, source-review and expired-lease checks. */
export function missingMapPointReason(state: GeocodingResponse | undefined): z.infer<typeof MissingMapPointReasonSchema> {
  if (!state) return 'review_required';
  if (state.reason === 'placeholder_address') return 'placeholder_address';
  if (state.reason === 'missing_address') return 'incomplete_address';
  if (state.reason === 'source_review') return 'source_review';
  switch (state.status) {
    case 'not_requested':
    case 'pending':
    case 'review_required':
    case 'not_found':
    case 'failed':
    case 'not_configured':
      return state.status;
    case 'accepted':
    case 'invalid_address':
      // An accepted cache entry that did not resolve to a usable point needs review.
      return 'review_required';
    case 'rate_limited':
    case 'quota_exceeded':
      return 'failed';
  }
}

export function normalizedMapSearch(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}
