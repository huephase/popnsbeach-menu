import { sql } from 'kysely';
import type { Kysely, RawBuilder } from 'kysely';
import type { Database } from '../db/types.js';
import type { AppConfig } from '../config.js';
import { sweepRateLimitCounters } from '../lib/rate-limit.js';

export interface RetentionResult {
  spamPurged: number;
  resolvedPurged: number;
  piiNulled: number;
  countersSwept: number;
  sessionsPurged: number;
  outboxPurged: number;
}

async function countOf(db: Kysely<Database>, query: RawBuilder<unknown>): Promise<number> {
  const result = await query.execute(db);
  const rows = result.rows as Array<{ count: string }>;
  return Number(rows[0]?.count ?? '0');
}

export async function runRetention(
  db: Kysely<Database>,
  config: AppConfig,
): Promise<RetentionResult> {
  const spamPurged = await countOf(
    db,
    sql`WITH removed AS (
      DELETE FROM contact
      WHERE status = 'spam'
        AND created_at < now() - (${config.retention.spamDays} || ' days')::interval
      RETURNING 1
    ) SELECT count(*)::text AS count FROM removed`,
  );

  const resolvedPurged = await countOf(
    db,
    sql`WITH removed AS (
      DELETE FROM contact
      WHERE status IN ('resolved', 'archived')
        AND updated_at < now() - (${config.retention.resolvedDays} || ' days')::interval
      RETURNING 1
    ) SELECT count(*)::text AS count FROM removed`,
  );

  const piiNulled = await countOf(
    db,
    sql`WITH updated AS (
      UPDATE contact
      SET ip_hash = NULL, user_agent = NULL
      WHERE created_at < now() - (${config.retention.piiDays} || ' days')::interval
        AND (ip_hash IS NOT NULL OR user_agent IS NOT NULL)
      RETURNING 1
    ) SELECT count(*)::text AS count FROM updated`,
  );

  const sessionsPurged = await countOf(
    db,
    sql`WITH removed AS (
      DELETE FROM admin_sessions WHERE expires_at < now() RETURNING 1
    ) SELECT count(*)::text AS count FROM removed`,
  );

  const outboxPurged = await countOf(
    db,
    sql`WITH removed AS (
      DELETE FROM outbox
      WHERE processed_at IS NOT NULL
        AND processed_at < now() - interval '30 days'
      RETURNING 1
    ) SELECT count(*)::text AS count FROM removed`,
  );

  const countersSwept = await sweepRateLimitCounters(db, 24);

  return { spamPurged, resolvedPurged, piiNulled, countersSwept, sessionsPurged, outboxPurged };
}
