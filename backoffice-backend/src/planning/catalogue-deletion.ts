import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { rows } from '../database/database';
import { IdSchema } from '../domain/model';
import { DomainError } from '../domain/rules';

export const PlanningDeleteInputSchema = z.object({
  version: z.number().int().positive(), requestId: IdSchema.toLowerCase(), reason: z.string().trim().min(1).max(2000),
}).strict();
export const PlanningDeleteResultSchema = z.object({
  id: z.string().min(1).max(80), version: z.number().int().positive(), deleted: z.literal(true),
}).strict();
export const PlanningDeletionStateSchema = z.object({
  // Old create/update receipts predate deletion capabilities; replay stays conservative until a fresh detail read.
  canDelete: z.boolean().default(false), deleteBlockers: z.array(z.enum(['referenced', 'deleted'])).max(2).default([]),
}).strict();
export type PlanningDeletionState = z.infer<typeof PlanningDeletionStateSchema>;

/** Exact identity references include historical snapshots; never rewrite them to permit deletion. */
export async function planningDeletionState(manager: EntityManager, id: string, deletedAt?: string): Promise<PlanningDeletionState> {
  if (deletedAt) return { canDelete: false, deleteBlockers: ['deleted'] };
  const [usage] = await rows(manager, z.object({ referenced: z.boolean() }), `SELECT
    EXISTS(SELECT 1 FROM delivery d, LATERAL jsonb_path_query(d.data, 'strict $.** ? (@.type() == "string")') AS ref(value)
      WHERE lower(ref.value #>> '{}')=$1)
    OR EXISTS(SELECT 1 FROM audit a, LATERAL jsonb_path_query(a.details, 'strict $.** ? (@.type() == "string")') AS ref(value)
      WHERE a.delivery_id IS NOT NULL AND lower(ref.value #>> '{}')=$1)
    OR EXISTS(SELECT 1 FROM route_draft r, LATERAL jsonb_path_query(r.data, 'strict $.** ? (@.type() == "string")') AS ref(value)
      WHERE lower(ref.value #>> '{}')=$1)
    OR EXISTS(SELECT 1 FROM route_publication r, LATERAL jsonb_path_query(r.data, 'strict $.** ? (@.type() == "string")') AS ref(value)
      WHERE lower(ref.value #>> '{}')=$1)
    OR EXISTS(SELECT 1 FROM route_revision r, LATERAL jsonb_path_query(r.data, 'strict $.** ? (@.type() == "string")') AS ref(value)
      WHERE lower(ref.value #>> '{}')=$1) AS referenced`, [id.toLowerCase()]);
  if (!usage) throw new Error('Planning reference check returned no result');
  return { canDelete: !usage.referenced, deleteBlockers: usage.referenced ? ['referenced'] : [] };
}

export function requirePlanningDeletion(state: PlanningDeletionState): void {
  if (state.deleteBlockers.includes('deleted')) throw new DomainError('PLANNING_REFERENCE_DELETED', 'This planning reference was deleted and remains available only for its history.');
  if (!state.canDelete) throw new DomainError('PLANNING_REFERENCE_IN_USE', 'This planning reference is used by planning or history. Archive or disable it instead of deleting.');
}

export function requirePlanningReferenceActive(deletedAt?: string): void {
  if (deletedAt) throw new DomainError('PLANNING_REFERENCE_DELETED', 'This planning reference was deleted and remains available only for its history.');
}
