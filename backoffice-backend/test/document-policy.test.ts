import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { PDFDocument } from 'pdf-lib';
import { DocumentProvenanceSchema, DocumentSnapshotSchema } from '../src/domain/model';
import { inspectCrewPhoto, inspectDocument, inspectDocumentBytes, inspectFile, MAX_DOCUMENT_BYTES, MAX_FILE_BYTES, validateFileContent } from '../src/evidence/files';
import { PdfValidator } from '../src/evidence/pdf-validation';
import { apiDocument } from '../src/openapi';

void test('20 MiB document boundary remains separate from the 5 MiB photo and Crew limits', async () => {
  const bytes=Buffer.alloc(MAX_DOCUMENT_BYTES,65);
  const file=inspectDocument('Boundary.txt',bytes.toString('base64'));
  assert.equal(file.bytes.length,20_971_520);
  await validateFileContent(file);
  assert.throws(()=>inspectDocument('Overflow.txt',Buffer.alloc(MAX_DOCUMENT_BYTES+1,65).toString('base64')),BadRequestException);
  assert.throws(()=>inspectDocumentBytes('Overflow.txt',Buffer.alloc(MAX_DOCUMENT_BYTES+1,65)),BadRequestException);
  assert.throws(()=>inspectFile('Photo boundary.txt',Buffer.alloc(MAX_FILE_BYTES+1,65).toString('base64')),BadRequestException);
  await assert.rejects(()=>inspectCrewPhoto({name:'Too large.png',base64:bytes.toString('base64')}),BadRequestException);
  for(const name of ['Assembly.dwg','Assembly.step','Assembly.zip','../Assembly.pdf']) {
    assert.throws(()=>inspectDocumentBytes(name,Buffer.from('DEMO document')),BadRequestException);
  }
  const pdf=await PDFDocument.create();pdf.addPage();
  await validateFileContent(inspectDocumentBytes('Assembly.pdf',Buffer.from(await pdf.save())));
  await assert.rejects(()=>validateFileContent(inspectDocumentBytes('Forged.pdf',Buffer.from('%PDF-1.7\nforged\n%%EOF'))),BadRequestException);
});

void test('Crew document attribution excludes the private source key while retaining exact source identity', () => {
  const provenance=DocumentProvenanceSchema.parse({sourceInstance:'odoo_demo',productId:4,configurationId:5,attachmentId:6,sourceLineId:31,
    applicability:'sale_configuration',name:'Assembly.pdf',key:'/private/document.pdf',fingerprint:'a'.repeat(64)});
  const snapshot=DocumentSnapshotSchema.parse({id:randomUUID(),name:'Assembly.pdf',mime:'application/pdf',itemId:31,
    createdAt:new Date().toISOString(),documentPurpose:'instruction',documentVersion:1,documentSource:'odoo_import',
    documentProvenance:provenance,supersedesFileId:null,uploadedBy:null});
  assert.equal(snapshot.documentProvenance?.attachmentId,6);
  assert.equal(snapshot.documentProvenance&&'key'in snapshot.documentProvenance,false);
});

void test('OpenAPI describes optional reminders, private versioned removal and bounded document upload', () => {
  const document=JSON.stringify(apiDocument());
  for(const value of ['/deliveries/{id}/documentation-readiness','/deliveries/{id}/files/{fileId}/remove','20 MiB','zero files']) {
    assert.ok(document.includes(value),value);
  }
});
void test('Linux PDF workers inherit a fixed allocation limit and cannot write core dumps', {
  skip: process.platform !== 'linux',
}, async () => {
  const worker = path.resolve(__dirname, 'support/check-pdf-worker-limits.ts');
  const validator = new PdfValidator(MAX_DOCUMENT_BYTES, worker);
  assert.equal(await validator.validate(Buffer.from('synthetic process probe')), true);
});
