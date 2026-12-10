import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { renderEmail, escapeHtml, capGraphemes } from '../../src/mail/render.js';
import { validateEmail } from '../../src/validation/email.js';
import { validateName } from '../../src/validation/name.js';
import { validateMessage } from '../../src/validation/message.js';

const sharedModulePath = pathToFileURL(
  resolve(process.cwd(), '..', 'assets', 'js', 'popns_contact_validation.js'),
).href;

interface SharedValidation {
  validateEmail: (value: string) => { ok: boolean; message?: string };
  validateName: (value: string) => { ok: boolean; message?: string };
  validateMessage: (value: string, min?: number, max?: number) => { ok: boolean; message?: string };
}

const shared = (await import(sharedModulePath)) as SharedValidation;

const EMAIL_FIXTURES = [
  'sara@example.com',
  'Sara.Ahmed@Example.COM',
  'a+tag@mail.example.co.uk',
  "o'brien@example.com",
  'a@@b.com',
  'plainaddress',
  'a@b',
  'a@.com',
  'a@b..com',
  '.a@b.com',
  'a.@b.com',
  'a b@c.com',
  'a@b.com.',
  'üser@example.com',
  '',
];

const NAME_FIXTURES = ['Sara Ahmed', "O'Brien-Smith", 'محمد', 'Zoë', 'Sara123', 'a@b.com', '!!!', ''];

const MESSAGE_FIXTURES = [
  'Waited about 20 minutes for two coffees at 11am.',
  'الطعام كان رائعًا، شكرًا لكم!',
  'Great coffee ☕ and lovely staff 🌊',
  'short',
  'Hello <script>alert(1)</script> world',
  'a'.repeat(4001),
];

test('client and server email validation agree', () => {
  for (const value of EMAIL_FIXTURES) {
    assert.equal(
      shared.validateEmail(value).ok,
      validateEmail(value).ok,
      `email mismatch for ${JSON.stringify(value)}`,
    );
  }
});

test('client and server name validation agree', () => {
  for (const value of NAME_FIXTURES) {
    assert.equal(
      shared.validateName(value).ok,
      validateName(value).ok,
      `name mismatch for ${JSON.stringify(value)}`,
    );
  }
});

test('client and server message validation agree', () => {
  for (const value of MESSAGE_FIXTURES) {
    assert.equal(
      shared.validateMessage(value).ok,
      validateMessage(value).ok,
      `message mismatch for ${JSON.stringify(value)}`,
    );
  }
});

test('templates escape interpolated values', () => {
  const rendered = renderEmail('admin-notification', {
    reference: 'FB-ABC123',
    subjectLabel: 'General feedback',
    name: '<script>alert(1)</script>',
    email: 'sara@example.com',
    phone: '—',
    source: 'web',
    receivedAt: '1 Dec 2026',
    spamScore: '0',
    message: 'Hi <b>there</b> & welcome',
    adminUrl: 'https://popnsbeach.com/admin?contact=1',
    replyTo: 'sara@example.com',
  });

  assert.equal(rendered.html.includes('<script>'), false);
  assert.equal(rendered.html.includes('&lt;script&gt;'), true);
  assert.equal(rendered.html.includes('Hi &lt;b&gt;there&lt;/b&gt; &amp; welcome'), true);
  assert.equal(rendered.text.includes('Hi <b>there</b> & welcome'), true);
  assert.equal(rendered.subject, 'New contact FB-ABC123 — General feedback');
});

test('receipt carries no reference, and shows the logo and privacy link in html', () => {
  const rendered = renderEmail('guest-receipt', {
    reference: 'FB-XYZ789',
    subjectLabel: 'Service & staff',
    name: 'Sara',
    message: 'Waited 20 minutes.',
    receivedAt: '1 Dec 2026',
    privacyUrl: 'https://popnsbeach.com/privacy',
    contactEmail: 'contact@popnsbeach.com',
    logoUrl: 'https://popnsbeach.com/assets/imgs/popns_beach_logo_web_1000.png',
  });
  assert.equal(rendered.subject, 'We received your message');
  assert.equal(rendered.text.includes('FB-XYZ789'), false);
  assert.equal(rendered.html.includes('FB-XYZ789'), false);
  assert.equal(rendered.text.includes('{{reference}}'), false);
  assert.equal(rendered.html.includes('{{reference}}'), false);
  assert.equal(
    rendered.html.includes('https://popnsbeach.com/assets/imgs/popns_beach_logo_web_1000.png'),
    true,
  );
  assert.equal(rendered.html.includes('https://popnsbeach.com/privacy'), true);
});

test('escapeHtml covers the five dangerous characters', () => {
  assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
});

test('capGraphemes truncates without splitting a family emoji', () => {
  const capped = capGraphemes('👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦', 2);
  assert.equal(capped, '👨‍👩‍👧‍👦👨‍👩‍👧‍👦…');
});
