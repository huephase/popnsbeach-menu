# POPNS Contact Form Plan

## Goal

Add a public, mobile-first contact form to the POPNS Beach site at `/contact` that collects guest messages through five inputs — subject (a dropdown from a predefined, database-backed list), name, email, phone, and message — stores submissions in PostgreSQL, and defends against spam and abuse without adding friction for real guests. The rendered field set is data-driven per subject, so a subject can later add, hide, or require fields without a code change. The existing menu site stays a static, framework-free, sub-50 KB experience; the contact feature is added as a separate page plus a small API service in the same Docker Compose stack.

## Scope and non-goals

In scope:

- `/contact` page with exactly five inputs: subject dropdown, name, email, phone (optional), and message.
- `POST /api/contact` write path with server-side validation, anti-spam scoring, and a human-readable receipt reference.
- `GET /api/contact/subjects` returning each subject with its field definitions, so the dropdown and the rendered fields are both driven by data, not hardcoded markup.
- PostgreSQL schema, migrations, and seed data for subjects and their field definitions.
- Rate limiting, deduplication, honeypot, signed form tokens, and optional Turnstile escalation.
- Transactional outbox for two HTML emails per accepted submission — an admin notification to an env-configured venue inbox and a receipt to the guest — plus optional Slack/webhook delivery.
- Privacy notice, consent record, retention job, and data-subject request handling.
- Health checks, structured logs, backups, and migration workflow.
- Phase 3: authenticated admin triage dashboard with status workflow and CSV export.

Out of scope for this plan:

- Public accounts, guest login, or loyalty integration.
- Attachments/screenshot upload (documented as a Phase 4 extension with object storage).
- Replacing the static menu with a CMS or server-rendered app.
- Payments, ordering, or reservations.

## Current state and required upgrades

| Area | Today | Required change |
| --- | --- | --- |
| Serving | `nginx:alpine` serving `index.html` plus mounted asset folders | Add an nginx config file with `try_files` so `/contact` resolves without `.html`; keep assets extensioned |
| Backend | None | Add a Node.js API service on the `traefik-public` network |
| Database | None | Add PostgreSQL with a named volume, no published port, healthcheck |
| Routing | Traefik router for the apex host only | Add `PathPrefix('/api')` router to the API service, higher priority than the static router |
| Build | No `package.json`, no build step | Add `api/` workspace with TypeScript, `tsc` build, no bundler for the frontend |
| Config | None | `.env` (git-ignored) plus `.env.example` with placeholders only |
| CI | None | GitHub Actions: typecheck, lint, unit, integration, migration dry-run |
| Observability | None | JSON logs with request IDs, `/healthz`, `/readyz`, optional Prometheus metrics |
| Backups | None | Nightly `pg_dump` to off-host storage with restore drill |

## Recommended stack

Chosen for operational simplicity on a single Docker host, strong typing, and long-term support. Pin exact versions in `package.json` and image digests in Compose.

| Layer | Choice | Rationale |
| --- | --- | --- |
| Runtime | Node.js 24 LTS (`node:24-alpine`) | Active LTS, matches the local toolchain (v24.4.0), native `fetch`, built-in test runner |
| Language | TypeScript, `strict: true` | Shared types between validation, DB, and handlers |
| HTTP framework | Fastify 5 | Fast, schema-first, first-class plugin ecosystem, built-in logging via Pino |
| Validation | Zod 4 | One schema reused for request parsing, OpenAPI generation, and tests |
| DB driver | `pg` (node-postgres) with a small pool | Mature, no ORM lock-in, explicit SQL |
| Query layer | Kysely | Type-safe SQL without hiding the SQL; migrations stay plain |
| Migrations | `node-pg-migrate` | Ordered, reversible, runs as a one-shot container |
| Database | PostgreSQL 18 (`postgres:18-alpine`) | Current stable, native `uuidv7()`, `citext`, generated columns, JSONB |
| Rate limiting | `@fastify/rate-limit` with a Postgres store | No extra service to operate; Redis is a drop-in upgrade at multi-instance scale |
| Password hashing | `argon2` (argon2id) | Current OWASP recommendation for admin credentials |
| 2FA | TOTP (`otplib`) for admin accounts | Cheap, offline, no SMS cost |
| Email delivery | Postmark transactional message stream behind a narrow `Mailer` interface | Best-in-class transactional deliverability, fast API, strong bounce/complaint webhooks; the interface keeps Resend, SES, or SMTP as adapter swaps |
| Email templates | MJML compiled at build time to table-based HTML with inline CSS, plus a generated plain-text part | Renders correctly in Outlook, Gmail, and Apple Mail without hand-maintained table hacks; the text part helps deliverability and accessibility |
| Phone validation | `libphonenumber-js` with `max` metadata, server-side only | Google's numbering-plan data, so per-country rules and E.164 normalization are correct without a hand-rolled table; kept off the client bundle to protect the page budget |
| CAPTCHA (escalation only) | Cloudflare Turnstile | Invisible for most users, no puzzle, privacy-preserving, GDPR-friendly |
| Frontend | Semantic HTML + plain CSS + one ES module | Matches `MAIN_PLAN.md`; no framework, no bundler |
| Tests | `node:test` + `supertest`-style injection, Testcontainers for Postgres, Playwright + axe for E2E/a11y | Real database in tests, real browser for the form |
| Reverse proxy | Existing Traefik | Path-based routing, TLS already solved |

Rejected alternatives and why: a full framework (Next.js/Remix) would add a build pipeline and runtime weight to a site whose budget is 50 KB; a BaaS (Supabase/Firebase) moves data residency and vendor lock-in questions into the critical path; an ORM with a query builder on top (Prisma) adds a generation step and a second schema source of truth for a five-table domain.

## Architecture

```text
Browser
  |  GET /contact            -> nginx (static, try_files -> contact.html)
  |  GET /api/contact/subjects
  |  POST /api/contact
  v
Traefik (TLS, PathPrefix /api, rate-limit middleware)
  |
  +--> nginx  (index.html, contact.html, assets/, menu_data/, menu_imgs/)
  |
  +--> api    (Fastify, Node 24)  --pg pool-->  postgres:18  (volume pgdata)
                    |
                    +--> outbox worker --> Postmark --> admin notification + guest receipt
                                       \--> Slack webhook (optional)
```

Rules:

- The API is the only writer. The browser never talks to Postgres.
- Postgres publishes no host port; only the `api` service reaches it on the internal network.
- Migrations run as a separate one-shot `migrate` service guarded by a Postgres advisory lock, so a restart loop cannot double-apply.
- The static site keeps working if the API is down; only `/contact` submission degrades, with an explicit error state.

## Data model

All timestamps are `timestamptz`. All identifiers are UUIDv7 (`uuidv7()` on PostgreSQL 18; `gen_random_uuid()` on older versions) so ids sort by creation time without exposing sequence counts.

```sql
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE contact_status AS ENUM
    ('new', 'triaged', 'in_progress', 'resolved', 'archived', 'spam');

CREATE TABLE contact_subjects (
    id          smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    slug        text NOT NULL UNIQUE
                CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    label       text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
    description text CHECK (char_length(description) <= 200),
    sort_order  smallint NOT NULL DEFAULT 0,
    is_active   boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE contact_field_type AS ENUM
    ('text', 'email', 'tel', 'textarea', 'select', 'rating', 'date', 'checkbox');

CREATE TABLE contact_fields (
    id          smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    subject_id  smallint NOT NULL
                REFERENCES contact_subjects (id) ON DELETE CASCADE,
    field_key   text NOT NULL CHECK (field_key ~ '^[a-z][a-z0-9_]{0,31}$'),
    label       text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
    type        contact_field_type NOT NULL,
    placeholder text CHECK (char_length(placeholder) <= 120),
    help_text   text CHECK (char_length(help_text) <= 200),
    is_required boolean NOT NULL DEFAULT false,
    min_length  smallint CHECK (min_length >= 0),
    max_length  smallint CHECK (max_length BETWEEN 1 AND 4000),
    options     jsonb CHECK (options IS NULL OR jsonb_typeof(options) = 'array'),
    sort_order  smallint NOT NULL DEFAULT 0,
    is_active   boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (subject_id, field_key),
    CHECK (max_length IS NULL OR min_length IS NULL OR max_length >= min_length),
    CHECK (type <> 'select' OR options IS NOT NULL)
);
CREATE INDEX contact_fields_subject_idx
    ON contact_fields (subject_id, sort_order)
    WHERE is_active;

CREATE TABLE contact_countries (
    iso2            char(2) PRIMARY KEY CHECK (iso2 ~ '^[A-Z]{2}$'),
    name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    dial_code       text NOT NULL CHECK (dial_code ~ '^[1-9][0-9]{0,3}$'),
    mobile_prefixes text[] NOT NULL DEFAULT '{}',
    sort_order      smallint NOT NULL DEFAULT 0,
    is_active       boolean NOT NULL DEFAULT true,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    CHECK (mobile_prefixes = '{}'
           OR mobile_prefixes::text ~ '^\{[0-9]+(,[0-9]+)*\}$')
);
CREATE INDEX contact_countries_active_idx
    ON contact_countries (sort_order)
    WHERE is_active;

CREATE TABLE contact (
    id              uuid PRIMARY KEY DEFAULT uuidv7(),
    reference       text NOT NULL UNIQUE,
    subject_id      smallint NOT NULL REFERENCES contact_subjects (id),
    name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    email           citext NOT NULL CHECK (char_length(email) <= 254),
    phone           text CHECK (phone ~ '^[1-9][0-9]{6,14}$'),
    phone_country   char(2) CHECK (phone_country ~ '^[A-Z]{2}$'),
    message         text NOT NULL
                    CHECK (char_length(message) BETWEEN 10 AND 48000),
    answers         jsonb NOT NULL DEFAULT '{}'::jsonb
                    CHECK (jsonb_typeof(answers) = 'object'),
    source          text NOT NULL DEFAULT 'web'
                    CHECK (source ~ '^[a-z0-9_-]{1,32}$'),
    locale          text NOT NULL DEFAULT 'en'
                    CHECK (locale ~ '^[a-z]{2}(-[A-Z]{2})?$'),
    consent_privacy boolean NOT NULL DEFAULT true,
    status          contact_status NOT NULL DEFAULT 'new',
    spam_score      smallint NOT NULL DEFAULT 0,
    spam_reasons    text[] NOT NULL DEFAULT '{}',
    dedupe_hash     bytea NOT NULL,
    dedupe_bucket   date GENERATED ALWAYS AS
                    ((created_at AT TIME ZONE 'UTC')::date) STORED,
    ip_hash         bytea,
    user_agent      text CHECK (char_length(user_agent) <= 512),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    CHECK (consent_privacy),
    CHECK (phone IS NULL OR phone_country IS NOT NULL)
);
CREATE INDEX contact_answers_idx ON contact USING gin (answers jsonb_path_ops);

CREATE UNIQUE INDEX contact_dedupe_idx
    ON contact (dedupe_hash, dedupe_bucket);
CREATE INDEX contact_inbox_idx
    ON contact (status, created_at DESC);
CREATE INDEX contact_created_idx
    ON contact (created_at DESC);
CREATE INDEX contact_subject_idx
    ON contact (subject_id, created_at DESC);

CREATE TABLE contact_events (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    contact_id uuid NOT NULL REFERENCES contact (id) ON DELETE CASCADE,
    actor       text NOT NULL,
    action      text NOT NULL,
    from_status contact_status,
    to_status   contact_status,
    note        text CHECK (char_length(note) <= 2000),
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contact_events_contact_idx
    ON contact_events (contact_id, created_at);

CREATE TABLE rate_limit_counter (
    bucket_key   text NOT NULL,
    window_start timestamptz NOT NULL,
    hits         integer NOT NULL DEFAULT 0,
    PRIMARY KEY (bucket_key, window_start)
);

CREATE TABLE outbox (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    dedupe_key          text NOT NULL UNIQUE,
    topic               text NOT NULL,
    provider            text NOT NULL DEFAULT 'postmark',
    recipient           text NOT NULL,
    payload             jsonb NOT NULL,
    attempts            smallint NOT NULL DEFAULT 0,
    available_at        timestamptz NOT NULL DEFAULT now(),
    locked_at           timestamptz,
    locked_by           text,
    processed_at        timestamptz,
    provider_message_id text,
    last_error          text
);
CREATE INDEX outbox_pending_idx ON outbox (available_at)
    WHERE processed_at IS NULL;

CREATE TABLE email_suppression (
    email      citext PRIMARY KEY,
    reason     text NOT NULL
               CHECK (reason IN ('hard_bounce', 'complaint', 'manual')),
    detail     text CHECK (char_length(detail) <= 500),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_users (
    id            uuid PRIMARY KEY DEFAULT uuidv7(),
    email         citext NOT NULL UNIQUE,
    password_hash text NOT NULL,
    totp_secret   text,
    is_active     boolean NOT NULL DEFAULT true,
    last_login_at timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_sessions (
    id            bytea PRIMARY KEY,
    admin_user_id uuid NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
    expires_at    timestamptz NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    ip_hash       bytea,
    user_agent    text
);
CREATE INDEX admin_sessions_expiry_idx ON admin_sessions (expires_at);
```

Notes:

- `dedupe_hash` is `sha256(subject_slug || normalized_message || lower(email))` computed server-side; the unique index on `(dedupe_hash, dedupe_bucket)` blocks the same guest filing the same complaint repeatedly within one UTC day, and the API returns the original reference instead of an error.
- `ip_hash` is `hmac_sha256(ip, IP_HASH_SECRET)`. Raw IPs are never stored; the hash is enough for abuse correlation and expires with the row.
- `reference` is a short Crockford-base32 code (`FB-7K3M9Q`) generated server-side, unique, and safe to show to guests.
- `contact_events` is append-only and written in the same transaction as any status change, giving a full audit trail.
- `outbox` makes notification delivery transactional: both email rows commit with the contact row, the worker retries with backoff, and a failed send never loses a submission. `dedupe_key` is unique per `(contact, email kind)`, so a retried request or a worker restart cannot double-send.
- `email_suppression` holds addresses that hard-bounced or complained, written by the provider webhook; receipts skip suppressed addresses while admin notifications still go out.
- `contact.answers` holds values for any subject-specific field beyond the five core inputs, validated against `contact_fields` before insert and indexed with GIN for admin search. Core inputs keep dedicated typed columns so they stay constrained, indexed, and queryable; `answers` is the extension point, not a replacement for them. Every `answers` string value is treated as untrusted guest text: it is scanned by the same spam heuristics as `message`, and HTML-escaped at render time in the admin email and the admin UI.
- `consent_privacy` defaults to `true` because the form carries a visible privacy notice with an "by sending this form you agree to…" line instead of a sixth checkbox; the column and its `CHECK` remain so the record is explicit and auditable.
- `locale` is derived server-side from `Accept-Language`, never submitted by the client.

## Subject and field contract

The dropdown is populated from `GET /api/contact/subjects`, ordered by `sort_order`, filtered to `is_active`. The client renders the returned `label` as text and submits the `slug`. The server re-resolves the slug to an active subject id and rejects unknown or inactive slugs with `422`, so a tampered payload cannot create arbitrary subjects.

Seed set (`is_active = true`):

| slug | label |
| --- | --- |
| `food-drink` | Food & drink |
| `service` | Service & staff |
| `wait-time` | Wait time |
| `cleanliness` | Cleanliness & facilities |
| `ambience` | Ambience & music |
| `pricing` | Pricing & value |
| `events` | Events & bookings |
| `accessibility` | Accessibility |
| `website-menu` | Website & menu |
| `other` | Something else |

Adding a subject is a data change (migration or admin UI in Phase 3), never a code change. Deactivating a subject hides it from the dropdown while keeping historical rows valid, because `contact.subject_id` references the row rather than the slug.

### Field definitions

Each subject owns an ordered list of `contact_fields` rows, and the client renders exactly that list. Today every subject is seeded with the same four field rows — `name`, `email`, `phone`, `message` — plus the subject dropdown itself, which is rendered from the subject list rather than from `contact_fields`. That gives five inputs in total, with `phone` the only optional one.

Because rendering is data-driven, a later change is a row edit, not a deploy:

- Hiding a field for one subject: set `is_active = false` on that row.
- Making `phone` required for `events` only: flip `is_required` on that subject's row.
- Adding a subject-specific question: insert a row with a new `field_key` and a `type`; its value lands in `contact.answers` under that key.
- Reordering: change `sort_order`.

Rules the server enforces on every submission:

- The submitted payload may only contain keys present in that subject's active field list; unknown keys are rejected with `422`, never silently stored.
- `is_required` is authoritative. A missing required field fails even if the client omitted the input entirely.
- `min_length`/`max_length` and `type` are re-validated server-side; the client's attributes are convenience only.
- `select` fields must carry an `options` array, and the submitted value must be one of its `value` entries.
- The five core keys (`name`, `email`, `phone`, `message`) are reserved: they map to dedicated columns and cannot be renamed or retyped, only hidden, reordered, or re-labelled. Any other key must not collide with a core key.
- A subject with no active `message` field is rejected at seed/migration time, since a contact row cannot be stored without one.

## API contract

Base path `/api`. JSON only, `Content-Type: application/json`, body limit 16 KB, request timeout 5 s.

### `GET /api/contact/subjects`

- `200` with `Cache-Control: public, max-age=300, stale-while-revalidate=86400` and a strong `ETag`; `304` on `If-None-Match`.
- Body:

```json
{
  "subjects": [
    {
      "slug": "wait-time",
      "label": "Wait time",
      "fields": [
        { "key": "name", "label": "Name", "type": "text", "required": true, "autocomplete": "name", "maxLength": 80 },
        { "key": "email", "label": "Email", "type": "email", "required": true, "autocomplete": "email", "maxLength": 254 },
        { "key": "phone", "label": "Phone", "type": "tel", "required": false, "autocomplete": "tel", "maxLength": 32 },
        { "key": "message", "label": "Message", "type": "textarea", "required": true, "minLength": 10, "maxLength": 4000 }
      ]
    }
  ]
}
```

### `GET /api/contact/countries`

- `200` with the same caching and `ETag` behaviour as the subjects endpoint.
- Body:

```json
{
  "countries": [
    { "iso2": "AE", "name": "United Arab Emirates", "dialCode": "971", "flag": "🇦🇪",
      "mobilePrefixes": ["050", "052", "053", "054", "055", "056", "058"] },
    { "iso2": "GB", "name": "United Kingdom", "dialCode": "44", "flag": "🇬🇧",
      "mobilePrefixes": [] }
  ]
}
```

`mobilePrefixes` is populated only where a national prefix dropdown is required, which today is the UAE alone. The list is read from the `contact_countries` table, so adding a country or a new prefix allocation is a data change; `libphonenumber-js` metadata is used only to validate the number itself, not to source this list.

### `GET /api/contact/token`

- `200` with `Cache-Control: no-store`, since the token is single-use and time-bound.
- Body:

```json
{ "formToken": "eyJ2IjoxLCJpYXQiOjE3NjUwMDAwMDAsIm4iOiJ...", "expiresIn": 7200 }
```

The token is an HMAC-SHA256 over `{v, iat, nonce, source}` signed with `FORM_TOKEN_SECRET`, valid for 2 hours and rejected under 3 seconds. It is fetched by the module on page load rather than baked into cached HTML, so a cached page can never serve a stale token. `POST /api/contact` verifies it constant-time and rejects a missing, expired, or tampered token with `422 FORM_TOKEN_INVALID`.

### `POST /api/contact`

Request:

```json
{
  "subject": "wait-time",
  "name": "Sara",
  "email": "sara@example.com",
  "phone": null,
  "phoneCountry": null,
  "message": "Waited about 20 minutes for two coffees at 11am.",
  "answers": {},
  "source": "qr_table_12",
  "formToken": "eyJ2IjoxLCJpYXQiOjE3NjUwMDAwMDAsIm4iOiJ...",
  "website": ""
}
```

`201 Created`:

```json
{ "reference": "FB-7K3M9Q", "status": "new" }
```

`200 OK` when the dedupe index matched an existing submission: same body, original reference, no new row.

Error envelope, always the same shape:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Please check the highlighted fields.",
    "fields": { "message": "Please write at least 10 characters." },
    "requestId": "01JG7Z9K3Q"
  }
}
```

| Status | Code | When |
| --- | --- | --- |
| 400 | `BAD_REQUEST` | Malformed JSON, wrong content type, oversized body |
| 403 | `ORIGIN_REJECTED` | `Origin`/`Sec-Fetch-Site` not same-origin |
| 409 | `DUPLICATE_SUBMISSION` | Same dedupe hash within the window and the original row is not readable |
| 422 | `VALIDATION_FAILED` | Field-level validation, unknown/inactive subject |
| 422 | `FORM_TOKEN_INVALID` | Missing, expired (> 2 h), or tampered signed token |
| 429 | `RATE_LIMITED` | Per-IP or global budget exhausted; `Retry-After` set |
| 503 | `UNAVAILABLE` | Database or Turnstile verification unavailable |

Headers on every response: `X-Request-Id`, `Cache-Control: no-store` on `POST`, `X-Content-Type-Options: nosniff`.

### Operational endpoints

- `GET /healthz` — process liveness, no dependencies, `200` always when the event loop responds.
- `GET /readyz` — `SELECT 1` against Postgres with a 500 ms timeout; `503` when not ready.
- `GET /metrics` — Prometheus text format, bound to the internal network only.

### Admin endpoints (Phase 3)

- `POST /api/admin/session`, `DELETE /api/admin/session` — cookie session, `HttpOnly`, `Secure`, `SameSite=Strict`, 8 h absolute / 30 min idle expiry, argon2id verification, TOTP when enrolled, 5 attempts per 15 min per account and per IP.
- `GET /api/admin/contact?status=&subject=&from=&to=&q=&cursor=&limit=` — keyset pagination on `(created_at, id)`, `limit` capped at 100.
- `PATCH /api/admin/contact/:id` — status transition and note, written with `contact_events` in one transaction.
- `GET /api/admin/contact.csv` — streamed export of the current filter, capped and audited.
- `GET /api/admin/stats` — counts by status and subject, 7/30/90-day submission volume, and per-subject field usage.

## Email notifications

Two transactional emails are sent per accepted submission, both queued through the outbox inside the same transaction that writes the contact row:

| Email | Recipient | Purpose |
| --- | --- | --- |
| Admin notification | `ADMIN_NOTIFICATION_EMAIL` (env) | Tells the venue a submission arrived, with everything needed to act without opening a dashboard |
| Guest receipt | The submitted `email` | Confirms receipt, echoes the reference and message, states what happens next |

Neither is sent for quarantined `spam` rows, and neither is sent when `MAIL_ENABLED=false`.

### Provider

Postmark is the default: a transactional-only message stream, a fast API, strong bounce and complaint webhooks, and a deliverability reputation that suits a low-volume venue inbox. The API talks to a narrow `Mailer` interface — `send({ to, template, data, replyTo, dedupeKey })` — with one adapter per provider, so moving to Resend, Amazon SES, or plain SMTP is an adapter plus an env change rather than a rewrite. The provider is recorded on each outbox row so a mid-flight swap cannot resend through the wrong adapter.

### Configuration

All values come from the environment; `.env.example` carries placeholders only.

| Variable | Required | Purpose |
| --- | --- | --- |
| `MAIL_ENABLED` | yes | `true`/`false`; when `false` nothing is queued and the intent is logged |
| `MAIL_PROVIDER` | yes | `postmark` (default), `resend`, `ses`, `smtp` |
| `POSTMARK_SERVER_TOKEN` | when provider is postmark | Server API token, scoped to the transactional stream |
| `POSTMARK_MESSAGE_STREAM` | when provider is postmark | `outbound` in production, `outbound-test` in staging |
| `ADMIN_NOTIFICATION_EMAIL` | yes | Venue inbox receiving every accepted submission; validated at boot, and the API refuses to start when it is missing or malformed |
| `MAIL_FROM_EMAIL` | yes | From address, e.g. `contact@popnsbeach.com` |
| `MAIL_FROM_NAME` | yes | Display name, e.g. `POPNS Beach` |
| `MAIL_REPLY_TO` | no | Defaults to `MAIL_FROM_EMAIL`; the admin notification overrides it with the guest's address |
| `MAIL_BOUNCE_WEBHOOK_SECRET` | when webhooks are enabled | Shared secret for the Postmark webhook endpoint |

`ADMIN_NOTIFICATION_EMAIL` accepts a comma-separated list, capped at five addresses, so a second manager can be added without a deploy. Every address is validated at boot.

### Templates

- Authored in MJML under `api/src/mail/templates/`, compiled at build time to table-based HTML with inline CSS, and shipped with a generated plain-text alternative. No runtime template engine, no remote CSS, no web fonts.
- Layout: a single 600 px column that goes fluid below that, the site's system font stack, the existing brand colours (`--color-olive`, `--color-sand`, `--color-ivory`), and a text wordmark instead of a hosted logo so the email still reads with images blocked.
- Each template sets a hidden preheader, a real `<title>`, `role="presentation"` on layout tables, and semantic headings so screen readers announce structure.
- Dark mode uses `prefers-color-scheme` plus `color-scheme: light dark`; Outlook gets MSO conditional comments only where a table needs them.
- No tracking pixel, no link wrapping, no marketing footer, and no unsubscribe link: these are transactional messages, and tracking would contradict the privacy notice.
- Guest-supplied text is HTML-escaped at render time and inserted as text nodes, covering `message` and every `answers` value; the message renders in a block that preserves line breaks and is length-capped so a 48000-code-point message cannot break the layout.
- Every template has a snapshot test asserting the rendered HTML contains the reference and subject label and no unescaped user input.

### Admin notification

Subject line: `New contact FB-7K3M9Q — Wait time`. The body carries the reference, subject label, name, email as a `mailto:` link, phone when present rendered in national format from the stored digits and `phone_country`, the message, the `source` (so a QR code is identifiable), the submission time in Asia/Dubai, the spam score when above zero, and a link to the admin record. `Reply-To` is the guest's address, so replying from the venue inbox goes straight back to them. `Message-Id` derives from the reference for threading.

### Guest receipt

Subject line: `We received your message — FB-7K3M9Q`. The body confirms receipt, repeats the reference, subject, and message as submitted, states the expected response window, links to `/privacy`, and gives the venue's contact address. It says plainly that the message is automated and that replying reaches the team. No rating request, no survey link, no marketing.

### Delivery semantics

- Both rows are inserted into `outbox` inside the contact transaction, keyed `contact:<id>:admin` and `contact:<id>:receipt`, with a unique index on `dedupe_key` so a retried request or a worker restart cannot double-send.
- The worker claims rows with `SELECT … FOR UPDATE SKIP LOCKED`, so several API replicas can run it safely.
- Retries use exponential backoff (1 min, 5 min, 30 min, 2 h, 6 h) and stop after 6 attempts, leaving the row unprocessed with `last_error` for the alert.
- A provider 4xx that is not a rate limit (invalid address, suppressed recipient) is terminal: the row is marked failed and not retried.
- Postmark's `X-PM-Message-Id` is stored on the outbox row for reconciliation against the provider's activity log.
- Bounce and complaint webhooks land on `POST /api/webhooks/postmark`, verified by shared secret and source IP, and write to `email_suppression`; suppressed addresses are skipped for receipts while the admin notification still goes out.
- Deliverability setup: a dedicated sending subdomain (`mail.popnsbeach.com`) with SPF, DKIM, and a DMARC policy at `p=quarantine`, `Return-Path` aligned, and the domain verified in Postmark before launch.

## Anti-spam and abuse defence

Layered, cheapest checks first, no single point of failure, and no third-party script on the critical path by default.

| Layer | Mechanism | Cost to guest | Action on failure |
| --- | --- | --- | --- |
| 1. Honeypot | Hidden `website` field, `aria-hidden`, `tabindex="-1"`, `autocomplete="off"`, off-screen via CSS not `display:none` | None | Silent `201` with a fake reference, nothing stored |
| 2. Time trap | `formToken` carries `iat`; submissions under 3 s or over 2 h are rejected | None | `422 FORM_TOKEN_INVALID` |
| 3. Signed token | HMAC-SHA256 over `{v, iat, nonce, source}` with `FORM_TOKEN_SECRET`, verified constant-time | None | `422 FORM_TOKEN_INVALID` |
| 4. Origin check | `Origin` and `Sec-Fetch-Site: same-origin` required on `POST` | None | `403 ORIGIN_REJECTED` |
| 5. Rate limit | Traefik middleware: 10 req/min per IP on `/api/contact`; app limiter: 5 submissions/hour per IP hash, 3/min per IP hash, 200/hour global | None for real guests | `429` with `Retry-After` |
| 6. Dedupe | `sha256(subject_slug + normalized message + lower(email))` unique per UTC day | None | `200` with original reference |
| 7. Content heuristics | Score from link count, banned phrases, emoji-to-text ratio, repeated characters, all-caps ratio, known spam TLDs, message/name entropy | None | Score >= 6 quarantined as `spam`, 3-5 flagged for review |
| 8. Turnstile | Invisible widget, server-side `siteverify`, enabled by flag | Invisible for most | `422` with a retry prompt |
| 9. Reputation | Rolling count of `spam` rows per `ip_hash` in the last 24 h raises the threshold for that hash | None | Stricter scoring, then `429` |

Scoring weights (sum into `spam_score`, stored with `spam_reasons` for auditability):

| Signal | Weight |
| --- | --- |
| More than 2 URLs in the message | +4 |
| Known spam phrase or casino/pharma keyword | +5 |
| Message under 15 characters with a URL | +4 |
| Emoji ratio above 30% of grapheme clusters, counted across `message` and every `answers` string value | +2 |
| More than 40% uppercase characters | +1 |
| Same character repeated 8+ times | +1 |
| Name or message contains a phone-like or URL-like token in `name` | +3 |
| `ip_hash` has 2+ `spam` rows in 24 h | +3 |
| Turnstile score below threshold (when enabled) | +6 |

Thresholds: `0-2` accept as `new`; `3-5` accept as `new` with `spam_reasons` populated and a review flag in the admin inbox; `>= 6` store as `spam` and exclude from the inbox, stats, and notifications. Quarantined rows are retained for 30 days for tuning, then purged.

Explicitly not used: IP blocklists as a primary gate (shared NAT and mobile carriers in Dubai would block real guests), email verification before accepting messages (kills completion rate), and a visible CAPTCHA on first load (measurable drop-off for a beach venue's QR-code flow).

## Validation rules

Server-authoritative, mirrored in the client only for immediate validation. The five guest inputs are validated against the subject's active `contact_fields` rows, so a field's required flag, length bounds, and type come from data rather than hardcoded handler logic.

| Field | Rule |
| --- | --- |
| `subject` | Required, must match an active `contact_subjects.slug` |
| `name` | Required, 1-80 characters after trimming, Latin or Arabic letters only (see below) |
| `email` | Required, single `@`, max 254, domain lowercased, `citext` compared (see below) |
| `phone` | Optional, E.164 digits only, 7-15 digits, `phoneCountry` required when present |
| `phoneCountry` | Optional ISO 3166-1 alpha-2, uppercase; required when `phone` is present |
| `message` | Required, 10-4000 grapheme clusters after trimming, Latin/Arabic letters, digits, standard punctuation, and emoji (see below); the database bound is 48000 code points to accommodate multi-codepoint emoji |
| `answers` | Optional object; keys must exist in the subject's active field list, values validated by that field's `type`, `min_length`, `max_length`, and `options` |
| `source` | Optional, `^[a-z0-9_-]{1,32}$`, defaults to `web`; QR codes pass `qr_table_<n>` |
| `locale` | Server-derived from `Accept-Language`, `^[a-z]{2}(-[A-Z]{2})?$`, defaults to `en`; a client-supplied value is ignored |
| `formToken` | Required, valid HMAC, age 3 s to 2 h |
| `website` | Must be empty (honeypot) |

`phone` is the only optional guest input. Because `email` is now required, every submission has a reply channel and the "at least one contact method" rule is no longer needed.

### Email

Zod's built-in `.email()` is deliberately not used: it accepts addresses with multiple `@`, quoted local parts, and IP-literal domains. Validation is an explicit pipeline, applied after `NFKC` normalization and trimming.

1. Reject if the value contains whitespace, control characters, or any non-ASCII code point. Homoglyph and full-width `＠` tricks are rejected rather than silently folded.
2. Split on `@` and require exactly two parts. More than one `@` fails, which is the case the question calls out.
3. Local part: 1-64 characters, drawn from `A-Za-z0-9.!#$%&'*+/=?^_`{|}~-`, no leading or trailing dot, no consecutive dots, no leading or trailing hyphen.
4. Domain: 1-255 characters, at least two labels, each 1-63 characters of `A-Za-z0-9-` with no leading or trailing hyphen, and a final label of 2-63 letters or a valid `xn--` punycode label.
5. Reject a trailing dot, an empty label, and an IP-literal domain such as `[192.0.2.1]`.
6. Total length at most 254. The domain is lowercased; the local part keeps its case but is compared through `citext`.
7. Disposable and role addresses (`mailinator.com`, `example.com`, `noreply@`) are scored, not rejected: they raise the spam score by 2 and are recorded in `spam_reasons`, so a real guest on an unusual provider is never blocked.

The same function runs on the client for inline validation, imported from a shared module so the two cannot drift.

### Name

Allowed characters are Latin letters (including accented forms), Arabic letters, combining marks, and the separators space, hyphen, apostrophe, and period. Everything else fails: digits, emoji, symbols, angle brackets, URLs, and control characters.

- Regex: `^[\p{Script=Latin}\p{Script=Arabic}\p{M}\s'.-]+$` with the `u` flag.
- Must contain at least one letter from either script, so `"---"` and `"   "` fail.
- Internal whitespace collapses to single spaces; leading and trailing whitespace is trimmed.
- Length 1-80 after normalization.
- Rejects a name containing `@` or `://`, which is the common spam pattern of putting a URL or address in the name field.

### Message

Allowed characters are Latin and Arabic letters, combining marks, decimal digits, whitespace including newlines, a defined punctuation set, and the standard emoji set.

- Regex: `^[\p{Script=Latin}\p{Script=Arabic}\p{M}\p{Nd}\s.,!?;:'"()\[\]<>/\-–—&%$#@*+=_…،؛؟\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Emoji_Component}\u200D\uFE0F]+$` with the `u` flag.
- Punctuation set: `. , ! ? ; : ' " ( ) [ ] < > / - – — & % $ # @ * + = _ …` plus the Arabic punctuation `، ؛ ؟`.
- Emoji are accepted, including multi-codepoint sequences: ZWJ families (`👨‍👩‍👧‍👦`), regional-indicator flags (`🇦🇪`), skin-tone modifiers (`👍🏽`), variation selectors (`❤️`), and keycaps (`1️⃣`). `\p{Extended_Pictographic}` covers the pictographs, `\p{Emoji_Component}` and `\u200D` cover the joiners and components, and `\p{M}` covers the variation selectors.
- Other symbol and script blocks still fail with `422`: Cyrillic, CJK, mathematical operators, and Braille are rejected, so the field stays scoped to the two supported scripts plus emoji.
- CRLF and CR normalize to LF; runs of three or more newlines collapse to two.
- Length 10-4000 after trimming and normalization, counted in grapheme clusters so a ZWJ family counts as one character rather than seven. The database `CHECK` uses `char_length` (code points) with a 48000 upper bound: the longest standard emoji cluster is 11 code points (a four-person family with skin tones), so 4000 graphemes can reach 44000 code points, and 48000 leaves headroom. A 16000 bound would have rejected a valid 4000-grapheme emoji message.
- Angle brackets are permitted because the value is escaped at render time in both the API response and the email templates; they are never interpreted as markup.
- Emoji survive into both email parts: the HTML template renders them as text nodes with the system emoji font, and the plain-text part keeps the original codepoints. No emoji image sprites are used.

### Phone

The phone input is three controls: a country dropdown with a flag, a UAE-only prefix dropdown, and a number field.

- Country list comes from `GET /api/contact/countries`, generated server-side from `libphonenumber-js` metadata: `iso2`, English name, dial code, and a flag emoji derived from the ISO code's regional indicator pair. Cached with an `ETag` like the subjects endpoint, so the client bundle carries no country table.
- Flags render as emoji by default, which costs no bytes and no image requests. Where the platform does not render flag emoji (notably Chrome on Windows), a `@supports` fallback shows the ISO code as text. `flag-icons` is the documented alternative if real flags are required on every platform, at the cost of an extra stylesheet.
- `intl-tel-input` is the alternative if a fully featured widget is wanted later; it is rejected for now because its bundle would break the 20 KB page budget for a single optional field.

UAE behaviour, when `phoneCountry` is `AE`:

- A second `<select>` appears with the mobile prefixes `050`, `052`, `053`, `054`, `055`, `056`, `058`. `053` is included because Virgin Mobile UAE uses it, and the list is data-driven so a new TDRA allocation is a row edit.
- The number field accepts digits only, `inputmode="numeric"`, `maxlength="7"`, and rejects a paste longer than 7 digits.
- The prefix select and the number field are both required once the country is `AE`; the combined national number is 10 digits.
- Validation is `isValidPhoneNumber('+971' + prefix.slice(1) + digits, 'AE')` with `max` metadata, so the prefix and length are checked against the real numbering plan rather than a length guess.

All other countries:

- No prefix dropdown. The number field accepts 4-15 digits with optional spaces, hyphens, and parentheses for readability, and the value is validated with `isValidPhoneNumber` against the selected country.
- A number that fails the selected country's plan returns `422` with a message naming the expected format for that country.
- A number that is structurally valid but of a different line type (for example a UAE landline starting `04`) is accepted and stored, since the guest may legitimately give an office number.

Storage, for every country:

- The value is normalized to E.164 and stored as digits only, with no `+`, spaces, hyphens, or parentheses: `050 123 4567` in the UAE becomes `971501234567`.
- `phone_country` stores the ISO code separately so the number can be rendered back in national format for display and in the admin email.
- The column check `^[1-9][0-9]{6,14}$` enforces 7-15 digits at the database level, and `CHECK (phone IS NULL OR phone_country IS NOT NULL)` prevents a number without its country.
- The raw input is never stored, so a guest's formatting choices and any accidental leading zeros cannot leak into exports.

### Field-level error messages

Every rejection returns the field key and a human message, never a regex or a stack trace:

| Case | Message |
| --- | --- |
| Multiple `@` in email | `Please enter one email address, with a single @ symbol.` |
| Bad email shape | `That email address does not look right.` |
| Digits or symbols in name | `Please use letters only in your name.` |
| Unsupported script or symbol in message | `Please use English or Arabic letters, numbers, and standard punctuation.` |
| UAE prefix missing | `Please choose your mobile prefix.` |
| UAE number wrong length | `A UAE mobile number has 7 digits after the prefix.` |
| Number invalid for country | `That does not look like a valid number for the selected country.` |

## Frontend plan

New page `contact.html`, served at `/contact`, reusing `popns_resets.css` and `popns_custom.css` plus one new `popns_contact.css`. No framework, no bundler, one deferred ES module `popns_contact.js`.

Markup requirements:

- `<form method="post" action="/api/contact" novalidate>` so the page still degrades to a normal POST if JavaScript fails, with the API returning JSON that the error page explains.
- `<label for>` on every control, `aria-describedby` for hints and errors, `aria-invalid` toggled on failure.
- Subject as a native `<select>` with a placeholder `<option value="" disabled selected>Choose a subject</option>`, populated from the API; a `<noscript>` fallback lists the seeded subjects as static options.
- The four remaining inputs are rendered from the selected subject's `fields` array, in `sort_order`, using a small renderer that maps `type` to a native control: `text`/`email`/`tel` to `<input>`, `textarea` to `<textarea>`, `select` to `<select>` with its `options`, `rating` to a radio group, `date` to `<input type="date">`, `checkbox` to a single checkbox. Re-rendering on subject change preserves already-typed values for keys that still exist, and announces the change politely.
- Field labels, `required`, `minlength`, `maxlength`, `placeholder`, `autocomplete`, and `inputmode` all come from the field row, so a data change alters the form without touching the module.
- The `tel` field renders as a three-part control: a country `<select>` with flag, a UAE-only prefix `<select>`, and a digits-only number input. The prefix select is inserted and removed as the country changes, and the number input's `maxlength` switches between 7 for `AE` and 15 otherwise. Each part carries its own `<label>` or `aria-label`, and the group is wrapped in a `<fieldset>` with a `<legend>` of "Phone (optional)" so screen readers announce it as one control.
- Country and prefix lists come from `GET /api/contact/countries`; the client holds no country table. The prefix list is filtered to `mobilePrefixes` for the selected country, so a new UAE allocation is a data change.
- Error summary at the top of the form on submit failure, `role="alert"`, each entry linking to its field, focus moved to the summary.
- Success state replaces the form with the receipt reference, a "what happens next" line, and a link back to the menu; `aria-live="polite"` announces it.
- Submit button disabled only while a request is in flight, with `aria-busy` on the form and a spinner that respects `prefers-reduced-motion`.
- `autocomplete` set correctly (`name`, `email`, `tel`), `inputmode="email"`/`"tel"` where relevant, 44 px minimum touch targets via the existing `--size-control`.
- Hidden honeypot field and hidden `formToken`/`source` inputs injected by the module from a `GET /api/contact/token` response, so the token is never baked into cached HTML.

CSS constraints, inherited from `MAIN_PLAN.md`:

- Exactly one media query across all project CSS: `@media (max-width: 600px) and (orientation: portrait)`. The form must be usable at every other size through intrinsic layout alone.
- Reuse the existing custom properties (`--color-olive`, `--color-sand`, `--color-ivory`, `--space`, `--size-control`, `--font-family-base`) and add no new palette.
- No animation beyond the existing reduced-motion-guarded transitions; no decorative effects.
- `prefers-reduced-motion` handling stays as the single non-width media query already present; the "one media query" rule is read as one width-based query.

Performance budget for the page: HTML + CSS + JS <= 20 KB compressed, no third-party script unless Turnstile is enabled, LCP <= 2.5 s on a mid-range Android over 4G, CLS <= 0.1, INP <= 200 ms.

## Privacy, consent, and retention

- No consent checkbox, to keep the form at five inputs: a visible line above the submit button links to `/privacy` and states that sending the form records consent, and `consent_privacy` is written as `true` with the submission timestamp.
- Privacy notice states purpose (service recovery and menu improvement), legal basis (consent), retention period, and contact for requests.
- UAE PDPL (Federal Decree-Law No. 45 of 2021) obligations covered: purpose limitation, minimisation (phone optional, no tracking or profiling fields), storage limitation, and a documented request channel. GDPR-compatible wording for EU visitors since the venue serves tourists.
- No analytics or advertising cookies on `/contact`; the session cookie exists only for admin routes.
- Retention: `spam` rows purged after 30 days; `resolved`/`archived` rows purged or anonymised after 24 months; `ip_hash` and `user_agent` nulled after 90 days by the same job.
- Data-subject requests: `DELETE /api/contact/:reference` with the reference plus matching email, or an admin action, hard-deletes the row and cascades its events.
- Backups inherit the retention window; the restore runbook documents how to purge a single subject from a dump.

## Security

- Parameterised queries only through Kysely; no string-built SQL.
- All user text rendered with `textContent`, never `innerHTML`; the API returns JSON, never HTML.
- Strict CSP on `/contact`: `default-src 'self'; script-src 'self' 'nonce-<random>'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`. Turnstile adds only `https://challenges.cloudflare.com` to `script-src` and `frame-src` when enabled.
- `Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` denying camera/microphone/geolocation, `Cross-Origin-Opener-Policy: same-origin`.
- Secrets (`DATABASE_URL`, `FORM_TOKEN_SECRET`, `IP_HASH_SECRET`, `TURNSTILE_SECRET`, `POSTMARK_SERVER_TOKEN`, `MAIL_BOUNCE_WEBHOOK_SECRET`) come from the environment or Docker secrets, never from the repo; `.env.example` holds placeholders only.
- Admin surface: argon2id, TOTP, per-account and per-IP login throttling, session id stored as a hash, absolute and idle expiry, `SameSite=Strict`. No double-submit CSRF cookie: `SameSite=Strict` plus the `Origin`/`Sec-Fetch-Site` check already applied to state-changing routes covers the same ground, and a second token adds a failure mode without adding protection.
- Dependency hygiene: `npm ci` with a committed lockfile, `npm audit --omit=dev` in CI, Dependabot or Renovate for updates, image digests pinned.
- Least privilege: the API connects as a role with `INSERT`/`SELECT`/`UPDATE` on the app tables only; migrations use a separate owner role.

## Observability and operations

- Pino JSON logs with `requestId`, route, status, duration, and `ip_hash` — never the raw IP, email, or message body.
- Redaction list for `email`, `phone`, `message`, `authorization`, `cookie`.
- `/healthz` and `/readyz` wired to Docker `healthcheck`; `depends_on: condition: service_healthy` for `api` on `db`.
- Optional OpenTelemetry traces to an OTLP endpoint, off by default.
- Alerting: 5xx rate above 1% for 5 minutes, `readyz` failing, outbox backlog above 50 rows, disk above 80%.
- Backups: nightly `pg_dump -Fc` to off-host object storage, 30-day retention, weekly automated restore into a scratch database, documented restore time.
- Migrations: forward-only in production, each with a tested rollback; destructive changes split across two releases (add column, backfill, then drop).

## Deployment changes

`docker-compose.yml` gains three services and keeps the existing static one:

```yaml
services:
  myapp:
    image: nginx:alpine
    volumes:
      - ./index.html:/usr/share/nginx/html/index.html:ro
      - ./contact.html:/usr/share/nginx/html/contact.html:ro
      - ./nginx/default.conf:/etc/nginx/conf.d/default.conf:ro
      - ./assets:/usr/share/nginx/html/assets:ro
      - ./menu_imgs:/usr/share/nginx/html/menu_imgs:ro
      - ./menu_data:/usr/share/nginx/html/menu_data:ro

  api:
    build: ./api
    restart: unless-stopped
    env_file: .env
    depends_on:
      db:
        condition: service_healthy
    expose:
      - "3000"
    healthcheck:
      test: ["CMD", "node", "healthcheck.js"]
      interval: 30s
      timeout: 3s
      retries: 3
    networks:
      - traefik-public
      - internal
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.popnsbeach-api.rule=(Host(`popnsbeach.com`) || Host(`www.popnsbeach.com`)) && PathPrefix(`/api`)"
      - "traefik.http.routers.popnsbeach-api.priority=100"
      - "traefik.http.routers.popnsbeach-api.entrypoints=websecure"
      - "traefik.http.routers.popnsbeach-api.tls.certresolver=letsencrypt"
      - "traefik.http.services.popnsbeach-api.loadbalancer.server.port=3000"
      - "traefik.http.middlewares.popnsbeach-api-ratelimit.ratelimit.average=10"
      - "traefik.http.middlewares.popnsbeach-api-ratelimit.ratelimit.burst=20"
      - "traefik.http.routers.popnsbeach-api.middlewares=popnsbeach-api-ratelimit"

  migrate:
    build: ./api
    command: ["npm", "run", "migrate:up"]
    env_file: .env
    depends_on:
      db:
        condition: service_healthy
    restart: "no"
    networks:
      - internal

  db:
    image: postgres:18-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: popns
      POSTGRES_USER: popns_owner
      POSTGRES_PASSWORD_FILE: /run/secrets/pg_password
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U popns_owner -d popns"]
      interval: 10s
      timeout: 5s
      retries: 5
    networks:
      - internal

volumes:
  pgdata:

networks:
  traefik-public:
    external: true
  internal:
    driver: bridge
```

`nginx/default.conf` adds extensionless routing and keeps assets extensioned:

```nginx
server {
    listen 80;
    root /usr/share/nginx/html;
    index index.html;

    location = /contact { try_files /contact.html =404; }
    location = /index.html { return 301 /; }

    location / {
        try_files $uri $uri.html $uri/ =404;
    }

    location ~* \.(jpg|jpeg|png|svg|webp|woff2)$ {
        add_header Cache-Control "public, max-age=31536000, immutable";
        try_files $uri =404;
    }

    location ~* \.(css|js|csv)$ {
        add_header Cache-Control "public, max-age=300, must-revalidate";
        try_files $uri =404;
    }

    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;
}
```

Operational notes:

- `migrate` must run to completion before `api` serves traffic; the API also refuses to start when the schema version is behind, so a forgotten migration fails loudly instead of 500-ing per request.
- The static router keeps priority below the `/api` router; verify with `curl -I https://popnsbeach.com/api/healthz` and `curl -I https://popnsbeach.com/contact`.
- CSV and menu data keep revalidation caching (`max-age=300, must-revalidate`); only content-hashed images and fonts get `immutable`. Unhashed `.css` and `.js` must not be immutable, or a deploy would leave guests on stale assets.
- Rollback: `docker compose up -d --no-deps api@<previous-digest>` plus a forward migration; the database volume is never recreated in place.

## Testing strategy

- Unit: Zod schemas, the email pipeline (single `@`, consecutive dots, IP-literal domain, non-ASCII, 254 cap), the name and message character classes against Latin and Arabic fixtures, phone normalization to E.164 digits for UAE and non-UAE, spam scorer weights and thresholds, token HMAC verify/expiry, dedupe hash normalization, reference generation.
- Integration: Fastify `inject` against a Testcontainers Postgres, covering `201`, dedupe `200`, `422` per field, `429` after the budget, honeypot fake success, quarantined spam row, and both outbox rows created in the same transaction.
- Email: Mailpit in the Compose test profile as the SMTP adapter target, asserting exactly two messages per accepted submission, correct `To`/`Reply-To`/`Subject`, and no email for spam or honeypot rows. Template snapshot tests for both MJML outputs, plus a webhook test that a hard bounce writes `email_suppression` and suppresses the next receipt.
- Contract: subjects endpoint `ETag`/`304` and cache headers.
- E2E (Playwright): fill and submit the five-input form on a 390x844 viewport, keyboard-only path, error summary focus, success receipt, a subject switch that re-renders fields while preserving typed values, and a Turnstile-enabled run behind a flag.
- Accessibility: axe on `/contact` in default, error, and success states; zero serious or critical violations.
- Load: 50 concurrent submissions against staging to confirm pool sizing and that rate limits engage before the database does.
- Migration: `migrate:up` then `migrate:down` on a scratch database in CI.

## Implementation sequence

1. Confirm the open decisions below; freeze the subject list, the per-subject field definitions, and the privacy notice wording.
2. Scaffold `api/` (TypeScript, Fastify, Zod, Kysely, `node-pg-migrate`), Dockerfile, `.env.example`, and the `db`/`migrate`/`api` Compose services; get `/healthz` and `/readyz` green locally.
3. Write migrations for the schema above plus the subject and field seed; verify up/down on a scratch database.
4. Implement `GET /api/contact/subjects` returning each subject with its active fields, `GET /api/contact/countries`, and `GET /api/contact/token`, with caching and `ETag`.
5. Implement `POST /api/contact`: subject resolution, dynamic field validation against `contact_fields`, origin check, token verify, honeypot, dedupe, rate limit, spam scoring, transactional insert with `contact_events` and `outbox`.
6. Build `contact.html`, `popns_contact.css`, and `popns_contact.js` with the field renderer; wire loading, error, and success states; keep the single media query rule.
7. Add the `Mailer` interface and Postmark adapter, the MJML templates and their build step, the outbox worker with `SKIP LOCKED` claiming and backoff, and the bounce webhook; verify retry and dead-letter behaviour with a forced provider failure.
8. Add nginx `try_files`, Traefik `/api` router, CSP and security headers; verify `/contact` and `/api/healthz` over TLS.
9. Add retention and cleanup jobs (spam purge, PII nulling, rate-limit counter sweep) as a scheduled container or host cron.
10. Add CI (typecheck, lint, unit, integration, migration dry-run, axe) and the backup/restore runbook.
11. Phase 3: admin session, inbox with filters and keyset pagination, status workflow with audit events, CSV export, stats, and field-definition editing.
12. Run the acceptance checks, measure the page budget, and document local preview plus deploy commands in the README.

## Acceptance checks

- `/contact` loads directly and survives a refresh, with no `.html` in the URL; `/index.html` redirects to `/`.
- The form renders exactly five inputs: subject dropdown, name, email, phone, message. Only phone is optional; submitting with phone empty returns `201`.
- The subject dropdown is populated from the database, ordered by `sort_order`, and excludes inactive subjects; adding a subject row makes it appear without a code change.
- The four non-subject inputs render from that subject's `contact_fields` rows in `sort_order`; setting `is_active = false` on one row removes it from the form on the next load with no deploy.
- Flipping `is_required` on a field row changes both the client's `required` attribute and the server's rejection behaviour for that subject.
- A payload containing an `answers` key absent from the subject's active field list is rejected with `422` and no row is written.
- A valid submission returns `201` with a reference, and the row is visible in Postgres with the correct subject, name, email, phone, message, `consent_privacy = true`, and `source`.
- Submitting the same message, subject, and email twice in one UTC day returns `200` with the original reference and creates exactly one row; the same message from a different email creates a second row.
- A filled honeypot returns a success-shaped response and stores nothing.
- A token older than 2 hours, a tampered token, or a cross-origin `POST` is rejected with the documented code and no row is written.
- The 6th submission within an hour from one IP hash returns `429` with `Retry-After`.
- A message with three URLs and a casino keyword is stored as `spam`, excluded from the inbox, stats, and notifications, and carries its `spam_reasons`.
- Every field rule in the validation table has a passing test for both accept and reject.
- An email with two `@` symbols, a leading or trailing dot in the local part, consecutive dots, an IP-literal domain, or a non-ASCII character is rejected with `422`; `sara@example.com` and `sara.o'brien+tag@mail.example.co.uk` are accepted.
- A name containing digits, emoji, or a URL is rejected; `Sara`, `Ó Súilleabháin`, `محمد`, and `عبد الرحمن` are accepted.
- A message containing emoji is accepted, including ZWJ families, flags, skin-tone modifiers, and keycaps; a message mixing Latin and Arabic with standard punctuation is accepted, and CRLF normalizes to LF.
- A message containing Cyrillic, CJK, mathematical operators, or Braille is rejected with the documented message.
- With `phoneCountry = AE`, the prefix dropdown offers 050, 052, 053, 054, 055, 056, 058, the number field caps at 7 digits, and `050 123 4567` stores as `971501234567` with `phone_country = 'AE'`.
- With `phoneCountry = AE`, a 6-digit or 8-digit number, or a prefix outside the list, is rejected with the documented message.
- With `phoneCountry = GB`, no prefix dropdown renders, and `020 7946 0958` stores as `442079460958`.
- A stored phone value contains digits only, matching `^[1-9][0-9]{6,14}$`, and a row with a phone but no `phone_country` is rejected by the database.
- `GET /api/contact/countries` returns ISO code, name, dial code, and flag for every supported country, with an `ETag` and `304` on revalidation.
- `GET /api/contact/token` returns a token with `Cache-Control: no-store`, and a `POST` using a token older than 2 hours or tampered is rejected with `422 FORM_TOKEN_INVALID`.
- A 4000-grapheme message built from ZWJ family emoji passes Zod and inserts without a database check violation, confirming the 48000 code-point bound is sufficient; a 48001 code-point message is rejected.
- Adding a row to `contact_countries` with a new `mobile_prefixes` entry makes that prefix appear in the UAE dropdown with no code change; a non-digit prefix is rejected by the table check.
- `.css`, `.js`, and `.csv` responses carry `max-age=300, must-revalidate`, while images and fonts carry `immutable`.
- An `answers` value containing a URL or casino keyword raises `spam_score` and appears in `spam_reasons`, and an `answers` value containing `<script>` is escaped in the admin email.
- Keyboard-only completion works end to end, the error summary receives focus, and axe reports zero serious or critical violations in default, error, and success states.
- Project CSS still contains exactly one width-based media query, and the form is usable at 320 px, 390 px portrait, landscape mobile, tablet, and desktop without horizontal overflow.
- The page's HTML + CSS + JS stays at or below 20 KB compressed with Turnstile disabled.
- `docker compose up` from a clean volume brings up `db`, runs `migrate` to completion, and leaves `api` healthy; `readyz` returns `503` while the database is down and recovers without a restart.
- A forced provider failure leaves the contact row committed and both outbox rows pending, and the worker delivers them after the provider recovers.
- An accepted submission produces exactly two emails: one to `ADMIN_NOTIFICATION_EMAIL` with `Reply-To` set to the guest's address, and one receipt to the guest. A quarantined spam row and a honeypot hit produce none.
- Changing `ADMIN_NOTIFICATION_EMAIL` in the environment and restarting redirects the admin notification with no code change; an empty or malformed value stops the API from starting with a clear error.
- Both templates render with images blocked, at 320 px and 600 px, in light and dark mode, and their plain-text parts contain the reference and message.
- A guest message containing `<script>` and `&` appears escaped and inert in both emails.
- A hard bounce webhook writes `email_suppression`, and the next submission to that address skips the receipt while still notifying the admin.
- Re-running the worker after a successful send produces no duplicate email, because `dedupe_key` is unique.
- Nightly backup restores into a scratch database and the restored row count matches the source.
- Retention job purges `spam` rows older than 30 days and nulls `ip_hash`/`user_agent` older than 90 days, verified against seeded fixtures.
- No secret value appears in the repo, the image, or the logs; `git grep` for each secret name returns only `.env.example` placeholders.

## Open decisions

Defaults chosen above; change any of these before step 2.

| Decision | Default | Alternative |
| --- | --- | --- |
| API host | Same origin, `PathPrefix('/api')` on the existing Traefik router | Subdomain `api.popnsbeach.com` |
| CAPTCHA | Off at launch, Turnstile behind a flag | Turnstile on from day one |
| Contact requirement | Name, email, and message required; phone optional | Phone required too |
| Field definitions | Seeded per subject as rows, edited by migration until Phase 3 | Admin UI for field editing in Phase 1 |
| Phone widget | Native selects with emoji flags, country list from the API | `intl-tel-input` widget, or `flag-icons` for real flags on Windows |
| UAE prefixes | 050, 052, 053, 054, 055, 056, 058 as data | Drop 053, or add landline prefixes |
| Extra fields | `answers` JSONB with a GIN index | One column per field, added by migration |
| Notifications | Postmark: admin notification to `ADMIN_NOTIFICATION_EMAIL` plus a guest receipt, both MJML HTML with text parts; optional Slack webhook | Email only, or add Slack at launch |
| Email provider | Postmark transactional stream | Resend, Amazon SES, or SMTP via the same `Mailer` interface |
| Admin dashboard | Phase 3, after the public form ships | Ship together |
| Retention | 24 months for resolved, 30 days for spam, 90 days for PII fields | Shorter 12-month window |
| Language | English only, `locale` stored for future Arabic/RTL | English + Arabic at launch |
