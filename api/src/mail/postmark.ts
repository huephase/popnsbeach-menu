import { consoleTriageLogger, triage } from '../lib/triage-log.js';
import type { TriageLogger } from '../lib/triage-log.js';
import { RetryableMailError, TerminalMailError } from './mailer.js';
import type { MailMessage, MailSendResult, Mailer } from './mailer.js';

interface PostmarkResponse {
  MessageID?: string;
  ErrorCode?: number;
  Message?: string;
}

interface PostmarkServerInfo {
  Name?: string;
  Color?: string;
  SmtpApiActivated?: boolean;
  InboundDomain?: string;
  ErrorCode?: number;
  Message?: string;
}

const API_BASE = 'https://api.postmarkapp.com';

export class PostmarkMailer implements Mailer {
  readonly provider = 'postmark';
  private readonly logger: TriageLogger;

  constructor(
    private readonly token: string,
    private readonly messageStream: string,
    private readonly fromEmail: string,
    private readonly fromName: string,
    logger: TriageLogger = consoleTriageLogger(),
  ) {
    this.logger = logger;
  }

  async verify(): Promise<void> {
    this.logger.info(
      { endpoint: `${API_BASE}/server`, messageStream: this.messageStream },
      triage('info', 'POSTMARK', 'verifying server token against GET /server'),
    );

    try {
      const response = await fetch(`${API_BASE}/server`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Postmark-Server-Token': this.token,
        },
        signal: AbortSignal.timeout(10_000),
      });

      const body = (await response.json().catch(() => ({}))) as PostmarkServerInfo;

      if (!response.ok) {
        this.logger.error(
          {
            status: response.status,
            errorCode: body.ErrorCode ?? null,
            error: body.Message ?? null,
          },
          triage(
            'error',
            'POSTMARK',
            `token rejected ${response.status} errorCode=${body.ErrorCode ?? 'none'} message="${body.Message ?? ''}"`,
          ),
        );
        return;
      }

      this.logger.info(
        {
          status: response.status,
          serverName: body.Name ?? null,
          smtpApiActivated: body.SmtpApiActivated ?? null,
          inboundDomain: body.InboundDomain ?? null,
        },
        triage(
          'success',
          'POSTMARK',
          `token accepted server="${body.Name ?? 'unknown'}" smtpApiActivated=${body.SmtpApiActivated ?? 'unknown'}`,
        ),
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'network error';
      this.logger.error(
        { error: detail },
        triage('error', 'POSTMARK', `token verification failed: ${detail}`),
      );
    }
  }

  async send(message: MailMessage): Promise<MailSendResult> {
    const headers: Array<{ Name: string; Value: string }> = [];
    if (message.messageId !== undefined) {
      headers.push({ Name: 'Message-ID', Value: message.messageId });
    }

    this.logger.info(
      {
        to: message.to,
        subject: message.subject,
        messageStream: this.messageStream,
        messageId: message.messageId,
      },
      triage(
        'info',
        'POSTMARK',
        `sending to=${message.to} stream=${this.messageStream} subject="${message.subject}"`,
      ),
    );

    let response: Response;
    try {
      response = await fetch(`${API_BASE}/email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Postmark-Server-Token': this.token,
        },
        body: JSON.stringify({
          From: `${this.fromName} <${this.fromEmail}>`,
          To: message.to,
          Subject: message.subject,
          HtmlBody: message.html,
          TextBody: message.text,
          ReplyTo: message.replyTo,
          MessageStream: this.messageStream,
          Headers: headers,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'network error';
      this.logger.error(
        { to: message.to, error: detail },
        triage('error', 'POSTMARK', `request failed: ${detail}`),
      );
      throw new RetryableMailError(`Postmark request failed: ${detail}`);
    }

    if (response.status === 429 || response.status >= 500) {
      this.logger.warn(
        { to: message.to, status: response.status },
        triage('error', 'POSTMARK', `retryable response ${response.status}`),
      );
      throw new RetryableMailError(`Postmark responded ${response.status}`);
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      this.logger.error(
        { to: message.to, status: response.status, body: detail.slice(0, 300) },
        triage('error', 'POSTMARK', `rejected ${response.status}: ${detail.slice(0, 300)}`),
      );
      throw new TerminalMailError(
        `Postmark rejected the message with ${response.status}: ${detail.slice(0, 300)}`,
      );
    }

    const body = (await response.json().catch(() => ({}))) as PostmarkResponse;
    this.logger.info(
      { to: message.to, status: response.status, providerMessageId: body.MessageID ?? null },
      triage('success', 'POSTMARK', `accepted MessageID=${body.MessageID ?? 'none'}`),
    );
    return { providerMessageId: body.MessageID ?? null };
  }
}
