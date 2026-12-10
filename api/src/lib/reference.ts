import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const REFERENCE_PREFIX = 'FB-';
export const REFERENCE_LENGTH = 6;

export function generateReference(length = REFERENCE_LENGTH): string {
  let body = '';
  while (body.length < length) {
    for (const byte of randomBytes(length)) {
      body += ALPHABET[byte % ALPHABET.length];
      if (body.length === length) {
        break;
      }
    }
  }
  return `${REFERENCE_PREFIX}${body}`;
}

export function isReference(value: string): boolean {
  return new RegExp(`^${REFERENCE_PREFIX}[${ALPHABET}]{${REFERENCE_LENGTH}}$`).test(value);
}
