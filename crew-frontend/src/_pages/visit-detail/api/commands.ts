import { z } from 'zod';
import { request, type ApiResult } from '@/shared/api/client';
import { visitDetailSchema } from '@/shared/api/contracts';
import type { IncompleteWork } from '../model/incomplete-work';
import type { ItemCheck } from '../model/item-check';
import type { PhotoPayload } from '../model/photo';
import type { FinishLineQuantity } from '../model/quantity';
import type { SignatureStrokes } from '../model/signature';

export const issueTypes = ['damage', 'missing_parts', 'access', 'other'] as const;
export type IssueType = typeof issueTypes[number];
type VersionedRequest = { version: number; requestId: string };
type IssueRequest = VersionedRequest & {
  type: IssueType;
  description: string;
  itemIds: number[];
  photo: PhotoPayload;
};

export type FinishResult = {
  summary: string;
  quantities: FinishLineQuantity[];
  itemChecks?: ItemCheck[];
  incompleteWork: IncompleteWork[];
  actualStart?: string;
  photos: (PhotoPayload & { sourceLineId?: number })[];
  customerSignature: { signerName: string; strokes: SignatureStrokes };
  crewSignature: { strokes: SignatureStrokes };
};

const jsonHeaders = { 'Content-Type': 'application/json' };
const prepareUploadSchema = z.strictObject({
  uploadId: z.uuid(),
  expiresAt: z.number().int().positive(),
  url: z.url().refine((value) => value.startsWith('https://vercel.com/api/blob/?')),
});
const MAX_INLINE_JSON_BYTES = 4_000_000;

function visitPath(visitId: string, path: string) {
  return `/visits/${encodeURIComponent(visitId)}${path}`;
}

function command(visitId: string, path: string, method: 'POST' | 'PATCH', body: VersionedRequest) {
  return request(visitPath(visitId, path), visitDetailSchema, { method, headers: jsonHeaders, body: JSON.stringify(body) });
}

async function photoCommand(visitId: string, path: '/issues' | '/finish', input: VersionedRequest): Promise<ApiResult<z.infer<typeof visitDetailSchema>>> {
  if (process.env.NEXT_PUBLIC_CREW_BASE_PATH !== '/crew') return command(visitId, path, 'POST', input);
  const json = JSON.stringify(input);
  const payload = new Blob([json], { type: 'application/json' });
  const endpoint = visitPath(visitId, path);
  if (payload.size <= MAX_INLINE_JSON_BYTES) {
    return request(endpoint, visitDetailSchema, { method: 'POST', headers: jsonHeaders, body: json });
  }
  const prepared = await request(`${endpoint}/upload`, prepareUploadSchema, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ size: payload.size }),
  });
  if (!prepared.ok) return prepared;
  const { url, uploadId, expiresAt } = prepared.data;
  try {
    const response = await fetch(url, {
      method: 'PUT',
      headers: jsonHeaders,
      body: payload,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
    if (!response.ok) return { ok: false, status: response.status };
  } catch {
    return { ok: false, status: 0 };
  }
  return request(endpoint, visitDetailSchema, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ uploadId, expiresAt }) });
}

export function startVisit(visitId: string, input: VersionedRequest) {
  return command(visitId, '/start', 'POST', input);
}

export function updateChecklist(visitId: string, checklistId: string, input: VersionedRequest & { done: boolean }) {
  return command(visitId, `/checklist/${encodeURIComponent(checklistId)}`, 'PATCH', input);
}

export function reportIssue(visitId: string, input: IssueRequest) {
  return photoCommand(visitId, '/issues', input);
}

export function finishVisit(visitId: string, input: VersionedRequest & FinishResult) {
  return photoCommand(visitId, '/finish', input);
}

export function recordFailedAttempt(visitId: string, input: VersionedRequest & { reason: string }) {
  return command(visitId, '/attempt-failure', 'POST', input);
}
