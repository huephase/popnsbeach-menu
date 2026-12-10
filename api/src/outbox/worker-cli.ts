import { loadConfig } from '../config.js';
import { createDb, createPool } from '../db/pool.js';
import { createMailer } from '../mail/mailer.js';
import { consoleTriageLogger, triage } from '../lib/triage-log.js';
import { OutboxWorker } from './worker.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl, { max: 2 });
  const db = createDb(pool);
  const logger = consoleTriageLogger();
  const mailer = createMailer(config, logger);

  const worker = new OutboxWorker(db, mailer, config, logger);
  worker.start(15_000);

  const shutdown = async (): Promise<void> => {
    worker.stop();
    await db.destroy();
    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void shutdown();
  });
  process.on('SIGINT', () => {
    void shutdown();
  });

  logger.info(
    {
      provider: config.mail.provider,
      enabled: config.mail.enabled,
      from: config.mail.fromEmail,
      adminRecipients: config.adminNotificationEmails.length,
      mailerReady: mailer !== null,
    },
    triage(
      'info',
      'WORKER-CLI',
      `outbox worker started provider=${config.mail.provider} enabled=${config.mail.enabled} mailerReady=${mailer !== null}`,
    ),
  );

  if (mailer !== null) {
    await mailer.verify?.();
  }
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(
    JSON.stringify({
      level: 'error',
      time: new Date().toISOString(),
      message: triage('critical', 'WORKER-CLI', `outbox worker failed to start: ${detail}`),
      error: detail,
    }),
  );
  process.exit(1);
});
