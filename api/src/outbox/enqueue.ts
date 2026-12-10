import type { Kysely, Transaction } from 'kysely';
import type { Database } from '../db/types.js';

export interface OutboxInsert {
  dedupeKey: string;
  topic: 'email' | 'slack';
  provider: string;
  recipient: string;
  payload: unknown;
}

export async function enqueueOutbox(
  db: Kysely<Database> | Transaction<Database>,
  rows: OutboxInsert[],
): Promise<void> {
  if (rows.length === 0) {
    return;
  }

  await db
    .insertInto('outbox')
    .values(
      rows.map((row) => ({
        dedupe_key: row.dedupeKey,
        topic: row.topic,
        provider: row.provider,
        recipient: row.recipient,
        payload: row.payload,
      })),
    )
    .onConflict((conflict) => conflict.column('dedupe_key').doNothing())
    .execute();
}
