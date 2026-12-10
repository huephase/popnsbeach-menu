import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { consoleTriageLogger, triage } from '../lib/triage-log.js';
import type { TriageLogger } from '../lib/triage-log.js';
import { RetryableMailError, TerminalMailError } from './mailer.js';
import type { MailMessage, MailSendResult, Mailer } from './mailer.js';

const VERIFY_TIMEOUT_MS = 10_000;

interface SmtpErrorDetail {
  message: string;
  code: string | undefined;
  command: string | undefined;
  response: string | undefined;
  responseCode: number | undefined;
}

function describeSmtpError(error: unknown): SmtpErrorDetail {
  const candidate = error as {
    message?: unknown;
    code?: unknown;
    command?: unknown;
    response?: unknown;
    responseCode?: unknown;
  };
  return {
    message:
      typeof candidate?.message === 'string'
        ? candidate.message
        : error instanceof Error
          ? error.message
          : 'SMTP delivery failed',
    code: typeof candidate?.code === 'string' ? candidate.code : undefined,
    command: typeof candidate?.command === 'string' ? candidate.command : undefined,
    response: typeof candidate?.response === 'string' ? candidate.response : undefined,
    responseCode:
      typeof candidate?.responseCode === 'number' ? candidate.responseCode : undefined,
  };
}

function errorContext(detail: SmtpErrorDetail): Record<string, unknown> {
  return {
    error: detail.message,
    code: detail.code,
    command: detail.command,
    response: detail.response,
    responseCode: detail.responseCode,
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`timed out after ${ms}ms`));
    }, ms);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export class SmtpMailer implements Mailer {
  readonly provider = 'smtp';
  private readonly transport: Transporter;
  private readonly logger: TriageLogger;

  constructor(
    url: string,
    private readonly fromEmail: string,
    private readonly fromName: string,
    logger: TriageLogger = consoleTriageLogger(),
  ) {
    this.transport = nodemailer.createTransport(url);
    this.logger = logger;
  }

  async verify(): Promise<void> {
    try {
      await withTimeout(this.transport.verify(), VERIFY_TIMEOUT_MS);
      this.logger.info(
        {},
        triage('success', 'SMTP', 'transport verified — connection and credentials accepted'),
      );
    } catch (error) {
      const detail = describeSmtpError(error);
      this.logger.error(
        errorContext(detail),
        triage(
          'error',
          'SMTP',
          `transport verification failed: ${detail.message} code=${detail.code ?? 'none'} command=${detail.command ?? 'none'} response=${detail.response ?? 'none'}`,
        ),
      );
    }
  }

  async send(message: MailMessage): Promise<MailSendResult> {
    this.logger.info(
      { to: message.to, subject: message.subject, messageId: message.messageId },
      triage('info', 'SMTP', `sending to=${message.to} subject="${message.subject}"`),
    );

    try {
      const info = await this.transport.sendMail({
        from: `${this.fromName} <${this.fromEmail}>`,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        replyTo: message.replyTo,
        messageId: message.messageId,
      });
      this.logger.info(
        {
          to: message.to,
          providerMessageId: info.messageId,
          response: info.response,
          accepted: info.accepted,
          rejected: info.rejected,
        },
        triage(
          'success',
          'SMTP',
          `accepted by relay id=${info.messageId ?? 'none'} response="${info.response ?? ''}"`,
        ),
      );
      return { providerMessageId: info.messageId ?? null };
    } catch (error) {
      const detail = describeSmtpError(error);
      const code = detail.responseCode;
      if (code !== undefined && code >= 400 && code < 500) {
        this.logger.error(
          errorContext(detail),
          triage('error', 'SMTP', `rejected with ${code} response="${detail.response ?? ''}"`),
        );
        throw new TerminalMailError(`SMTP rejected the message with ${code}`);
      }
      this.logger.error(
        errorContext(detail),
        triage(
          'error',
          'SMTP',
          `delivery failed: ${detail.message} code=${detail.code ?? 'none'} command=${detail.command ?? 'none'}`,
        ),
      );
      throw new RetryableMailError(detail.message);
    }
  }
}
