import compiled from './templates/compiled.json' with { type: 'json' };
import { countGraphemes } from '../validation/message.js';

export type TemplateName = 'admin-notification' | 'guest-receipt';

interface CompiledTemplate {
  subject: string;
  html: string;
  text: string;
}

const templates = compiled as Record<string, CompiledTemplate>;

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

export function capGraphemes(value: string, limit = 4000): string {
  if (countGraphemes(value) <= limit) {
    return value;
  }
  let output = '';
  let count = 0;
  for (const { segment } of new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(value)) {
    if (count >= limit) {
      break;
    }
    output += segment;
    count += 1;
  }
  return `${output}…`;
}

export function renderTemplate(
  template: string,
  data: Record<string, string>,
  escape: (value: string) => string,
): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_match, key: string) => {
    const value = data[key];
    return value === undefined ? '' : escape(value);
  });
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function renderEmail(name: TemplateName, data: Record<string, string>): RenderedEmail {
  const template = templates[name];
  if (template === undefined) {
    throw new Error(`Unknown email template: ${name}`);
  }
  const safeData: Record<string, string> = { ...data };
  if (safeData.message !== undefined) {
    safeData.message = capGraphemes(safeData.message);
  }
  return {
    subject: renderTemplate(template.subject, safeData, (value) => value.replace(/[\r\n]+/g, ' ')),
    html: renderTemplate(template.html, safeData, escapeHtml),
    text: renderTemplate(template.text, safeData, (value) => value),
  };
}
