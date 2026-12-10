import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export function sha256(value: string | Buffer): Buffer {
  return createHash('sha256').update(value).digest();
}

export function hmacSha256(secret: string, value: string | Buffer): Buffer {
  return createHmac('sha256', secret).update(value).digest();
}

export function ipHash(ip: string, secret: string): Buffer {
  return hmacSha256(secret, ip);
}

export function randomToken(bytes = 32): Buffer {
  return randomBytes(bytes);
}

export function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}
