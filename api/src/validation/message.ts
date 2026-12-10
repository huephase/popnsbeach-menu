const MESSAGE_ALLOWED =
  /^[\p{Script=Latin}\p{Script=Arabic}\p{M}\p{Nd}\s.,!?;:'"()[\]/\-\u2013\u2014&%$#@*+=_\u2026\u060C\u061B\u061F\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Emoji_Component}\u200D\uFE0F]+$/u;

export const MESSAGE_INVALID =
  'Please use English or Arabic letters, numbers, and standard punctuation.';
export const MESSAGE_TOO_SHORT = 'Please write at least 10 characters.';
export const MESSAGE_TOO_LONG = 'Please keep your message under 4000 characters.';

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

export function countGraphemes(value: string): number {
  return [...segmenter.segment(value)].length;
}

export function normalizeMessage(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export type MessageValidation = { ok: true; value: string } | { ok: false; message: string };

export function validateMessage(input: string, minLength = 10, maxLength = 4000): MessageValidation {
  const value = normalizeMessage(input);
  const graphemes = countGraphemes(value);

  if (graphemes < minLength) {
    return { ok: false, message: MESSAGE_TOO_SHORT };
  }
  if (graphemes > maxLength) {
    return { ok: false, message: MESSAGE_TOO_LONG };
  }
  if (!MESSAGE_ALLOWED.test(value)) {
    return { ok: false, message: MESSAGE_INVALID };
  }

  return { ok: true, value };
}
