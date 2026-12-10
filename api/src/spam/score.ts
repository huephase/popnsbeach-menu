import { isDisposableOrRoleAddress } from '../validation/email.js';
import { countGraphemes } from '../validation/message.js';

export const SPAM_QUARANTINE_THRESHOLD = 6;
export const SPAM_REVIEW_THRESHOLD = 3;

const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const BANNED_PHRASES = [
  'casino',
  'viagra',
  'cialis',
  'pharmacy',
  'payday loan',
  'crypto giveaway',
  'bitcoin doubler',
  'betting bonus',
  'porn',
  'escort service',
  'work from home',
  'seo services',
  'buy backlinks',
  'free money',
  'make money online',
  'weight loss pills',
  'click here to claim',
];
const REPEATED_CHARACTER = /(.)\1{7,}/u;
const NAME_TOKEN = /@|:\/\/|www\.|\+?\d{7,}/;
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;

export interface SpamSignals {
  name: string;
  email: string;
  message: string;
  answers: Record<string, string | number | boolean>;
  ipSpamCount: number;
  turnstileFailed?: boolean;
}

export interface SpamScore {
  score: number;
  reasons: string[];
}

function answerStrings(answers: Record<string, string | number | boolean>): string[] {
  return Object.values(answers)
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value);
}

export function countUrls(value: string): number {
  return value.match(URL_PATTERN)?.length ?? 0;
}

export function scoreSpam(signals: SpamSignals): SpamScore {
  let score = 0;
  const reasons: string[] = [];

  const urls = countUrls(signals.message);
  if (urls > 2) {
    score += 4;
    reasons.push('urls');
  }

  const haystack = `${signals.message} ${answerStrings(signals.answers).join(' ')}`.toLowerCase();
  const banned = BANNED_PHRASES.find((phrase) => haystack.includes(phrase));
  if (banned !== undefined) {
    score += 5;
    reasons.push('banned_phrase');
  }

  if (countGraphemes(signals.message) < 15 && countUrls(signals.message) > 0) {
    score += 4;
    reasons.push('short_with_url');
  }

  const combined = [signals.message, ...answerStrings(signals.answers)].join(' ');
  const graphemes = countGraphemes(combined);
  if (graphemes >= 5) {
    let emoji = 0;
    for (const character of combined) {
      if (PICTOGRAPHIC.test(character)) {
        emoji += 1;
      }
    }
    if (emoji / graphemes > 0.3) {
      score += 2;
      reasons.push('emoji_ratio');
    }
  }

  const letters = signals.message.replace(/[^\p{L}]/gu, '');
  if (letters.length >= 20) {
    const uppercase = signals.message.replace(/[^\p{Lu}]/gu, '').length;
    if (uppercase / letters.length > 0.4) {
      score += 1;
      reasons.push('uppercase_ratio');
    }
  }

  if (REPEATED_CHARACTER.test(signals.message)) {
    score += 1;
    reasons.push('repeated_char');
  }

  if (NAME_TOKEN.test(signals.name)) {
    score += 3;
    reasons.push('name_token');
  }

  if (signals.ipSpamCount >= 2) {
    score += 3;
    reasons.push('ip_reputation');
  }

  if (signals.turnstileFailed === true) {
    score += 6;
    reasons.push('turnstile');
  }

  if (isDisposableOrRoleAddress(signals.email)) {
    score += 2;
    reasons.push('disposable_email');
  }

  return { score, reasons };
}

export function statusForScore(score: number): 'new' | 'spam' {
  return score >= SPAM_QUARANTINE_THRESHOLD ? 'spam' : 'new';
}
