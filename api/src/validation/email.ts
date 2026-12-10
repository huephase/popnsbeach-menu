const LOCAL_PART = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const TOP_LABEL = /^(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$/;
const NON_ASCII = /[^\x20-\x7E]/;
const CONTROL = /[\u0000-\u001F\u007F]/;

export const EMAIL_MULTIPLE_AT = 'Please enter one email address, with a single @ symbol.';
export const EMAIL_INVALID = 'That email address does not look right.';

export type EmailValidation =
  | { ok: true; value: string; local: string; domain: string }
  | { ok: false; message: string };

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  '10minutemail.com',
  'tempmail.com',
  'temp-mail.org',
  'throwawaymail.com',
  'yopmail.com',
  'sharklasers.com',
  'trashmail.com',
  'getnada.com',
  'dispostable.com',
  'maildrop.cc',
]);

const ROLE_LOCAL_PARTS = new Set([
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'postmaster',
  'abuse',
  'admin',
  'root',
  'webmaster',
]);

export function validateEmail(input: string): EmailValidation {
  const value = input.normalize('NFKC').trim();

  if (value.length === 0 || value.length > 254) {
    return { ok: false, message: EMAIL_INVALID };
  }
  if (NON_ASCII.test(value) || CONTROL.test(value) || /\s/.test(value)) {
    return { ok: false, message: EMAIL_INVALID };
  }

  const parts = value.split('@');
  if (parts.length > 2) {
    return { ok: false, message: EMAIL_MULTIPLE_AT };
  }
  if (parts.length !== 2) {
    return { ok: false, message: EMAIL_INVALID };
  }

  const [local, rawDomain] = parts as [string, string];
  if (local.length === 0 || local.length > 64) {
    return { ok: false, message: EMAIL_INVALID };
  }
  if (!LOCAL_PART.test(local)) {
    return { ok: false, message: EMAIL_INVALID };
  }
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return { ok: false, message: EMAIL_INVALID };
  }
  if (local.startsWith('-') || local.endsWith('-')) {
    return { ok: false, message: EMAIL_INVALID };
  }

  const domain = rawDomain.toLowerCase();
  if (domain.length === 0 || domain.length > 255) {
    return { ok: false, message: EMAIL_INVALID };
  }
  if (domain.startsWith('[') || domain.endsWith(']') || domain.endsWith('.')) {
    return { ok: false, message: EMAIL_INVALID };
  }

  const labels = domain.split('.');
  if (labels.length < 2) {
    return { ok: false, message: EMAIL_INVALID };
  }
  for (const label of labels) {
    if (!DOMAIN_LABEL.test(label)) {
      return { ok: false, message: EMAIL_INVALID };
    }
  }
  const topLabel = labels[labels.length - 1] as string;
  if (!TOP_LABEL.test(topLabel)) {
    return { ok: false, message: EMAIL_INVALID };
  }

  return { ok: true, value: `${local}@${domain}`, local, domain };
}

export function isDisposableOrRoleAddress(email: string): boolean {
  const at = email.lastIndexOf('@');
  if (at < 0) {
    return false;
  }
  const local = email.slice(0, at).toLowerCase();
  const domain = email.slice(at + 1).toLowerCase();
  return DISPOSABLE_DOMAINS.has(domain) || ROLE_LOCAL_PARTS.has(local);
}
