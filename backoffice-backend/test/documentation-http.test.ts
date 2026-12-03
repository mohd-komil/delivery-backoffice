import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import { rows } from '../src/database/database';
import { DocumentProvenanceSchema, DocumentSnapshotSchema, MAX_CURRENT_DOCUMENTS } from '../src/domain/model';
import { currentDocumentCount } from '../src/evidence/file-record';
import { CrewVisitDetailSchema } from '../src/crew/contracts';
import { MAX_DOCUMENT_BYTES, MAX_FILE_BYTES } from '../src/evidence/files';
import { PdfValidator } from '../src/evidence/pdf-validation';
import { FileSchema } from '../src/operations/contracts';
import { DeliveryDetail, lifecycleFixture, type LifecycleFixture } from './support/route-lifecycle-fixture';

const Detail=DeliveryDetail.extend({files:z.array(FileSchema)});
const text='DEMO assembly instruction';
function upload(requestId=randomUUID()) {
  return {requestId,name:'Assembly.txt',base64:Buffer.from(text).toString('base64'),kind:'document',
    appointmentId:null,itemId:31,issueId:null,documentPurpose:'instruction'};
}
async function assemblyPdf() {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('DEMO assembly instructions');
  return Buffer.from(await pdf.save());
}
type Scenario=Awaited<ReturnType<LifecycleFixture['fixture']>>;
async function assignedVisit(h:LifecycleFixture,f:Scenario) {
  const first=f.deliveries[0];assert.ok(first);
  let detail=await h.detail(first.id);
  detail=DeliveryDetail.parse(await h.ok(`/deliveries/${first.id}/appointments`,{method:'POST',body:{version:detail.delivery.version,requestId:randomUUID(),
    startsAt:new Date(Date.now()-600_000).toISOString(),endsAt:new Date(Date.now()+3600_000).toISOString(),workLines:f.workLines}}));
  const appointment=detail.delivery.appointments.at(-1);assert.ok(appointment);
  detail=DeliveryDetail.parse(await h.ok(`/deliveries/${first.id}/appointments/${appointment.id}/assign`,{method:'POST',body:{version:detail.delivery.version,
    requestId:randomUUID(),crewIds:[f.crew.id],templateIds:[f.template.id],staffing:[{crewId:f.crew.id,participantIds:[f.participant.id,f.colleague.id]}]}}));
  await h.ok(`/deliveries/${first.id}/appointments/${appointment.id}/responsible`,{method:'PATCH',body:{version:detail.delivery.version,participantId:f.participant.id}});
  await h.confirm(first.id,appointment.id);
  return appointment;
}
async function importedBinding(h:LifecycleFixture,deliveryId:string,fileId:string,withdrawn=false) {
  const provenance=DocumentProvenanceSchema.parse({sourceInstance:'odoo_demo',productId:1,configurationId:2,attachmentId:3,sourceLineId:31,
    applicability:'sale_configuration',name:'Assembly.txt',key:'/assembly.txt',fingerprint:'a'.repeat(64)});
  await h.database.source.query(`UPDATE file_record SET document_source='odoo_import',document_provenance=$2::jsonb WHERE id=$1`,[fileId,JSON.stringify(provenance)]);
  await h.database.source.query(`INSERT INTO source_document_binding(delivery_id,source_line_id,source_configuration_id,source_attachment_id,
    source_instance,source_product_id,source_fingerprint,current_file_id,withdrawn) VALUES($1,31,2,3,'odoo_demo',1,$2,$3,$4)`,[deliveryId,provenance.fingerprint,fileId,withdrawn]);
  return provenance;
}

void test('documentation reminders, private upload and removal preserve optional execution and signed history',async(context)=>{
  const h=await lifecycleFixture();
  try {
    await context.test('a validated PDF reaches the exact assigned Crew visit with its original bytes', async () => {
      const f = await h.fixture({ count: 1 });
      const [delivery] = f.deliveries; assert.ok(delivery);
      const file = await assemblyPdf();
      const command = { ...upload(), name: 'Assembly.pdf', base64: file.toString('base64') };
      const uploaded = Detail.parse(await h.ok(`/deliveries/${delivery.id}/files`, { method: 'POST', body: command }));
      assert.equal(uploaded.files.find(({ id }) => id === command.requestId)?.mime, 'application/pdf');
      const visit = await assignedVisit(h, f);
      const downloaded = await h.downloadCrewDocument(visit.id, command.requestId, f.cookie);
      assert.equal(downloaded.status, 200);
      assert.equal(downloaded.headers.get('content-type'), 'application/pdf');
      assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), file);
    });

    await context.test('a timed-out PDF is rejected before storage and other API requests complete', async (t) => {
      const f = await h.fixture({ count: 1 });
      const [delivery] = f.deliveries; assert.ok(delivery);
      const file = await assemblyPdf();
      const command = { ...upload(), name: 'Assembly timeout.pdf', base64: file.toString('base64') };
      const slow = new PdfValidator(MAX_DOCUMENT_BYTES, path.resolve(__dirname, 'support/delayed-pdf-validator.ts'), 3_000);
      const validate = slow.validate.bind(slow);
      let markStarted: () => void = () => undefined;
      const started = new Promise<void>((resolve) => { markStarted = resolve; });
      let finished = false;
      t.mock.method(PdfValidator.prototype, 'validate', (bytes: Buffer, signal?: AbortSignal) => {
        const result = validate(bytes, signal);
        markStarted();
        return result;
      });
      const endpoint = `/deliveries/${delivery.id}/files`;
      const request = h.request(endpoint, { method: 'POST', body: command }).finally(() => { finished = true; });
      await started;
      assert.equal((await h.request(`/deliveries/${delivery.id}`)).status, 200);
      assert.equal(finished, false, 'The API completed a separate request during PDF validation');
      assert.equal((await h.request(endpoint, { method: 'POST', body: { ...command, requestId: randomUUID() } })).status, 503);
      const reply = await request;
      assert.equal(reply.status, 400);
      assert.ok(!Detail.parse(await h.ok(`/deliveries/${delivery.id}`)).files.some(({ id }) => id === command.requestId));
      t.mock.restoreAll();
      const retried = Detail.parse(await h.ok(endpoint, { method: 'POST', body: command }));
      assert.equal(retried.files.find(({ id }) => id === command.requestId)?.status, 'ready');
    });

    await context.test('attachment-bearing commands verify their session before parsing JSON', async () => {
      const f = await h.fixture({ count: 1 });
      const [delivery] = f.deliveries;
      assert.ok(delivery);
      const invalidJson = { method: 'POST', rawBody: '{' } as const;
      const document = `/deliveries/${delivery.id}/files/?source=review`;
      assert.equal((await h.request(document, { ...invalidJson, cookie: '' })).status, 401);
      assert.equal((await h.request(document, { ...invalidJson, cookie: f.cookie })).status, 401);
      assert.equal((await h.request(document, { ...invalidJson, origin: 'https://untrusted.example.test' })).status, 403);
      assert.equal((await h.request(document, invalidJson)).status, 400);

      const appointment = await assignedVisit(h, f);
      for (const action of ['finish', 'issues']) {
        const path = `/crew/visits/${appointment.id}/${action}`;
        assert.equal((await h.request(path, { ...invalidJson, cookie: '' })).status, 401);
        assert.equal((await h.request(path, { ...invalidJson, cookie: h.operatorCookie })).status, 401);
        assert.equal((await h.request(path, { ...invalidJson, cookie: f.cookie, expectedParticipant: f.colleague.id })).status, 403);
        assert.equal((await h.request(path, { ...invalidJson, cookie: f.cookie, expectedParticipant: f.participant.id })).status, 400);
      }
    });

    await context.test('manual readiness is independent of files, versioned, authorized and actor-bound',async()=>{
      const f=await h.fixture({count:1});const first=f.deliveries[0];assert.ok(first);
      const path=`/deliveries/${first.id}/documentation-readiness`;
      const command={version:first.version,requestId:randomUUID(),status:'ready'};
      assert.equal((await h.request(path,{method:'PATCH',body:command,cookie:''})).status,401);
      assert.equal((await h.request(path,{method:'PATCH',body:command,cookie:f.cookie})).status,401);
      assert.equal((await h.request(path,{method:'PATCH',body:command,origin:'https://untrusted.example.test'})).status,403);
      for(const fields of [{status:'auto'},{status:true},{revision:100},{updatedBy:{id:randomUUID(),name:'Forged'}},{requestId:'invalid'}]) {
        assert.equal((await h.request(path,{method:'PATCH',body:{...command,...fields}})).status,400);
      }
      const saved=Detail.parse(await h.ok(path,{method:'PATCH',body:command}));
      assert.equal(saved.files.length,0);
      assert.equal(saved.delivery.documentationReadiness?.status,'ready');
      assert.equal(saved.delivery.documentationReadiness?.revision,1);
      assert.equal(saved.delivery.documentationReadiness?.updatedBy.name,'DEMO operator');
      const retry=Detail.parse(await h.ok(path,{method:'PATCH',body:command}));
      assert.equal(retry.delivery.version,saved.delivery.version);
      assert.equal(retry.history.filter(({action})=>action==='documentation.readiness_updated').length,1);
      assert.equal((await h.request(path,{method:'PATCH',body:command,cookie:h.adminCookie})).status,409);
      assert.equal((await h.request(path,{method:'PATCH',body:{...command,status:'to_upload'}})).status,409);
      assert.equal((await h.request(path,{method:'PATCH',body:{...command,requestId:randomUUID()}})).status,409);
      const updated=Detail.parse(await h.ok(path,{method:'PATCH',body:{version:saved.delivery.version,requestId:randomUUID(),status:'to_upload'}}));
      assert.equal(updated.delivery.documentationReadiness?.revision,2);
      assert.equal(updated.history.filter(({action})=>action==='documentation.readiness_updated').length,2);
      const appointment=await assignedVisit(h,f);
      await h.start(appointment.id,f.cookie);
      await h.finish(appointment.id,f.cookie,[{sourceLineId:31,deliveredMilli:1000},{sourceLineId:32,deliveredMilli:1000}]);
      const completed=Detail.parse(await h.ok(`/deliveries/${first.id}`));
      assert.equal(completed.delivery.appointments[0]?.status,'completed');
      assert.equal(completed.files.filter(({kind})=>kind==='document').length,0,'A pending reminder and zero documents permit delivery and its report');
    });

    await context.test('the real HTTP parser accepts 20 MiB documents while other bodies and photos keep their limits',async()=>{
      const f=await h.fixture({count:1});const first=f.deliveries[0];assert.ok(first);
      const path=`/deliveries/${first.id}/files`;
      const small=upload();
      assert.equal((await h.request(path,{method:'POST',body:small,cookie:''})).status,401);
      assert.equal((await h.request(path,{method:'POST',body:small,cookie:f.cookie})).status,401);
      assert.equal((await h.request(path,{method:'POST',body:small,origin:'https://untrusted.example.test'})).status,403);
      const command={...small,base64:Buffer.alloc(MAX_DOCUMENT_BYTES,65).toString('base64')};
      const saved=Detail.parse(await h.ok(path,{method:'POST',body:command}));
      const file=saved.files.find(({id})=>id===command.requestId);assert.ok(file);
      assert.equal(file.size,MAX_DOCUMENT_BYTES);
      assert.equal(saved.delivery.documentationReadiness,undefined,'Uploading never infers the manual reminder');
      assert.equal((await h.request(path,{method:'POST',body:command,cookie:h.adminCookie})).status,409);
      assert.equal((await h.request(path,{method:'POST',body:{...small,requestId:randomUUID(),base64:Buffer.alloc(MAX_DOCUMENT_BYTES+1,65).toString('base64')}})).status,400);
      assert.equal((await h.request(path,{method:'POST',body:{...small,requestId:randomUUID(),kind:'photo',documentPurpose:undefined,
        base64:Buffer.alloc(MAX_FILE_BYTES+1,65).toString('base64')}})).status,400);
      assert.equal((await h.request(path,{method:'POST',body:{...command,extra:'x'.repeat(128*1024)}})).status,413);
      assert.equal((await h.request(`/deliveries/${first.id}/instructions`,{method:'PATCH',body:{note:'x'.repeat(9*1024*1024)}})).status,413);
      assert.equal((await h.request(path,{method:'POST',body:{...small,requestId:randomUUID(),name:'Assembly.dwg'}})).status,400);
      assert.equal((await h.downloadEvidence(first.id,command.requestId)).status,200);
    });

    await context.test('removed imported versions stay historical, suppress reimport and remain scoped to exact signed visits',async()=>{
      const f=await h.fixture({count:1});const other=await h.fixture({count:1});
      const first=f.deliveries[0];assert.ok(first);
      const command=upload();
      await h.ok(`/deliveries/${first.id}/files`,{method:'POST',body:command});
      const provenance=await importedBinding(h,first.id,command.requestId);
      const replacement={...upload(),supersedesFileId:command.requestId};
      const replaced=Detail.parse(await h.ok(`/deliveries/${first.id}/files`,{method:'POST',body:replacement}));
      const current=replaced.files.find(({id})=>id===replacement.requestId);assert.ok(current);
      assert.equal(current.documentVersion,2);
      assert.deepEqual(current.documentProvenance,provenance);
      assert.equal((await rows(h.database.source.manager,z.object({locallyManaged:z.boolean()}),`SELECT locally_managed AS "locallyManaged" FROM source_document_binding WHERE delivery_id=$1`,[first.id]))[0]?.locallyManaged,true);
      const appointment=await assignedVisit(h,f);
      const before=CrewVisitDetailSchema.parse(await h.ok(`/crew/visits/${appointment.id}`,{cookie:f.cookie}));
      assert.deepEqual(before.documents?.map(({id})=>id),[replacement.requestId]);
      const attribution=before.documents?.[0]?.documentProvenance;assert.ok(attribution);
      assert.equal('key'in attribution,false);
      await h.start(appointment.id,f.cookie);
      await h.finish(appointment.id,f.cookie,[{sourceLineId:31,deliveredMilli:1000},{sourceLineId:32,deliveredMilli:1000}]);
      const detail=await h.detail(first.id);
      const snapshot=detail.delivery.appointments[0]?.results[0]?.documentSnapshot?.find(({id})=>id===replacement.requestId);assert.ok(snapshot);
      const snapshotBefore=JSON.stringify(snapshot);
      const removePath=`/deliveries/${first.id}/files/${replacement.requestId}/remove`;
      const remove={version:detail.delivery.version,requestId:randomUUID(),reason:'Francesca retired this instruction'};
      assert.equal((await h.request(removePath,{method:'POST',body:remove,cookie:''})).status,401);
      assert.equal((await h.request(removePath,{method:'POST',body:remove,cookie:f.cookie})).status,401);
      assert.equal((await h.request(removePath,{method:'POST',body:remove,origin:'https://untrusted.example.test'})).status,403);
      const unrelated=other.deliveries[0];assert.ok(unrelated);
      assert.equal((await h.request(`/deliveries/${unrelated.id}/files/${replacement.requestId}/remove`,{method:'POST',
        body:{...remove,version:unrelated.version,requestId:randomUUID()}})).status,404);
      assert.equal((await h.request(removePath,{method:'POST',body:{...remove,reason:' '}})).status,400);
      const removed=Detail.parse(await h.ok(removePath,{method:'POST',body:remove}));
      assert.ok(removed.files.find(({id})=>id===replacement.requestId)?.removedAt);
      assert.equal(removed.files.find(({id})=>id===replacement.requestId)?.removedBy?.name,'DEMO operator');
      assert.equal(removed.delivery.documentationReadiness,undefined);
      assert.equal(JSON.stringify(removed.delivery.appointments[0]?.results[0]?.documentSnapshot?.find(({id})=>id===replacement.requestId)),snapshotBefore);
      assert.equal((await h.request(removePath,{method:'POST',body:remove,cookie:h.adminCookie})).status,409);
      const retry=Detail.parse(await h.ok(removePath,{method:'POST',body:remove}));
      assert.equal(retry.delivery.version,removed.delivery.version);
      assert.equal(retry.history.filter(({action})=>action==='file.removed').length,1);
      assert.equal((await h.downloadCrewDocument(appointment.id,replacement.requestId,f.cookie)).status,200);
      assert.equal((await h.downloadCrewDocument(appointment.id,replacement.requestId,other.cookie)).status,404);
      assert.equal((await h.downloadCrewDocument(appointment.id,replacement.requestId,'')).status,401);
      assert.equal((await h.downloadCrewDocument(randomUUID(),replacement.requestId,f.cookie)).status,404);
      assert.equal((await h.downloadEvidence(first.id,replacement.requestId)).status,200);
      const active=await rows(h.database.source.manager,z.object({id:z.string()}),`SELECT id FROM file_record f WHERE f.delivery_id=$1 AND f.kind='document' AND f.status='ready'
        AND f.removed_at IS NULL AND NOT EXISTS(SELECT 1 FROM file_record newer WHERE newer.supersedes_file_id=f.id AND newer.status='ready')`,[first.id]);
      assert.equal(active.length,0,'Retiring the latest version does not resurrect its ancestor');
      assert.equal(DocumentSnapshotSchema.parse(snapshot).documentProvenance?.attachmentId,3);
    });

    await context.test('direct Crew downloads follow current versions until a visit signs an exact version', async () => {
      const f = await h.fixture({ count: 1 });
      const [delivery] = f.deliveries;
      assert.ok(delivery);
      const filesPath = `/deliveries/${delivery.id}/files`;
      const original = upload();
      await h.ok(filesPath, { method: 'POST', body: original });
      const signed = await assignedVisit(h, f);
      await h.start(signed.id, f.cookie);
      await h.finish(signed.id, f.cookie, [{ sourceLineId: 31, deliveredMilli: 1000 }, { sourceLineId: 32, deliveredMilli: 1000 }]);
      const active = await assignedVisit(h, f);
      assert.notEqual(active.id, signed.id);
      const openDocument = await h.downloadCrewDocument(active.id, original.requestId, f.cookie);
      assert.equal(openDocument.status, 200);
      assert.equal(await openDocument.text(), text);

      const revisedText = 'DEMO revised assembly instruction';
      const replacement = {
        ...upload(), supersedesFileId: original.requestId, base64: Buffer.from(revisedText).toString('base64'),
      };
      const replaced = Detail.parse(await h.ok(filesPath, { method: 'POST', body: replacement }));
      const activePath = `/crew/visits/${active.id}`;
      const current = CrewVisitDetailSchema.parse(await h.ok(activePath, { cookie: f.cookie }));
      assert.equal(current.status, 'booked');
      assert.deepEqual(current.documents?.map(({ id }) => id), [replacement.requestId]);
      assert.equal((await h.downloadCrewDocument(active.id, original.requestId, f.cookie)).status, 404);
      const currentDocument = await h.downloadCrewDocument(active.id, replacement.requestId, f.cookie);
      assert.equal(currentDocument.status, 200);
      assert.equal(await currentDocument.text(), revisedText);
      assert.equal((await h.downloadCrewDocument(signed.id, replacement.requestId, f.cookie)).status, 404);

      const snapshot = replaced.delivery.appointments.find(({ id }) => id === signed.id)?.results[0]?.documentSnapshot;
      assert.deepEqual(snapshot?.map(({ id, documentVersion }) => ({ id, documentVersion })), [
        { id: original.requestId, documentVersion: 1 },
      ]);
      const retired = Detail.parse(await h.ok(`${filesPath}/${replacement.requestId}/remove`, {
        method: 'POST', body: { version: replaced.delivery.version, requestId: randomUUID(), reason: 'Instruction superseded in the workshop' },
      }));
      const remaining = CrewVisitDetailSchema.parse(await h.ok(activePath, { cookie: f.cookie }));
      assert.equal(remaining.documents?.length ?? 0, 0);
      assert.equal((await h.downloadCrewDocument(active.id, original.requestId, f.cookie)).status, 404);
      assert.equal((await h.downloadCrewDocument(active.id, replacement.requestId, f.cookie)).status, 404);
      assert.deepEqual(retired.delivery.appointments.find(({ id }) => id === signed.id)?.results[0]?.documentSnapshot, snapshot);

      const historyDocument = await h.downloadCrewDocument(signed.id, original.requestId, f.cookie);
      assert.equal(historyDocument.status, 200);
      assert.equal(await historyDocument.text(), text);
      const backofficeHistory = await h.downloadEvidence(delivery.id, original.requestId);
      assert.equal(backofficeHistory.status, 200);
      assert.equal(await backofficeHistory.text(), text);
    });

    await context.test('source withdrawal hides current files and preserves only the exact signed historical scope',async()=>{
      const f=await h.fixture({count:1});const other=await h.fixture({count:1});
      const first=f.deliveries[0];const otherDelivery=other.deliveries[0];assert.ok(first&&otherDelivery);
      const command=upload();const otherCommand=upload();
      await h.ok(`/deliveries/${first.id}/files`,{method:'POST',body:command});
      await importedBinding(h,first.id,command.requestId);
      const appointment=await assignedVisit(h,f);
      await h.start(appointment.id,f.cookie);
      await h.finish(appointment.id,f.cookie,[{sourceLineId:31,deliveredMilli:1000},{sourceLineId:32,deliveredMilli:1000}]);
      await h.database.source.query('UPDATE source_document_binding SET withdrawn=true WHERE delivery_id=$1',[first.id]);
      const history=Detail.parse(await h.ok(`/deliveries/${first.id}`));
      assert.equal(history.files.find(({id})=>id===command.requestId)?.sourceWithdrawn,true);
      assert.equal((await h.downloadCrewDocument(appointment.id,command.requestId,f.cookie)).status,200);
      await h.ok(`/deliveries/${otherDelivery.id}/files`,{method:'POST',body:otherCommand});
      await importedBinding(h,otherDelivery.id,otherCommand.requestId,true);
      const otherAppointment=await assignedVisit(h,other);
      const active=CrewVisitDetailSchema.parse(await h.ok(`/crew/visits/${otherAppointment.id}`,{cookie:other.cookie}));
      assert.equal(active.documents?.length??0,0);
      assert.equal((await h.downloadCrewDocument(otherAppointment.id,otherCommand.requestId,other.cookie)).status,404);
      const local=upload();
      await h.ok(`/deliveries/${otherDelivery.id}/files`,{method:'POST',body:local});
      const beforeRemoval=await h.detail(otherDelivery.id);
      await h.ok(`/deliveries/${otherDelivery.id}/files/${local.requestId}/remove`,{method:'POST',body:{version:beforeRemoval.delivery.version,
        requestId:randomUUID(),reason:'Instruction no longer applicable'}});
      assert.equal((await h.downloadCrewDocument(otherAppointment.id,local.requestId,other.cookie)).status,404);
      assert.equal(CrewVisitDetailSchema.parse(await h.ok(`/crew/visits/${otherAppointment.id}`,{cookie:other.cookie})).documents?.length??0,0);
      assert.equal((await h.downloadCrewDocument(otherAppointment.id,command.requestId,other.cookie)).status,404,'An actual assigned appointment does not grant another visit’s signed document');
      assert.equal((await h.downloadCrewDocument(appointment.id,command.requestId,other.cookie)).status,404);
      assert.equal((await h.downloadCrewDocument(appointment.id,command.requestId,'')).status,401);
    });

    await context.test('combined current document capacity reserves pending slots and permits replacement and removal at the boundary',async()=>{
      const f=await h.fixture({count:1});const delivery=f.deliveries[0];assert.ok(delivery);
      const first=upload();
      const saved=Detail.parse(await h.ok(`/deliveries/${delivery.id}/files`,{method:'POST',body:first}));
      const actor=saved.files.find(({id})=>id===first.requestId)?.uploadedBy;assert.ok(actor);
      const metadataIds=Array.from({length:MAX_CURRENT_DOCUMENTS-2},()=>randomUUID());
      await h.database.source.query(`INSERT INTO file_record(id,delivery_id,actor_id,name,mime,size,kind,item_id,status,
        document_purpose,document_version,document_source) SELECT id,$2,$3,'Capacity fixture.txt','text/plain',1,'document',31,'ready',
          'general',1,'local_upload' FROM unnest($1::uuid[]) id`,[metadataIds,delivery.id,actor.id]);
      const boundary=upload();
      await h.ok(`/deliveries/${delivery.id}/files`,{method:'POST',body:boundary});
      assert.equal(await currentDocumentCount(h.database.source.manager,delivery.id),MAX_CURRENT_DOCUMENTS);
      await h.database.source.query("UPDATE file_record SET status='pending' WHERE id=$1",[boundary.requestId]);
      assert.equal((await h.request(`/deliveries/${delivery.id}/files`,{method:'POST',body:upload()})).status,409,'A pending upload reserves its slot');
      await h.database.source.query("UPDATE file_record SET status='ready' WHERE id=$1",[boundary.requestId]);
      assert.equal((await h.request(`/deliveries/${delivery.id}/files`,{method:'POST',body:upload()})).status,409);
      await h.ok(`/deliveries/${delivery.id}/files`,{method:'POST',body:{...upload(),supersedesFileId:first.requestId}});
      assert.equal(await currentDocumentCount(h.database.source.manager,delivery.id),MAX_CURRENT_DOCUMENTS,'Replacement does not consume an extra current slot');
      const current=await h.detail(delivery.id);
      await h.ok(`/deliveries/${delivery.id}/files/${boundary.requestId}/remove`,{method:'POST',body:{version:current.delivery.version,
        requestId:randomUUID(),reason:'Make room for a new instruction'}});
      assert.equal(await currentDocumentCount(h.database.source.manager,delivery.id),MAX_CURRENT_DOCUMENTS-1);
      await h.ok(`/deliveries/${delivery.id}/files`,{method:'POST',body:upload()});
      assert.equal(await currentDocumentCount(h.database.source.manager,delivery.id),MAX_CURRENT_DOCUMENTS);
    });
  } finally {await h.close();}
});
