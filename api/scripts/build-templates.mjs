import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import mjml2html from 'mjml';

const templatesDir = new URL('../src/mail/templates/', import.meta.url);
const outputPath = new URL('../src/mail/templates/compiled.json', import.meta.url);

const subjects = {
  'admin-notification': 'New contact {{reference}} — {{subjectLabel}}',
  'guest-receipt': 'We received your message — {{reference}}',
};

const requiredPlaceholders = {
  'admin-notification': ['{{reference}}', '{{message}}'],
  'guest-receipt': ['{{reference}}', '{{message}}', '{{logoUrl}}'],
};

const files = readdirSync(templatesDir)
  .filter((file) => file.endsWith('.mjml'))
  .sort();

const compiled = {};

for (const file of files) {
  const name = basename(file, '.mjml');
  const source = readFileSync(join(templatesDir.pathname, file), 'utf8');
  const result = await mjml2html(source, { validationLevel: 'strict' });

  if (result.errors.length > 0) {
    for (const error of result.errors) {
      console.error(`${file}:${error.line} ${error.message}`);
    }
    process.exitCode = 1;
    continue;
  }

  const text = readFileSync(join(templatesDir.pathname, `${name}.txt`), 'utf8');
  const subject = subjects[name];
  if (subject === undefined) {
    console.error(`${file}: no subject line configured`);
    process.exitCode = 1;
    continue;
  }

  for (const placeholder of requiredPlaceholders[name] ?? ['{{reference}}', '{{message}}']) {
    if (!result.html.includes(placeholder)) {
      console.error(`${file}: compiled HTML lost the ${placeholder} placeholder`);
      process.exitCode = 1;
    }
  }

  compiled[name] = { subject, html: result.html, text };
  console.log(`${name}: ${result.html.length} bytes html, ${text.length} bytes text`);
}

writeFileSync(outputPath, `${JSON.stringify(compiled, null, 2)}\n`);
