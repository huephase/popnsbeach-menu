import { z } from 'zod';
import { validateEmail } from './validation/email.js';

const secret = z.string().min(32, 'must be at least 32 characters');
const optionalString = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value.trim() === '' ? undefined : value.trim()));

const EnvSchema = z.object({
  NODE_ENV: z.enum(['production', 'development', 'test']).default('production'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.string().default('info'),
  DATABASE_URL: z.string().min(1),
  FORM_TOKEN_SECRET: secret,
  IP_HASH_SECRET: secret,
  SITE_ORIGIN: z.url(),
  ADMIN_NOTIFICATION_EMAIL: z.string().min(1),
  MAIL_ENABLED: z.stringbool().default(true),
  MAIL_PROVIDER: z.enum(['postmark', 'resend', 'ses', 'smtp']).default('postmark'),
  POSTMARK_SERVER_TOKEN: optionalString,
  POSTMARK_MESSAGE_STREAM: z.string().default('outbound'),
  MAIL_FROM_EMAIL: z.string().default('contact@popnsbeach.com'),
  MAIL_FROM_NAME: z.string().default('POPNS Beach'),
  MAIL_REPLY_TO: optionalString,
  MAIL_BOUNCE_WEBHOOK_SECRET: optionalString,
  SMTP_URL: optionalString,
  TURNSTILE_ENABLED: z.stringbool().default(false),
  TURNSTILE_SITE_KEY: optionalString,
  TURNSTILE_SECRET: optionalString,
  SLACK_WEBHOOK_URL: optionalString,
  METRICS_ENABLED: z.stringbool().default(true),
  RETENTION_SPAM_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  RETENTION_RESOLVED_DAYS: z.coerce.number().int().min(1).max(3650).default(730),
  RETENTION_PII_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
});

export interface MailConfig {
  enabled: boolean;
  provider: 'postmark' | 'resend' | 'ses' | 'smtp';
  postmarkToken: string | undefined;
  messageStream: string;
  fromEmail: string;
  fromName: string;
  replyTo: string;
  smtpUrl: string | undefined;
  bounceWebhookSecret: string | undefined;
}

export interface TurnstileConfig {
  enabled: boolean;
  siteKey: string | undefined;
  secret: string | undefined;
}

export interface AppConfig {
  nodeEnv: 'production' | 'development' | 'test';
  port: number;
  logLevel: string;
  databaseUrl: string;
  formTokenSecret: string;
  ipHashSecret: string;
  siteOrigin: string;
  adminNotificationEmails: string[];
  mail: MailConfig;
  turnstile: TurnstileConfig;
  slackWebhookUrl: string | undefined;
  metricsEnabled: boolean;
  retention: { spamDays: number; resolvedDays: number; piiDays: number };
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

function parseRecipients(raw: string): string[] {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length === 0) {
    throw new ConfigError('ADMIN_NOTIFICATION_EMAIL must contain at least one address');
  }
  if (parts.length > 5) {
    throw new ConfigError('ADMIN_NOTIFICATION_EMAIL accepts at most 5 addresses');
  }

  return parts.map((part) => {
    const result = validateEmail(part);
    if (!result.ok) {
      throw new ConfigError(`ADMIN_NOTIFICATION_EMAIL contains an invalid address: ${part}`);
    }
    return result.value;
  });
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new ConfigError(`Invalid environment: ${detail}`);
  }

  const value = parsed.data;
  const adminNotificationEmails = parseRecipients(value.ADMIN_NOTIFICATION_EMAIL);

  const fromEmail = validateEmail(value.MAIL_FROM_EMAIL);
  if (!fromEmail.ok) {
    throw new ConfigError('MAIL_FROM_EMAIL is not a valid address');
  }

  const replyTo = value.MAIL_REPLY_TO ?? fromEmail.value;
  if (!validateEmail(replyTo).ok) {
    throw new ConfigError('MAIL_REPLY_TO is not a valid address');
  }

  if (value.MAIL_ENABLED && value.MAIL_PROVIDER === 'postmark' && value.POSTMARK_SERVER_TOKEN === undefined) {
    throw new ConfigError(
      'POSTMARK_SERVER_TOKEN is required when MAIL_ENABLED=true and MAIL_PROVIDER=postmark; set a real server token, or set MAIL_ENABLED=false to disable email',
    );
  }
  if (value.MAIL_ENABLED && value.MAIL_PROVIDER === 'smtp' && value.SMTP_URL === undefined) {
    throw new ConfigError(
      'SMTP_URL is required when MAIL_ENABLED=true and MAIL_PROVIDER=smtp; set SMTP_URL=smtp://user:pass@host:587, switch to MAIL_PROVIDER=postmark, or set MAIL_ENABLED=false to disable email',
    );
  }
  if (value.TURNSTILE_ENABLED && (value.TURNSTILE_SECRET === undefined || value.TURNSTILE_SITE_KEY === undefined)) {
    throw new ConfigError('TURNSTILE_SECRET and TURNSTILE_SITE_KEY are required when TURNSTILE_ENABLED=true');
  }

  return Object.freeze({
    nodeEnv: value.NODE_ENV,
    port: value.PORT,
    logLevel: value.LOG_LEVEL,
    databaseUrl: value.DATABASE_URL,
    formTokenSecret: value.FORM_TOKEN_SECRET,
    ipHashSecret: value.IP_HASH_SECRET,
    siteOrigin: value.SITE_ORIGIN.replace(/\/$/, ''),
    adminNotificationEmails,
    mail: Object.freeze({
      enabled: value.MAIL_ENABLED,
      provider: value.MAIL_PROVIDER,
      postmarkToken: value.POSTMARK_SERVER_TOKEN,
      messageStream: value.POSTMARK_MESSAGE_STREAM,
      fromEmail: fromEmail.value,
      fromName: value.MAIL_FROM_NAME,
      replyTo,
      smtpUrl: value.SMTP_URL,
      bounceWebhookSecret: value.MAIL_BOUNCE_WEBHOOK_SECRET,
    }),
    turnstile: Object.freeze({
      enabled: value.TURNSTILE_ENABLED,
      siteKey: value.TURNSTILE_SITE_KEY,
      secret: value.TURNSTILE_SECRET,
    }),
    slackWebhookUrl: value.SLACK_WEBHOOK_URL,
    metricsEnabled: value.METRICS_ENABLED,
    retention: Object.freeze({
      spamDays: value.RETENTION_SPAM_DAYS,
      resolvedDays: value.RETENTION_RESOLVED_DAYS,
      piiDays: value.RETENTION_PII_DAYS,
    }),
  });
}
