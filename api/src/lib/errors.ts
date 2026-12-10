export type ErrorCode =
  | 'BAD_REQUEST'
  | 'ORIGIN_REJECTED'
  | 'DUPLICATE_SUBMISSION'
  | 'VALIDATION_FAILED'
  | 'FORM_TOKEN_INVALID'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'
  | 'NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'METHOD_NOT_ALLOWED'
  | 'INTERNAL';

export class AppError extends Error {
  override readonly name = 'AppError';

  constructor(
    readonly statusCode: number,
    readonly code: ErrorCode,
    message: string,
    readonly fields?: Record<string, string>,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export function validationFailed(
  fields: Record<string, string>,
  message = 'Please check the highlighted fields.',
): AppError {
  return new AppError(422, 'VALIDATION_FAILED', message, fields);
}

export function formTokenInvalid(message = 'This form has expired. Please reload the page.'): AppError {
  return new AppError(422, 'FORM_TOKEN_INVALID', message);
}

export function rateLimited(retryAfterSeconds: number): AppError {
  return new AppError(
    429,
    'RATE_LIMITED',
    'Too many messages from this connection. Please try again later.',
    undefined,
    { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))) },
  );
}

export function unavailable(message = 'The service is temporarily unavailable.'): AppError {
  return new AppError(503, 'UNAVAILABLE', message);
}

export function notFound(message = 'Not found.'): AppError {
  return new AppError(404, 'NOT_FOUND', message);
}

export function unauthorized(message = 'Sign in required.'): AppError {
  return new AppError(401, 'UNAUTHORIZED', message);
}

export function forbidden(message = 'Not allowed.'): AppError {
  return new AppError(403, 'FORBIDDEN', message);
}
