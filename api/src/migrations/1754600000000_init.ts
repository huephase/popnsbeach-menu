import type { MigrationBuilder } from 'node-pg-migrate';

export const up = (pgm: MigrationBuilder): void => {
  pgm.sql(`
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
             OR mobile_prefixes::text ~ '^\\{[0-9]+(,[0-9]+)*\\}$')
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
      contact_id  uuid NOT NULL REFERENCES contact (id) ON DELETE CASCADE,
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
  `);
};

export const down = (pgm: MigrationBuilder): void => {
  pgm.sql(`
    DROP TABLE IF EXISTS admin_sessions;
    DROP TABLE IF EXISTS admin_users;
    DROP TABLE IF EXISTS email_suppression;
    DROP TABLE IF EXISTS outbox;
    DROP TABLE IF EXISTS rate_limit_counter;
    DROP TABLE IF EXISTS contact_events;
    DROP TABLE IF EXISTS contact;
    DROP TABLE IF EXISTS contact_countries;
    DROP TABLE IF EXISTS contact_fields;
    DROP TABLE IF EXISTS contact_subjects;
    DROP TYPE IF EXISTS contact_field_type;
    DROP TYPE IF EXISTS contact_status;
    DROP EXTENSION IF EXISTS citext;
  `);
};
