import { z } from 'zod';
import { API_URL, ApiError } from './api';

export const confirmationTokenSchema = z.string().length(86).regex(/^[A-Za-z0-9_-]+$/u);
export const publicConfirmationSchema = z.object({
  status: z.enum(['pending', 'confirmed', 'expired', 'invalid', 'unavailable']),
  visit: z.object({ pickingName: z.string(), startsAt: z.iso.datetime({ offset: true }), endsAt: z.iso.datetime({ offset: true }), timeZone: z.literal('Europe/Rome') }).nullable(),
});
export type PublicConfirmation = z.infer<typeof publicConfirmationSchema>;

export const confirmationEmailSchema = z.object({
  state: z.enum(['disabled', 'not_assigned', 'missing_email', 'queued', 'sent', 'send_failed', 'expired', 'confirmed', 'unavailable']),
  recipient: z.string().nullable(), sentAt: z.string().nullable(), expiresAt: z.string().nullable(), confirmedAt: z.string().nullable(),
  canResend: z.boolean(), nextRetryAt: z.string().nullable(), error: z.string().nullable(),
});
export type ConfirmationEmail = z.infer<typeof confirmationEmailSchema>;

export function emailConfirmationAuditKey(action: string, details: unknown) {
  switch (action) {
    case 'appointment.confirmation_email.queued': return 'auditQueued';
    case 'appointment.confirmation_email.sent': return 'auditSent';
    case 'appointment.confirmation_email.send_failed': return 'auditFailed';
    case 'appointment.confirmation_email.revoked': return 'auditRevoked';
    case 'appointment.customer_confirmed':
      return z.object({ source: z.literal('email_link') }).safeParse(details).success ? 'auditConfirmed' : null;
    default: return null;
  }
}

export function confirmationTokenFromFragment(fragment: string): string | null {
  const parsed = confirmationTokenSchema.safeParse(new URLSearchParams(fragment.replace(/^#/u, '')).get('token'));
  return parsed.success ? parsed.data : null;
}

/** Token calls deliberately omit the staff session and never put the token in a URL. */
export async function publicConfirmationRequest(action: 'preview' | 'confirm', token: string, signal: AbortSignal): Promise<PublicConfirmation> {
  const validToken = confirmationTokenSchema.parse(token);
  const response = await fetch(`${API_URL}/public/visit-confirmation/${action}`, {
    method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: validToken }),
  });
  if (!response.ok) throw new ApiError(response.status, 'Customer confirmation is temporarily unavailable.');
  const raw: unknown = await response.json();
  const parsed = publicConfirmationSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(502, 'Customer confirmation returned an unexpected response.');
  return parsed.data;
}
