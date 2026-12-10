import { sha256 } from './hash.js';

export function normalizeForDedupe(message: string): string {
  return message
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function dedupeHash(subjectSlug: string, message: string, email: string): Buffer {
  const material = `${subjectSlug}\u0000${normalizeForDedupe(message)}\u0000${email.trim().toLowerCase()}`;
  return sha256(material);
}
