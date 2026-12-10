import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import { etagFor, ifNoneMatch } from '../lib/http.js';
import { signFormToken } from '../lib/token.js';
import type { FieldOption } from '../validation/contact.js';

const CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=86400';

const AUTOCOMPLETE: Record<string, string> = {
  name: 'name',
  email: 'email',
  phone: 'tel',
};

function flagFor(iso2: string): string {
  return String.fromCodePoint(
    ...iso2
      .toUpperCase()
      .split('')
      .map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65),
  );
}

function parseOptions(value: unknown): FieldOption[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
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
  return options.length > 0 ? options : undefined;
}

function sendCached(
  request: FastifyRequest,
  reply: FastifyReply,
  body: unknown,
): FastifyReply {
  const serialized = JSON.stringify(body);
  const etag = etagFor(serialized);
  reply.header('ETag', etag);
  reply.header('Cache-Control', CACHE_CONTROL);
  if (ifNoneMatch(request, etag)) {
    return reply.status(304).send();
  }
  return reply.header('Content-Type', 'application/json; charset=utf-8').send(serialized);
}

export async function registerCatalogRoutes(
  app: FastifyInstance,
  context: AppContext,
): Promise<void> {
  app.get('/api/contact/subjects', async (request, reply) => {
    const subjects = await context.db
      .selectFrom('contact_subjects')
      .select(['id', 'slug', 'label'])
      .where('is_active', '=', true)
      .orderBy('sort_order')
      .orderBy('id')
      .execute();

    const fields = await context.db
      .selectFrom('contact_fields')
      .selectAll()
      .where('is_active', '=', true)
      .orderBy('sort_order')
      .orderBy('id')
      .execute();

    const bySubject = new Map<number, typeof fields>();
    for (const field of fields) {
      const list = bySubject.get(field.subject_id) ?? [];
      list.push(field);
      bySubject.set(field.subject_id, list);
    }

    const payload = {
      subjects: subjects.map((subject) => ({
        slug: subject.slug,
        label: subject.label,
        fields: (bySubject.get(subject.id) ?? []).map((field) => {
          const options = parseOptions(field.options);
          return {
            key: field.field_key,
            label: field.label,
            type: field.type,
            required: field.is_required,
            ...(AUTOCOMPLETE[field.field_key] === undefined
              ? {}
              : { autocomplete: AUTOCOMPLETE[field.field_key] }),
            ...(field.min_length === null ? {} : { minLength: field.min_length }),
            ...(field.max_length === null ? {} : { maxLength: field.max_length }),
            ...(field.placeholder === null ? {} : { placeholder: field.placeholder }),
            ...(field.help_text === null ? {} : { helpText: field.help_text }),
            ...(options === undefined ? {} : { options }),
          };
        }),
      })),
    };

    return sendCached(request, reply, payload);
  });

  app.get('/api/contact/countries', async (request, reply) => {
    const countries = await context.db
      .selectFrom('contact_countries')
      .select(['iso2', 'name', 'short_name', 'dial_code', 'mobile_prefixes'])
      .where('is_active', '=', true)
      .orderBy('sort_order')
      .orderBy('iso2')
      .execute();

    const payload = {
      countries: countries.map((country) => ({
        iso2: country.iso2,
        name: country.name,
        shortName: country.short_name,
        dialCode: country.dial_code,
        flag: flagFor(country.iso2),
        mobilePrefixes: country.mobile_prefixes,
      })),
    };

    return sendCached(request, reply, payload);
  });

  app.get('/api/contact/token', async (request, reply) => {
    const raw = (request.query as { source?: unknown }).source;
    const source =
      typeof raw === 'string' && /^[a-z0-9_-]{1,32}$/.test(raw) ? raw : 'web';
    const token = signFormToken(context.config.formTokenSecret, source);

    return reply
      .header('Cache-Control', 'no-store')
      .send({ formToken: token.token, expiresIn: token.expiresIn });
  });
}
