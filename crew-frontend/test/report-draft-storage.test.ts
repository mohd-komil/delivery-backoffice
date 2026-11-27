import assert from 'node:assert/strict';
import test from 'node:test';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { PrivateDrafts, privateDraftLifetimeMs } from '../src/shared/lib/private-drafts';
import { readReportDraft, reportContext, type ReportDraft } from '../src/_pages/visit-detail/model/report-storage';
import { retryFinishVisit } from '../src/_pages/visit-detail/api/commands';
import { currentSignatures, signatureDraftScope } from '../src/_pages/visit-detail/model/signature';
import { createElement } from 'react';
import { ReportFields } from '../src/_pages/visit-detail/model/report-fields';
import { FinishItems } from '../src/_pages/visit-detail/ui/finish-items';
import type { VisitDetail } from '../src/shared/api/contracts';
import { renderLocalized } from './render-localized';
import { rejectedReportCode, reportForEditing, sendDurableReport } from '../src/_pages/visit-detail/model/report-rejection';

const owner = 'a9de96f7-6137-4ab4-8222-38b4a9ec9650';
const other = '30241f92-3c0c-419b-8d4a-c04fb247800f';
const visitId = '08565396-8ab7-42f3-9b5a-cf2348fb0672';
const requestId = 'b901f3bc-e685-4654-9c1d-72fc63ff2833';
function draft(): ReportDraft {
  return { schema: 1, ownerId: owner, visitId, version: 7, context: 'approved-plan-7',
    fields: { 'quantity-31-delivery': '1', 'quantity-32-delivery': '0', 'incomplete-31-delivery-reason': 'damage',
      'incomplete-31-delivery-note': 'Left panel is damaged', summary: 'One cabinet delivered.' },
    step: 'signatures', refused: false, photosProhibited: false, draftRevision: 2,
    photos: [{ blob: new Blob(['private-photo'], { type: 'image/png' }), name: 'cabinet.png', lastModified: 10, sourceLineId: 31 }],
    signature: { scope: signatureDraftScope(7, owner, 2), inputFingerprint: 'original-form',
      pair: { customer: [[{ x: 1, y: 2 }, { x: 50, y: 70 }]], crew: [[{ x: 3, y: 4 }, { x: 15, y: 30 }]] } }, pending: null };
}

void test('IndexedDB restores work, exact same-SKU line photo bytes and signatures after a new storage instance', async () => {
  const factory = new IDBFactory();
  const original = draft();
  await new PrivateDrafts(factory).save(owner, visitId, original, 100);
  const loaded = readReportDraft(await new PrivateDrafts(factory).read(owner, visitId, 200), owner, visitId);
  assert.ok(loaded);
  assert.deepEqual(loaded.fields, original.fields);
  assert.equal(loaded.photos[0]?.sourceLineId, 31);
  assert.equal(await loaded.photos[0]?.blob.text(), 'private-photo');
  assert.deepEqual(loaded.signature, original.signature);
  assert.deepEqual(currentSignatures(loaded.signature, signatureDraftScope(8, owner, 2)), { customer: [], crew: [] });
  assert.deepEqual(currentSignatures(loaded.signature, signatureDraftScope(7, other, 2)), { customer: [], crew: [] });
});

void test('expiry and explicit owner logout remove only the intended drafts, including writes already queued', async () => {
  const factory = new IDBFactory();
  const first = new PrivateDrafts(factory);
  const second = new PrivateDrafts(factory);
  await first.save(other, visitId, { ...draft(), ownerId: other }, 100);
  const queued = first.save(owner, visitId, draft(), 100);
  const removed = second.clearOwner(owner);
  await Promise.all([queued, removed]);
  assert.equal(await first.read(owner, visitId, 110), null);
  assert.ok(readReportDraft(await second.read(other, visitId, 110), other, visitId));
  assert.equal(readReportDraft(await second.read(other, visitId, 110), owner, visitId), null);
  assert.equal(await first.read(other, visitId, privateDraftLifetimeMs + 101), null);
});

void test('session expiry does not remove a draft and an unknown or corrupt shape cannot become trusted form state', async () => {
  const storage = new PrivateDrafts(new IDBFactory());
  await storage.save(owner, visitId, draft(), 100);
  // No logout/discard call: an expired HTTP session has no authority to erase this local recovery copy.
  assert.ok(readReportDraft(await storage.read(owner, visitId, 200), owner, visitId));
  assert.equal(readReportDraft({ ...draft(), schema: 99 }, owner, visitId), null);
  assert.equal(readReportDraft({ ...draft(), ownerId: other }, owner, visitId), null);
  assert.equal(readReportDraft({ ...draft(), photos: [{ blob: 'not-a-blob' }] }, owner, visitId), null);
  assert.equal(readReportDraft({ ...draft(), photos: [{ ...draft().photos[0], blob: new Blob(['x'], { type: 'text/html' }) }] }, owner, visitId), null);
  assert.equal(readReportDraft({ ...draft(), pending: { requestId, version: 7, body: JSON.stringify({ requestId: other, version: 7 }) } }, owner, visitId), null);
});

void test('atomic receipt removal cannot erase a newer queued report saved by another storage instance', async () => {
  const factory = new IDBFactory();
  const first = new PrivateDrafts(factory);
  const second = new PrivateDrafts(factory);
  const nextRequestId = '3c74998e-6426-4255-b710-84b92bd9ebea';
  const old: ReportDraft = { ...draft(), pending: { requestId, version: 7, body: JSON.stringify({ requestId, version: 7 }) } };
  const next: ReportDraft = { ...draft(), fields: { summary: 'More recent private work' },
    pending: { requestId: nextRequestId, version: 7, body: JSON.stringify({ requestId: nextRequestId, version: 7 }) } };
  await first.save(owner, visitId, old, 100);
  await first.save(other, visitId, { ...draft(), ownerId: other }, 100);
  const replacement = second.save(owner, visitId, next, 200);
  const oldReceipt = first.removeIf(owner, visitId, (raw) => readReportDraft(raw, owner, visitId)?.pending?.requestId === requestId);
  await replacement;
  assert.equal(await oldReceipt, false);
  const retained = readReportDraft(await first.read(owner, visitId, 300), owner, visitId);
  assert.equal(retained?.pending?.requestId, nextRequestId);
  assert.equal(retained?.fields.summary, 'More recent private work');
  assert.ok(readReportDraft(await first.read(other, visitId, 300), other, visitId));
  assert.equal(await second.removeIf(owner, visitId, (raw) => readReportDraft(raw, owner, visitId)?.pending?.requestId === nextRequestId), true);
  assert.equal(await first.read(owner, visitId, 300), null);
  assert.ok(readReportDraft(await first.read(other, visitId, 300), other, visitId));
});

void test('a quota-style failed write rejects and preserves the previous saved draft instead of claiming success', async () => {
  const storage = new PrivateDrafts(new IDBFactory());
  await storage.save(owner, visitId, draft(), 100);
  const original = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function () { throw new DOMException('No space', 'QuotaExceededError'); };
  try { await assert.rejects(storage.save(owner, visitId, { ...draft(), fields: { summary: 'new unsaved data' } }, 101)); }
  finally { IDBObjectStore.prototype.put = original; }
  const restored = readReportDraft(await storage.read(owner, visitId, 102), owner, visitId);
  assert.equal(restored?.fields.summary, 'One cabinet delivered.');
});

void test('uncertain-response recovery retains byte-identical request JSON and id through device storage', async () => {
  const body = JSON.stringify({ version: 7, requestId, summary: 'One cabinet delivered.', quantities: [{ sourceLineId: 31, deliveredMilli: 1000 }] });
  const storage = new PrivateDrafts(new IDBFactory());
  await storage.save(owner, visitId, { ...draft(), pending: { version: 7, requestId, body } }, 100);
  const loaded = readReportDraft(await storage.read(owner, visitId, 101), owner, visitId);
  assert.ok(loaded?.pending);
  assert.equal(loaded.pending.body, body);
  const calls: RequestInit[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = (_input, options) => { calls.push(options ?? {}); return Promise.resolve(Response.json({ code: 'SESSION_EXPIRED' }, { status: 401 })); };
  try {
    await retryFinishVisit(visitId, loaded.pending.body);
    await retryFinishVisit(visitId, loaded.pending.body);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.body, body);
    assert.equal(calls[1]?.body, body);
    assert.ok(readReportDraft(await storage.read(owner, visitId, 102), owner, visitId)?.pending);
  } finally { globalThis.fetch = previous; }
});

void test('a proven domain rejection returns to editing with all work/photo bytes and fresh signature review', async () => {
  const body = JSON.stringify({ version: 7, requestId });
  const code = rejectedReportCode({ ok: false, status: 409, code: 'EXCESS_DELIVERY' });
  assert.equal(code, 'EXCESS_DELIVERY');
  const original: ReportDraft = { ...draft(), pending: { version: 7, requestId, body, rejectedCode: code } };
  const next = reportForEditing(original);
  assert.ok(next);
  assert.deepEqual(next.fields, original.fields);
  assert.equal(await next.photos[0]?.blob.text(), 'private-photo');
  assert.equal(next.signature, null); assert.equal(next.context, ''); assert.equal(next.step, 'work');
  assert.equal(next.pending, null); assert.equal(next.draftRevision, original.draftRevision + 1);
  assert.ok(original.pending, 'Editing produces a replacement; the stored original is not mutated before a successful save');
});

void test('ambiguous validation/version/auth/network responses never authorize discarding a pending submission', () => {
  for (const [status, code] of [[400, 'INVALID_INPUT'], [409, 'HTTP_409'], [403, 'NOT_VISIT_RESPONSIBLE'], [401, 'HTTP_401'], [500, 'INTERNAL_ERROR'], [0, undefined]] as const) {
    assert.equal(rejectedReportCode({ ok: false, status, code }), undefined);
  }
  assert.equal(reportForEditing({ ...draft(), pending: { version: 7, requestId, body: JSON.stringify({ version: 7, requestId }) } }), null);
  assert.equal(rejectedReportCode({ ok: false, status: 400, code: 'INCOMPLETE_WORK_REASON_REQUIRED' }), 'INCOMPLETE_WORK_REASON_REQUIRED');
});

void test('quota failure blocks the initial network send; explicit retry must save the same pending bytes before sending', async () => {
  const storage = new PrivateDrafts(new IDBFactory());
  const body = JSON.stringify({ version: 7, requestId, summary: 'One cabinet delivered.' });
  const pending: ReportDraft = { ...draft(), pending: { version: 7, requestId, body } };
  let sends = 0;
  const send = () => { sends++; return Promise.resolve({ ok: false, status: 502 } as const); };
  const original = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function () { throw new DOMException('No space', 'QuotaExceededError'); };
  try {
    const rejected = await sendDurableReport(async () => { await storage.save(owner, visitId, pending, 100); }, send);
    assert.deepEqual(rejected, { ok: false, status: 0, code: 'DRAFT_SAVE_FAILED' });
    assert.equal(sends, 0);
  } finally { IDBObjectStore.prototype.put = original; }
  await sendDurableReport(async () => { await storage.save(owner, visitId, pending, 101); }, send);
  assert.equal(sends, 1);
  const restored = readReportDraft(await storage.read(owner, visitId, 102), owner, visitId);
  assert.equal(restored?.pending?.body, body);
  assert.equal(restored?.pending?.requestId, requestId);
});

void test('restored quantities and reasons stay separated for matching products from different orders', () => {
  const line = (id: number, orderName: string): VisitDetail['items'][number] => ({
    sourceLineId: id, name: 'Cabinet', quantity: 2, uom: 'unit', configuration: null, notes: null, remainingMilli: 2000, orderName,
    serviceWork: { service: 'delivery_only', plannedDeliveryMilli: 2000, plannedInstallationMilli: 0, plannedCollectionMilli: 0,
      remainingDeliveryMilli: 2000, remainingInstallationMilli: 0, remainingCollectionMilli: 0, availableInstallationMilli: 0 },
  });
  const items = [line(31, 'SO-A'), line(32, 'SO-B')];
  const html = renderLocalized(createElement(ReportFields.Provider, { value: draft().fields }, createElement(FinishItems, { items, error: null, clearError: () => undefined })));
  assert.match(html, /name="quantity-31-delivery"[^>]*value="1"/);
  assert.match(html, /name="quantity-32-delivery"[^>]*value="0"/);
  assert.match(html, /Left panel is damaged/);
  assert.match(html, /SO-A/); assert.match(html, /SO-B/);
  const visit = { version: 7, items, responsibleParticipant: { id: owner, name: 'Marco' }, workScope: null } satisfies Pick<VisitDetail, 'version' | 'items' | 'responsibleParticipant' | 'workScope'>;
  assert.notEqual(reportContext(visit), reportContext({ ...visit, version: 8 }));
});
