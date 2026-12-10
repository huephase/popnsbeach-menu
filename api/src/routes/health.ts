import { sql } from 'kysely';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import { pingDatabase } from '../db/pool.js';
import { metrics, renderMetrics } from '../lib/metrics.js';

export async function registerHealthRoutes(
  app: FastifyInstance,
  context: AppContext,
): Promise<void> {
  const liveness = async (): Promise<{ status: string }> => ({ status: 'ok' });

  const readiness = async (
    _request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply> => {
    const ready = await pingDatabase(context.db, 500);
    metrics.dbReady.set({}, ready ? 1 : 0);
    return reply.status(ready ? 200 : 503).send({ status: ready ? 'ready' : 'not_ready' });
  };

  for (const path of ['/healthz', '/api/healthz']) {
    app.get(path, { config: { rateLimit: false } }, liveness);
  }

  for (const path of ['/readyz', '/api/readyz']) {
    app.get(path, { config: { rateLimit: false } }, readiness);
  }

  app.get('/metrics', { config: { rateLimit: false } }, async (_request, reply) => {
    if (!context.config.metricsEnabled) {
      return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found.' } });
    }

    const pending = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM outbox WHERE processed_at IS NULL
    `
      .execute(context.db)
      .catch(() => ({ rows: [{ count: '0' }] }));
    metrics.outboxPending.set({}, Number(pending.rows[0]?.count ?? '0'));

    return reply
      .header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      .send(renderMetrics());
  });
}
