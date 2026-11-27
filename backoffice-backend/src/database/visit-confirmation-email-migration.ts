import type { MigrationInterface, QueryRunner } from 'typeorm';

export class VisitConfirmationEmail1793702000000 implements MigrationInterface {
  name = 'VisitConfirmationEmail1793702000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE visit_confirmation_email (
      id uuid PRIMARY KEY,
      delivery_id uuid NOT NULL REFERENCES delivery(id),
      appointment_id uuid NOT NULL REFERENCES appointment(id),
      context_hash text NOT NULL CHECK (context_hash ~ '^[a-f0-9]{64}$'),
      token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[a-f0-9]{64}$'),
      recipient text NOT NULL CHECK (length(recipient) BETWEEN 3 AND 320),
      customer_name text NOT NULL,
      crew_snapshot jsonb NOT NULL CHECK (jsonb_typeof(crew_snapshot)='array'),
      state text NOT NULL CHECK (state IN ('queued','sending','sent','send_failed','expired','revoked','confirmed')),
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      sent_at timestamptz,
      confirmed_at timestamptz,
      next_retry_at timestamptz NOT NULL DEFAULT now(),
      lease_id uuid,
      lease_until timestamptz,
      error text CHECK (error IS NULL OR length(error)<=200),
      CHECK (expires_at>created_at)
    );
    CREATE UNIQUE INDEX visit_confirmation_email_current ON visit_confirmation_email(appointment_id)
      WHERE state IN ('queued','sending','sent','send_failed','confirmed');
    CREATE INDEX visit_confirmation_email_due ON visit_confirmation_email(next_retry_at,id)
      WHERE state IN ('queued','sending','send_failed');
    CREATE INDEX visit_confirmation_email_history ON visit_confirmation_email(appointment_id,created_at DESC,id DESC);`);
  }

  down(): Promise<void> {
    return Promise.reject(new Error('Use a reviewed recovery procedure to preserve customer confirmation history'));
  }
}
