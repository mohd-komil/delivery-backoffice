import type { MigrationInterface, QueryRunner } from 'typeorm';
import { assertPlanningMigrationTarget } from './planning-migration-target';

export class TimeStandards1793701800000 implements MigrationInterface {
  name = 'TimeStandards1793701800000';
  async up(runner: QueryRunner): Promise<void> {
    await assertPlanningMigrationTarget(runner);
    if (!runner.isTransactionActive) throw new Error('Work-time standards migration requires a transaction');
    await runner.query(`CREATE TABLE planning_time_standard (
      id uuid PRIMARY KEY, version integer NOT NULL CHECK(version>0),
      data jsonb NOT NULL CHECK(jsonb_typeof(data)='object')
    );
    CREATE TABLE planning_time_standard_event (
      standard_id uuid NOT NULL REFERENCES planning_time_standard(id), version integer NOT NULL CHECK(version>0),
      payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'), PRIMARY KEY(standard_id,version)
    );`);
  }
  down(): Promise<void> { return Promise.reject(new Error('Use a reviewed recovery procedure to preserve work-time standard history')); }
}
