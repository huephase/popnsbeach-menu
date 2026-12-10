const LOCAL_PART = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const TOP_LABEL = /^(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$/;
const NON_ASCII = /[^\x20-\x7E]/;
const CONTROL = /[\u0000-\u001F\u007F]/;
const NAME_ALLOWED = /^[\p{Script=Latin}\p{Script=Arabic}\p{M}\s'.-]+$/u;
const HAS_LETTER = /[\p{Script=Latin}\p{Script=Arabic}]/u;
const MESSAGE_ALLOWED =
    /^[\p{Script=Latin}\p{Script=Arabic}\p{M}\p{Nd}\s.,!?;:'"()[\]/\-\u2013\u2014&%$#@*+=_\u2026\u060C\u061B\u061F\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Emoji_Component}\u200D\uFE0F]+$/u;

export const EMAIL_MULTIPLE_AT = 'Please enter one email address, with a single @ symbol.';
export const EMAIL_INVALID = 'That email address does not look right.';
export const NAME_INVALID = 'Please use letters only in your name.';
export const MESSAGE_INVALID =
    'Please use English or Arabic letters, numbers, and standard punctuation.';
export const MESSAGE_TOO_SHORT = 'Please write at least 10 characters.';
export const MESSAGE_TOO_LONG = 'Please keep your message under 4000 characters.';

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

export function countGraphemes(value) {
    let count = 0;
    for (const _ of segmenter.segment(value)) {
        count += 1;
    }
    return count;
}

export function validateEmail(input) {
    const value = input.normalize('NFKC').trim();

    if (value.length === 0 || value.length > 254) {
        return { ok: false, message: EMAIL_INVALID };
    }
    if (NON_ASCII.test(value) || CONTROL.test(value) || /\s/.test(value)) {
        return { ok: false, message: EMAIL_INVALID };
    }

    const parts = value.split('@');
    if (parts.length > 2) {
        return { ok: false, message: EMAIL_MULTIPLE_AT };
    }
    if (parts.length !== 2) {
        return { ok: false, message: EMAIL_INVALID };
    }

    const [local, rawDomain] = parts;
    if (local.length === 0 || local.length > 64) {
        return { ok: false, message: EMAIL_INVALID };
    }
    if (!LOCAL_PART.test(local)) {
        return { ok: false, message: EMAIL_INVALID };
    }
    if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
        return { ok: false, message: EMAIL_INVALID };
    }
    if (local.startsWith('-') || local.endsWith('-')) {
        return { ok: false, message: EMAIL_INVALID };
    }

    const domain = rawDomain.toLowerCase();
    if (domain.length === 0 || domain.length > 255) {
        return { ok: false, message: EMAIL_INVALID };
    }
    if (domain.startsWith('[') || domain.endsWith(']') || domain.endsWith('.')) {
        return { ok: false, message: EMAIL_INVALID };
    }

    const labels = domain.split('.');
    if (labels.length < 2) {
        return { ok: false, message: EMAIL_INVALID };
    }
    for (const label of labels) {
        if (!DOMAIN_LABEL.test(label)) {
            return { ok: false, message: EMAIL_INVALID };
        }
    }
    if (!TOP_LABEL.test(labels[labels.length - 1])) {
        return { ok: false, message: EMAIL_INVALID };
    }

    return { ok: true, value: `${local}@${domain}` };
}

export function validateName(input) {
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

export function normalizeMessage(input) {
    return input
        .normalize('NFKC')
        .replace(/\r\n?/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export function validateMessage(input, minLength = 10, maxLength = 4000) {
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
