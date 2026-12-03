import { Body, Controller, Get, HttpCode, HttpException, Inject, Injectable, Param, Post, Req } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { IdSchema, type OperatorActor } from '../domain/model';
import { applyCustomerConfirmation } from '../domain/rules';
import { actor, Public, VisitConfirmationAccess } from '../identity/identity';
import { DeliveryStore } from './store';
import { VisitEmails } from './visit-emails';
import { PublicVisitConfirmationSchema, ResendVisitEmailSchema, VisitEmailTokenInputSchema } from './visit-email-contracts';

@Injectable()
export class VisitEmailActions {
  private readonly attempts = new Map<string,{ count: number; until: number }>();
  constructor(@Inject(DeliveryStore) private readonly store: DeliveryStore, @Inject(VisitEmails) private readonly emails: VisitEmails) {}

  async state(deliveryId: string, appointmentId: string) { return this.emails.state(await this.store.get(deliveryId),appointmentId); }

  async resend(deliveryId: string, appointmentId: string, body: unknown, principal: OperatorActor) {
    const input = ResendVisitEmailSchema.parse(body);
    await this.store.mutate(deliveryId,input.version,principal,
      { name: 'appointment.confirmation_email.resend_requested', details: () => ({ appointmentId }) },
      async (delivery,executor) => { await this.emails.resend(executor,delivery,appointmentId); return delivery; },
      { id: input.requestId, input: { appointmentId, ...input } });
    return this.store.detail(deliveryId);
  }

  async publicCommand(body: unknown, confirm: boolean, request: unknown) {
    const input = VisitEmailTokenInputSchema.parse(body);
    const remote = typeof request==='object' && request!==null && 'ip' in request && typeof request.ip==='string' ? request.ip : 'unknown';
    // Bounded in-process limits supplement unguessable capability tokens. Never retain raw capabilities or IPs.
    const key = createHash('sha256').update(remote).digest('hex');
    const now = Date.now();
    const previous = this.attempts.get(key);
    if (previous && previous.until>now && previous.count>=120) throw new HttpException('Too many requests; try again later',429);
    this.attempts.set(key,{count:previous&&previous.until>now?previous.count+1:1,until:previous&&previous.until>now?previous.until:now+60000});
    if (this.attempts.size>1000) this.attempts.delete(this.attempts.keys().next().value ?? '');
    return this.store.db.source.transaction(async (executor) => {
      // Same serialization as all visit writers; repeated/concurrent explicit confirmations have one effect.
      if (confirm) await executor.query('SELECT pg_advisory_xact_lock(7041001)');
      const invite = await this.emails.lookup(executor,input.token);
      if (!invite) return PublicVisitConfirmationSchema.parse({status:'invalid',visit:null});
      const delivery = await this.store.get(invite.delivery_id,executor,confirm);
      const current = this.emails.publicState(delivery,invite);
      if (!confirm || current.status!=='pending') return PublicVisitConfirmationSchema.parse(current);
      const confirmedAt = new Date().toISOString();
      const next = applyCustomerConfirmation(delivery,invite.appointment_id,{ confirmedAt,source:'email_link',invitationId:invite.id,
        confirmedBy:{email:invite.recipient,name:invite.customer_name} });
      next.version++;
      await this.emails.markConfirmed(executor,invite,confirmedAt);
      await this.store.save(executor,next);
      const confirmation = next.appointments.find(({id})=>id===invite.appointment_id)?.customerConfirmation;
      await this.store.audit(executor,{id:invite.id,name:`${invite.customer_name} (customer email)`},'appointment.customer_confirmed',
        {appointmentId:invite.appointment_id,source:'email_link',customerConfirmation:confirmation,version:next.version},next.id);
      return PublicVisitConfirmationSchema.parse({...current,status:'confirmed'});
    });
  }
}

@Controller()
export class VisitEmailController {
  constructor(@Inject(VisitEmailActions) private readonly actions: VisitEmailActions) {}
  @Get('deliveries/:id/appointments/:appointmentId/confirmation-email')
  state(@Param('id') id: string,@Param('appointmentId') appointmentId: string) {
    return this.actions.state(IdSchema.parse(id),IdSchema.parse(appointmentId));
  }
  @Post('deliveries/:id/appointments/:appointmentId/confirmation-email/resend')
  resend(@Param('id') id: string,@Param('appointmentId') appointmentId: string,@Body() body: unknown,@Req() request: unknown) {
    return this.actions.resend(IdSchema.parse(id),IdSchema.parse(appointmentId),body,actor(request));
  }
  @Public() @VisitConfirmationAccess() @Post('public/visit-confirmation/preview') @HttpCode(200)
  preview(@Body() body: unknown,@Req() request: unknown) { return this.actions.publicCommand(body,false,request); }
  @Public() @VisitConfirmationAccess() @Post('public/visit-confirmation/confirm') @HttpCode(200)
  confirm(@Body() body: unknown,@Req() request: unknown) { return this.actions.publicCommand(body,true,request); }
}
