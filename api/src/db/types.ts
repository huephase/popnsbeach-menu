import type { ColumnType, Generated } from 'kysely';

export type ContactStatus = 'new' | 'triaged' | 'in_progress' | 'resolved' | 'archived' | 'spam';

export type ContactFieldType =
  | 'text'
  | 'email'
  | 'tel'
  | 'textarea'
  | 'select'
  | 'rating'
  | 'date'
  | 'checkbox';

export type SuppressionReason = 'hard_bounce' | 'complaint' | 'manual';

export type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
export type NullableTimestamp = ColumnType<
  Date | null,
  Date | string | null | undefined,
  Date | string | null
>;
export type Bytea = ColumnType<Buffer, Buffer | Uint8Array | undefined, Buffer | Uint8Array>;
export type NullableBytea = ColumnType<
  Buffer | null,
  Buffer | Uint8Array | null | undefined,
  Buffer | Uint8Array | null
>;
export type JsonColumn = ColumnType<unknown, unknown, unknown>;

export interface ContactSubjectsTable {
  id: Generated<number>;
  slug: string;
  label: string;
  description: string | null;
  sort_order: Generated<number>;
  is_active: Generated<boolean>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ContactFieldsTable {
  id: Generated<number>;
  subject_id: number;
  field_key: string;
  label: string;
  type: ContactFieldType;
  placeholder: string | null;
  help_text: string | null;
  is_required: Generated<boolean>;
  min_length: number | null;
  max_length: number | null;
  options: JsonColumn | null;
  sort_order: Generated<number>;
  is_active: Generated<boolean>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ContactCountriesTable {
  iso2: string;
  name: string;
  short_name: string | null;
  dial_code: string;
  mobile_prefixes: Generated<string[]>;
  sort_order: Generated<number>;
  is_active: Generated<boolean>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ContactTable {
  id: Generated<string>;
  reference: string;
  subject_id: number;
  name: string;
  email: string;
  phone: string | null;
  phone_country: string | null;
  message: string;
  answers: JsonColumn;
  source: Generated<string>;
  locale: Generated<string>;
  consent_privacy: Generated<boolean>;
  status: Generated<ContactStatus>;
  spam_score: Generated<number>;
  spam_reasons: Generated<string[]>;
  dedupe_hash: Bytea;
  dedupe_bucket: ColumnType<Date, never, never>;
  ip_hash: NullableBytea;
  user_agent: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ContactEventsTable {
  id: Generated<string>;
  contact_id: string;
  actor: string;
  action: string;
  from_status: ContactStatus | null;
  to_status: ContactStatus | null;
  note: string | null;
  created_at: Timestamp;
}

export interface RateLimitCounterTable {
  bucket_key: string;
  window_start: Timestamp;
  hits: Generated<number>;
}

export interface OutboxTable {
  id: Generated<string>;
  dedupe_key: string;
  topic: string;
  provider: Generated<string>;
  recipient: string;
  payload: JsonColumn;
  attempts: Generated<number>;
  available_at: Timestamp;
  locked_at: NullableTimestamp;
  locked_by: string | null;
  processed_at: NullableTimestamp;
  provider_message_id: string | null;
  last_error: string | null;
}

export interface EmailSuppressionTable {
  email: string;
  reason: SuppressionReason;
  detail: string | null;
  created_at: Timestamp;
}

export interface AdminUsersTable {
  id: Generated<string>;
  email: string;
  password_hash: string;
  totp_secret: string | null;
  is_active: Generated<boolean>;
  last_login_at: NullableTimestamp;
  created_at: Timestamp;
}

export interface AdminSessionsTable {
  id: Bytea;
  admin_user_id: string;
  expires_at: Timestamp;
  created_at: Timestamp;
  ip_hash: NullableBytea;
  user_agent: string | null;
}

export interface Database {
  contact_subjects: ContactSubjectsTable;
  contact_fields: ContactFieldsTable;
  contact_countries: ContactCountriesTable;
  contact: ContactTable;
  contact_events: ContactEventsTable;
  rate_limit_counter: RateLimitCounterTable;
  outbox: OutboxTable;
  email_suppression: EmailSuppressionTable;
  admin_users: AdminUsersTable;
  admin_sessions: AdminSessionsTable;
}
