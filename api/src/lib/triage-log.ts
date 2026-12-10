export const TRIAGE_PREFIX = {
  success: '✅✅✅✅✅✅',
  error: '❗❗❗❗❗❗',
  info: '🟡🟡🟡🟡🟡🟡',
  state: '⚪⚪⚪⚪⚪⚪',
  redo: '🟤🟤🟤🟤🟤🟤',
  critical: '❌❌❌❌❌❌',
} as const;

export type TriageKind = keyof typeof TRIAGE_PREFIX;

export interface TriageLogger {
  info: (context: Record<string, unknown>, message: string) => void;
  warn: (context: Record<string, unknown>, message: string) => void;
  error: (context: Record<string, unknown>, message: string) => void;
}

export function triage(kind: TriageKind, component: string, message: string): string {
  return `${TRIAGE_PREFIX[kind]} - [${component}] ${message}`;
}

export function consoleTriageLogger(): TriageLogger {
  const write = (
    level: 'info' | 'warn' | 'error',
    context: Record<string, unknown>,
    message: string,
  ): void => {
    const line = JSON.stringify({ ...context, level, time: new Date().toISOString(), message });
    if (level === 'error') {
      console.error(line);
      return;
    }
    if (level === 'warn') {
      console.warn(line);
      return;
    }
    console.log(line);
  };

  return {
    info: (context, message) => {
      write('info', context, message);
    },
    warn: (context, message) => {
      write('warn', context, message);
    },
    error: (context, message) => {
      write('error', context, message);
    },
  };
}
