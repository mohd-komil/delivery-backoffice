import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { AppModule, configureApplication } from '../src/app';
import { applicationUrl, config } from '../src/config';
import { applicationMigrations, Database, makeDataSource, rows } from '../src/database/database';
import { createDelivery, DeliverySchema, IdSchema } from '../src/domain/model';
import { DomainError, startVisit } from '../src/domain/rules';
import { hashPassword } from '../src/identity/identity';
import { AuditSchema, CrewSchema, ParticipantSchema } from '../src/operations/contracts';
import { DeliveryStore } from '../src/operations/store';
import { PublicVisitConfirmationSchema, VisitEmailStateSchema } from '../src/operations/visit-email-contracts';
import { VisitEmailMailer, renderVisitEmail, type VisitEmailMessage } from '../src/operations/visit-email-mailer';
import { VisitEmailSettings, VisitEmailSettingsSchema } from '../src/operations/visit-email-settings';
import { VisitEmails } from '../src/operations/visit-emails';

class EmailDatabase extends Database {
  override readonly source: DataSource;
  constructor(schema: string) {
    super();
    this.source = new DataSource({ type:'postgres',url:applicationUrl(true),schema,entities:[],migrations:applicationMigrations,
      synchronize:false,logging:false,extra:{options:`-c search_path=${schema}`,application_name:schema} });
  }
}
const settings = VisitEmailSettingsSchema.parse({mode:'local',publicUrl:'http://127.0.0.1:3030',from:'delivery@example.test',
  tokenSecret:randomBytes(32).toString('hex'),smtp:{host:'mailpit',port:1025,secure:false,requireTLS:false}});
class TestEmailSettings extends VisitEmailSettings { override get() { return settings; } }
class TestMailer extends VisitEmailMailer {
  readonly messages: VisitEmailMessage[] = [];
  fail = false;
  hold: Promise<void> | undefined;
  override async send(_settings: typeof settings,message: VisitEmailMessage): Promise<void> {
    this.messages.push(message);
    await this.hold;
    if (this.fail) throw new Error('SMTP rejected a private token that must never be logged');
  }
}
class ManualEmailWorker extends VisitEmails { override onModuleInit(): void { /* Explicitly advanced by the test. */ } }
const Detail = z.object({delivery:DeliverySchema,history:z.array(AuditSchema)});

void test('customer email confirmation persists atomically with real guards and isolated PostgreSQL',async (context) => {
  const schema=`visit_email_${randomUUID().replaceAll('-','')}`;
  assert.match(schema,/^visit_email_[0-9a-f]{32}$/);
  const control=makeDataSource(true);
  const database=new EmailDatabase(schema);
  const mailer=new TestMailer();
  const password=randomBytes(24).toString('base64url');
  let app: NestExpressApplication | undefined;
  let created=false;
  let base='';
  let cookie='';
  let sequence=0;

  async function request(path:string,options:{method?:'GET'|'POST'|'PATCH';body?:unknown;cookie?:string;origin?:string}={}) {
    const response=await fetch(`${base}/api${path}`,{method:options.method??(options.body===undefined?'GET':'POST'),
      headers:{Origin:options.origin??config().FRONTEND_ORIGIN,Cookie:options.cookie??cookie,'Content-Type':'application/json'},
      ...(options.body===undefined?{}:{body:JSON.stringify(options.body)})});
    const value:unknown=await response.json();
    return {response,value};
  }
  async function ok(path:string,body?:unknown,method?:'GET'|'POST'|'PATCH') {
    const result=await request(path,{body,method});
    assert.ok(result.response.status>=200&&result.response.status<300,`${path}: ${result.response.status} ${JSON.stringify(result.value)}`);
    return result.value;
  }
  async function fixture(email:string|null='customer@example.test') {
    const ordinal=++sequence;
    const person=ParticipantSchema.parse(await ok('/participants',{firstName:'Matteo',lastName:`Ferraro ${ordinal}`,
      preferredName:'Teo',login:`email-test-${ordinal}@example.test`,password}));
    const unassigned=ordinal===1?ParticipantSchema.parse(await ok('/participants',{firstName:'Luca',lastName:'Default roster only',
      login:'email-not-assigned@example.test',password})):null;
    const crew=CrewSchema.parse(await ok('/crews',{name:`DEMO Catania ${ordinal}`,area:'Catania',classification:'outdoor',enabled:true,
      participantIds:[person.id,...(unassigned?[unassigned.id]:[])]}));
    const template=z.object({id:IdSchema}).parse(await ok('/templates',{title:'Deliver furniture',severity:'low',order:0,
      checklist:['Confirm exact line'],enabled:true,requiredSkillIds:[]}));
    const delivery=createDelivery({pickingId:ordinal,pickingName:`DEMO/EMAIL/${ordinal}`,saleOrderId:ordinal,saleOrderName:`SO/${ordinal}`,
      sourceState:'assigned',salesTeam:'DEMO',customer:{id:ordinal,name:'DEMO Customer',address:'Piazza Duomo 1',city:'Catania',country:'IT',
        phones:['+39000000001'],email,contact:null},items:[{sourceLineId:ordinal,productId:7,name:'DEMO Cabinet',quantity:4,uom:'unit',description:null,
        configuration:null,ambient:null,notes:null,photoUrl:null}],serviceType:'delivery_only',estimatedMinutes:60,notes:null},randomUUID());
    await database.source.query('INSERT INTO delivery(id,source_instance,source_id,version,data) VALUES($1,$2,$3,1,$4::jsonb)',
      [delivery.id,schema,ordinal,JSON.stringify(delivery)]);
    const startsAt=new Date(Date.now()+24*60*60*1000).toISOString();
    const endsAt=new Date(Date.parse(startsAt)+60*60*1000).toISOString();
    const booked=Detail.parse(await ok(`/deliveries/${delivery.id}/appointments`,{version:1,requestId:randomUUID(),startsAt,endsAt,
      workLines:[{sourceLineId:ordinal,deliveryMilli:4000,installationMilli:0,collectionMilli:0}]}));
    const appointment=booked.delivery.appointments[0]; assert.ok(appointment);
    const path=`/deliveries/${delivery.id}/appointments/${appointment.id}`;
    const assignInput={version:booked.delivery.version,requestId:randomUUID(),crewIds:[crew.id],templateIds:[template.id],
      staffing:[{crewId:crew.id,participantIds:[person.id]}]};
    const assigned=Detail.parse(await ok(`${path}/assign`,assignInput));
    return {delivery:assigned.delivery,appointmentId:appointment.id,path,person,crew,template,assignInput};
  }
  const tokenOf=(message:VisitEmailMessage|undefined) => {assert.ok(message);const token=new URL(message.link).hash.slice('#token='.length);assert.match(token,/^[A-Za-z0-9_-]{86}$/);return token;};
  async function publicCall(token:string,confirm=false) {
    const result=await request(`/public/visit-confirmation/${confirm?'confirm':'preview'}`,{body:{token},cookie:''});
    assert.equal(result.response.status,200,JSON.stringify(result.value));
    assert.equal(result.response.headers.get('cache-control'),'private, no-store');
    return PublicVisitConfirmationSchema.parse(result.value);
  }
  async function current(id:string) {return Detail.parse(await ok(`/deliveries/${id}`));}

  try {
    await control.initialize();
    assert.equal((await rows(control.manager,z.object({name:z.literal('delivery_backoffice_test'),port:z.literal(55432)}),
      'SELECT current_database() AS name,inet_server_port() AS port')).length,1);
    await control.query(`CREATE SCHEMA "${schema}"`);created=true;
    await database.source.initialize();await database.source.runMigrations({transaction:'all'});
    await database.source.query('INSERT INTO app_user(id,email,name,role,password_hash) VALUES($1,$2,$3,$4,$5)',
      [randomUUID(),'email-operator@example.test','Francesca','operator',await hashPassword(password)]);
    await database.source.destroy();
    const module=await Test.createTestingModule({imports:[AppModule]}).overrideProvider(Database).useValue(database)
      .overrideProvider(VisitEmailSettings).useClass(TestEmailSettings).overrideProvider(VisitEmailMailer).useValue(mailer)
      .overrideProvider(VisitEmails).useClass(ManualEmailWorker).compile();
    app=module.createNestApplication<NestExpressApplication>({logger:false,bodyParser:false});configureApplication(app);
    await app.listen(0,'127.0.0.1');base=await app.getUrl();
    const login=await request('/auth/login',{body:{email:'email-operator@example.test',password},cookie:''});
    assert.equal(login.response.status,201);cookie=login.response.headers.get('set-cookie')?.split(';')[0]??'';assert.ok(cookie);
    const emails=app.get(VisitEmails);const store=app.get(DeliveryStore);
    const principal={id:randomUUID(),name:'Francesca',role:'operator' as const};
    async function deliverFor(f:{delivery:{source:{pickingName:string}}}):Promise<VisitEmailMessage> {
      const offset=mailer.messages.length;
      for(let attempt=0;attempt<30;attempt++) {
        await emails.deliverNext();
        const message=mailer.messages.slice(offset).find(({pickingName})=>pickingName===f.delivery.source.pickingName);
        if(message)return message;
      }
      throw new Error(`The owned fixture did not produce its confirmation message: ${f.delivery.source.pickingName}`);
    }

    await context.test('assignment queues once; preview does not confirm; explicit concurrent confirmations unlock the same Start rule',async()=>{
      const f=await fixture();
      assert.equal(VisitEmailStateSchema.parse(await ok(`${f.path}/confirmation-email`)).state,'queued');
      await ok(`${f.path}/assign`,f.assignInput);
      const colleague=ParticipantSchema.parse(await ok('/participants',{firstName:'Alessandro',lastName:'Costa',preferredName:'Sandro',
        login:'email-second-crew@example.test',password}));
      const secondCrew=CrewSchema.parse(await ok('/crews',{name:'DEMO Messina support',area:'Catania',classification:'outdoor',enabled:true,participantIds:[colleague.id]}));
      const second=Detail.parse(await ok(`${f.path}/assign`,{version:f.delivery.version,requestId:randomUUID(),crewIds:[secondCrew.id],templateIds:[f.template.id],
        staffing:[{crewId:secondCrew.id,participantIds:[colleague.id]}]}));
      f.delivery=second.delivery;
      assert.equal((await rows(database.source.manager,z.object({count:z.number()}),'SELECT count(*)::integer AS count FROM visit_confirmation_email WHERE delivery_id=$1',[f.delivery.id]))[0]?.count,1);
      assert.throws(()=>startVisit(f.delivery,f.appointmentId,{kind:'crew',id:f.person.id,name:f.person.name}),
        (error:unknown)=>error instanceof DomainError&&error.code==='CUSTOMER_CONFIRMATION_REQUIRED');
      const message=await deliverFor(f);const token=tokenOf(message);
      assert.equal(message?.crews[0]?.name,f.crew.name);
      assert.deepEqual(message?.crews[0]?.participants,['Matteo Ferraro 1']);
      assert.deepEqual(message?.crews[1],{name:'DEMO Messina support',participants:['Alessandro Costa']});
      assert.ok(!renderVisitEmail(message).text.includes('Default roster only'));
      assert.equal((await publicCall(token)).status,'pending');
      assert.equal((await current(f.delivery.id)).delivery.appointments[0]?.customerConfirmation,undefined);
      assert.equal((await request('/public/visit-confirmation/confirm',{method:'GET',cookie:''})).response.status,404);
      assert.equal((await request('/public/visit-confirmation/confirm',{body:{token},cookie:'',origin:'https://untrusted.example'})).response.status,403);
      assert.equal((await request(`${f.path}/confirmation-email`,{cookie:''})).response.status,401);
      assert.deepEqual((await Promise.all([publicCall(token,true),publicCall(token,true)])).map(({status})=>status),['confirmed','confirmed']);
      const confirmed=await current(f.delivery.id);
      assert.equal(confirmed.history.filter(({action})=>action==='appointment.customer_confirmed').length,1);
      const confirmation=confirmed.delivery.appointments[0]?.customerConfirmation;assert.ok(confirmation&&'source'in confirmation);
      assert.equal(confirmation.source,'email_link');assert.equal(confirmation.confirmedBy.email,'customer@example.test');
      assert.equal(startVisit(confirmed.delivery,f.appointmentId,{kind:'crew',id:f.person.id,name:f.person.name}).appointments[0]?.status,'in_progress');
      await store.mutate(f.delivery.id,confirmed.delivery.version,principal,'test.unrelated',delivery=>{delivery.instructions.notes='Keep consent';return delivery;});
      assert.equal((await publicCall(token)).status,'confirmed');
      assert.equal(VisitEmailStateSchema.parse(await ok(`${f.path}/confirmation-email`)).state,'confirmed');
      const data=await rows(database.source.manager,z.object({data:z.string()}),'SELECT row_to_json(v)::text AS data FROM visit_confirmation_email v WHERE delivery_id=$1',[f.delivery.id]);
      assert.ok(data.every(({data})=>!data.includes(token)&&!data.includes('/confirm-visit')));
      assert.ok(!JSON.stringify(confirmed.history).includes(token));
    });

    await context.test('resend is versioned and idempotent, invalidates old links, and manual dispatcher confirmation remains available',async()=>{
      const f=await fixture();const oldToken=tokenOf(await deliverFor(f));
      await database.source.query("UPDATE visit_confirmation_email SET created_at=now()-interval '61 seconds' WHERE delivery_id=$1",[f.delivery.id]);
      const body={version:f.delivery.version,requestId:randomUUID()};
      const resent=Detail.parse(await ok(`${f.path}/confirmation-email/resend`,body));
      await ok(`${f.path}/confirmation-email/resend`,body);
      assert.equal((await publicCall(oldToken,true)).status,'unavailable');
      assert.equal((await request(`${f.path}/confirmation-email/resend`,{body:{version:f.delivery.version,requestId:randomUUID()}})).response.status,409);
      const token=tokenOf(await deliverFor(f));assert.notEqual(token,oldToken);
      await ok(`${f.path}/confirm-customer`,{version:resent.delivery.version});
      assert.equal((await publicCall(token,true)).status,'unavailable');
      const manual=(await current(f.delivery.id)).delivery.appointments[0]?.customerConfirmation;
      assert.ok(manual&&'id'in manual.confirmedBy);assert.equal(manual.confirmedBy.name,'Francesca');
    });

    await context.test('changed customer/email/destination/window, cancellation and source review revoke links atomically',async()=>{
      for(const change of ['email','destination','window','review','cancel'] as const){
        const f=await fixture();const token=tokenOf(await deliverFor(f));
        await store.mutate(f.delivery.id,f.delivery.version,principal,`test.${change}`,delivery=>{
          const appointment=delivery.appointments[0];assert.ok(appointment);
          if(change==='email')delivery.source.customer.email='changed@example.test';
          if(change==='destination')delivery.source.customer.address='Piazza Università 2';
          if(change==='window'){appointment.startsAt=new Date(Date.parse(appointment.startsAt)+3600000).toISOString();appointment.endsAt=new Date(Date.parse(appointment.endsAt)+3600000).toISOString();}
          if(change==='review')delivery.sourceReview=true;
          if(change==='cancel'){appointment.status='cancelled';appointment.cancellationReason='Customer requested cancellation';}
          return delivery;
        });
        assert.equal((await publicCall(token,true)).status,'unavailable',change);
      }
    });

    await context.test('a booked service and lower required quantity keep the visit and require explicit work review and new consent', async () => {
      const f = await fixture();
      const deliveryPath = `/deliveries/${f.delivery.id}`;
      const original = f.delivery.appointments[0]; assert.ok(original?.workScope);
      const firstToken = tokenOf(await deliverFor(f));
      assert.equal((await publicCall(firstToken, true)).status, 'confirmed');
      let current = Detail.parse(await ok(deliveryPath)).delivery;
      const sourceLineId = original.workScope.lines[0]?.sourceLineId; assert.ok(sourceLineId);
      current = Detail.parse(await ok(`${deliveryPath}/services`, { version: current.version, sourceLineId, service: 'delivery_installation' }, 'PATCH')).delivery;
      const needsReview = current.appointments[0]; assert.ok(needsReview);
      assert.equal(needsReview.id, f.appointmentId);
      assert.equal(needsReview.startsAt, original.startsAt);
      assert.deepEqual(needsReview.assignments, original.assignments);
      assert.deepEqual(needsReview.workScope, original.workScope);
      assert.equal(needsReview.lineWorkReviewRequired, true);
      assert.equal(needsReview.customerConfirmation, undefined);
      assert.equal((await publicCall(firstToken, true)).status, 'unavailable');
      assert.equal(VisitEmailStateSchema.parse(await ok(`${f.path}/confirmation-email`)).state, 'unavailable');
      assert.equal((await request(`${f.path}/confirm-customer`, { body: { version: current.version } })).response.status, 409);

      current = Detail.parse(await ok(`${deliveryPath}/work-quantities`, { version: current.version, sourceLineId,
        quantities: { deliveryMilli: 3000, installationMilli: 2000, collectionMilli: 0 }, reason: 'Customer ordered only three units' }, 'PATCH')).delivery;
      const plan = { version: current.version, requestId: randomUUID(), reason: 'Review the reduced quantity and add assembly',
        workLines: [{ sourceLineId, deliveryMilli: 3000, installationMilli: 2000, collectionMilli: 0 }] };
      const confirmed = Detail.parse(await ok(`${f.path}/work-scope`, plan, 'PATCH')).delivery.appointments[0];
      assert.ok(confirmed?.workScope);
      assert.equal(confirmed.id, f.appointmentId);
      assert.equal(confirmed.workScope.revision, 2);
      assert.equal(confirmed.workScope.lines[0]?.service, 'delivery_installation');
      assert.equal(confirmed.workScope.lines[0]?.installationMilli, 2000);
      assert.equal(confirmed.lineWorkReviewRequired, undefined);
      assert.equal(confirmed.customerConfirmation, undefined);
      const renewedToken = tokenOf(await deliverFor(f));
      assert.notEqual(renewedToken, firstToken);
      assert.equal((await publicCall(firstToken, true)).status, 'unavailable');
      assert.equal((await publicCall(renewedToken, true)).status, 'confirmed');

      current = Detail.parse(await ok(deliveryPath)).delivery;
      const reduced = Detail.parse(await ok(`${deliveryPath}/work-quantities`, { version: current.version, sourceLineId,
        quantities: { deliveryMilli: 3000, installationMilli: 1000, collectionMilli: 0 }, reason: 'Only one unit needs assembly' }, 'PATCH')).delivery;
      assert.equal(reduced.appointments[0]?.lineWorkReviewRequired, true);
      assert.equal(reduced.appointments[0]?.customerConfirmation, undefined);
      assert.equal((await publicCall(renewedToken, true)).status, 'unavailable');
      assert.equal(VisitEmailStateSchema.parse(await ok(`${f.path}/confirmation-email`)).state, 'unavailable');
    });

    await context.test('missing recipient never queues; expiration is explicit; SMTP retries retain the same link and Message-ID input',async()=>{
      const missing=await fixture(null);
      assert.equal(VisitEmailStateSchema.parse(await ok(`${missing.path}/confirmation-email`)).state,'missing_email');
      const f=await fixture();mailer.fail=true;const first=await deliverFor(f);mailer.fail=false;
      const failed=VisitEmailStateSchema.parse(await ok(`${f.path}/confirmation-email`));assert.equal(failed.state,'send_failed');
      await database.source.query("UPDATE visit_confirmation_email SET next_retry_at=now()-interval '1 second' WHERE delivery_id=$1",[f.delivery.id]);
      const again=await deliverFor(f);
      assert.equal(again.link,first.link);assert.equal(again.id,first.id);
      await database.source.query("UPDATE visit_confirmation_email SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE delivery_id=$1",[f.delivery.id]);
      assert.equal((await publicCall(tokenOf(again),true)).status,'expired');
      assert.equal(VisitEmailStateSchema.parse(await ok(`${f.path}/confirmation-email`)).state,'expired');
    });

    await context.test('expired queued and leased messages can be resent after cooldown without reactivating their old links',async()=>{
      for(const state of ['queued','sending'] as const) {
        const f=await fixture();
        const invite=(await rows(database.source.manager,z.object({id:IdSchema,context_hash:z.string()}),
          'SELECT id,context_hash FROM visit_confirmation_email WHERE delivery_id=$1',[f.delivery.id]))[0];assert.ok(invite);
        const oldToken=emails.token(invite,settings);
        await database.source.query(`UPDATE visit_confirmation_email SET state=$2,created_at=now()-interval '2 hours',
          expires_at=now()-interval '1 hour',lease_id=$3,lease_until=now()-interval '1 hour' WHERE delivery_id=$1`,
          [f.delivery.id,state,state==='sending'?randomUUID():null]);
        const status=VisitEmailStateSchema.parse(await ok(`${f.path}/confirmation-email`));
        assert.equal(status.state,'expired');assert.equal(status.canResend,true,state);
        assert.equal((await publicCall(oldToken,true)).status,'expired');
        await ok(`${f.path}/confirmation-email/resend`,{version:f.delivery.version,requestId:randomUUID()});
        assert.equal((await publicCall(oldToken,true)).status,'unavailable');
        const replacement=await deliverFor(f);assert.notEqual(tokenOf(replacement),oldToken);
      }
    });

    await context.test('a crash during the fifth send becomes an actionable exhausted failure without another email',async()=>{
      const f=await fixture();
      await database.source.query(`UPDATE visit_confirmation_email SET state='sending',attempts=5,lease_id=$2,
        lease_until=now()-interval '1 minute',next_retry_at=now()-interval '10 years',created_at=now()-interval '2 minutes'
        WHERE delivery_id=$1`,[f.delivery.id,randomUUID()]);
      const sent=mailer.messages.length;
      await emails.deliverNext();
      const status=VisitEmailStateSchema.parse(await ok(`${f.path}/confirmation-email`));
      assert.equal(status.state,'send_failed');assert.equal(status.nextRetryAt,null);assert.equal(status.canResend,true);
      assert.equal(mailer.messages.length,sent,'A lease recovery must not send a sixth email');
      const monitor=z.object({items:z.array(z.object({deliveryId:IdSchema,retriesExhausted:z.boolean(),failureCode:z.string().nullable()}))}).parse(await ok('/email-delivery?status=attention'));
      assert.equal(monitor.items.find(({deliveryId})=>deliveryId===f.delivery.id)?.retriesExhausted,true);
    });

    await context.test('unsafe local SMTP destinations and malformed capabilities are rejected, and HTML remains escaped',async()=>{
      assert.ok(settings.mode === 'local');
      assert.equal(VisitEmailSettingsSchema.safeParse({...settings,smtp:{...settings.smtp,host:'smtp.external.example'}}).success,false);
      assert.equal((await request('/public/visit-confirmation/confirm',{body:{token:'bad'},cookie:''})).response.status,400);
      const message=mailer.messages[0];assert.ok(message);
      const rendered=renderVisitEmail({...message,customerName:'<script>alert(1)</script>',crews:[{name:'A & B',participants:['<img src=x>']}]});
      assert.ok(rendered.html.includes('&lt;script&gt;'));assert.ok(!rendered.html.includes('<img src=x>'));
      let status=0;
      for(let i=0;i<125&&status!==429;i++)status=(await request('/public/visit-confirmation/preview',{body:{token:'A'.repeat(86)},cookie:''})).response.status;
      assert.equal(status,429);
    });
  } finally {
    if(app)await app.close();else if(database.source.isInitialized)await database.source.destroy();
    if(control.isInitialized){if(created)await control.query(`DROP SCHEMA "${schema}" CASCADE`);await control.destroy();}
  }
});
