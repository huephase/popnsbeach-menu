import { hostname } from 'node:os';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import type { AppConfig } from '../config.js';
import { RetryableMailError, TerminalMailError } from '../mail/mailer.js';
import type { Mailer } from '../mail/mailer.js';
import { renderEmail } from '../mail/render.js';
import type { TemplateName } from '../mail/render.js';
import { metrics } from '../lib/metrics.js';
import { triage } from '../lib/triage-log.js';

const BACKOFF_SECONDS = [60, 300, 1800, 7200, 21600];
const MAX_ATTEMPTS = 6;
const LOCK_TIMEOUT_MINUTES = 5;

export interface OutboxRow {
  id: string;
  dedupe_key: string;
  topic: string;
  provider: string;
  recipient: string;
  payload: unknown;
  attempts: number;
}

interface EmailPayload {
  kind: TemplateName;
  data: Record<string, string>;
}

interface SlackPayload {
  text: string;
}

export interface WorkerLogger {
  info: (context: Record<string, unknown>, message: string) => void;
  warn: (context: Record<string, unknown>, message: string) => void;
  error: (context: Record<string, unknown>, message: string) => void;
}

export interface RunResult {
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
}

function isEmailPayload(value: unknown): value is EmailPayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { kind?: unknown; data?: unknown };
  return (
    (candidate.kind === 'admin-notification' || candidate.kind === 'guest-receipt') &&
    typeof candidate.data === 'object' &&
    candidate.data !== null
  );
}

function isSlackPayload(value: unknown): value is SlackPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { text?: unknown }).text === 'string'
  );
}

export class OutboxWorker {
  private readonly workerId: string;
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly db: Kysely<Database>,
    private readonly mailer: Mailer | null,
    private readonly config: AppConfig,
    private readonly logger: WorkerLogger,
    workerId?: string,
  ) {
    this.workerId = workerId ?? `${hostname()}:${process.pid}`;
  }

  async claim(limit: number): Promise<OutboxRow[]> {
    const result = await sql<OutboxRow>`
      UPDATE outbox AS o
      SET locked_at = now(), locked_by = ${this.workerId}
      FROM (
        SELECT id
        FROM outbox
        WHERE processed_at IS NULL
          AND available_at <= now()
          AND (locked_at IS NULL OR locked_at < now() - (${LOCK_TIMEOUT_MINUTES} || ' minutes')::interval)
        ORDER BY available_at, id
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      ) AS claim
      WHERE o.id = claim.id
      RETURNING o.id, o.dedupe_key, o.topic, o.provider, o.recipient, o.payload, o.attempts
    `.execute(this.db);

    return result.rows;
  }

  async runOnce(limit = 20): Promise<RunResult> {
    const rows = await this.claim(limit);
    const result: RunResult = { claimed: rows.length, sent: 0, retried: 0, failed: 0 };

    if (rows.length > 0) {
      this.logger.info(
        { claimed: rows.length, limit },
        triage('info', 'OUTBOX', `claimed ${rows.length} row(s) for delivery`),
      );
    }

    for (const row of rows) {
      const outcome = await this.deliver(row);
      if (outcome === 'sent') {
        result.sent += 1;
      } else if (outcome === 'retried') {
        result.retried += 1;
      } else {
        result.failed += 1;
      }
    }

    return result;
  }

  private async deliver(row: OutboxRow): Promise<'sent' | 'retried' | 'failed'> {
    this.logger.info(
      {
        outboxId: row.id,
        topic: row.topic,
        provider: row.provider,
        recipient: row.recipient,
        attempts: row.attempts,
      },
      triage(
        'info',
        'OUTBOX',
        `delivering outboxId=${row.id} topic=${row.topic} provider=${row.provider} to=${row.recipient} attempt=${row.attempts + 1}`,
      ),
    );

    try {
      const providerMessageId = await this.send(row);
      await this.db
        .updateTable('outbox')
        .set({
          processed_at: new Date(),
          provider_message_id: providerMessageId,
          attempts: row.attempts + 1,
          locked_at: null,
          locked_by: null,
          last_error: null,
        })
        .where('id', '=', row.id)
        .execute();
      metrics.outboxSent.inc({ topic: row.topic });
      this.logger.info(
        {
          outboxId: row.id,
          topic: row.topic,
          recipient: row.recipient,
          providerMessageId,
        },
        triage(
          'success',
          'OUTBOX',
          `delivered outboxId=${row.id} to=${row.recipient} providerMessageId=${providerMessageId ?? 'none'}`,
        ),
      );
      return 'sent';
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown delivery error';
      const terminal = error instanceof TerminalMailError;
      const attempts = row.attempts + 1;
      const exhausted = attempts >= MAX_ATTEMPTS;

      if (terminal || exhausted) {
        await this.db
          .updateTable('outbox')
          .set({
            attempts,
            available_at: sql`'infinity'::timestamptz`,
            locked_at: null,
            locked_by: null,
            last_error: message.slice(0, 2000),
          })
          .where('id', '=', row.id)
          .execute();
        metrics.outboxFailed.inc({ topic: row.topic, reason: terminal ? 'terminal' : 'exhausted' });
        this.logger.error(
          { outboxId: row.id, attempts, terminal, error: message },
          triage(
            'error',
            'OUTBOX',
            `failed permanently outboxId=${row.id} attempts=${attempts} terminal=${terminal} error="${message}"`,
          ),
        );
        return 'failed';
      }

      const delaySeconds = BACKOFF_SECONDS[Math.min(attempts - 1, BACKOFF_SECONDS.length - 1)] ?? 60;
      await this.db
        .updateTable('outbox')
        .set({
          attempts,
          available_at: sql`now() + (${delaySeconds} || ' seconds')::interval`,
          locked_at: null,
          locked_by: null,
          last_error: message.slice(0, 2000),
        })
        .where('id', '=', row.id)
        .execute();
      this.logger.warn(
        { outboxId: row.id, attempts, delaySeconds, error: message },
        triage(
          'error',
          'OUTBOX',
          `retry scheduled outboxId=${row.id} attempts=${attempts} delay=${delaySeconds}s error="${message}"`,
        ),
      );
      return 'retried';
    }
  }

  private async send(row: OutboxRow): Promise<string | null> {
    if (row.topic === 'slack') {
      return this.sendSlack(row);
    }

    if (!isEmailPayload(row.payload)) {
      throw new TerminalMailError('outbox payload is not a recognised email payload');
    }
    if (this.mailer === null) {
      throw new RetryableMailError(
        'mail is disabled (MAIL_ENABLED=false); leaving the row queued',
      );
    }

    const rendered = renderEmail(row.payload.kind, row.payload.data);
    const host = new URL(this.config.siteOrigin).hostname;
    const kind = row.payload.kind === 'admin-notification' ? 'admin' : 'receipt';
    const reference = row.payload.data.reference ?? row.dedupe_key;

    const result = await this.mailer.send({
      to: row.recipient,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      replyTo: row.payload.data.replyTo,
      messageId: `<contact-${reference}-${kind}@${host}>`,
      dedupeKey: row.dedupe_key,
    });

    return result.providerMessageId;
  }

  private async sendSlack(row: OutboxRow): Promise<string | null> {
    if (!isSlackPayload(row.payload)) {
      throw new TerminalMailError('outbox payload is not a recognised slack payload');
    }
    const url = this.config.slackWebhookUrl;
    if (url === undefined) {
      throw new TerminalMailError('SLACK_WEBHOOK_URL is not configured');
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: row.payload.text }),
      signal: AbortSignal.timeout(10_000),
    });

    if (response.status === 429 || response.status >= 500) {
      throw new RetryableMailError(`Slack responded ${response.status}`);
    }
    if (!response.ok) {
      throw new TerminalMailError(`Slack rejected the message with ${response.status}`);
    }
    return null;
  }

  start(intervalMs = 15_000): void {
    if (this.timer !== undefined) {
      return;
    }
    this.logger.info(
      {
        intervalMs,
        workerId: this.workerId,
        mailEnabled: this.config.mail.enabled,
        mailProvider: this.config.mail.provider,
        mailerReady: this.mailer !== null,
      },
      triage(
        'state',
        'OUTBOX',
        `worker started interval=${intervalMs}ms workerId=${this.workerId} mailerReady=${this.mailer !== null} provider=${this.config.mail.provider}`,
      ),
    );
    if (this.mailer === null) {
      this.logger.warn(
        { mailEnabled: this.config.mail.enabled },
        triage(
          'critical',
          'OUTBOX',
          'mailer is null — every email row will be retried and never delivered until MAIL_ENABLED=true and a provider is configured',
        ),
      );
    }
    const tick = async (): Promise<void> => {
      if (this.running) {
        return;
      }
      this.running = true;
      try {
        await this.runOnce();
      } catch (error) {
        this.logger.error(
          { error: error instanceof Error ? error.message : 'unknown' },
          triage(
            'error',
            'OUTBOX',
            `worker tick failed: ${error instanceof Error ? error.message : 'unknown'}`,
          ),
        );
      } finally {
        this.running = false;
      }
    };
    this.timer = setInterval(() => {
      void tick();
    }, intervalMs);
    this.timer.unref();
    void tick();
  }

  stop(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
      this.logger.info(
        { workerId: this.workerId },
        triage('state', 'OUTBOX', `worker stopped workerId=${this.workerId}`),
      );
    }
  }
}
