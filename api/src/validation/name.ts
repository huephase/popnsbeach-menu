const NAME_ALLOWED = /^[\p{Script=Latin}\p{Script=Arabic}\p{M}\s'.-]+$/u;
const HAS_LETTER = /[\p{Script=Latin}\p{Script=Arabic}]/u;

export const NAME_INVALID = 'Please use letters only in your name.';

export type NameValidation = { ok: true; value: string } | { ok: false; message: string };

export function validateName(input: string): NameValidation {
  const collapsed = input.normalize('NFKC').replace(/\s+/g, ' ').trim();

  if (collapsed.length === 0 || collapsed.length > 80) {
    return { ok: false, message: NAME_INVALID };
  }
  if (collapsed.includes('@') || collapsed.includes('://')) {
    return { ok: false, message: NAME_INVALID };
  }
  if (!NAME_ALLOWED.test(collapsed) || !HAS_LETTER.test(collapsed)) {
    return { ok: false, message: NAME_INVALID };
  }

  return { ok: true, value: collapsed };
}
