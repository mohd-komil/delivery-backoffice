import { Controller, Get, Inject, Module, Query } from '@nestjs/common';
import { z } from 'zod';
import { Database, rows } from '../database/database';
import { IdSchema } from '../domain/model';
import { OperationsModule } from './module';
import { MailFailureCode } from './mail-failure';
import { VisitEmailSettings } from './visit-email-settings';

export const EmailMonitorQuery = z.object({
  status: z.enum(['attention', 'all', 'queued', 'sent', 'confirmed', 'send_failed', 'expired', 'missing_email', 'not_sent']).default('attention'),
  search: z.string().trim().max(100).default(''), page: z.coerce.number().int().positive().max(214748364).default(1),
}).strict();
const instant = z.coerce.date().transform((value) => value.toISOString());
const MonitorRow = z.object({
  deliveryId: IdSchema, appointmentId: IdSchema, version: z.number().int().positive(),
  pickingName: z.string(), customerName: z.string(), recipient: z.string().nullable(),
  startsAt: instant, endsAt: instant, state: z.enum(['queued', 'sent', 'confirmed', 'send_failed', 'expired', 'revoked', 'missing_email', 'not_sent', 'unavailable']),
  attempts: z.number().int().nonnegative(), createdAt: instant.nullable(), sentAt: instant.nullable(),
  nextRetryAt: instant.nullable(), expiresAt: instant.nullable(), error: z.string().nullable(), canResend: z.boolean(),
});
export const EmailMonitorResponse = z.object({
  items:z.array(MonitorRow.omit({error:true}).extend({startsAt:z.string(),endsAt:z.string(),createdAt:z.string().nullable(),sentAt:z.string().nullable(),nextRetryAt:z.string().nullable(),expiresAt:z.string().nullable(),failureCode:MailFailureCode.nullable(),retriesExhausted:z.boolean()})),
  total:z.number().int().nonnegative(),page:z.number().int().positive(),pageSize:z.literal(10),
  summary:z.array(z.object({state:MonitorRow.shape.state,count:z.number().int().nonnegative()})),
  transport:z.object({configured:z.boolean(),mode:z.enum(['gmail_api','smtp','local']).nullable(),authorizationRequired:z.boolean()}),
});

// Read projections only. The existing versioned resend command remains the sole writer.
const projection = `WITH visits AS (
  SELECT d.id AS "deliveryId",a.id AS "appointmentId",d.version,d.data->'source'->>'pickingName' AS "pickingName",
    d.data->'source'->'customer'->>'name' AS "customerName",coalesce(e.recipient,d.data->'source'->'customer'->>'email') AS recipient,
    a.starts_at AS "startsAt",a.ends_at AS "endsAt",e.attempts, e.created_at AS "createdAt",e.sent_at AS "sentAt",
    e.next_retry_at AS "nextRetryAt",e.expires_at AS "expiresAt",e.error,
    (a.status='booked' AND d.data->>'completedAt' IS NULL AND NOT coalesce((d.data->>'sourceReview')::boolean,false)
      AND coalesce((d.data->'sourceImport'->>'eligible')::boolean,true)
      AND NULLIF(d.data->'sourceImport'->'pending','null'::jsonb) IS NULL
      AND jsonb_array_length(v.data->'assignments')>0 AND a.ends_at>now()
      AND d.data->'source'->'customer'->>'email' IS NOT NULL AND NULLIF(v.data->'customerConfirmation','null'::jsonb) IS NULL) AS eligible,
    CASE WHEN a.status='cancelled' THEN 'unavailable'
      WHEN NULLIF(v.data->'customerConfirmation','null'::jsonb) IS NOT NULL THEN 'confirmed'
      WHEN a.status<>'booked' OR d.data->>'completedAt' IS NOT NULL OR a.ends_at<=now()
        OR coalesce((d.data->>'sourceReview')::boolean,false)
        OR NOT coalesce((d.data->'sourceImport'->>'eligible')::boolean,true)
        OR NULLIF(d.data->'sourceImport'->'pending','null'::jsonb) IS NOT NULL THEN 'unavailable'
      WHEN d.data->'source'->'customer'->>'email' IS NULL THEN 'missing_email'
      WHEN e.id IS NULL THEN 'not_sent'
      WHEN e.expires_at<=now() OR e.state='expired' THEN 'expired'
      WHEN e.state='sending' THEN 'queued' ELSE e.state END AS state,
    e.state AS raw_state
  FROM delivery d CROSS JOIN LATERAL jsonb_array_elements(d.data->'appointments') v(data)
  JOIN appointment a ON a.id=(v.data->>'id')::uuid AND a.delivery_id=d.id
  LEFT JOIN LATERAL (SELECT i.* FROM visit_confirmation_email i WHERE i.appointment_id=a.id
    ORDER BY (i.state NOT IN ('revoked','expired')) DESC,i.created_at DESC,i.id DESC LIMIT 1) e ON true
  WHERE jsonb_array_length(v.data->'assignments')>0 OR e.id IS NOT NULL
), projected AS (
  SELECT *,coalesce(eligible AND ("createdAt" IS NULL OR
    ((raw_state NOT IN ('queued','sending') OR "expiresAt"<=now()) AND "createdAt"<=now()-interval '60 seconds')),false) AS "canResend"
  FROM visits
), matching AS (
  SELECT * FROM projected WHERE ($2='' OR strpos(lower(concat_ws(' ',"pickingName","customerName",recipient)),lower($2))>0)
), filtered AS (
 SELECT * FROM matching WHERE $1='all' OR state=$1 OR ($1='attention' AND state IN ('send_failed','expired','missing_email','not_sent'))
)`;

export class EmailMonitor {
  constructor(@Inject(Database) private readonly db: Database, @Inject(VisitEmailSettings) private readonly settings: VisitEmailSettings) {}
  async list(input: unknown) {
    const query = EmailMonitorQuery.parse(input);
    const settings = this.settings.get();
    return this.db.source.transaction('REPEATABLE READ', async (manager) => {
      const parameters = [query.status, query.search];
      const [total] = await rows(manager,z.object({total:z.coerce.number().int().nonnegative()}),`${projection} SELECT count(*) AS total FROM filtered`,parameters);
      const count = total?.total ?? 0;
      const page = Math.min(query.page,Math.max(1,Math.ceil(count/10)));
      const found = await rows(manager,MonitorRow,`${projection} SELECT "deliveryId","appointmentId",version,"pickingName","customerName",recipient,
        "startsAt","endsAt",state,coalesce(attempts,0) AS attempts,"createdAt","sentAt",
        CASE WHEN state IN ('queued','send_failed') AND attempts<5 THEN "nextRetryAt" ELSE NULL END AS "nextRetryAt",
        "expiresAt",error,"canResend" FROM filtered ORDER BY "startsAt" DESC,"appointmentId" LIMIT 10 OFFSET $3`,[...parameters,(page-1)*10]);
      const summary = await rows(manager,z.object({state:MonitorRow.shape.state,count:z.coerce.number().int().nonnegative()}),
        `${projection} SELECT state,count(*) AS count FROM matching GROUP BY state`,parameters);
      const reconnect = await rows(manager,z.object({count:z.coerce.number().int().nonnegative()}),
        `${projection} SELECT count(*) AS count FROM projected WHERE state='send_failed' AND error='authorization_required'`,parameters);
      return {items:found.map(({error,...entry}) => ({...entry,canResend:settings!==null&&entry.canResend,
        failureCode:error===null?null:MailFailureCode.safeParse(error).success?MailFailureCode.parse(error):'delivery_failed',
        retriesExhausted:entry.state==='send_failed'&&entry.attempts>=5})),total:count,page,pageSize:10,
        summary,transport:{configured:settings!==null,mode:settings?.mode??null,authorizationRequired:(reconnect[0]?.count??0)>0}};
    });
  }
}
@Controller('email-delivery')
class EmailMonitorController {
  constructor(@Inject(EmailMonitor) private readonly monitor: EmailMonitor) {}
  @Get() list(@Query() query: unknown) { return this.monitor.list(query); }
}
@Module({imports:[OperationsModule],controllers:[EmailMonitorController],providers:[EmailMonitor]})
export class EmailMonitorModule {}
