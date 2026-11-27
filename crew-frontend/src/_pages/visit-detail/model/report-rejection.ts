import type { ApiError, ApiResult } from '@/shared/api/client';
import type { ReportDraft } from './report-storage';

/** These Finish-domain failures occur inside apply(), after receipt lookup and before commit.
 * Generic parser/HTTP/authorization errors cannot establish whether an earlier attempt committed.
 */
export const rejectedReportCodes = [
  'EXCESS_DELIVERY', 'EXCESS_INSTALLATION', 'EXCESS_COLLECTION', 'INSTALLATION_REQUIRES_DELIVERY',
  'INCOMPLETE_WORK_REASON_REQUIRED', 'UNEXPECTED_INCOMPLETE_WORK_REASON', 'SIGNATURES_NOT_DISTINCT',
  'COMPLETION_PHOTO_REQUIRED', 'CUSTOMER_SIGNATURE_REQUIRED', 'SIGNATURE_REFUSAL_REQUIRES_WORK',
  'SIGNATURE_REFUSAL_CONFLICT', 'SIGNATURE_REFUSAL_PHOTO_CONFLICT', 'ACTUAL_START_REQUIRED', 'ACTUAL_START_ALREADY_RECORDED',
] as const;

export function rejectedReportCode(error: ApiError) {
  return (error.status === 400 || error.status === 409) ? rejectedReportCodes.find((code) => code === error.code) : undefined;
}

export function reportForEditing(draft: ReportDraft): ReportDraft | null {
  if (!draft.pending?.rejectedCode) return null;
  return { ...draft, pending: null, signature: null, draftRevision: draft.draftRevision + 1, context: '', step: 'work' };
}

/** Every attempt, including an explicit retry after quota failure, must finish its save first. */
export async function sendDurableReport<T>(persist: () => Promise<void>, send: () => Promise<ApiResult<T>>): Promise<ApiResult<T>> {
  try { await persist(); }
  catch { return { ok: false, status: 0, code: 'DRAFT_SAVE_FAILED' }; }
  return send();
}
