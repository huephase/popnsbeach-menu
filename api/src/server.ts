import { loadConfig } from './config.js';
import { createDb, createPool } from './db/pool.js';
import { assertSchemaCurrent } from './db/schema-check.js';
import { createMailer } from './mail/mailer.js';
import { buildApp } from './app.js';
import { OutboxWorker } from './outbox/worker.js';
import { triage } from './lib/triage-log.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  const db = createDb(pool);
  const mailer = createMailer(config);

  await assertSchemaCurrent(db);

  const app = await buildApp({ config, db, mailer });

  app.log.info(
    {
      mailEnabled: config.mail.enabled,
      mailProvider: config.mail.provider,
      from: config.mail.fromEmail,
      adminRecipients: config.adminNotificationEmails.length,
      turnstileEnabled: config.turnstile.enabled,
      siteOrigin: config.siteOrigin,
      mailerReady: mailer !== null,
    },
    triage(
      'info',
      'BOOT',
      `mail enabled=${config.mail.enabled} provider=${config.mail.provider} from=${config.mail.fromEmail} adminRecipients=${config.adminNotificationEmails.length} mailerReady=${mailer !== null}`,
    ),
  );

  if (mailer === null) {
    app.log.warn(
      { mailEnabled: config.mail.enabled },
      triage(
        'critical',
        'BOOT',
        'mailer is null — no email will leave this server; set MAIL_ENABLED=true and configure a provider',
      ),
    );
  } else {
    await mailer.verify?.();
  }

  const worker = new OutboxWorker(db, mailer, config, app.log);
  worker.start();

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'shutting down');
    worker.stop();
    await app.close();
    await db.destroy();
    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });

  await app.listen({ port: config.port, host: '0.0.0.0' });
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(
    JSON.stringify({
      level: 'error',
      time: new Date().toISOString(),
      message: triage('critical', 'BOOT', `api failed to start: ${detail}`),
      error: detail,
    }),
  );
  process.exit(1);
});
