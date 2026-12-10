import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { createDb, createPool } from '../../src/db/pool.js';
import { testConfig, testDatabaseUrl } from '../helpers.js';
import { signFormToken } from '../../src/lib/token.js';
import { OutboxWorker } from '../../src/outbox/worker.js';
import { RetryableMailError, TerminalMailError } from '../../src/mail/mailer.js';
import type { MailMessage, MailSendResult, Mailer } from '../../src/mail/mailer.js';

const config = testConfig({ MAIL_ENABLED: 'true', MAIL_PROVIDER: 'smtp' });
const pool = createPool(testDatabaseUrl(), { max: 4 });
const db = createDb(pool);
let app: FastifyInstance;

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

class RecordingMailer implements Mailer {
  readonly provider = 'recording';
  readonly sent: MailMessage[] = [];
  failWith: Error | null = null;

  async send(message: MailMessage): Promise<MailSendResult> {
    if (this.failWith !== null) {
      throw this.failWith;
    }
    this.sent.push(message);
    return { providerMessageId: `rec-${this.sent.length}` };
  }
}

before(async () => {
  app = await buildApp({ config, db, mailer: null, logger: false });
  await app.ready();
});

after(async () => {
  await app.close();
  await db.destroy();
});

beforeEach(async () => {
  await sql`TRUNCATE contact, contact_events, outbox, rate_limit_counter, email_suppression, admin_sessions, admin_users`.execute(db);
});

async function submitOnce(): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/contact',
    headers: { origin: config.siteOrigin, 'content-type': 'application/json' },
    payload: {
      subject: 'service',
      name: 'Sara Ahmed',
      email: 'sara@example.org',
      message: 'The team at the beach bar were excellent all afternoon.',
      answers: {},
      source: 'web',
      formToken: signFormToken(config.formTokenSecret, 'web', Date.now() - 10_000).token,
      website: '',
    },
  });
  assert.equal(response.statusCode, 201);
  return response.json().reference as string;
}

test('the worker delivers queued mail and marks rows processed', async () => {
  const reference = await submitOnce();
  const mailer = new RecordingMailer();
  const worker = new OutboxWorker(db, mailer, config, silentLogger, 'test-worker');

  const result = await worker.runOnce();
  assert.equal(result.claimed, 2);
  assert.equal(result.sent, 2);
  assert.equal(mailer.sent.length, 2);

  const admin = mailer.sent.find((message) => message.to === 'manager@popnsbeach.com');
  assert.ok(admin);
  assert.match(admin.subject, new RegExp(reference));
  assert.match(admin.html, new RegExp(reference));
  assert.equal(admin.replyTo, 'sara@example.org');
  assert.match(admin.messageId ?? '', /^<contact-FB-/);

  const receipt = mailer.sent.find((message) => message.to === 'sara@example.org');
  assert.ok(receipt);
  assert.equal(receipt.subject, 'We received your message');
  assert.equal(receipt.text.includes(reference), false);
  assert.equal(receipt.html.includes(reference), false);

  const rows = await db.selectFrom('outbox').selectAll().execute();
  assert.equal(rows.every((row) => row.processed_at !== null), true);
  assert.equal(rows.every((row) => row.provider_message_id !== null), true);
});

test('a retryable failure schedules a backoff instead of dropping the row', async () => {
  await submitOnce();
  const mailer = new RecordingMailer();
  mailer.failWith = new RetryableMailError('provider unavailable');
  const worker = new OutboxWorker(db, mailer, config, silentLogger, 'test-worker');

  const result = await worker.runOnce();
  assert.equal(result.retried, 2);
  assert.equal(result.sent, 0);

  const rows = await db.selectFrom('outbox').selectAll().execute();
  assert.equal(rows.every((row) => row.processed_at === null), true);
  assert.equal(rows.every((row) => row.attempts === 1), true);
  assert.equal(rows.every((row) => row.locked_at === null), true);
  assert.equal(rows.every((row) => row.last_error === 'provider unavailable'), true);
});

test('a terminal failure stops retrying the row', async () => {
  await submitOnce();
  const mailer = new RecordingMailer();
  mailer.failWith = new TerminalMailError('address rejected');
  const worker = new OutboxWorker(db, mailer, config, silentLogger, 'test-worker');

  const result = await worker.runOnce();
  assert.equal(result.failed, 2);

  const rows = await db.selectFrom('outbox').selectAll().execute();
  assert.equal(rows.every((row) => row.processed_at === null), true);
  assert.equal(rows.every((row) => row.last_error === 'address rejected'), true);

  const second = await worker.runOnce();
  assert.equal(second.claimed, 0);
});

test('admin session, inbox, status change, export and stats work end to end', async () => {
  const reference = await submitOnce();

  const argon2 = (await import('argon2')).default;
  const passwordHash = await argon2.hash('correct horse battery staple', {
    type: argon2.argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  });
  await db
    .insertInto('admin_users')
    .values({ email: 'manager@popnsbeach.com', password_hash: passwordHash })
    .execute();

  const badLogin = await app.inject({
    method: 'POST',
    url: '/api/admin/session',
    headers: { origin: config.siteOrigin, 'content-type': 'application/json' },
    payload: { email: 'manager@popnsbeach.com', password: 'wrong password' },
  });
  assert.equal(badLogin.statusCode, 401);

  const login = await app.inject({
    method: 'POST',
    url: '/api/admin/session',
    headers: { origin: config.siteOrigin, 'content-type': 'application/json' },
    payload: { email: 'manager@popnsbeach.com', password: 'correct horse battery staple' },
  });
  assert.equal(login.statusCode, 200);
  const cookie = login.cookies[0];
  assert.ok(cookie);
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.sameSite, 'Strict');
  const cookieHeader = `${cookie.name}=${cookie.value}`;

  const unauthorizedList = await app.inject({ method: 'GET', url: '/api/admin/contact' });
  assert.equal(unauthorizedList.statusCode, 401);

  const list = await app.inject({
    method: 'GET',
    url: '/api/admin/contact?status=new',
    headers: { cookie: cookieHeader },
  });
  assert.equal(list.statusCode, 200);
  const listBody = list.json();
  assert.equal(listBody.items.length, 1);
  assert.equal(listBody.items[0].reference, reference);
  assert.equal(listBody.nextCursor, null);

  const id = listBody.items[0].id as string;
  const patch = await app.inject({
    method: 'PATCH',
    url: `/api/admin/contact/${id}`,
    headers: { cookie: cookieHeader, origin: config.siteOrigin, 'content-type': 'application/json' },
    payload: { status: 'resolved', note: 'Called the guest back.' },
  });
  assert.equal(patch.statusCode, 200);
  assert.equal(patch.json().status, 'resolved');

  const events = await db.selectFrom('contact_events').selectAll().orderBy('id').execute();
  assert.equal(events.length, 2);
  assert.equal(events[1]?.from_status, 'new');
  assert.equal(events[1]?.to_status, 'resolved');
  assert.equal(events[1]?.actor, 'manager@popnsbeach.com');

  const csv = await app.inject({
    method: 'GET',
    url: '/api/admin/contact.csv',
    headers: { cookie: cookieHeader },
  });
  assert.equal(csv.statusCode, 200);
  assert.match(csv.headers['content-type'] as string, /text\/csv/);
  assert.match(csv.body, /^reference,created_at,status,subject,name,email/m);
  assert.match(csv.body, new RegExp(reference));

  const stats = await app.inject({
    method: 'GET',
    url: '/api/admin/stats',
    headers: { cookie: cookieHeader },
  });
  assert.equal(stats.statusCode, 200);
  const statsBody = stats.json();
  assert.equal(statsBody.byStatus.resolved, 1);
  assert.equal(statsBody.volume.last7, 1);

  const logout = await app.inject({
    method: 'DELETE',
    url: '/api/admin/session',
    headers: { cookie: cookieHeader, origin: config.siteOrigin },
  });
  assert.equal(logout.statusCode, 204);

  const afterLogout = await app.inject({
    method: 'GET',
    url: '/api/admin/contact',
    headers: { cookie: cookieHeader },
  });
  assert.equal(afterLogout.statusCode, 401);
});

test('admin mutations reject a cross-origin request', async () => {
  const response = await app.inject({
    method: 'PATCH',
    url: '/api/admin/contact/00000000-0000-0000-0000-000000000000',
    headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
    payload: { status: 'resolved' },
  });
  assert.equal(response.statusCode, 403);
});
