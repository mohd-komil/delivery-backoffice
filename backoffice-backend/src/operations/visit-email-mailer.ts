import { Injectable } from '@nestjs/common';
import { createTransport } from 'nodemailer';
import type { VisitEmailConfiguration } from './visit-email-settings';
import { z } from 'zod';
import type { VisitEmailCrewSchema } from './visit-email-contracts';
import { GmailApiSender } from './gmail-api';

export type VisitEmailMessage = {
  id: string; recipient: string; customerName: string; pickingName: string;
  startsAt: string; endsAt: string; address: string; link: string;
  crews: z.infer<typeof VisitEmailCrewSchema>;
};
const escapeHtml = (value: string) => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('"','&quot;').replaceAll("'",'&#39;');

export function renderVisitEmail(message: VisitEmailMessage) {
  const format = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', dateStyle: 'full', timeStyle: 'short' });
  const time = `${format.format(new Date(message.startsAt))} – ${format.format(new Date(message.endsAt))} (Europe/Rome)`;
  const crewText = message.crews.map((crew) => `${crew.name}: ${crew.participants.join(', ')}`).join('\n');
  const intro = `Hello ${message.customerName},\nPlease confirm your delivery appointment for ${message.pickingName}.`;
  const text = `${intro}\n\n${time}\n${message.address}\n\nAssigned team at the time of sending:\n${crewText}\n\nReview and confirm: ${message.link}\n\nOpening the link does not confirm the appointment. Please press Confirm date and time on the page. If you did not expect this message, contact the delivery office. Team members may change; this confirmation concerns the date, time and destination.`;
  const html = `<p>${escapeHtml(intro).replaceAll('\n','<br>')}</p><p><strong>${escapeHtml(time)}</strong><br>${escapeHtml(message.address)}</p><p>Assigned team at the time of sending:</p><ul>${message.crews.map((crew) => `<li><strong>${escapeHtml(crew.name)}</strong>: ${crew.participants.map(escapeHtml).join(', ')}</li>`).join('')}</ul><p><a href="${escapeHtml(message.link)}">Review and confirm your appointment</a></p><p>Opening the link does not confirm the appointment. Please press Confirm date and time on the page. If you did not expect this message, contact the delivery office. Team members may change; this confirmation concerns the date, time and destination.</p>`;
  return { subject: 'Please confirm your delivery appointment', text, html };
}

@Injectable()
export class VisitEmailMailer {
  private readonly gmail = new GmailApiSender();
  async send(settings: VisitEmailConfiguration, message: VisitEmailMessage): Promise<void> {
    if (settings.mode === 'gmail_api') {
      await this.gmail.send(settings, { id: message.id, recipient: message.recipient, ...renderVisitEmail(message) });
      return;
    }
    const transport = createTransport({ ...settings.smtp, connectionTimeout: 10000, greetingTimeout: 10000,
      socketTimeout: 20000, logger: false, debug: false, disableFileAccess: true, disableUrlAccess: true });
    try {
      const raw: unknown = await transport.sendMail({ from: settings.from, to: message.recipient,
        messageId: `<visit-confirmation-${message.id}@delivery.local>`, ...renderVisitEmail(message),
        disableFileAccess: true, disableUrlAccess: true });
      const info = z.object({ accepted: z.array(z.string()) }).parse(raw);
      if (!info.accepted.includes(message.recipient)) throw new Error('Mail server did not accept the recipient');
    } finally { transport.close(); }
  }
}
