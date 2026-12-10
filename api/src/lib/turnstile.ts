export interface TurnstileResult {
  ok: boolean;
  errorCodes: string[];
}

export async function verifyTurnstile(
  secret: string,
  token: string,
  remoteIp: string,
): Promise<TurnstileResult> {
  const body = new URLSearchParams({ secret, response: token, remoteip: remoteIp });

  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(5_000),
  });

  if (!response.ok) {
    throw new Error(`Turnstile siteverify responded ${response.status}`);
  }

  const payload = (await response.json()) as {
    success?: boolean;
    'error-codes'?: string[];
  };

  return {
    ok: payload.success === true,
    errorCodes: payload['error-codes'] ?? [],
  };
}
