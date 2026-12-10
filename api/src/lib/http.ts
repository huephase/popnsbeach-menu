import type { FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { AppError } from './errors.js';

export function clientIp(request: FastifyRequest): string {
  return request.ip;
}

export function deriveLocale(acceptLanguage: string | undefined): string {
  if (acceptLanguage === undefined) {
    return 'en';
  }
  for (const part of acceptLanguage.split(',')) {
    const tag = part.split(';')[0]?.trim() ?? '';
    const match = /^([a-zA-Z]{2})(?:-([a-zA-Z]{2}))?$/.exec(tag);
    if (match !== null) {
      const language = (match[1] as string).toLowerCase();
      const region = match[2];
      return region === undefined ? language : `${language}-${region.toUpperCase()}`;
    }
  }
  return 'en';
}

export function assertSameOrigin(request: FastifyRequest, siteOrigin: string): void {
  const origin = request.headers.origin;
  const fetchSite = request.headers['sec-fetch-site'];

  if (typeof origin === 'string' && origin.length > 0) {
    const allowed = new Set([siteOrigin]);
    if (siteOrigin.includes('://localhost') || siteOrigin.includes('://127.0.0.1')) {
      allowed.add(siteOrigin.replace('127.0.0.1', 'localhost'));
      allowed.add(siteOrigin.replace('localhost', '127.0.0.1'));
    }
    if (!allowed.has(origin)) {
      throw new AppError(403, 'ORIGIN_REJECTED', 'This form can only be submitted from the site.');
    }
    return;
  }

  if (typeof fetchSite === 'string' && (fetchSite === 'same-origin' || fetchSite === 'none')) {
    return;
  }

  throw new AppError(403, 'ORIGIN_REJECTED', 'This form can only be submitted from the site.');
}

export function applySecurityHeaders(reply: FastifyReply, production: boolean): void {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  reply.header('Cross-Origin-Opener-Policy', 'same-origin');
  reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  if (production) {
    reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

export function etagFor(body: string): string {
  return `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`;
}

export function ifNoneMatch(request: FastifyRequest, etag: string): boolean {
  const header = request.headers['if-none-match'];
  if (typeof header !== 'string') {
    return false;
  }
  return header
    .split(',')
    .map((value) => value.trim())
    .some((value) => value === etag || value === '*');
}
