import { readFileSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import MailComposer from 'nodemailer/lib/mail-composer';
import { z } from 'zod';
import { MailFailure } from './mail-failure';

export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_AUTHORIZATION_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const MAX_PRIVATE_FILE_BYTES = 64 * 1024;
const privateValue = z.string().min(1).max(8192).regex(/^[^\s\u0000-\u001f\u007f]+$/u);
const ClientIdSchema = z.string().max(1000).regex(/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/);

export const GoogleDesktopCredentialsSchema = z.object({ installed: z.object({
  client_id: ClientIdSchema, client_secret: privateValue,
  auth_uri: z.enum(['https://accounts.google.com/o/oauth2/auth', GOOGLE_AUTHORIZATION_URL]),
  token_uri: z.literal(GOOGLE_TOKEN_URL), project_id: z.string().optional(),
  auth_provider_x509_cert_url: z.string().optional(), redirect_uris: z.array(z.string()).max(20).optional(),
}) }).strict();
export const GmailTokenFileSchema = z.object({ version: z.literal(1), clientId: ClientIdSchema,
  sender: z.string().email(), scope: z.literal(GMAIL_SEND_SCOPE), refreshToken: privateValue,
  createdAt: z.string().datetime({ offset: true }),
}).strict();
export const GmailApiOptionsSchema = z.object({ credentialsFile: z.string().min(1).max(4000),
  tokenFile: z.string().min(1).max(4000), allowedRecipients: z.array(z.string().email()).min(1).max(20),
}).strict();
export type GmailApiOptions = z.infer<typeof GmailApiOptionsSchema>;
const GmailSenderSchema = z.object({ from: z.string().email(), gmail: GmailApiOptionsSchema });
const GmailMessageSchema = z.object({ id: z.string().uuid(), recipient: z.string().email(),
  subject: z.string().min(1).max(500).regex(/^[^\r\n\u0000]+$/u), text: z.string().max(512 * 1024), html: z.string().max(512 * 1024),
}).strict();
export type GmailApiMessage = z.infer<typeof GmailMessageSchema>;
const AccessTokenSchema = z.object({ access_token: privateValue, expires_in: z.number().int().positive().max(86400),
  token_type: z.literal('Bearer'), scope: z.literal(GMAIL_SEND_SCOPE).optional(),
});
const SendResultSchema = z.object({ id: z.string().min(1).max(500) });
export type GmailRequest = (url: string, init: RequestInit) => Promise<Response>;

function readPrivateJson(path: string): unknown {
  const file = lstatSync(path);
  if (!file.isFile() || file.isSymbolicLink() || file.size > MAX_PRIVATE_FILE_BYTES) throw new Error('Invalid private Gmail file');
  const content = readFileSync(path, 'utf8');
  if (Buffer.byteLength(content) > MAX_PRIVATE_FILE_BYTES) throw new Error('Invalid private Gmail file');
  const value: unknown = JSON.parse(content.replace(/^\uFEFF/, ''));
  return value;
}

export function readGoogleDesktopCredentials(path: string) {
  try { return GoogleDesktopCredentialsSchema.parse(readPrivateJson(path)).installed; }
  catch { throw new Error('Google Desktop OAuth credentials are invalid; check the private file'); }
}

export function readGmailTokenFile(path: string) {
  try { return GmailTokenFileSchema.parse(readPrivateJson(path)); }
  catch { throw new Error('Gmail authorization is missing or invalid; reconnect the sender'); }
}

/** The same instance can refresh its access token without storing short-lived credentials on disk. */
export class GmailApiSender {
  private access: { key: string; value: string; validUntil: number } | undefined;
  constructor(private readonly request: GmailRequest = (url, init) => fetch(url, init)) {}

  private async json(response: Response): Promise<unknown> {
    const limit = 64 * 1024;
    const declared = Number(response.headers.get('content-length'));
    if (declared > limit) throw new Error('Invalid Gmail response');
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Invalid Gmail response');
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        total += chunk.value.byteLength;
        if (total > limit) throw new Error('Invalid Gmail response');
        chunks.push(chunk.value);
      }
    } finally { await reader.cancel(); reader.releaseLock(); }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return value;
  }

  private async accessToken(credentials: z.infer<typeof GoogleDesktopCredentialsSchema>['installed'], token: z.infer<typeof GmailTokenFileSchema>) {
    const key = createHash('sha256').update(JSON.stringify([credentials.client_id, token.refreshToken, token.sender])).digest('hex');
    if (this.access?.key === key && this.access.validUntil > Date.now()) return this.access.value;
    const response = await this.request(GOOGLE_TOKEN_URL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: credentials.client_id,
        client_secret: credentials.client_secret, refresh_token: token.refreshToken }).toString(),
    });
    if (!response.ok) { await response.body?.cancel(); throw new MailFailure(response.status === 400 || response.status === 401 ? 'authorization_required' : response.status === 429 ? 'rate_limited' : 'provider_unavailable'); }
    const value = AccessTokenSchema.parse(await this.json(response));
    this.access = { key, value: value.access_token, validUntil: Date.now() + Math.max(0, value.expires_in - 60) * 1000 };
    return value.access_token;
  }

  async send(settings: { from: string; gmail: GmailApiOptions }, message: GmailApiMessage): Promise<void> {
    try {
      const configuration = GmailSenderSchema.parse(settings);
      const email = GmailMessageSchema.parse(message);
      // Pilot delivery is fail-closed: no source recipient is rewritten into a test recipient.
      if (!configuration.gmail.allowedRecipients.some((recipient) => recipient.toLowerCase() === email.recipient.toLowerCase())) {
        throw new MailFailure('recipient_not_allowed');
      }
      const credentials = (() => { try { return readGoogleDesktopCredentials(configuration.gmail.credentialsFile); } catch { throw new MailFailure('configuration'); } })();
      const token = (() => { try { return readGmailTokenFile(configuration.gmail.tokenFile); } catch { throw new MailFailure('authorization_required'); } })();
      if (token.clientId !== credentials.client_id || token.sender.toLowerCase() !== configuration.from.toLowerCase()) {
        throw new MailFailure('configuration');
      }
      const mime = await new MailComposer({ from: configuration.from, to: email.recipient, subject: email.subject,
        text: email.text, html: email.html, messageId: `<visit-confirmation-${email.id}@delivery.local>`,
        disableFileAccess: true, disableUrlAccess: true,
      }).compile().build();
      const body = JSON.stringify({ raw: mime.toString('base64url') });
      for (let attempt = 0; attempt < 2; attempt++) {
        const accessToken = await this.accessToken(credentials, token);
        const response = await this.request(GMAIL_SEND_URL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body,
        });
        if (response.status === 401 && attempt === 0) { this.access = undefined; await response.body?.cancel(); continue; }
        if (!response.ok) { await response.body?.cancel(); throw new MailFailure(response.status === 401 || response.status === 403 ? 'authorization_required' : response.status === 429 ? 'rate_limited' : 'provider_unavailable'); }
        SendResultSchema.parse(await this.json(response));
        return;
      }
      throw new Error('Gmail did not accept the message');
    } catch (error: unknown) { throw error instanceof MailFailure ? error : new MailFailure('provider_unavailable'); }
  }
}
