import { loadConfig } from '../config.js';
import { createDb, createPool } from '../db/pool.js';
import { runRetention } from './retention.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl, { max: 2 });
  const db = createDb(pool);

  try {
    const result = await runRetention(db, config);
    console.log(JSON.stringify({ level: 'info', message: 'retention complete', ...result }));
  } finally {
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
