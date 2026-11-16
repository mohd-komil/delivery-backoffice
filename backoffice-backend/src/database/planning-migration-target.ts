import type { QueryRunner } from 'typeorm';
import { z } from 'zod';
import { config } from '../config';

const ApplicationTarget = z.array(z.object({
  name: z.enum(['delivery_backoffice', 'delivery_backoffice_test']),
  port: z.number().nullable(),
})).length(1);

export async function assertPlanningMigrationTarget(runner: QueryRunner) {
  const target: unknown = await runner.query('SELECT current_database() AS name, inet_server_port() AS port');
  const [database] = ApplicationTarget.parse(target);
  if (process.env['BACKOFFICE_RUNTIME'] === 'vercel') {
    const { options } = runner.connection;
    if (database?.name !== 'delivery_backoffice' || options.type !== 'postgres' || options.url !== config().DATABASE_URL) {
      throw new Error('Run the planning migration against the configured Neon application database');
    }
  } else if (database?.port !== 55432) {
    throw new Error('Run the planning migration against the isolated local application database');
  }
}
