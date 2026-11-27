import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { GmailApiSender } from '../src/operations/gmail-api';
import { VisitEmailSettingsSchema } from '../src/operations/visit-email-settings';

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { settings: { type: 'string' }, to: { type: 'string' } },
    strict: true, allowPositionals: false });
  const input = z.object({ settings: z.string().min(1), to: z.string().email() }).strict().parse(values);
  const file = await lstat(input.settings);
  if (!file.isFile() || file.isSymbolicLink() || file.size > 64 * 1024) throw new Error('Invalid private settings file');
  const content = await readFile(input.settings, 'utf8');
  if (Buffer.byteLength(content) > 64 * 1024) throw new Error('Invalid private settings file');
  const raw: unknown = JSON.parse(content.replace(/^\uFEFF/, ''));
  const settings = VisitEmailSettingsSchema.parse(raw);
  if (settings.mode !== 'gmail_api') throw new Error('Select the private Gmail API settings file');
  const sentAt = new Date().toISOString();
  const text = `This is a connection test from MOHD Delivery Backoffice.\n\nGmail API OAuth is connected.\nTest requested at: ${sentAt}\n\nNo customer visit was booked, started or confirmed by this message.`;
  await new GmailApiSender().send(settings, { id: randomUUID(), recipient: input.to,
    subject: 'MOHD Delivery - Gmail connection test', text,
    html: `<p>This is a connection test from <strong>MOHD Delivery Backoffice</strong>.</p><p>Gmail API OAuth is connected.<br>Test requested at: ${sentAt}</p><p>No customer visit was booked, started or confirmed by this message.</p>` });
  console.log(`Google accepted one test message for ${input.to}. Check the recipient mailbox to verify delivery.`);
}

void main().catch(() => {
  console.error('Gmail test did not complete. Check the private settings, OAuth connection and approved recipient. No automatic retry was made.');
  process.exitCode = 1;
});
