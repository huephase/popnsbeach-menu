import { isValidPhoneNumber, parsePhoneNumberFromString } from 'libphonenumber-js/max';

export const PHONE_PREFIX_REQUIRED = 'Please choose your mobile prefix.';
export const PHONE_UAE_LENGTH = 'A UAE mobile number has 7 digits after the prefix.';
export const PHONE_INVALID = 'That does not look like a valid number for the selected country.';
export const PHONE_COUNTRY_REQUIRED = 'Please choose a country for your phone number.';

export interface PhoneValidationInput {
  digits: string;
  country: string;
  mobilePrefixes: string[];
}

export type PhoneValidation =
  | { ok: true; e164: string; country: string }
  | { ok: false; message: string };

export function normalizePhoneDigits(input: string): string {
  return input.replace(/[\s().-]/g, '').replace(/^\+/, '');
}

export function validatePhone(input: PhoneValidationInput): PhoneValidation {
  const country = input.country.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) {
    return { ok: false, message: PHONE_COUNTRY_REQUIRED };
  }

  const digits = normalizePhoneDigits(input.digits);
  if (!/^[0-9]+$/.test(digits)) {
    return { ok: false, message: PHONE_INVALID };
  }

  if (country === 'AE') {
    if (digits.length !== 10) {
      return { ok: false, message: PHONE_UAE_LENGTH };
    }
    const prefix = digits.slice(0, 3);
    if (!input.mobilePrefixes.includes(prefix)) {
      return { ok: false, message: PHONE_PREFIX_REQUIRED };
    }
    if (!isValidPhoneNumber(digits, 'AE')) {
      return { ok: false, message: PHONE_INVALID };
    }
    return { ok: true, e164: `971${digits.slice(1)}`, country };
  }

  if (digits.length < 4 || digits.length > 15) {
    return { ok: false, message: PHONE_INVALID };
  }

  const parsed = parsePhoneNumberFromString(digits, country as never);
  if (parsed === undefined || !parsed.isValid()) {
    return { ok: false, message: PHONE_INVALID };
  }

  const e164 = parsed.number.replace('+', '');
  if (!/^[1-9][0-9]{6,14}$/.test(e164)) {
    return { ok: false, message: PHONE_INVALID };
  }

  return { ok: true, e164, country };
}

export function formatNational(phoneDigits: string, country: string): string {
  const parsed = parsePhoneNumberFromString(`+${phoneDigits}`, country as never);
  return parsed?.formatNational() ?? phoneDigits;
}
