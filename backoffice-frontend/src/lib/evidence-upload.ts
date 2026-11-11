import { z } from 'zod';
import { API_URL, ApiError, mutate } from './api';

const MAX_INLINE_JSON_BYTES = 4_000_000;
const prepareUploadSchema = z.strictObject({
  uploadId: z.uuid(),
  expiresAt: z.number().int().positive(),
  url: z.url().refine((value) => value.startsWith('https://vercel.com/api/blob/?')),
});

export async function evidenceUploadBody(deliveryId: string, input: object) {
  if (API_URL !== '/api') return input;
  const payload = new Blob([JSON.stringify(input)], { type: 'application/json' });
  if (payload.size <= MAX_INLINE_JSON_BYTES) return input;
  const { url, uploadId, expiresAt } = await mutate(
    `/deliveries/${encodeURIComponent(deliveryId)}/files/upload`, prepareUploadSchema, { size: payload.size },
  );
  const response = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new ApiError(response.status, 'Private upload failed. Try again.');
  return { uploadId, expiresAt };
}
