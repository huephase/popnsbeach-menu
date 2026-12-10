import Fastify from 'fastify';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import type { Kysely } from 'kysely';
import type { Database } from './db/types.js';
import type { AppConfig } from './config.js';
import type { Mailer } from './mail/mailer.js';
import { AppError } from './lib/errors.js';
import { applySecurityHeaders } from './lib/http.js';
import { ipHash } from './lib/hash.js';
import { metrics } from './lib/metrics.js';
import { createPostgresRateLimitStore } from './lib/rate-limit.js';
import { generateRequestId } from './lib/request-id.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerCatalogRoutes } from './routes/catalog.js';
import { registerContactRoutes } from './routes/contact.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import { registerAdminRoutes } from './routes/admin.js';

export interface AppContext {
  config: AppConfig;
  db: Kysely<Database>;
  mailer: Mailer | null;
}

export interface BuildAppOptions extends AppContext {
  logger?: boolean;
}

const BODY_ERROR_CODES = new Set([
  'FST_ERR_CTP_INVALID_MEDIA_TYPE',
  'FST_ERR_CTP_BODY_TOO_LARGE',
  'FST_ERR_CTP_EMPTY_JSON_BODY',
  'FST_ERR_CTP_INVALID_JSON_BODY',
  'FST_ERR_CTP_INVALID_CONTENT_LENGTH',
]);

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config, db, mailer } = options;
  const production = config.nodeEnv === 'production';

  const app = Fastify({
    logger:
      options.logger === false
        ? false
        : {
            level: config.logLevel,
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                'req.body.email',
                'req.body.phone',
                'req.body.message',
                'email',
                'phone',
                'message',
              ],
              censor: '[redacted]',
            },
          },
    genReqId: () => generateRequestId(),
    bodyLimit: 16 * 1024,
    connectionTimeout: 5_000,
    trustProxy: true,
  });

  await app.register(cookie, { secret: config.formTokenSecret });

  await app.register(rateLimit, {
    global: true,
    max: 120,
    timeWindow: '1 minute',
    store: createPostgresRateLimitStore(db) as never,
    keyGenerator: (request: FastifyRequest) =>
      ipHash(request.ip, config.ipHashSecret).toString('hex'),
    allowList: (request: FastifyRequest) =>
      request.url.startsWith('/healthz') ||
      request.url.startsWith('/readyz') ||
      request.url.startsWith('/metrics'),
    errorResponseBuilder: (_request: FastifyRequest, context: { after: string }) =>
      new AppError(
        429,
        'RATE_LIMITED',
        'Too many requests. Please slow down.',
        undefined,
        { 'Retry-After': context.after.replace(/\s*\(.*\)$/, '') },
      ),
  });

  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    applySecurityHeaders(reply, production);
    reply.header('X-Request-Id', request.id);
  });

  app.addHook('onResponse', async (request: FastifyRequest, reply: FastifyReply) => {
    metrics.requestDuration.observe(
      {
        method: request.method,
        route: request.routeOptions.url ?? 'unknown',
        status: String(reply.statusCode),
      },
      reply.elapsedTime / 1000,
    );
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof AppError) {
      if (error.headers !== undefined) {
        for (const [name, value] of Object.entries(error.headers)) {
          reply.header(name, value);
        }
      }
      reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.fields === undefined ? {} : { fields: error.fields }),
          requestId: request.id,
        },
      });
      return;
    }

    const code = (error as { code?: string }).code;
    if (code !== undefined && BODY_ERROR_CODES.has(code)) {
      reply.status(400).send({
        error: {
          code: 'BAD_REQUEST',
          message: 'The request body could not be read.',
          requestId: request.id,
        },
      });
      return;
    }

    if (error.validation !== undefined) {
      reply.status(422).send({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Please check the highlighted fields.',
          requestId: request.id,
        },
      });
      return;
    }

    const statusCode = error.statusCode ?? 500;
    if (statusCode >= 500) {
      request.log.error({ err: error }, 'unhandled request error');
    }

    reply.status(statusCode >= 400 && statusCode < 600 ? statusCode : 500).send({
      error: {
        code: statusCode >= 500 ? 'INTERNAL' : 'BAD_REQUEST',
        message: statusCode >= 500 ? 'Something went wrong.' : error.message,
        requestId: request.id,
      },
    });
  });

  app.setNotFoundHandler((request, reply) => {
    reply.status(404).send({
      error: {
        code: 'NOT_FOUND',
        message: 'Not found.',
        requestId: request.id,
      },
    });
  });

  const context: AppContext = { config, db, mailer };
  await registerHealthRoutes(app, context);
  await registerCatalogRoutes(app, context);
  await registerContactRoutes(app, context);
  await registerWebhookRoutes(app, context);
  await registerAdminRoutes(app, context);

  return app;
}
