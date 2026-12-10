import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';

export interface RateLimitResult {
  allowed: boolean;
  hits: number;
  limit: number;
  resetAt: Date;
  retryAfterSeconds: number;
}

interface CounterRow {
  hits: number;
  window_epoch: number;
}

export async function consume(
  db: Kysely<Database>,
  bucketKey: string,
  windowSeconds: number,
  limit: number,
): Promise<RateLimitResult> {
  const result = await sql<CounterRow>`
    INSERT INTO rate_limit_counter (bucket_key, window_start, hits)
    VALUES (
      ${bucketKey},
      to_timestamp(floor(extract(epoch from now()) / ${windowSeconds}) * ${windowSeconds}),
      1
    )
    ON CONFLICT (bucket_key, window_start)
    DO UPDATE SET hits = rate_limit_counter.hits + 1
    RETURNING hits, extract(epoch from window_start)::float8 AS window_epoch
  `.execute(db);

  const row = result.rows[0];
  const hits = row?.hits ?? 1;
  const windowEpoch = row?.window_epoch ?? Math.floor(Date.now() / 1000);
  const resetAt = new Date((windowEpoch + windowSeconds) * 1000);
  const retryAfterSeconds = Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000));

  return {
    allowed: hits <= limit,
    hits,
    limit,
    resetAt,
    retryAfterSeconds,
  };
}

export async function sweepRateLimitCounters(
  db: Kysely<Database>,
  olderThanHours = 24,
): Promise<number> {
  const result = await sql<{ deleted: string }>`
    WITH removed AS (
      DELETE FROM rate_limit_counter
      WHERE window_start < now() - (${olderThanHours} || ' hours')::interval
      RETURNING 1
    )
    SELECT count(*)::text AS deleted FROM removed
  `.execute(db);
  return Number(result.rows[0]?.deleted ?? '0');
}

export interface StoreLike {
  incr(
    key: string,
    callback: (error: Error | null, result?: { current: number; ttl: number }) => void,
    timeWindow: number,
    max: number,
  ): void;
  child(routeOptions: unknown): StoreLike;
}

export function createPostgresRateLimitStore(db: Kysely<Database>) {
  return class PostgresRateLimitStore implements StoreLike {
    incr(
      key: string,
      callback: (error: Error | null, result?: { current: number; ttl: number }) => void,
      timeWindow: number,
      max: number,
    ): void {
      const windowSeconds = Math.max(1, Math.ceil(timeWindow / 1000));
      consume(db, `http:${key}`, windowSeconds, max)
        .then((result) => {
          callback(null, { current: result.hits, ttl: result.retryAfterSeconds * 1000 });
        })
        .catch((error: unknown) => {
          callback(error instanceof Error ? error : new Error('rate limit store failure'));
        });
    }

    child(): StoreLike {
      return this;
    }
  };
}
