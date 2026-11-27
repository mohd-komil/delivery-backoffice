import type { MigrationInterface, QueryRunner } from 'typeorm';
import { assertPlanningMigrationTarget } from './planning-migration-target';

export class DestinationEntranceDemo1793701900000 implements MigrationInterface {
  name = 'DestinationEntranceDemo1793701900000';

  async up(runner: QueryRunner): Promise<void> {
    await assertPlanningMigrationTarget(runner);
    if (!runner.isTransactionActive) throw new Error('Destination demo provenance migration requires a transaction');
    await runner.query(`ALTER TABLE destination_entrance ADD COLUMN demo_label text
      CONSTRAINT destination_entrance_demo_label_check CHECK (demo_label IS NULL OR
        (length(demo_label)<=200 AND demo_label=trim(demo_label) AND demo_label ~ '^DEMO · [^[:space:]].*$'));`);
  }

  down(): Promise<void> {
    return Promise.reject(new Error('Use a reviewed recovery procedure to preserve destination demo provenance'));
  }
}
