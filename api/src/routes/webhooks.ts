import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { AppError, unavailable } from '../lib/errors.js';
import { safeEqual } from '../lib/hash.js';
import type { SuppressionReason } from '../db/types.js';

interface PostmarkWebhook {
  RecordType?: string;
  Type?: string;
  Email?: string;
  Description?: string;
  ID?: string | number;
}

function reasonFor(payload: PostmarkWebhook): SuppressionReason | null {
  if (payload.RecordType === 'SpamComplaint') {
    return 'complaint';
  }
  if (payload.RecordType === 'Bounce' && payload.Type === 'HardBounce') {
    return 'hard_bounce';
  }
  return null;
}

export async function registerWebhookRoutes(
  app: FastifyInstance,
  context: AppContext,
): Promise<void> {
  app.post('/api/webhooks/postmark', async (request, reply) => {
    const secret = context.config.mail.bounceWebhookSecret;
    if (secret === undefined) {
      throw unavailable('Webhooks are not configured.');
    }

    const provided = request.headers['x-popns-webhook-secret'];
    if (typeof provided !== 'string' || provided.length === 0) {
      throw new AppError(401, 'UNAUTHORIZED', 'Missing webhook secret.');
    }
    if (!safeEqual(Buffer.from(provided), Buffer.from(secret))) {
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid webhook secret.');
    }

    const payload = request.body as PostmarkWebhook | null;
    if (typeof payload !== 'object' || payload === null) {
      throw new AppError(400, 'BAD_REQUEST', 'Malformed webhook payload.');
    }

    const reason = reasonFor(payload);
    const email = typeof payload.Email === 'string' ? payload.Email.trim().toLowerCase() : '';

    if (reason === null || email.length === 0) {
      return reply.send({ ok: true, ignored: true });
    }

    await context.db
      .insertInto('email_suppression')
      .values({
        email,
        reason,
        detail: typeof payload.Description === 'string' ? payload.Description.slice(0, 500) : null,
      })
      .onConflict((conflict) =>
        conflict.column('email').doUpdateSet({
          reason,
          detail: typeof payload.Description === 'string' ? payload.Description.slice(0, 500) : null,
        }),
      )
      .execute();

    request.log.info({ reason }, 'email suppressed from provider webhook');
    return reply.send({ ok: true });
  });
}
