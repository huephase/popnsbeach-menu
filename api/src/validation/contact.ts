import { validateEmail } from './email.js';
import { validateMessage } from './message.js';
import { validateName } from './name.js';
import { validatePhone } from './phone.js';

export const CORE_FIELD_KEYS = ['name', 'email', 'phone', 'message'] as const;
export type CoreFieldKey = (typeof CORE_FIELD_KEYS)[number];

export type FieldType =
  | 'text'
  | 'email'
  | 'tel'
  | 'textarea'
  | 'select'
  | 'rating'
  | 'date'
  | 'checkbox';

export interface FieldOption {
  value: string;
  label: string;
}

export interface FieldDefinition {
  fieldKey: string;
  label: string;
  type: FieldType;
  isRequired: boolean;
  minLength: number | null;
  maxLength: number | null;
  options: FieldOption[] | null;
}

export interface ContactPayload {
  subject: string;
  name?: string | undefined;
  email?: string | undefined;
  phone?: string | null | undefined;
  phoneCountry?: string | null | undefined;
  message?: string | undefined;
  answers?: Record<string, unknown> | undefined;
  source?: string | undefined;
  formToken: string;
  website?: string | undefined;
  turnstileToken?: string | undefined;
}

export interface ValidatedContact {
  name: string;
  email: string;
  phone: string | null;
  phoneCountry: string | null;
  message: string;
  answers: Record<string, string | number | boolean>;
}

export type SubmissionValidation =
  | { ok: true; values: ValidatedContact }
  | { ok: false; errors: Record<string, string> };

const ENVELOPE_KEYS = new Set([
  'subject',
  'name',
  'email',
  'phone',
  'phoneCountry',
  'message',
  'answers',
  'source',
  'formToken',
  'website',
  'turnstileToken',
]);

const REQUIRED_MESSAGE = 'Please fill in this field.';
const UNKNOWN_FIELD_MESSAGE = 'This field is not part of this form.';

function isCoreKey(key: string): key is CoreFieldKey {
  return (CORE_FIELD_KEYS as readonly string[]).includes(key);
}

function asText(value: unknown): string | null {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function validateOptionValue(field: FieldDefinition, value: string): string | null {
  const options = field.options ?? [];
  const match = options.find((option) => option.value === value);
  if (match === undefined) {
    return `Please choose one of the listed options.`;
  }
  return null;
}

function validateDate(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return 'Please enter a valid date.';
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return 'Please enter a valid date.';
  }
  return null;
}

function validateRating(value: string): string | null {
  if (!/^[1-5]$/.test(value)) {
    return 'Please choose a rating from 1 to 5.';
  }
  return null;
}

export function validateSubmission(
  fields: FieldDefinition[],
  payload: ContactPayload,
  mobilePrefixes: string[],
): SubmissionValidation {
  const errors: Record<string, string> = {};
  const activeKeys = new Set(fields.map((field) => field.fieldKey));

  for (const key of Object.keys(payload)) {
    if (!ENVELOPE_KEYS.has(key) && !activeKeys.has(key)) {
      errors[key] = UNKNOWN_FIELD_MESSAGE;
    }
  }

  const answersInput = payload.answers ?? {};
  for (const key of Object.keys(answersInput)) {
    if (!activeKeys.has(key) || isCoreKey(key)) {
      errors[key] = UNKNOWN_FIELD_MESSAGE;
    }
  }

  const answers: Record<string, string | number | boolean> = {};
  const values: Partial<ValidatedContact> = {};

  for (const field of fields) {
    const raw = isCoreKey(field.fieldKey)
      ? (payload[field.fieldKey] as unknown)
      : answersInput[field.fieldKey];

    if (field.type === 'checkbox') {
      const checked = raw === true || raw === 'true' || raw === 'on' || raw === 1;
      if (!checked && field.isRequired) {
        errors[field.fieldKey] = REQUIRED_MESSAGE;
        continue;
      }
      if (!isCoreKey(field.fieldKey)) {
        answers[field.fieldKey] = checked;
      }
      continue;
    }

    const text = asText(raw);
    const trimmed = text === null ? '' : text.trim();

    if (trimmed.length === 0) {
      if (field.isRequired) {
        errors[field.fieldKey] = REQUIRED_MESSAGE;
      } else if (field.fieldKey === 'phone') {
        values.phone = null;
        values.phoneCountry = null;
      }
      continue;
    }

    switch (field.type) {
      case 'email': {
        const result = validateEmail(trimmed);
        if (!result.ok) {
          errors[field.fieldKey] = result.message;
        } else {
          values.email = result.value;
        }
        break;
      }
      case 'text': {
        if (field.fieldKey === 'name') {
          const result = validateName(trimmed);
          if (!result.ok) {
            errors[field.fieldKey] = result.message;
          } else {
            values.name = result.value;
          }
          break;
        }
        const min = field.minLength ?? 0;
        const max = field.maxLength ?? 4000;
        if (trimmed.length < min) {
          errors[field.fieldKey] = `Please write at least ${min} characters.`;
        } else if (trimmed.length > max) {
          errors[field.fieldKey] = `Please keep this under ${max} characters.`;
        } else {
          answers[field.fieldKey] = trimmed;
        }
        break;
      }
      case 'textarea': {
        const result = validateMessage(
          trimmed,
          field.minLength ?? 10,
          field.maxLength ?? 4000,
        );
        if (!result.ok) {
          errors[field.fieldKey] = result.message;
        } else if (field.fieldKey === 'message') {
          values.message = result.value;
        } else {
          answers[field.fieldKey] = result.value;
        }
        break;
      }
      case 'tel': {
        const country = (payload.phoneCountry ?? '').trim().toUpperCase();
        const result = validatePhone({
          digits: trimmed,
          country,
          mobilePrefixes,
        });
        if (!result.ok) {
          errors[field.fieldKey] = result.message;
        } else {
          values.phone = result.e164;
          values.phoneCountry = result.country;
        }
        break;
      }
      case 'select': {
        const problem = validateOptionValue(field, trimmed);
        if (problem !== null) {
          errors[field.fieldKey] = problem;
        } else {
          answers[field.fieldKey] = trimmed;
        }
        break;
      }
      case 'rating': {
        const problem = validateRating(trimmed);
        if (problem !== null) {
          errors[field.fieldKey] = problem;
        } else {
          answers[field.fieldKey] = Number(trimmed);
        }
        break;
      }
      case 'date': {
        const problem = validateDate(trimmed);
        if (problem !== null) {
          errors[field.fieldKey] = problem;
        } else {
          answers[field.fieldKey] = trimmed;
        }
        break;
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  if (
    values.name === undefined ||
    values.email === undefined ||
    values.message === undefined
  ) {
    return { ok: false, errors: { form: REQUIRED_MESSAGE } };
  }

  return {
    ok: true,
    values: {
      name: values.name,
      email: values.email,
      phone: values.phone ?? null,
      phoneCountry: values.phoneCountry ?? null,
      message: values.message,
      answers,
    },
  };
}
