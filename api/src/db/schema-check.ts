import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { Database } from './types.js';

const EXPECTED_LATEST_MIGRATION = '1754600000002_country_short_names';

export async function assertSchemaCurrent(db: Kysely<Database>): Promise<void> {
  const result = await sql<{ name: string }>`
    SELECT name FROM pgmigrations ORDER BY id DESC LIMIT 1
  `
    .execute(db)
    .catch(() => ({ rows: [] as Array<{ name: string }> }));

  const latest = result.rows[0]?.name;
  if (latest !== EXPECTED_LATEST_MIGRATION) {
    throw new Error(
      `Database schema is not current (found ${latest ?? 'no migrations'}, expected ${EXPECTED_LATEST_MIGRATION}). Run npm run migrate:up.`,
    );
  }
}
