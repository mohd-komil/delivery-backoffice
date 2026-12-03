import { readFileSync } from 'node:fs';
import { Injectable, Module } from '@nestjs/common';
import { z } from 'zod';
import { isExactHttpsOrigin } from '../config';
import { GmailApiOptionsSchema } from './gmail-api';

const common = {
  publicUrl: z.string().url(), from: z.string().email(),
  tokenSecret: z.string().regex(/^[a-f0-9]{64}$/i),
};
export const SmtpVisitEmailSettingsSchema = z.object({
  ...common, mode: z.enum(['local','smtp']),
  smtp: z.object({ host: z.string().min(1).max(253), port: z.number().int().min(1).max(65535),
    secure: z.boolean(), requireTLS: z.boolean(),
    auth: z.object({ user: z.string().min(1), pass: z.string().min(1) }).strict().optional(),
  }).strict(),
}).strict();
export const GmailVisitEmailSettingsSchema = z.object({ ...common, mode: z.literal('gmail_api'), gmail: GmailApiOptionsSchema }).strict();
export const VisitEmailSettingsSchema = z.discriminatedUnion('mode', [SmtpVisitEmailSettingsSchema, GmailVisitEmailSettingsSchema]).superRefine((settings, context) => {
  const url = new URL(settings.publicUrl);
  const localHosts = new Set(['mailpit','localhost','127.0.0.1']);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
    (!isExactHttpsOrigin(url.origin) && !(url.protocol === 'http:' && localHosts.has(url.hostname)))) {
    context.addIssue({ code: 'custom', path: ['publicUrl'], message: 'Use an HTTPS application origin or local HTTP origin' });
  }
  if (settings.mode === 'local' && !localHosts.has(settings.smtp.host.toLowerCase())) {
    context.addIssue({ code: 'custom', path: ['smtp','host'], message: 'Local mail must remain in the local mailbox' });
  }
  if (settings.mode === 'smtp' && !settings.smtp.secure && !settings.smtp.requireTLS) {
    context.addIssue({ code: 'custom', path: ['smtp'], message: 'External mail requires verified TLS' });
  }
});
export type VisitEmailConfiguration = z.infer<typeof VisitEmailSettingsSchema>;

@Injectable()
export class VisitEmailSettings {
  private cached: VisitEmailConfiguration | null | undefined;

  httpsPublicOrigin(): string | undefined {
    const settings = this.get();
    if (!settings) return undefined;
    const url = new URL(settings.publicUrl);
    return url.protocol === 'https:' ? url.origin : undefined;
  }

  get(): VisitEmailConfiguration | null {
    if (this.cached !== undefined) return this.cached;
    const path = process.env['VISIT_EMAIL_SETTINGS_FILE'];
    if (!path) { this.cached = null; return null; }
    try {
      const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
      this.cached = VisitEmailSettingsSchema.parse(value);
      return this.cached;
    } catch {
      throw new Error('Visit email settings are invalid; check the private configuration file');
    }
  }
}

@Module({ providers: [VisitEmailSettings], exports: [VisitEmailSettings] })
export class VisitEmailSettingsModule {}
