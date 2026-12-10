import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const FORM_TOKEN_MAX_AGE_MS = 2 * 60 * 60 * 1000;
export const FORM_TOKEN_MIN_AGE_MS = 3 * 1000;

export interface FormTokenPayload {
  v: 1;
  iat: number;
  n: string;
  source: string;
}

export type TokenVerification =
  | { ok: true; payload: FormTokenPayload }
  | { ok: false; reason: 'malformed' | 'signature' | 'expired' | 'too_fast' };

function sign(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url');
}

export function signFormToken(
  secret: string,
  source: string,
  now: number = Date.now(),
): { token: string; expiresIn: number } {
  const payload: FormTokenPayload = {
    v: 1,
    iat: Math.floor(now / 1000),
    n: randomBytes(12).toString('base64url'),
    source,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return {
    token: `${body}.${sign(secret, body)}`,
    expiresIn: Math.floor(FORM_TOKEN_MAX_AGE_MS / 1000),
  };
}

export function verifyFormToken(
  secret: string,
  token: string,
  now: number = Date.now(),
  options: { minAgeMs?: number; maxAgeMs?: number } = {},
): TokenVerification {
  const minAgeMs = options.minAgeMs ?? FORM_TOKEN_MIN_AGE_MS;
  const maxAgeMs = options.maxAgeMs ?? FORM_TOKEN_MAX_AGE_MS;

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { ok: false, reason: 'malformed' };
  }
  const [body, signature] = parts as [string, string];
  if (body.length === 0 || signature.length === 0) {
    return { ok: false, reason: 'malformed' };
  }

  const expected = sign(secret, body);
  const provided = Buffer.from(signature, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  if (
    provided.length !== expectedBuffer.length ||
    !timingSafeEqual(provided, expectedBuffer)
  ) {
    return { ok: false, reason: 'signature' };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (
    typeof payload !== 'object' ||
    payload === null ||
    (payload as { v?: unknown }).v !== 1 ||
    typeof (payload as { iat?: unknown }).iat !== 'number' ||
    typeof (payload as { n?: unknown }).n !== 'string' ||
    typeof (payload as { source?: unknown }).source !== 'string'
  ) {
    return { ok: false, reason: 'malformed' };
  }

  const parsed = payload as FormTokenPayload;
  const ageMs = now - parsed.iat * 1000;
  if (ageMs > maxAgeMs) {
    return { ok: false, reason: 'expired' };
  }
  if (ageMs < minAgeMs) {
    return { ok: false, reason: 'too_fast' };
  }

  return { ok: true, payload: parsed };
}
