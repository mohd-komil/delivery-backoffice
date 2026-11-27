import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Additive ordering index for complete, bounded local delivery scans. No row changes. */
export class DeliveryReadOrdering1793702200000 implements MigrationInterface {
  name = 'DeliveryReadOrdering1793702200000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query('CREATE INDEX delivery_read_order ON delivery(source_id,id)');
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP INDEX delivery_read_order');
  }
}
