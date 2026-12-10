import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function encode(value: number, length: number): string {
  let output = '';
  let remaining = value;
  for (let index = 0; index < length; index += 1) {
    output = `${ALPHABET[remaining % 32]}${output}`;
    remaining = Math.floor(remaining / 32);
  }
  return output;
}

export function generateRequestId(now: number = Date.now()): string {
  const time = encode(now, 10);
  let random = '';
  for (const byte of randomBytes(6)) {
    random += ALPHABET[byte % 32];
  }
  return `${time}${random}`;
}
