import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { z } from 'zod';
import { MailFailure, mailFailureCode } from '../src/operations/mail-failure';
import { lifecycleFixture } from './support/route-lifecycle-fixture';

void test('mail errors expose application categories, never provider payloads', () => {
  assert.equal(mailFailureCode(new MailFailure('authorization_required')),'authorization_required');
  assert.equal(mailFailureCode(new Error('Bearer private-token https://private-link')),'delivery_failed');
});

void test('email monitor uses real guards and complete paged PostgreSQL projections without writing or sending', async () => {
  const h = await lifecycleFixture();
  const Result = z.object({items:z.array(z.object({deliveryId:z.uuid(),appointmentId:z.uuid(),state:z.string(),failureCode:z.string().nullable(),retriesExhausted:z.boolean(),canResend:z.boolean()})),
    total:z.number(),page:z.number(),pageSize:z.literal(10),transport:z.object({configured:z.boolean(),authorizationRequired:z.boolean()})});
  try {
    const f = await h.fixture({count:12,departAt:'2027-02-01T08:00:00.000Z'});
    for (const delivery of f.deliveries) {
      delivery.source.customer.email='customer@example.test';
      await h.database.source.query('UPDATE delivery SET data=$2::jsonb WHERE id=$1',[delivery.id,JSON.stringify(delivery)]);
    }
    const route = await h.publish(f);
    for(const [index,stop] of route.stops.entries()) {
      const id=randomUUID();
      await h.database.source.query(`INSERT INTO visit_confirmation_email(id,delivery_id,appointment_id,context_hash,token_digest,recipient,customer_name,crew_snapshot,state,attempts,created_at,expires_at,error)
        VALUES($1,$2,$3,$4,$5,$6,'DEMO Customer','[]'::jsonb,$7,$8,now()-interval '2 minutes',now()+interval '1 day',$9)`,
        [id,stop.deliveryId,stop.appointmentId,'0'.repeat(64),createHash('sha256').update(id).digest('hex'),`monitor-${index}@example.test`,
          index===11?'send_failed':'sent',index===11?5:1,index===11?'authorization_required':null]);
    }
    assert.equal((await h.request('/email-delivery',{cookie:''})).status,401);
    assert.equal((await h.request('/email-delivery?status=invalid')).status,400);
    const before:unknown=await h.database.source.query('SELECT count(*)::text AS count FROM audit');
    const attention = Result.parse(await h.ok('/email-delivery'));
    assert.equal(attention.total,1);assert.equal(attention.items[0]?.retriesExhausted,true);
    assert.equal(attention.items[0]?.failureCode,'authorization_required');assert.equal(attention.transport.authorizationRequired,true);
    assert.equal(attention.items[0]?.canResend,false,'This isolated test has sending disabled');
    const all=Result.parse(await h.ok('/email-delivery?status=all'));
    assert.equal(all.total,12);assert.equal(all.items.length,10);
    const second=Result.parse(await h.ok('/email-delivery?status=all&page=2'));
    assert.equal(second.items.length,2);assert.ok(second.items.every((entry)=>!all.items.some(({appointmentId})=>appointmentId===entry.appointmentId)));
    assert.equal(Result.parse(await h.ok('/email-delivery?status=send_failed&search=monitor')).total,1);
    const raw=JSON.stringify(await h.ok('/email-delivery?status=all'));
    for(const privateField of ['token_digest','context_hash','crew_snapshot','lease_id']) assert.ok(!raw.includes(privateField));
    assert.deepEqual(await h.database.source.query('SELECT count(*)::text AS count FROM audit'),before,'GET is strictly read-only');
    assert.match((await h.request('/email-delivery')).headers.get('cache-control')??'',/no-store/);
    const first=route.stops[0];assert.ok(first);
    await h.confirm(first.deliveryId,first.appointmentId);
    await h.database.source.query("UPDATE appointment SET status='cancelled' WHERE id=$1",[first.appointmentId]);
    const cancelled=Result.parse(await h.ok(`/email-delivery?status=all&search=${f.deliveries[0]?.source.pickingName}`));
    assert.equal(cancelled.items[0]?.state,'unavailable','Historical confirmation does not make a cancelled visit actionable');
  } finally { await h.close(); }
});
