import type { AppConfig } from '../config.js';
import { consoleTriageLogger, triage } from '../lib/triage-log.js';
import type { TriageLogger } from '../lib/triage-log.js';
import { PostmarkMailer } from './postmark.js';
import { SmtpMailer } from './smtp.js';

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string | undefined;
  messageId?: string | undefined;
  dedupeKey: string;
}

export interface MailSendResult {
  providerMessageId: string | null;
}

export interface Mailer {
  readonly provider: string;
  send(message: MailMessage): Promise<MailSendResult>;
  verify?(): Promise<void>;
}

export class TerminalMailError extends Error {
  override readonly name = 'TerminalMailError';
}

export class RetryableMailError extends Error {
  override readonly name = 'RetryableMailError';
}

export function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.username !== '') {
      url.username = '***';
    }
    if (url.password !== '') {
      url.password = '***';
    }
    return url.toString();
  } catch {
    return '[unparseable url]';
  }
}

export function createMailer(
  config: AppConfig,
  logger: TriageLogger = consoleTriageLogger(),
): Mailer | null {
  if (!config.mail.enabled) {
    logger.warn(
      { provider: config.mail.provider, from: config.mail.fromEmail },
      triage(
        'critical',
        'MAIL',
        'MAIL_ENABLED=false — no mailer created; submissions will not queue any email',
      ),
    );
    return null;
  }

  logger.info(
    {
      provider: config.mail.provider,
      from: `${config.mail.fromName} <${config.mail.fromEmail}>`,
      replyTo: config.mail.replyTo,
    },
    triage('info', 'MAIL', `creating ${config.mail.provider} mailer`),
  );

  switch (config.mail.provider) {
    case 'postmark': {
      const token = config.mail.postmarkToken;
      if (token === undefined) {
        throw new Error('POSTMARK_SERVER_TOKEN is required for the postmark provider');
      }
      logger.info(
        { messageStream: config.mail.messageStream, tokenConfigured: true },
        triage('info', 'MAIL', `postmark settings resolved stream=${config.mail.messageStream}`),
      );
      return new PostmarkMailer(
        token,
        config.mail.messageStream,
        config.mail.fromEmail,
        config.mail.fromName,
        logger,
      );
    }
    case 'smtp': {
      const url = config.mail.smtpUrl;
      if (url === undefined) {
        throw new Error('SMTP_URL is required for the smtp provider');
      }
      logger.info(
        { smtpUrl: redactUrl(url) },
        triage('info', 'MAIL', `smtp settings resolved url=${redactUrl(url)}`),
      );
      return new SmtpMailer(url, config.mail.fromEmail, config.mail.fromName, logger);
    }
    case 'resend':
    case 'ses':
      throw new Error(
        `MAIL_PROVIDER=${config.mail.provider} has no adapter yet; implement Mailer and register it in createMailer`,
      );
  }
}
