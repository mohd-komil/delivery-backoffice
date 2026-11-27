import { createHash, createHmac, randomUUID } from 'node:crypto';
import { Inject, Injectable, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { Database, rows } from '../database/database';
import { DeliverySchema, type Appointment, type Delivery } from '../domain/model';
import { destinationAddressKey } from '../domain/destination-address';
import { sourcePlanningBlocked } from '../domain/source-import';
import { DomainError } from '../domain/rules';
import { VisitEmailCrewSchema, VisitEmailStateSchema, type PublicVisitConfirmation } from './visit-email-contracts';
import { VisitEmailSettings, type VisitEmailConfiguration } from './visit-email-settings';
import { VisitEmailMailer, type VisitEmailMessage } from './visit-email-mailer';
import { mailFailureCode, type MailFailureCode } from './mail-failure';

const instant = z.coerce.date().transform((date) => date.toISOString());
const InvitationSchema = z.object({ id: z.string().uuid(), delivery_id: z.string().uuid(), appointment_id: z.string().uuid(),
  context_hash: z.string(), token_digest: z.string(), recipient: z.string().email(), customer_name: z.string(),
  crew_snapshot: VisitEmailCrewSchema, state: z.enum(['queued','sending','sent','send_failed','expired','revoked','confirmed']),
  attempts: z.number().int(), created_at: instant, expires_at: instant, sent_at: instant.nullable(), confirmed_at: instant.nullable(),
  next_retry_at: instant, lease_id: z.string().uuid().nullable(), error: z.string().nullable() });
export type VisitInvitation = z.infer<typeof InvitationSchema>;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const isCurrent = (invite: VisitInvitation) => !['revoked','expired'].includes(invite.state);

/** Customer consent concerns destination/date/time, independently of aggregate edits and roster changes. */
export function visitEmailContext(delivery: Delivery, appointment: Appointment): string {
  return digest(JSON.stringify([delivery.id, appointment.id, new Date(appointment.startsAt).toISOString(),
    new Date(appointment.endsAt).toISOString(), delivery.source.customer.id, delivery.source.customer.email?.trim().toLowerCase(),
    destinationAddressKey(delivery.source.customer)]));
}
function eligible(delivery: Delivery, appointment: Appointment, now: number): boolean {
  return delivery.completedAt === null && !delivery.sourceReview && !sourcePlanningBlocked(delivery) &&
    appointment.status === 'booked' && !appointment.lineWorkReviewRequired && appointment.assignments.some((assignment) => assignment.people.length > 0) &&
    Date.parse(appointment.endsAt) > now && delivery.source.customer.email !== null;
}

@Injectable()
export class VisitEmails implements OnModuleInit, OnModuleDestroy {
  private timer: ReturnType<typeof setInterval> | undefined;
  private working: Promise<void> | undefined;

  constructor(@Inject(Database) private readonly db: Database, @Inject(VisitEmailSettings) readonly settings: VisitEmailSettings,
    @Inject(VisitEmailMailer) private readonly mailer: VisitEmailMailer) {}

  onModuleInit(): void {
    if (!this.settings.get()) return;
    this.timer = setInterval(() => {
      if (this.working) return;
      this.working = this.deliverNext().catch(() => { console.error('Visit confirmation mail worker could not process the local queue'); })
        .finally(() => { this.working = undefined; });
    }, 2000);
    this.timer.unref();
  }
  async onModuleDestroy(): Promise<void> { if (this.timer) clearInterval(this.timer); await this.working; }

  token(invite: Pick<VisitInvitation,'id'|'context_hash'>, settings: VisitEmailConfiguration): string {
    return Buffer.concat([Buffer.from(invite.id.replaceAll('-',''), 'utf8'),
      createHmac('sha256', Buffer.from(settings.tokenSecret,'hex')).update(`${invite.id}:${invite.context_hash}`).digest()]).toString('base64url');
  }

  async invitations(executor: EntityManager, deliveryId: string): Promise<VisitInvitation[]> {
    return rows(executor, InvitationSchema, 'SELECT * FROM visit_confirmation_email WHERE delivery_id=$1 ORDER BY created_at DESC,id DESC FOR UPDATE', [deliveryId]);
  }

  private async audit(executor: EntityManager, invite: Pick<VisitInvitation,'id'|'delivery_id'|'appointment_id'>,
    action: string, details: Record<string, unknown>): Promise<void> {
    await executor.query(`INSERT INTO audit(id,delivery_id,actor_id,actor_name,action,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
      [randomUUID(), invite.delivery_id, invite.id, 'Visit confirmation email', `appointment.confirmation_email.${action}`,
        JSON.stringify({ appointmentId: invite.appointment_id, invitationId: invite.id, ...details })]);
  }

  private async crewSnapshot(executor: EntityManager, appointment: Appointment) {
    const ids = [...new Set(appointment.assignments.flatMap(({ people }) => people.map(({ id }) => id)))];
    const people = await rows(executor, z.object({ id: z.string().uuid(), first_name: z.string().nullable(), last_name: z.string().nullable() }),
      'SELECT id,first_name,last_name FROM person WHERE id=ANY($1::uuid[])', [ids]);
    const profiles = new Map(people.map((person) => [person.id, person]));
    return VisitEmailCrewSchema.parse(appointment.assignments.map((assignment) => ({ name: assignment.crewName,
      participants: assignment.people.map((person) => { const profile = profiles.get(person.id);
        return profile?.first_name && profile.last_name ? `${profile.first_name} ${profile.last_name}` : person.name; }) })));
  }

  private async revoke(executor: EntityManager, invite: VisitInvitation, reason: string): Promise<void> {
    if (!isCurrent(invite)) return;
    await executor.query("UPDATE visit_confirmation_email SET state='revoked',lease_id=NULL,lease_until=NULL,error=NULL WHERE id=$1", [invite.id]);
    await this.audit(executor, invite, 'revoked', { reason });
  }

  private async queue(executor: EntityManager, delivery: Delivery, appointment: Appointment, now: Date): Promise<void> {
    const settings = this.settings.get();
    if (!settings || !eligible(delivery, appointment, now.getTime()) || appointment.customerConfirmation) return;
    const id = randomUUID();
    const contextHash = visitEmailContext(delivery, appointment);
    const tokenDigest = digest(this.token({ id, context_hash: contextHash }, settings));
    const expiresAt = new Date(Math.min(now.getTime()+72*60*60*1000, Date.parse(appointment.endsAt))).toISOString();
    const recipient = delivery.source.customer.email;
    const crews = await this.crewSnapshot(executor, appointment);
    await executor.query(`INSERT INTO visit_confirmation_email(id,delivery_id,appointment_id,context_hash,token_digest,
      recipient,customer_name,crew_snapshot,state,created_at,expires_at,next_retry_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'queued',$9,$10,$9)`,
    [id,delivery.id,appointment.id,contextHash,tokenDigest,recipient,delivery.source.customer.name,JSON.stringify(crews),now.toISOString(),expiresAt]);
    await this.audit(executor, { id, delivery_id: delivery.id, appointment_id: appointment.id }, 'queued', { recipient, expiresAt });
  }

  /** Called by the one aggregate persistence boundary, inside the caller's existing transaction. */
  async reconcile(executor: EntityManager, previous: Delivery, delivery: Delivery): Promise<void> {
    if (!this.settings.get()) return;
    const now = new Date();
    const invitations = await this.invitations(executor, delivery.id);
    for (const appointment of delivery.appointments) {
      const before = previous.appointments.find(({ id }) => id === appointment.id);
      const context = visitEmailContext(delivery, appointment);
      const changed = before !== undefined && visitEmailContext(previous, before) !== context;
      const blocked = delivery.sourceReview || sourcePlanningBlocked(delivery) || appointment.lineWorkReviewRequired === true || appointment.assignments.length === 0;
      if (appointment.status === 'booked' && appointment.customerConfirmation && (changed || blocked)) {
        delete appointment.customerConfirmation;
        await executor.query(`INSERT INTO audit(id,delivery_id,actor_id,actor_name,action,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
          [randomUUID(),delivery.id,appointment.id,'Visit confirmation','appointment.customer_confirmation_reset',
            JSON.stringify({ appointmentId: appointment.id, reason: changed ? 'Customer, destination or appointment window changed' : 'Visit is unavailable for confirmation' })]);
      }
      let current = invitations.find((invite) => invite.appointment_id === appointment.id && isCurrent(invite));
      if (current && (current.context_hash !== context || blocked || appointment.status === 'cancelled' ||
        (appointment.customerConfirmation && current.state !== 'confirmed') ||
        (!appointment.customerConfirmation && current.state === 'confirmed'))) {
        await this.revoke(executor, current, 'Visit details or confirmation availability changed');
        current = undefined;
      }
      if (current && !appointment.customerConfirmation && eligible(delivery, appointment, now.getTime()) &&
        ['queued','send_failed'].includes(current.state)) {
        await executor.query('UPDATE visit_confirmation_email SET crew_snapshot=$2::jsonb,customer_name=$3 WHERE id=$1',
          [current.id, JSON.stringify(await this.crewSnapshot(executor, appointment)), delivery.source.customer.name]);
      }
      if (!current && !appointment.customerConfirmation) await this.queue(executor, delivery, appointment, now);
    }
    for (const invite of invitations) if (!delivery.appointments.some(({ id }) => id === invite.appointment_id)) {
      await this.revoke(executor, invite, 'Appointment no longer exists');
    }
  }

  async state(delivery: Delivery, appointmentId: string, executor: EntityManager = this.db.source.manager) {
    const appointment = delivery.appointments.find(({ id }) => id === appointmentId);
    if (!appointment) throw new NotFoundException('Visit not found');
    const records = await rows(executor, InvitationSchema,
      "SELECT * FROM visit_confirmation_email WHERE appointment_id=$1 ORDER BY (state NOT IN ('revoked','expired')) DESC,created_at DESC,id DESC LIMIT 1", [appointmentId]);
    const invite = records[0];
    const now = Date.now();
    const state = !this.settings.get() ? 'disabled' : appointment.status==='cancelled' ? 'unavailable' : appointment.customerConfirmation ? 'confirmed'
      : appointment.assignments.length === 0 ? 'not_assigned' : !delivery.source.customer.email ? 'missing_email'
      : !eligible(delivery, appointment, now) ? 'unavailable'
      : !invite || invite.state === 'revoked' ? 'unavailable' : Date.parse(invite.expires_at) <= now || invite.state === 'expired' ? 'expired'
      : invite.state === 'sending' ? 'queued' : invite.state;
    const canResend = this.settings.get() !== null && eligible(delivery, appointment, now) && !appointment.customerConfirmation &&
      (!invite || ((!['queued','sending'].includes(invite.state) || Date.parse(invite.expires_at)<=now) && now-Date.parse(invite.created_at)>=60000));
    return VisitEmailStateSchema.parse({ state, recipient: delivery.source.customer.email, sentAt: invite?.sent_at ?? null,
      expiresAt: invite?.expires_at ?? null, confirmedAt: appointment.customerConfirmation?.confirmedAt ?? null,
      canResend, nextRetryAt: invite && ['queued','sending','send_failed'].includes(invite.state) && invite.attempts<5 ? invite.next_retry_at : null,
      error: state==='send_failed' ? 'Email could not be sent. Check the mailbox connection or resend after the retry period.' : null });
  }

  async resend(executor: EntityManager, delivery: Delivery, appointmentId: string): Promise<void> {
    const state = await this.state(delivery, appointmentId, executor);
    if (!state.canResend) throw new DomainError('CONFIRMATION_EMAIL_UNAVAILABLE', 'Wait for the current email or check the visit and customer email before resending');
    const appointment = delivery.appointments.find(({ id }) => id === appointmentId);
    if (!appointment) throw new NotFoundException('Visit not found');
    for (const invite of await this.invitations(executor, delivery.id)) if (invite.appointment_id===appointmentId) {
      await this.revoke(executor, invite, 'Dispatcher requested a new confirmation link');
    }
    await this.queue(executor, delivery, appointment, new Date());
  }

  async lookup(executor: EntityManager, token: string, lock = false): Promise<VisitInvitation | undefined> {
    if (!this.settings.get()) return undefined;
    return (await rows(executor, InvitationSchema,
      `SELECT * FROM visit_confirmation_email WHERE token_digest=$1${lock?' FOR UPDATE':''}`, [digest(token)]))[0];
  }

  publicState(delivery: Delivery, invite: VisitInvitation): PublicVisitConfirmation {
    const appointment = delivery.appointments.find(({ id }) => id === invite.appointment_id);
    if (!this.settings.get() || !appointment || invite.state==='revoked' || invite.context_hash!==visitEmailContext(delivery,appointment) ||
      delivery.sourceReview || sourcePlanningBlocked(delivery) || appointment.lineWorkReviewRequired || appointment.status==='cancelled' || appointment.assignments.length===0) {
      return { status: 'unavailable', visit: null };
    }
    const confirmation = appointment.customerConfirmation;
    const confirmed = confirmation && 'source' in confirmation && confirmation.invitationId===invite.id;
    if (confirmation && !confirmed) return { status: 'unavailable', visit: null };
    if (!confirmed && (Date.parse(invite.expires_at)<=Date.now() || Date.parse(appointment.endsAt)<=Date.now() || invite.state==='expired')) {
      return { status: 'expired', visit: null };
    }
    if (!confirmed && !eligible(delivery,appointment,Date.now())) return { status: 'unavailable', visit: null };
    return { status: confirmed ? 'confirmed' : 'pending', visit: { pickingName: delivery.source.pickingName,
      startsAt: appointment.startsAt, endsAt: appointment.endsAt, timeZone: 'Europe/Rome' } };
  }

  async markConfirmed(executor: EntityManager, invite: VisitInvitation, confirmedAt: string): Promise<void> {
    await executor.query("UPDATE visit_confirmation_email SET state='confirmed',confirmed_at=$2,lease_id=NULL,lease_until=NULL,error=NULL WHERE id=$1", [invite.id, confirmedAt]);
  }

  /** SMTP occurs after the claim transaction commits. A revoked lease can never become active again. */
  async deliverNext(): Promise<void> {
    const settings = this.settings.get();
    if (!settings) return;
    const claimed = await this.db.source.transaction(async (executor) => {
      await executor.query('SELECT pg_advisory_xact_lock(7041001)');
      const invite = (await rows(executor, InvitationSchema, `SELECT * FROM visit_confirmation_email
        WHERE expires_at>now() AND ((attempts<5 AND state IN ('queued','send_failed') AND next_retry_at<=now()) OR
          (state='sending' AND lease_until<now())) ORDER BY next_retry_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`))[0];
      if (!invite) return null;
      if(invite.attempts>=5) {
        await executor.query("UPDATE visit_confirmation_email SET state='send_failed',error='delivery_failed',lease_id=NULL,lease_until=NULL WHERE id=$1",[invite.id]);
        await this.audit(executor,invite,'send_failed',{error:'delivery_failed',reason:'last_send_lease_expired',attempt:invite.attempts});
        return null;
      }
      const raw = (await rows(executor,z.object({data:z.unknown()}),'SELECT data FROM delivery WHERE id=$1 FOR UPDATE',[invite.delivery_id]))[0];
      if (!raw) return null;
      const delivery = DeliverySchema.parse(raw.data);
      if (this.publicState(delivery,invite).status !== 'pending') { await this.revoke(executor,invite,'Visit no longer awaits this confirmation'); return null; }
      const appointment = delivery.appointments.find(({id}) => id===invite.appointment_id);
      if (!appointment) return null;
      const leaseId = randomUUID();
      const crews = await this.crewSnapshot(executor, appointment);
      await executor.query(`UPDATE visit_confirmation_email SET state='sending',attempts=attempts+1,lease_id=$2,
        lease_until=now()+interval '60 seconds',crew_snapshot=$3::jsonb WHERE id=$1`, [invite.id,leaseId,JSON.stringify(crews)]);
      const customer = delivery.source.customer;
      const message: VisitEmailMessage = { id: invite.id, recipient: invite.recipient, customerName: invite.customer_name,
        pickingName: delivery.source.pickingName, startsAt: appointment.startsAt, endsAt: appointment.endsAt,
        address: [customer.address,customer.city,customer.province,customer.postalCode,customer.country].filter(Boolean).join(', '), crews,
        link: `${new URL(settings.publicUrl).origin}/confirm-visit#token=${this.token(invite,settings)}` };
      return { invite, leaseId, message };
    });
    if (!claimed) return;
    let success = false;
    let failure: MailFailureCode = 'delivery_failed';
    try {
      if (Date.parse(claimed.invite.expires_at)<=Date.now()) throw new Error('Invitation expired before mail delivery');
      await this.mailer.send(settings,claimed.message); success = true;
    } catch (error: unknown) { failure = mailFailureCode(error); /* Never persist provider errors or private links. */ }
    await this.db.source.transaction(async (executor) => {
      const updated = await rows(executor,z.object({id:z.string().uuid()}), `WITH changed AS (UPDATE visit_confirmation_email SET
        state=$3,sent_at=CASE WHEN $4 THEN now() ELSE sent_at END,error=CASE WHEN $4 THEN NULL ELSE $6 END,
        next_retry_at=now()+($5::integer*interval '1 second'),lease_id=NULL,lease_until=NULL
        WHERE id=$1 AND lease_id=$2 AND state='sending' RETURNING id) SELECT id FROM changed`,
      [claimed.invite.id,claimed.leaseId,success?'sent':'send_failed',success,Math.min(3600,30*2**claimed.invite.attempts),failure]);
      if (updated.length) await this.audit(executor,claimed.invite,success?'sent':'send_failed',
        { recipient:claimed.invite.recipient, attempt:claimed.invite.attempts+1, ...(success?{sentAt:new Date().toISOString()}:{error:failure}) });
    });
  }
}
