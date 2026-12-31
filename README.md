# popnsbeach-menu

Static menu site for POPNS Beach, plus the contact form service in `api/`.

## Layout

| Path | Purpose |
| --- | --- |
| `index.html` | Menu page |
| `ipad.html` | Menu board for iPad presentation, served at `/ipad` |
| `contact.html` | Contact form |
| `privacy.html` | Privacy notice linked from the form |
| `admin.html` | Contact inbox for the venue team |
| `assets/css/popns_ipad.css` | iPad menu board styles |
| `assets/css/popns_contact.css` | Contact and privacy page styles |
| `assets/css/popns_admin.css` | Inbox styles |
| `assets/js/popns_ipad.js` | iPad board service worker registration and vertical tab keys |
| `ipad-sw.js` | Service worker scoped to `/ipad`, precaches the board and menu images |
| `assets/manifest-ipad.webmanifest` | Installable web app manifest for `/ipad` |
| `assets/js/popns_contact.js` | Contact form module |
| `assets/js/popns_contact_validation.js` | Validation shared with the API tests |
| `assets/js/popns_admin.js` | Inbox module |
| `api/` | Fastify service, migrations, worker, jobs |
| `nginx/default.conf` | Reverse proxy and static hosting |
| `docker-compose.yml` | db, migrate, api, worker, jobs, web |

## Running locally

```bash
cp .env.example .env          # then fill in the secrets
docker compose up --build
```

The site is served on <http://localhost:8080>, the API on the same origin under `/api`.
Migrations run once through the `migrate` service before `api` and `worker` start.

Without Docker, against a local PostgreSQL:

```bash
cd api
npm ci
npm run build:templates
npm run build
DATABASE_URL=postgres://user@localhost:5432/popns npm run migrate:up
DATABASE_URL=... node dist/src/server.js
```

## Environment

Every variable is validated at boot; the process exits with a readable message when one is
missing or malformed. See `.env.example` for the full list. The required ones are
`DATABASE_URL`, `FORM_TOKEN_SECRET`, `IP_HASH_SECRET`, `SITE_ORIGIN` and
`ADMIN_NOTIFICATION_EMAIL`. Generate the two secrets with `openssl rand -base64 48`.

`MAIL_ENABLED=false` keeps submissions working and leaves rows queued in the outbox, which is
what the test suite uses.

## Migrations

```bash
cd api
npm run migrate:up      # apply
npm run migrate:down    # roll back one
npm run migrate:dry     # print the SQL without applying
```

The API refuses to start when the latest applied migration is not the one it expects, so a
stale database fails loudly instead of serving broken queries.

## Admin inbox

Create or reset an operator account:

```bash
cd api
ADMIN_EMAIL=manager@popnsbeach.com \
ADMIN_PASSWORD='a long passphrase' \
ADMIN_TOTP_SECRET='' \
npm run admin:create
```

Then sign in at `/admin`. Sessions are httpOnly, `SameSite=Strict`, 8 hours absolute and 30
minutes idle. Set `ADMIN_TOTP_SECRET` to a base32 secret to require an authenticator code.

## Retention

```bash
docker compose run --rm jobs
```

Deletes spam after `RETENTION_SPAM_DAYS`, resolved and archived messages after
`RETENTION_RESOLVED_DAYS`, clears the network hash and browser string after
`RETENTION_PII_DAYS`, and sweeps expired sessions, delivered outbox rows and rate-limit
counters. Schedule it daily from cron or a platform scheduler.

## Tests

```bash
cd api
npm run lint
npm run typecheck
npm test
```

`npm test` needs a reachable PostgreSQL with the migrations applied; set `TEST_DATABASE_URL`
to point at it. The suite serialises its files because they share one database.

## Operations

- `GET /healthz` — process liveness, no database access.
- `GET /readyz` — database round trip with a 500 ms budget.
- `GET /metrics` — Prometheus text format, restricted to private networks in nginx.
- `POST /api/webhooks/postmark` — bounce and complaint suppression, authenticated with the
  `X-Popns-Webhook-Secret` header matching `MAIL_BOUNCE_WEBHOOK_SECRET`.

The outbox worker retries with a 60 s, 5 m, 30 m, 2 h, 6 h backoff and gives up after six
attempts or on a terminal provider rejection. Failed rows keep their `last_error` for triage.
