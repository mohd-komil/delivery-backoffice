import type { MigrationInterface, QueryRunner } from 'typeorm';
import { z } from 'zod';

/** Additive document provenance and retirement; file bytes and recorded snapshots are retained. */
export class DocumentLibrary1793702300000 implements MigrationInterface {
  name='DocumentLibrary1793702300000';

  async up(runner: QueryRunner): Promise<void> {
    const target:unknown=await runner.query('SELECT current_database() AS name, inet_server_port() AS port');
    z.array(z.object({name:z.enum(['delivery_backoffice','delivery_backoffice_test']),port:z.literal(55432)})).length(1).parse(target);
    if(!runner.isTransactionActive) throw new Error('Run the document library migration inside a transaction');
    await runner.query(`ALTER TABLE file_record
      DROP CONSTRAINT file_record_document_source_check,
      ADD CONSTRAINT file_record_document_source_check CHECK (document_source IN ('local_upload','odoo_import')),
      ADD COLUMN document_provenance jsonb CHECK (document_provenance IS NULL OR (kind='document' AND jsonb_typeof(document_provenance)='object')),
      ADD COLUMN removed_at timestamptz,
      ADD COLUMN removed_by uuid,
      ADD COLUMN removed_by_name text,
      ADD COLUMN removed_reason text,
      ADD CONSTRAINT document_removal_metadata CHECK (
        (removed_at IS NULL AND removed_by IS NULL AND removed_by_name IS NULL AND removed_reason IS NULL) OR
        (kind='document' AND removed_at IS NOT NULL AND removed_by IS NOT NULL AND removed_by_name IS NOT NULL AND removed_reason IS NOT NULL AND length(trim(removed_reason))>0));
      CREATE TABLE source_document_binding (
        delivery_id uuid NOT NULL REFERENCES delivery(id) ON DELETE CASCADE,
        source_line_id bigint NOT NULL CHECK (source_line_id>0),
        source_configuration_id bigint NOT NULL CHECK (source_configuration_id>0),
        source_attachment_id bigint NOT NULL CHECK (source_attachment_id>0),
        source_instance text NOT NULL CHECK (length(trim(source_instance))>0),
        source_product_id bigint NOT NULL CHECK (source_product_id>0),
        source_fingerprint text NOT NULL CHECK (source_fingerprint ~ '^[a-f0-9]{64}$'),
        current_file_id uuid REFERENCES file_record(id) ON DELETE SET NULL,
        locally_managed boolean NOT NULL DEFAULT false,
        withdrawn boolean NOT NULL DEFAULT false,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(delivery_id,source_line_id,source_configuration_id,source_attachment_id)
      );
      CREATE INDEX source_document_binding_file ON source_document_binding(current_file_id);`);
  }

  down():Promise<void> {
    return Promise.reject(new Error('Use a reviewed recovery procedure to preserve document provenance and removal history'));
  }
}
