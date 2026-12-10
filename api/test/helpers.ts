import { loadConfig } from '../src/config.js';
import type { AppConfig } from '../src/config.js';

export const TEST_DEFAULTS: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  PORT: '3000',
  LOG_LEVEL: 'silent',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://fefe@localhost:5432/popns_contact_dev',
  FORM_TOKEN_SECRET: 'test_form_token_secret_0123456789abcdefghij',
  IP_HASH_SECRET: 'test_ip_hash_secret_0123456789abcdefghijklmno',
  SITE_ORIGIN: 'http://localhost:3000',
  ADMIN_NOTIFICATION_EMAIL: 'manager@popnsbeach.com',
  MAIL_ENABLED: 'false',
  MAIL_PROVIDER: 'smtp',
  SMTP_URL: 'smtp://localhost:1025',
  MAIL_FROM_EMAIL: 'contact@popnsbeach.com',
  MAIL_FROM_NAME: 'POPNS Beach',
  METRICS_ENABLED: 'true',
};

export function testConfig(overrides: NodeJS.ProcessEnv = {}): AppConfig {
  return loadConfig({ ...TEST_DEFAULTS, ...overrides });
}

export function testDatabaseUrl(): string {
  return TEST_DEFAULTS.DATABASE_URL as string;
}
