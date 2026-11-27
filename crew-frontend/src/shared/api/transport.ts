import { z, type ZodType } from 'zod';
import { crewApiPath, crewPath } from '../lib/crew-path';

export type ApiError = { ok: false; status: number; code?: string };
export type ApiResult<T> = { ok: true; data: T; offline?: boolean; savedAt?: number } | ApiError;

const errorCodeSchema = z.object({ code: z.string().max(100) });
const prepareUploadSchema = z.strictObject({
  uploadId: z.uuid(),
  expiresAt: z.number().int().positive(),
  url: z.url().refine((value) => {
    const url = URL.parse(value);
    return url?.origin === 'https://vercel.com' && url.pathname === '/api/blob/'
      && Boolean(url.search) && !url.username && !url.password && !url.hash;
  }),
});
const evidenceCommandPath = /^\/visits\/[0-9a-f-]+\/(?:issues|finish)$/i;
const maximumInlineJsonBytes = 4_000_000;
const jsonHeaders = { 'Content-Type': 'application/json' };

async function readResponse<T>(response: Response, schema: ZodType<T>): Promise<ApiResult<T>> {
  if (!response.ok) {
    const error: unknown = await response.json().catch(() => null);
    const parsed = errorCodeSchema.safeParse(error);
    return parsed.success ? { ok: false, status: response.status, code: parsed.data.code } : { ok: false, status: response.status };
  }
  const body: unknown = await response.json();
  const parsed = schema.safeParse(body);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, status: 502 };
}

/** Network only. Cached presentation data must never authenticate an outbound action. */
export async function networkRequest<T>(path: string, schema: ZodType<T>, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const payload = crewPath('/') !== '/' && init?.method === 'POST' && evidenceCommandPath.test(path) && typeof init.body === 'string'
      ? new Blob([init.body], { type: 'application/json' })
      : null;
    const staged = payload !== null && payload.size > maximumInlineJsonBytes;
    const timeout = AbortSignal.timeout(staged ? 50_000 : 15_000);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    const sameOrigin = { ...init, signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error' } satisfies RequestInit;

    if (!staged) return await readResponse(await fetch(crewApiPath(path), sameOrigin), schema);

    // Preserve the original command bytes and request ID on every outbox retry.
    const prepared = await readResponse(await fetch(crewApiPath(`${path}/upload`), {
      ...sameOrigin, body: JSON.stringify({ size: payload.size }),
    }), prepareUploadSchema);
    if (!prepared.ok) return prepared;
    const { url, uploadId, expiresAt } = prepared.data;
    const uploaded = await fetch(url, {
      method: 'PUT', headers: jsonHeaders, body: payload, signal,
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    });
    if (!uploaded.ok) return { ok: false, status: uploaded.status };
    return await readResponse(await fetch(crewApiPath(path), {
      ...sameOrigin, body: JSON.stringify({ uploadId, expiresAt }),
    }), schema);
  } catch { return { ok: false, status: 0 }; }
}
