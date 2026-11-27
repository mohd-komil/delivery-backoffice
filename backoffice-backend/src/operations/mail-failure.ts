import { z } from 'zod';

export const MailFailureCode = z.enum(['authorization_required', 'configuration', 'recipient_not_allowed', 'rate_limited', 'provider_unavailable', 'delivery_failed']);
export type MailFailureCode = z.infer<typeof MailFailureCode>;

/** Only these application-owned categories may cross the provider/queue boundary. */
export class MailFailure extends Error {
  constructor(readonly code: MailFailureCode) {
    super('Gmail delivery failed; check the private connection and approved recipient');
  }
}
export function mailFailureCode(error: unknown): MailFailureCode {
  return error instanceof MailFailure ? error.code : 'delivery_failed';
}
