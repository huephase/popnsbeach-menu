import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { createDb, createPool } from '../../src/db/pool.js';
import { testConfig, testDatabaseUrl } from '../helpers.js';
import { signFormToken } from '../../src/lib/token.js';

const config = testConfig();
const pool = createPool(testDatabaseUrl(), { max: 4 });
const db = createDb(pool);
let app: FastifyInstance;

before(async () => {
  app = await buildApp({ config, db, mailer: null, logger: false });
  await app.ready();
});

after(async () => {
  await app.close();
  await db.destroy();
});

beforeEach(async () => {
  await sql`TRUNCATE contact, contact_events, outbox, rate_limit_counter, email_suppression`.execute(db);
});

function token(source = 'web'): string {
  return signFormToken(config.formTokenSecret, source, Date.now() - 10_000).token;
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    subject: 'general-feedback',
    name: 'Sara Ahmed',
    email: 'sara@example.com',
    phone: null,
    phoneCountry: null,
    message: 'We waited about 20 minutes for two coffees at 11am.',
    answers: {},
    source: 'web',
    formToken: token(),
    website: '',
    ...overrides,
  };
}

async function submit(body: Record<string, unknown>, origin = config.siteOrigin) {
  return app.inject({
    method: 'POST',
    url: '/api/contact',
    headers: { origin, 'content-type': 'application/json' },
    payload: body,
  });
}

test('catalog endpoints serve seeded subjects, fields and countries', async () => {
  const subjects = await app.inject({ method: 'GET', url: '/api/contact/subjects' });
  assert.equal(subjects.statusCode, 200);
  const subjectBody = subjects.json();
  assert.equal(subjectBody.subjects.length, 5);
  const generalFeedback = subjectBody.subjects.find(
    (entry: { slug: string }) => entry.slug === 'general-feedback',
  );
  assert.ok(generalFeedback);
  assert.deepEqual(
    generalFeedback.fields.map((field: { key: string }) => field.key),
    ['name', 'email', 'phone', 'message'],
  );
  assert.equal(generalFeedback.fields[0].autocomplete, 'name');

  const etag = subjects.headers.etag;
  assert.ok(typeof etag === 'string');
  const cached = await app.inject({
    method: 'GET',
    url: '/api/contact/subjects',
    headers: { 'if-none-match': etag as string },
  });
  assert.equal(cached.statusCode, 304);

  const countries = await app.inject({ method: 'GET', url: '/api/contact/countries' });
  const countryBody = countries.json();
  assert.equal(countryBody.countries.length, 245);
  const uae = countryBody.countries.find((entry: { iso2: string }) => entry.iso2 === 'AE');
  assert.equal(uae.dialCode, '971');
  assert.equal(uae.shortName, 'UAE');
  assert.deepEqual(uae.mobilePrefixes, ['050', '052', '053', '054', '055', '056', '058']);

  const uk = countryBody.countries.find((entry: { iso2: string }) => entry.iso2 === 'GB');
  assert.equal(uk.shortName, 'UK');
  const usa = countryBody.countries.find((entry: { iso2: string }) => entry.iso2 === 'US');
  assert.equal(usa.shortName, 'USA');
  const france = countryBody.countries.find((entry: { iso2: string }) => entry.iso2 === 'FR');
  assert.equal(france.shortName, null);
});

test('a valid submission is stored, queued and referenced', async () => {
  const response = await submit(payload());
  assert.equal(response.statusCode, 201);
  const body = response.json();
  assert.match(body.reference, /^FB-[0-9A-HJKMNP-TV-Z]{6}$/);
  assert.equal(body.status, 'new');

  const row = await db
    .selectFrom('contact')
    .selectAll()
    .where('reference', '=', body.reference)
    .executeTakeFirstOrThrow();
  assert.equal(row.email, 'sara@example.com');
  assert.equal(row.consent_privacy, true);
  assert.ok(row.ip_hash !== null);

  const events = await db.selectFrom('contact_events').selectAll().execute();
  assert.equal(events.length, 1);
  assert.equal(events[0]?.action, 'submitted');

  const outbox = await db.selectFrom('outbox').selectAll().execute();
  assert.equal(outbox.length, 0);
});

test('mail-enabled submissions queue an admin notification and a receipt', async () => {
  const mailApp = await buildApp({
    config: testConfig({ MAIL_ENABLED: 'true', MAIL_PROVIDER: 'smtp' }),
    db,
    mailer: null,
    logger: false,
  });
  await mailApp.ready();

  const response = await mailApp.inject({
    method: 'POST',
    url: '/api/contact',
    headers: { origin: config.siteOrigin, 'content-type': 'application/json' },
    payload: payload({ email: 'guest@example.org' }),
  });
  assert.equal(response.statusCode, 201);

  const outbox = await db.selectFrom('outbox').selectAll().orderBy('id').execute();
  assert.equal(outbox.length, 2);
  assert.deepEqual(
    outbox.map((entry) => entry.recipient).sort(),
    ['guest@example.org', 'manager@popnsbeach.com'],
  );
  assert.deepEqual(
    outbox.map((entry) => entry.topic),
    ['email', 'email'],
  );
  assert.equal(outbox[0]?.processed_at, null);

  await mailApp.close();
});

test('a repeated message inside the window returns the original reference', async () => {
  const first = await submit(payload());
  assert.equal(first.statusCode, 201);
  const second = await submit(payload());
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().reference, first.json().reference);

  const count = await db.selectFrom('contact').select((expression) => expression.fn.countAll<string>().as('count')).executeTakeFirstOrThrow();
  assert.equal(Number(count.count), 1);
});

test('the honeypot accepts silently without storing anything', async () => {
  const response = await submit(payload({ website: 'http://spam.example' }));
  assert.equal(response.statusCode, 201);
  assert.match(response.json().reference, /^FB-/);

  const count = await db.selectFrom('contact').select((expression) => expression.fn.countAll<string>().as('count')).executeTakeFirstOrThrow();
  assert.equal(Number(count.count), 0);
});

test('field errors are returned per field', async () => {
  const response = await submit(payload({ email: 'a@@b.com', name: 'Sara123', message: 'short' }));
  assert.equal(response.statusCode, 422);
  const body = response.json();
  assert.equal(body.error.code, 'VALIDATION_FAILED');
  assert.ok(body.error.fields.email);
  assert.ok(body.error.fields.name);
  assert.ok(body.error.fields.message);
});

test('unknown fields and unknown subjects are rejected', async () => {
  const unknownField = await submit(payload({ answers: { not_a_field: 'x' } }));
  assert.equal(unknownField.statusCode, 422);
  assert.ok(unknownField.json().error.fields.not_a_field);

  const unknownSubject = await submit(payload({ subject: 'nope' }));
  assert.equal(unknownSubject.statusCode, 422);
  assert.ok(unknownSubject.json().error.fields.subject);
});

test('a cross-origin submission is refused', async () => {
  const response = await submit(payload(), 'https://evil.example');
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error.code, 'ORIGIN_REJECTED');
});

test('a tampered form token is refused', async () => {
  const response = await submit(payload({ formToken: 'tampered.token' }));
  assert.equal(response.statusCode, 422);
  assert.equal(response.json().error.code, 'FORM_TOKEN_INVALID');
});

test('a submission faster than the minimum age is refused', async () => {
  const fresh = signFormToken(config.formTokenSecret, 'web').token;
  const response = await submit(payload({ formToken: fresh }));
  assert.equal(response.statusCode, 422);
  assert.equal(response.json().error.code, 'FORM_TOKEN_INVALID');
});

test('the per-IP minute budget returns 429 with Retry-After', async () => {
  const statuses: number[] = [];
  for (let index = 0; index < 4; index += 1) {
    const response = await submit(
      payload({
        message: `Message number ${index} about the wait for coffee.`,
        email: `guest${index}@example.com`,
      }),
    );
    statuses.push(response.statusCode);
    if (response.statusCode === 429) {
      assert.ok(response.headers['retry-after']);
      assert.equal(response.json().error.code, 'RATE_LIMITED');
    }
  }
  assert.deepEqual(statuses.slice(0, 3), [201, 201, 201]);
  assert.equal(statuses[3], 429);
});

test('a UAE phone number is normalised to E.164', async () => {
  const response = await submit(
    payload({ phone: '0501234567', phoneCountry: 'AE' }),
  );
  assert.equal(response.statusCode, 201);
  const row = await db
    .selectFrom('contact')
    .select(['phone', 'phone_country'])
    .where('reference', '=', response.json().reference)
    .executeTakeFirstOrThrow();
  assert.equal(row.phone, '971501234567');
  assert.equal(row.phone_country, 'AE');
});

test('a bad UAE phone number is rejected', async () => {
  const response = await submit(payload({ phone: '0201234567', phoneCountry: 'AE' }));
  assert.equal(response.statusCode, 422);
  assert.ok(response.json().error.fields.phone);
});

test('spam is quarantined and produces no outbox rows', async () => {
  const response = await submit(
    payload({
      email: 'junk@mailinator.com',
      name: 'buy now',
      message: 'casino bonus https://a.example https://b.example https://c.example',
    }),
  );
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().status, 'spam');

  const outbox = await db.selectFrom('outbox').selectAll().execute();
  assert.equal(outbox.length, 0);
});

test('health and readiness report the database state', async () => {
  const health = await app.inject({ method: 'GET', url: '/healthz' });
  assert.equal(health.statusCode, 200);
  const ready = await app.inject({ method: 'GET', url: '/readyz' });
  assert.equal(ready.statusCode, 200);
  assert.equal(ready.json().status, 'ready');
});

test('metrics expose counters in Prometheus format', async () => {
  await submit(payload());
  const response = await app.inject({ method: 'GET', url: '/metrics' });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers['content-type'] as string, /text\/plain/);
  assert.match(response.body, /popns_contact_submissions_total/);
  assert.match(response.body, /popns_outbox_pending/);
});

test('the postmark webhook suppresses a hard bounce', async () => {
  const configured = await buildApp({
    config: testConfig({ MAIL_BOUNCE_WEBHOOK_SECRET: 'webhook_secret_value_0123456789' }),
    db,
    mailer: null,
    logger: false,
  });
  await configured.ready();

  const denied = await configured.inject({
    method: 'POST',
    url: '/api/webhooks/postmark',
    headers: { 'content-type': 'application/json' },
    payload: { RecordType: 'Bounce', Type: 'HardBounce', Email: 'sara@example.com' },
  });
  assert.equal(denied.statusCode, 401);

  const accepted = await configured.inject({
    method: 'POST',
    url: '/api/webhooks/postmark',
    headers: {
      'content-type': 'application/json',
      'x-popns-webhook-secret': 'webhook_secret_value_0123456789',
    },
    payload: { RecordType: 'Bounce', Type: 'HardBounce', Email: 'Sara@Example.com' },
  });
  assert.equal(accepted.statusCode, 200);

  const row = await db
    .selectFrom('email_suppression')
    .selectAll()
    .where('email', '=', 'sara@example.com')
    .executeTakeFirstOrThrow();
  assert.equal(row.reason, 'hard_bounce');

  await configured.close();
});
