import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { rows } from '../database/database';

// Shared SQL projection; callers use the fixed alias f and parameterized predicates.
export const FILE_COLUMNS = `f.id,f.delivery_id AS "deliveryId",f.name,f.mime,f.size,f.kind,
  f.appointment_id AS "appointmentId",f.item_id AS "itemId",f.issue_id AS "issueId",f.status,f.created_at::text AS "createdAt",
  f.document_purpose AS "documentPurpose",f.document_version AS "documentVersion",
  f.document_source AS "documentSource",f.document_provenance AS "documentProvenance",f.supersedes_file_id AS "supersedesFileId",
  to_char(f.removed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "removedAt",f.removed_reason AS "removalReason",
  CASE WHEN f.removed_by IS NULL THEN NULL ELSE jsonb_build_object('id',f.removed_by,'name',f.removed_by_name) END AS "removedBy",
  EXISTS(SELECT 1 FROM source_document_binding binding WHERE binding.current_file_id=f.id AND binding.withdrawn) AS "sourceWithdrawn",
  (SELECT jsonb_build_object('id',u.id,'name',u.name) FROM app_user u WHERE u.id=f.actor_id) AS "uploadedBy"`;

/** Call while holding the delivery row lock. Pending uploads reserve a current document slot. */
export async function currentDocumentCount(manager:EntityManager,deliveryId:string):Promise<number> {
  const [count]=await rows(manager,z.object({count:z.number().int().nonnegative()}),`SELECT count(*)::int AS count
    FROM file_record f WHERE f.delivery_id=$1 AND f.kind='document' AND f.status IN ('pending','ready') AND f.removed_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM source_document_binding binding WHERE binding.current_file_id=f.id AND binding.withdrawn)
    AND NOT EXISTS(SELECT 1 FROM file_record successor WHERE successor.supersedes_file_id=f.id AND successor.status IN ('pending','ready'))`,[deliveryId]);
  if(!count) throw new Error('Document capacity could not be checked');
  return count.count;
}
