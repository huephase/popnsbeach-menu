import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import type { Database } from '../db/types.js';
import { AppError, formTokenInvalid, rateLimited, unavailable, validationFailed } from '../lib/errors.js';
import { assertSameOrigin, clientIp, deriveLocale } from '../lib/http.js';
import { ipHash } from '../lib/hash.js';
import { consume } from '../lib/rate-limit.js';
import { generateReference } from '../lib/reference.js';
import { verifyFormToken } from '../lib/token.js';
import { verifyTurnstile } from '../lib/turnstile.js';
import { metrics } from '../lib/metrics.js';
import { dedupeHash } from '../lib/dedupe.js';
import { triage } from '../lib/triage-log.js';
import { enqueueOutbox } from '../outbox/enqueue.js';
import type { OutboxInsert } from '../outbox/enqueue.js';
import { scoreSpam, statusForScore } from '../spam/score.js';
import { validateSubmission } from '../validation/contact.js';
import type {
  ContactPayload,
  FieldDefinition,
  FieldOption,
  ValidatedContact,
} from '../validation/contact.js';
import { formatNational } from '../validation/phone.js';

const PayloadSchema = z.looseObject({
  subject: z.string().min(1).max(64),
  name: z.string().max(200).optional(),
  email: z.string().max(320).optional(),
  phone: z.string().max(40).nullish(),
  phoneCountry: z.string().max(2).nullish(),
  message: z.string().max(60000).optional(),
  answers: z.record(z.string(), z.unknown()).optional(),
  source: z.string().max(32).optional(),
  formToken: z.string().min(1).max(4096),
  website: z.string().max(200).optional(),
  turnstileToken: z.string().max(4096).optional(),
});

const SOURCE_PATTERN = /^[a-z0-9_-]{1,32}$/;

const DUBAI_FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Dubai',
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function formatDubaiTime(date: Date): string {
  return `${DUBAI_FORMAT.format(date)} (Gulf Standard Time)`;
}

function parseOptions(value: unknown): FieldOption[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const options: FieldOption[] = [];
  for (const entry of value) {
    if (
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as { value?: unknown }).value === 'string'
    ) {
      const label = (entry as { label?: unknown }).label;
      options.push({
        value: (entry as { value: string }).value,
        label: typeof label === 'string' ? label : (entry as { value: string }).value,
      });
    }
  }
  return options.length > 0 ? options : null;
}

async function loadFieldDefinitions(
  db: Kysely<Database>,
  subjectId: number,
): Promise<FieldDefinition[]> {
  const rows = await db
    .selectFrom('contact_fields')
    .selectAll()
    .where('subject_id', '=', subjectId)
    .where('is_active', '=', true)
    .orderBy('sort_order')
    .orderBy('id')
    .execute();

  return rows.map((row) => ({
    fieldKey: row.field_key,
    label: row.label,
    type: row.type,
    isRequired: row.is_required,
    minLength: row.min_length,
    maxLength: row.max_length,
    options: parseOptions(row.options),
  }));
}

async function loadMobilePrefixes(db: Kysely<Database>, iso2: string): Promise<string[]> {
  if (!/^[A-Z]{2}$/.test(iso2)) {
    return [];
  }
  const row = await db
    .selectFrom('contact_countries')
    .select(['mobile_prefixes'])
    .where('iso2', '=', iso2)
    .where('is_active', '=', true)
    .executeTakeFirst();
  return row?.mobile_prefixes ?? [];
}

async function countRecentSpam(db: Kysely<Database>, hash: Buffer): Promise<number> {
  const result = await sql<{ count: string }>`
    SELECT count(*)::text AS count
    FROM contact
    WHERE ip_hash = ${hash}
      AND status = 'spam'
      AND created_at > now() - interval '24 hours'
  `.execute(db);
  return Number(result.rows[0]?.count ?? '0');
}

interface SubmitOutcome {
  statusCode: number;
  body: { reference: string; status: string };
}

interface InsertInput {
  subjectId: number;
  values: ValidatedContact;
  source: string;
  locale: string;
  ipHashValue: Buffer;
  userAgent: string | null;
  spamScore: number;
  spamReasons: string[];
  status: 'new' | 'spam';
  dedupe: Buffer;
  buildOutbox: (contact: { id: string; reference: string; createdAt: Date }) => OutboxInsert[];
}

async function insertContact(
  db: Kysely<Database>,
  input: InsertInput,
): Promise<SubmitOutcome> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const reference = generateReference();
    try {
      const result = await db.transaction().execute(async (trx) => {
        const inserted = await trx
          .insertInto('contact')
          .values({
            reference,
            subject_id: input.subjectId,
            name: input.values.name,
            email: input.values.email,
            phone: input.values.phone,
            phone_country: input.values.phoneCountry,
            message: input.values.message,
            answers: input.values.answers,
            source: input.source,
            locale: input.locale,
            spam_score: input.spamScore,
            spam_reasons: input.spamReasons,
            status: input.status,
            dedupe_hash: input.dedupe,
            ip_hash: input.ipHashValue,
            user_agent: input.userAgent,
          })
          .onConflict((conflict) =>
            conflict.columns(['dedupe_hash', 'dedupe_bucket']).doNothing(),
          )
          .returning(['id', 'reference', 'status', 'created_at'])
          .executeTakeFirst();

        if (inserted === undefined) {
          const existing = await trx
            .selectFrom('contact')
            .select(['reference', 'status'])
            .where('dedupe_hash', '=', input.dedupe)
            .where(sql<boolean>`dedupe_bucket = (now() AT TIME ZONE 'UTC')::date`)
            .executeTakeFirst();

          if (existing === undefined || existing.status === 'spam') {
            throw new AppError(409, 'DUPLICATE_SUBMISSION', 'This message was already received.');
          }
          return { duplicate: true as const, reference: existing.reference, status: existing.status };
        }

        await trx
          .insertInto('contact_events')
          .values({
            contact_id: inserted.id,
            actor: 'guest',
            action: 'submitted',
            to_status: inserted.status,
          })
          .execute();

        await enqueueOutbox(
          trx,
          input.buildOutbox({
            id: inserted.id,
            reference: inserted.reference,
            createdAt: inserted.created_at,
          }),
        );

        return {
          duplicate: false as const,
          reference: inserted.reference,
          status: inserted.status,
        };
      });

      if (result.duplicate) {
        return { statusCode: 200, body: { reference: result.reference, status: result.status } };
      }
      return { statusCode: 201, body: { reference: result.reference, status: result.status } };
    } catch (error) {
      const code = (error as { code?: string }).code;
      const constraint = (error as { constraint?: string }).constraint;
      if (code === '23505' && constraint === 'contact_reference_key') {
        continue;
      }
      throw error;
    }
  }

  throw unavailable('Could not allocate a reference for this submission.');
}

export async function registerContactRoutes(
  app: FastifyInstance,
  context: AppContext,
): Promise<void> {
  const { config, db } = context;

  app.post(
    '/api/contact',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'no-store');
      assertSameOrigin(request, config.siteOrigin);

      const parsed = PayloadSchema.safeParse(request.body);
      if (!parsed.success) {
        const fields: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          const key = issue.path[0];
          if (typeof key === 'string' && fields[key] === undefined) {
            fields[key] = 'Please check this field.';
          }
        }
        throw validationFailed(
          Object.keys(fields).length > 0 ? fields : { form: 'Please check the form.' },
        );
      }

      const payload = parsed.data as ContactPayload;

      if (typeof payload.website === 'string' && payload.website.trim().length > 0) {
        metrics.submissions.inc({ outcome: 'honeypot' });
        request.log.info({ requestId: request.id }, 'honeypot triggered');
        return reply.status(201).send({ reference: generateReference(), status: 'new' });
      }

      const token = verifyFormToken(config.formTokenSecret, payload.formToken);
      if (!token.ok) {
        throw formTokenInvalid(
          token.reason === 'too_fast'
            ? 'That was quick. Please try sending again.'
            : 'This form has expired. Please reload the page.',
        );
      }

      const ip = clientIp(request);
      const hashedIp = ipHash(ip, config.ipHashSecret);
      const bucket = hashedIp.toString('hex');

      const perMinute = await consume(db, `contact:min:${bucket}`, 60, 3);
      if (!perMinute.allowed) {
        metrics.rateLimited.inc({ bucket: 'contact_minute' });
        throw rateLimited(perMinute.retryAfterSeconds);
      }
      const perHour = await consume(db, `contact:hour:${bucket}`, 3600, 5);
      if (!perHour.allowed) {
        metrics.rateLimited.inc({ bucket: 'contact_hour' });
        throw rateLimited(perHour.retryAfterSeconds);
      }
      const global = await consume(db, 'contact:global', 3600, 200);
      if (!global.allowed) {
        metrics.rateLimited.inc({ bucket: 'contact_global' });
        throw rateLimited(global.retryAfterSeconds);
      }

      const subject = await db
        .selectFrom('contact_subjects')
        .select(['id', 'slug', 'label'])
        .where('slug', '=', payload.subject)
        .where('is_active', '=', true)
        .executeTakeFirst();

      if (subject === undefined) {
        throw validationFailed({ subject: 'Please choose a subject from the list.' });
      }

      const fields = await loadFieldDefinitions(db, subject.id);
      const country = (payload.phoneCountry ?? '').trim().toUpperCase();
      const mobilePrefixes = await loadMobilePrefixes(db, country);

      const validation = validateSubmission(fields, payload, mobilePrefixes);
      if (!validation.ok) {
        throw validationFailed(validation.errors);
      }

      if (config.turnstile.enabled) {
        const secret = config.turnstile.secret;
        if (secret === undefined) {
          throw unavailable('Verification is not configured.');
        }
        const tokenValue = payload.turnstileToken ?? '';
        if (tokenValue.length === 0) {
          throw validationFailed({ form: 'Please complete the verification and try again.' });
        }
        let result;
        try {
          result = await verifyTurnstile(secret, tokenValue, ip);
        } catch {
          throw unavailable('Verification is temporarily unavailable.');
        }
        if (!result.ok) {
          throw validationFailed({ form: 'Please complete the verification and try again.' });
        }
      }

      const ipSpamCount = await countRecentSpam(db, hashedIp);
      const spam = scoreSpam({
        name: validation.values.name,
        email: validation.values.email,
        message: validation.values.message,
        answers: validation.values.answers,
        ipSpamCount,
      });
      const status = statusForScore(spam.score);
      metrics.spamScore.observe({}, spam.score);

      const source =
        typeof payload.source === 'string' && SOURCE_PATTERN.test(payload.source)
          ? payload.source
          : 'web';

      const dedupe = dedupeHash(subject.slug, validation.values.message, validation.values.email);
      const userAgent =
        typeof request.headers['user-agent'] === 'string'
          ? request.headers['user-agent'].slice(0, 512)
          : null;

      const outcome = await insertContact(db, {
        subjectId: subject.id,
        values: validation.values,
        source,
        locale: deriveLocale(request.headers['accept-language']),
        ipHashValue: hashedIp,
        userAgent,
        spamScore: spam.score,
        spamReasons: spam.reasons,
        status,
        dedupe,
        buildOutbox: ({ id, reference, createdAt }) => {
          if (status === 'spam') {
            request.log.info(
              { reference, spamScore: spam.score },
              triage(
                'info',
                'CONTACT',
                `spam submission reference=${reference} — no notification queued`,
              ),
            );
            return [];
          }

          if (!config.mail.enabled) {
            request.log.warn(
              { reference, provider: config.mail.provider },
              triage(
                'critical',
                'CONTACT',
                `MAIL_ENABLED=false — no notification queued for reference=${reference}`,
              ),
            );
            return [];
          }

          const receivedAt = formatDubaiTime(createdAt);
          const phoneDisplay =
            validation.values.phone === null || validation.values.phoneCountry === null
              ? '—'
              : formatNational(validation.values.phone, validation.values.phoneCountry);

          const adminData: Record<string, string> = {
            reference,
            subjectLabel: subject.label,
            name: validation.values.name,
            email: validation.values.email,
            phone: phoneDisplay,
            source,
            receivedAt,
            spamScore: String(spam.score),
            message: validation.values.message,
            adminUrl: `${config.siteOrigin}/admin?contact=${id}`,
            replyTo: validation.values.email,
          };

          const receiptData: Record<string, string> = {
            reference,
            subjectLabel: subject.label,
            name: validation.values.name,
            message: validation.values.message,
            receivedAt,
            privacyUrl: `${config.siteOrigin}/privacy`,
            contactEmail: config.mail.fromEmail,
            logoUrl: `${config.siteOrigin}/assets/imgs/popns_beach_logo_web_1000.png`,
          };

          const rows: OutboxInsert[] = config.adminNotificationEmails.map(
            (recipient, index) => ({
              dedupeKey: `contact:${id}:admin:${index}`,
              topic: 'email',
              provider: config.mail.provider,
              recipient,
              payload: { kind: 'admin-notification', data: adminData },
            }),
          );

          rows.push({
            dedupeKey: `contact:${id}:receipt`,
            topic: 'email',
            provider: config.mail.provider,
            recipient: validation.values.email,
            payload: { kind: 'guest-receipt', data: receiptData },
          });

          if (config.slackWebhookUrl !== undefined) {
            rows.push({
              dedupeKey: `contact:${id}:slack`,
              topic: 'slack',
              provider: 'slack',
              recipient: 'slack',
              payload: { text: `New contact ${reference} — ${subject.label}` },
            });
          }

          request.log.info(
            { reference, rows: rows.length, provider: config.mail.provider },
            triage(
              'success',
              'CONTACT',
              `queued ${rows.length} outbox row(s) for reference=${reference} provider=${config.mail.provider}`,
            ),
          );

          return rows;
        },
      });

      metrics.submissions.inc({
        outcome: outcome.statusCode === 201 ? (status === 'spam' ? 'spam' : 'accepted') : 'duplicate',
      });

      return reply.status(outcome.statusCode).send(outcome.body);
    },
  );
}
