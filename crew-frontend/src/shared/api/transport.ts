import { z, type ZodType } from 'zod';

export type ApiError = { ok: false; status: number; code?: string };
export type ApiResult<T> = { ok: true; data: T; offline?: boolean; savedAt?: number } | ApiError;
const errorCodeSchema = z.object({ code: z.string().max(100) });

/** Network only. Cached presentation data must never authenticate an outbound action. */
export async function networkRequest<T>(path: string, schema: ZodType<T>, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const timeout = AbortSignal.timeout(15_000);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    const response = await fetch(`/api/crew${path}`, {
      ...init, signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    });
    if (!response.ok) {
      const error: unknown = await response.json().catch(() => null);
      const parsed = errorCodeSchema.safeParse(error);
      return parsed.success ? { ok: false, status: response.status, code: parsed.data.code } : { ok: false, status: response.status };
    }
    const body: unknown = await response.json();
    const parsed = schema.safeParse(body);
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, status: 502 };
  } catch { return { ok: false, status: 0 }; }
}
