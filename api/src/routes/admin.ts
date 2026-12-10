import argon2 from 'argon2';
import { verifySync } from 'otplib';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import type { ContactStatus, Database } from '../db/types.js';
import { AppError, rateLimited, unauthorized, validationFailed } from '../lib/errors.js';
import { assertSameOrigin, clientIp } from '../lib/http.js';
import { ipHash, randomToken, sha256 } from '../lib/hash.js';
import { consume } from '../lib/rate-limit.js';
import { metrics } from '../lib/metrics.js';

const COOKIE_NAME = 'popns_admin';
const ABSOLUTE_SESSION_MS = 8 * 60 * 60 * 1000;

const STATUSES = ['new', 'triaged', 'in_progress', 'resolved', 'archived', 'spam'] as const;

const LoginSchema = z.object({
  email: z.string().min(3).max(254),
  password: z.string().min(1).max(200),
  totp: z.string().max(10).optional(),
});

const ListQuerySchema = z.object({
  status: z.enum(STATUSES).optional(),
  subject: z.string().max(64).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  q: z.string().max(120).optional(),
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const PatchSchema = z.object({
  status: z.enum(STATUSES),
  note: z.string().max(2000).optional(),
});

interface AdminSession {
  sessionId: Buffer;
  userId: string;
  email: string;
}

function sessionHash(token: string): Buffer {
  return sha256(token);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ t: createdAt.toISOString(), i: id }), 'utf8').toString(
    'base64url',
  );
}

function decodeCursor(cursor: string): { createdAt: string; id: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      t?: unknown;
      i?: unknown;
    };
    if (typeof parsed.t !== 'string' || typeof parsed.i !== 'string') {
      return null;
    }
    if (Number.isNaN(new Date(parsed.t).getTime())) {
      return null;
    }
    if (!/^[0-9a-f-]{36}$/i.test(parsed.i)) {
      return null;
    }
    return { createdAt: parsed.t, id: parsed.i };
  } catch {
    return null;
  }
}

async function loadSession(
  db: Kysely<Database>,
  token: string,
): Promise<AdminSession | null> {
  const hash = sessionHash(token);
  const row = await db
    .selectFrom('admin_sessions as s')
    .innerJoin('admin_users as u', 'u.id', 's.admin_user_id')
    .select([
      's.id as session_id',
      's.expires_at',
      's.created_at',
      'u.id as user_id',
      'u.email',
      'u.is_active',
    ])
    .where('s.id', '=', hash)
    .executeTakeFirst();

  if (row === undefined || !row.is_active) {
    return null;
  }
  if (row.expires_at.getTime() <= Date.now()) {
    await db.deleteFrom('admin_sessions').where('id', '=', hash).execute();
    return null;
  }

  await db
    .updateTable('admin_sessions')
    .set({
      expires_at: sql<Date>`LEAST(${row.created_at}::timestamptz + interval '8 hours', now() + interval '30 minutes')`,
    })
    .where('id', '=', hash)
    .execute();

  return { sessionId: hash, userId: row.user_id, email: row.email };
}

async function requireAdmin(
  db: Kysely<Database>,
  request: FastifyRequest,
): Promise<AdminSession> {
  const token = request.cookies[COOKIE_NAME];
  if (typeof token !== 'string' || token.length === 0) {
    throw unauthorized();
  }
  const session = await loadSession(db, token);
  if (session === null) {
    throw unauthorized('Your session has expired. Please sign in again.');
  }
  return session;
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export async function registerAdminRoutes(
  app: FastifyInstance,
  context: AppContext,
): Promise<void> {
  const { db, config } = context;
  const production = config.nodeEnv === 'production';

  app.post('/api/admin/session', async (request, reply) => {
    assertSameOrigin(request, config.siteOrigin);
    const parsed = LoginSchema.safeParse(request.body);
    if (!parsed.success) {
      throw validationFailed({ form: 'Enter your email and password.' });
    }

    const ip = clientIp(request);
    const hashedIp = ipHash(ip, config.ipHashSecret);
    const ipBucket = hashedIp.toString('hex');
    const accountBucket = parsed.data.email.trim().toLowerCase();

    const ipLimit = await consume(db, `admin:login:ip:${ipBucket}`, 900, 5);
    if (!ipLimit.allowed) {
      metrics.rateLimited.inc({ bucket: 'admin_login_ip' });
      throw rateLimited(ipLimit.retryAfterSeconds);
    }
    const accountLimit = await consume(db, `admin:login:acct:${accountBucket}`, 900, 5);
    if (!accountLimit.allowed) {
      metrics.rateLimited.inc({ bucket: 'admin_login_account' });
      throw rateLimited(accountLimit.retryAfterSeconds);
    }

    const user = await db
      .selectFrom('admin_users')
      .selectAll()
      .where('email', '=', accountBucket)
      .where('is_active', '=', true)
      .executeTakeFirst();

    const invalid = new AppError(401, 'UNAUTHORIZED', 'Email or password is incorrect.');
    if (user === undefined) {
      throw invalid;
    }

    const passwordOk = await argon2.verify(user.password_hash, parsed.data.password).catch(() => false);
    if (!passwordOk) {
      throw invalid;
    }

    if (user.totp_secret !== null) {
      const token = parsed.data.totp ?? '';
      if (token.length === 0) {
        throw validationFailed({ totp: 'Enter the 6-digit code from your authenticator app.' });
      }
      if (!verifySync({ token, secret: user.totp_secret, epochTolerance: 30 }).valid) {
        throw validationFailed({ totp: 'That code is not valid.' });
      }
    }

    const token = randomToken(32).toString('base64url');
    const expiresAt = new Date(Date.now() + ABSOLUTE_SESSION_MS);
    await db
      .insertInto('admin_sessions')
      .values({
        id: sessionHash(token),
        admin_user_id: user.id,
        expires_at: expiresAt,
        ip_hash: hashedIp,
        user_agent:
          typeof request.headers['user-agent'] === 'string'
            ? request.headers['user-agent'].slice(0, 512)
            : null,
      })
      .execute();

    await db
      .updateTable('admin_users')
      .set({ last_login_at: new Date() })
      .where('id', '=', user.id)
      .execute();

    reply.setCookie(COOKIE_NAME, token, {
      httpOnly: true,
      secure: production,
      sameSite: 'strict',
      path: '/',
      maxAge: Math.floor(ABSOLUTE_SESSION_MS / 1000),
    });

    return reply.send({ email: user.email });
  });

  app.delete('/api/admin/session', async (request, reply) => {
    assertSameOrigin(request, config.siteOrigin);
    const token = request.cookies[COOKIE_NAME];
    if (typeof token === 'string' && token.length > 0) {
      await db.deleteFrom('admin_sessions').where('id', '=', sessionHash(token)).execute();
    }
    reply.clearCookie(COOKIE_NAME, { path: '/' });
    return reply.status(204).send();
  });

  app.get('/api/admin/contact', async (request, reply) => {
    await requireAdmin(db, request);
    const parsed = ListQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw validationFailed({ form: 'Invalid filter.' });
    }
    const query = parsed.data;

    let builder = db
      .selectFrom('contact as c')
      .innerJoin('contact_subjects as s', 's.id', 'c.subject_id')
      .select([
        'c.id',
        'c.reference',
        'c.name',
        'c.email',
        'c.phone',
        'c.phone_country',
        'c.message',
        'c.answers',
        'c.source',
        'c.status',
        'c.spam_score',
        'c.spam_reasons',
        'c.created_at',
        's.slug as subject_slug',
        's.label as subject_label',
      ])
      .orderBy('c.created_at', 'desc')
      .orderBy('c.id', 'desc')
      .limit(query.limit + 1);

    if (query.status !== undefined) {
      builder = builder.where('c.status', '=', query.status);
    }
    if (query.subject !== undefined) {
      builder = builder.where('s.slug', '=', query.subject);
    }
    if (query.from !== undefined) {
      builder = builder.where(sql<boolean>`c.created_at >= ${query.from}::date`);
    }
    if (query.to !== undefined) {
      builder = builder.where(sql<boolean>`c.created_at < (${query.to}::date + interval '1 day')`);
    }
    if (query.q !== undefined && query.q.trim().length > 0) {
      const pattern = `%${escapeLike(query.q.trim())}%`;
      builder = builder.where((expression) =>
        expression.or([
          expression('c.name', 'ilike', pattern),
          expression('c.email', 'ilike', pattern),
          expression('c.message', 'ilike', pattern),
          expression('c.reference', 'ilike', pattern),
        ]),
      );
    }
    if (query.cursor !== undefined) {
      const cursor = decodeCursor(query.cursor);
      if (cursor === null) {
        throw validationFailed({ cursor: 'Invalid cursor.' });
      }
      builder = builder.where(
        sql<boolean>`(c.created_at, c.id) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
      );
    }

    const rows = await builder.execute();
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page[page.length - 1];

    return reply.header('Cache-Control', 'no-store').send({
      items: page.map((row) => ({
        id: row.id,
        reference: row.reference,
        subject: { slug: row.subject_slug, label: row.subject_label },
        name: row.name,
        email: row.email,
        phone: row.phone,
        phoneCountry: row.phone_country,
        message: row.message,
        answers: row.answers,
        source: row.source,
        status: row.status,
        spamScore: row.spam_score,
        spamReasons: row.spam_reasons,
        createdAt: row.created_at,
      })),
      nextCursor:
        hasMore && last !== undefined ? encodeCursor(last.created_at, last.id) : null,
    });
  });

  app.patch('/api/admin/contact/:id', async (request, reply) => {
    assertSameOrigin(request, config.siteOrigin);
    const session = await requireAdmin(db, request);
    const id = (request.params as { id?: string }).id ?? '';
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      throw validationFailed({ id: 'Unknown record.' });
    }
    const parsed = PatchSchema.safeParse(request.body);
    if (!parsed.success) {
      throw validationFailed({ status: 'Choose a valid status.' });
    }

    const updated = await db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom('contact')
        .select(['id', 'status'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();

      if (current === undefined) {
        throw new AppError(404, 'NOT_FOUND', 'Record not found.');
      }

      await trx
        .updateTable('contact')
        .set({ status: parsed.data.status, updated_at: new Date() })
        .where('id', '=', id)
        .execute();

      await trx
        .insertInto('contact_events')
        .values({
          contact_id: id,
          actor: session.email,
          action: 'status_changed',
          from_status: current.status,
          to_status: parsed.data.status,
          note: parsed.data.note ?? null,
        })
        .execute();

      return { id, status: parsed.data.status as ContactStatus };
    });

    return reply.header('Cache-Control', 'no-store').send(updated);
  });

  app.get('/api/admin/contact.csv', async (request, reply) => {
    await requireAdmin(db, request);
    const parsed = ListQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw validationFailed({ form: 'Invalid filter.' });
    }
    const query = parsed.data;

    let builder = db
      .selectFrom('contact as c')
      .innerJoin('contact_subjects as s', 's.id', 'c.subject_id')
      .select([
        'c.reference',
        'c.created_at',
        'c.status',
        's.label as subject_label',
        'c.name',
        'c.email',
        'c.phone',
        'c.phone_country',
        'c.message',
        'c.source',
        'c.spam_score',
      ])
      .orderBy('c.created_at', 'desc')
      .limit(5000);

    if (query.status !== undefined) {
      builder = builder.where('c.status', '=', query.status);
    }
    if (query.subject !== undefined) {
      builder = builder.where('s.slug', '=', query.subject);
    }
    if (query.from !== undefined) {
      builder = builder.where(sql<boolean>`c.created_at >= ${query.from}::date`);
    }
    if (query.to !== undefined) {
      builder = builder.where(sql<boolean>`c.created_at < (${query.to}::date + interval '1 day')`);
    }

    const rows = await builder.execute();
    const header = [
      'reference',
      'created_at',
      'status',
      'subject',
      'name',
      'email',
      'phone',
      'phone_country',
      'message',
      'source',
      'spam_score',
    ];
    const lines = [header.join(',')];
    for (const row of rows) {
      lines.push(
        [
          row.reference,
          row.created_at.toISOString(),
          row.status,
          row.subject_label,
          row.name,
          row.email,
          row.phone,
          row.phone_country,
          row.message,
          row.source,
          row.spam_score,
        ]
          .map(csvCell)
          .join(','),
      );
    }

    request.log.info({ rows: rows.length }, 'admin csv export');
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="popns-contact.csv"')
      .header('Cache-Control', 'no-store')
      .send(`${lines.join('\r\n')}\r\n`);
  });

  app.get('/api/admin/stats', async (request, reply) => {
    await requireAdmin(db, request);

    const byStatus = await db
      .selectFrom('contact')
      .select((expression) => ['status', expression.fn.countAll<string>().as('count')])
      .groupBy('status')
      .execute();

    const bySubject = await db
      .selectFrom('contact as c')
      .innerJoin('contact_subjects as s', 's.id', 'c.subject_id')
      .select((expression) => [
        's.slug as slug',
        's.label as label',
        expression.fn.countAll<string>().as('count'),
      ])
      .groupBy(['s.slug', 's.label'])
      .orderBy('count', 'desc')
      .execute();

    const volume = await sql<{ last_7: string; last_30: string; last_90: string }>`
      SELECT
        count(*) FILTER (WHERE created_at > now() - interval '7 days')::text AS last_7,
        count(*) FILTER (WHERE created_at > now() - interval '30 days')::text AS last_30,
        count(*) FILTER (WHERE created_at > now() - interval '90 days')::text AS last_90
      FROM contact
    `.execute(db);

    const fieldUsage = await sql<{ slug: string; field_key: string; count: string }>`
      SELECT s.slug AS slug, keys.field_key AS field_key, count(*)::text AS count
      FROM contact c
      JOIN contact_subjects s ON s.id = c.subject_id
      CROSS JOIN LATERAL jsonb_object_keys(c.answers) AS keys(field_key)
      GROUP BY s.slug, keys.field_key
      ORDER BY count(*) DESC
    `.execute(db);

    return reply.header('Cache-Control', 'no-store').send({
      byStatus: Object.fromEntries(byStatus.map((row) => [row.status, Number(row.count)])),
      bySubject: bySubject.map((row) => ({
        slug: row.slug,
        label: row.label,
        count: Number(row.count),
      })),
      volume: {
        last7: Number(volume.rows[0]?.last_7 ?? '0'),
        last30: Number(volume.rows[0]?.last_30 ?? '0'),
        last90: Number(volume.rows[0]?.last_90 ?? '0'),
      },
      fieldUsage: fieldUsage.rows.map((row) => ({
        subject: row.slug,
        field: row.field_key,
        count: Number(row.count),
      })),
    });
  });
}
