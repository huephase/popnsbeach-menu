import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEmail } from '../../src/validation/email.js';
import { validateName } from '../../src/validation/name.js';
import { countGraphemes, validateMessage } from '../../src/validation/message.js';
import { validatePhone } from '../../src/validation/phone.js';

const UAE_PREFIXES = ['050', '052', '053', '054', '055', '056', '058'];

test('email accepts ordinary addresses and lowercases the domain', () => {
  const result = validateEmail('  Sara.Ahmed@Example.COM ');
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.value, 'Sara.Ahmed@example.com');
});

test('email accepts plus addressing and subdomains', () => {
  assert.equal(validateEmail('a+tag@mail.example.co.uk').ok, true);
  assert.equal(validateEmail("o'brien@example.com").ok, true);
});

test('email rejects two @ symbols with a specific message', () => {
  const result = validateEmail('a@@b.com');
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.message, /single @/);
});

test('email rejects the malformed cases the plan lists', () => {
  for (const value of [
    '',
    'plainaddress',
    'a@b',
    'a@.com',
    'a@b..com',
    '.a@b.com',
    'a.@b.com',
    'a b@c.com',
    'a@b.com.',
    'a@-b.com',
    'a@b.c',
    `${'a'.repeat(65)}@b.com`,
    `${'a'.repeat(250)}@b.com`,
    'üser@example.com',
  ]) {
    assert.equal(validateEmail(value).ok, false, `expected rejection for ${JSON.stringify(value)}`);
  }
});

test('name accepts Latin and Arabic letters with diacritics', () => {
  assert.equal(validateName('  Sara   Ahmed ').ok, true);
  assert.equal(validateName("O'Brien-Smith").ok, true);
  assert.equal(validateName('محمد').ok, true);
  assert.equal(validateName('Zoë').ok, true);
});

test('name rejects digits, links and empty input', () => {
  for (const value of ['', '   ', 'Sara123', 'http://x.example', 'a@b.com', '!!!']) {
    assert.equal(validateName(value).ok, false, `expected rejection for ${JSON.stringify(value)}`);
  }
});

test('message counts graphemes rather than code units', () => {
  assert.equal(countGraphemes('👨‍👩‍👧‍👦'), 1);
  assert.equal(countGraphemes('مرحبا'), 5);
});

test('message enforces the length window and normalises newlines', () => {
  assert.equal(validateMessage('short').ok, false);
  const ok = validateMessage('Line one\r\n\r\n\r\n\r\nLine two is here.');
  assert.equal(ok.ok, true);
  assert.equal(ok.ok && ok.value, 'Line one\n\nLine two is here.');
  assert.equal(validateMessage('a'.repeat(4001)).ok, false);
});

test('message rejects control characters and markup', () => {
  assert.equal(validateMessage('Hello <script>alert(1)</script> world').ok, false);
  assert.equal(validateMessage('Hello\u0000 world again').ok, false);
});

test('message accepts Arabic, punctuation and emoji', () => {
  assert.equal(validateMessage('الطعام كان رائعًا، شكرًا لكم!').ok, true);
  assert.equal(validateMessage('Great coffee ☕ and lovely staff 🌊').ok, true);
});

test('UAE phone requires a known mobile prefix and seven digits', () => {
  const good = validatePhone({ digits: '0501234567', country: 'AE', mobilePrefixes: UAE_PREFIXES });
  assert.equal(good.ok, true);
  assert.equal(good.ok && good.e164, '971501234567');

  const badPrefix = validatePhone({ digits: '0201234567', country: 'AE', mobilePrefixes: UAE_PREFIXES });
  assert.equal(badPrefix.ok, false);

  const short = validatePhone({ digits: '050123456', country: 'AE', mobilePrefixes: UAE_PREFIXES });
  assert.equal(short.ok, false);
});

test('international phone numbers are validated against their country', () => {
  const gb = validatePhone({ digits: '07911123456', country: 'GB', mobilePrefixes: [] });
  assert.equal(gb.ok, true);
  assert.equal(gb.ok && gb.e164, '447911123456');

  const nonsense = validatePhone({ digits: '123', country: 'GB', mobilePrefixes: [] });
  assert.equal(nonsense.ok, false);
});
