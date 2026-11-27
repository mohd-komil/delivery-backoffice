import { z } from 'zod';
import type { VisitDetail } from '@/shared/api/contracts';
import { photoError } from './photo';
import { rejectedReportCodes } from './report-rejection';

const stroke = z.array(z.object({ x: z.number().int().min(0).max(1000), y: z.number().int().min(0).max(1000) }).strict()).max(256);
const strokes = z.array(stroke).max(32).refine((value) => value.reduce((count, entry) => count + entry.length, 0) <= 2048);
const fields = z.record(z.string().max(150).refine((key) => key !== '__proto__' && key !== 'constructor' && key !== 'prototype'), z.string().max(4000))
  .refine((value) => Object.keys(value).length <= 10000);

const pendingSchema = z.object({ requestId: z.uuid(), version: z.number().int().positive(), body: z.string().max(32 * 1024 * 1024), rejectedCode: z.enum(rejectedReportCodes).optional() }).strict()
  .refine(({ requestId, version, body }) => {
    try { const raw: unknown = JSON.parse(body); const value = z.object({ requestId: z.literal(requestId), version: z.literal(version) }).safeParse(raw); return value.success; }
    catch { return false; }
  });

export const reportDraftSchema = z.object({
  schema: z.literal(1), ownerId: z.uuid(), visitId: z.uuid(), version: z.number().int().positive(), context: z.string().max(250000),
  fields, step: z.enum(['work', 'photos', 'signatures']), refused: z.boolean(), photosProhibited: z.boolean(), draftRevision: z.number().int().nonnegative(),
  signature: z.object({ scope: z.string().max(200), inputFingerprint: z.string().max(250000), pair: z.object({ customer: strokes, crew: strokes }).strict() }).strict().nullable(),
  photos: z.array(z.object({ blob: z.instanceof(Blob), name: z.string().max(200), lastModified: z.number().nonnegative(), sourceLineId: z.number().int().positive().optional() }).strict()).max(100)
    .refine((photos) => photos.reduce((bytes, photo) => bytes + photo.blob.size, 0) <= 20 * 1024 * 1024
      && photos.every((photo) => !photoError(new File([photo.blob], photo.name, { type: photo.blob.type })))),
  pending: pendingSchema.nullable(),
}).strict();
export type ReportDraft = z.infer<typeof reportDraftSchema>;

export function reportContext(visit: Pick<VisitDetail, 'version' | 'responsibleParticipant' | 'workScope' | 'items'>) {
  return JSON.stringify([visit.version, visit.responsibleParticipant?.id, visit.workScope, visit.items.map(({ sourceLineId, serviceWork }) => ({ sourceLineId, serviceWork }))]);
}

export function readReportDraft(raw: unknown, ownerId: string, visitId: string): ReportDraft | null {
  const result = reportDraftSchema.safeParse(raw);
  return result.success && result.data.ownerId === ownerId && result.data.visitId === visitId ? result.data : null;
}

export function capturedFields(form: HTMLFormElement) {
  // Include controls temporarily disabled while sending; they still belong to the saved report.
  return Object.fromEntries(Array.from(form.elements).flatMap((field) => {
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement) || !field.name) return [];
    if (field instanceof HTMLInputElement && (field.type === 'file' || ((field.type === 'radio' || field.type === 'checkbox') && !field.checked))) return [];
    return [[field.name, field.value]];
  }));
}
