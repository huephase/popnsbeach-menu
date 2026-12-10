import type { MigrationBuilder } from 'node-pg-migrate';
import { countries } from './data/countries.js';

interface SubjectSeed {
  slug: string;
  label: string;
  description: string;
}

const subjects: SubjectSeed[] = [
  { slug: 'general-feedback', label: 'General feedback', description: 'Anything you would like to tell us about your visit' },
  { slug: 'service', label: 'Service & staff', description: 'How the team looked after you' },
  { slug: 'events', label: 'Events & bookings', description: 'A booking, a private event, or a group visit' },
  { slug: 'careers', label: 'Careers', description: 'Working with us, or an application you sent' },
  { slug: 'suppliers', label: 'Suppliers & vendors', description: 'Partnering with us, or a product you supply' },
];

interface FieldSeed {
  fieldKey: string;
  label: string;
  type: 'text' | 'email' | 'tel' | 'textarea';
  placeholder: string | null;
  helpText: string | null;
  isRequired: boolean;
  minLength: number | null;
  maxLength: number;
  sortOrder: number;
}

const fields: FieldSeed[] = [
  {
    fieldKey: 'name',
    label: 'Name',
    type: 'text',
    placeholder: 'Your name',
    helpText: null,
    isRequired: true,
    minLength: 1,
    maxLength: 80,
    sortOrder: 10,
  },
  {
    fieldKey: 'email',
    label: 'Email',
    type: 'email',
    placeholder: 'you@example.com',
    helpText: 'We reply to this address.',
    isRequired: true,
    minLength: null,
    maxLength: 254,
    sortOrder: 20,
  },
  {
    fieldKey: 'phone',
    label: 'Phone',
    type: 'tel',
    placeholder: null,
    helpText: 'Optional. Add it only if you would like a call back.',
    isRequired: false,
    minLength: null,
    maxLength: 32,
    sortOrder: 30,
  },
  {
    fieldKey: 'message',
    label: 'Message',
    type: 'textarea',
    placeholder: 'Please enter your message.',
    helpText: null,
    isRequired: true,
    minLength: 10,
    maxLength: 4000,
    sortOrder: 40,
  },
];

export const up = async (pgm: MigrationBuilder): Promise<void> => {
  for (const [index, subject] of subjects.entries()) {
    const inserted = (await pgm.db.query(
      `INSERT INTO contact_subjects (slug, label, description, sort_order)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [subject.slug, subject.label, subject.description, (index + 1) * 10],
    )) as { rows: Array<{ id: number }> };
    const subjectId = inserted.rows[0]?.id;
    if (subjectId === undefined) {
      throw new Error(`Failed to seed subject ${subject.slug}`);
    }

    for (const field of fields) {
      await pgm.db.query(
        `INSERT INTO contact_fields
           (subject_id, field_key, label, type, placeholder, help_text,
            is_required, min_length, max_length, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          subjectId,
          field.fieldKey,
          field.label,
          field.type,
          field.placeholder,
          field.helpText,
          field.isRequired,
          field.minLength,
          field.maxLength,
          field.sortOrder,
        ],
      );
    }
  }

  for (const [index, country] of countries.entries()) {
    await pgm.db.query(
      `INSERT INTO contact_countries (iso2, name, dial_code, mobile_prefixes, sort_order)
       VALUES ($1, $2, $3, $4, $5)`,
      [country.iso2, country.name, country.dialCode, country.mobilePrefixes, index + 1],
    );
  }

  pgm.sql(`
    DO $$
    DECLARE missing text;
    BEGIN
      SELECT string_agg(s.slug, ', ') INTO missing
      FROM contact_subjects s
      WHERE s.is_active
        AND NOT EXISTS (
          SELECT 1 FROM contact_fields f
          WHERE f.subject_id = s.id
            AND f.field_key = 'message'
            AND f.is_active
        );
      IF missing IS NOT NULL THEN
        RAISE EXCEPTION 'Active subjects without an active message field: %', missing;
      END IF;
    END $$;
  `);
};

export const down = (pgm: MigrationBuilder): void => {
  pgm.sql(`
    DELETE FROM contact_subjects;
    DELETE FROM contact_countries;
  `);
};
