import test from 'node:test';
import assert from 'node:assert/strict';
import { signFormToken, verifyFormToken } from '../../src/lib/token.js';
import { generateReference, isReference } from '../../src/lib/reference.js';
import { dedupeHash } from '../../src/lib/dedupe.js';
import { scoreSpam, statusForScore } from '../../src/spam/score.js';

const SECRET = 'unit_test_secret_0123456789abcdefghijklmnop';

test('form token round-trips and reports its age window', () => {
  const now = Date.now();
  const { token, expiresIn } = signFormToken(SECRET, 'qr_table_12', now);
  assert.equal(expiresIn, 7200);

  const fresh = verifyFormToken(SECRET, token, now + 10_000);
  assert.equal(fresh.ok, true);
  assert.equal(fresh.ok && fresh.payload.source, 'qr_table_12');
});

test('form token rejects a tampered signature', () => {
  const { token } = signFormToken(SECRET, 'web');
  const [body] = token.split('.');
  const result = verifyFormToken(SECRET, `${body}.deadbeef`);
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.reason, 'signature');
});

test('form token rejects a different secret', () => {
  const { token } = signFormToken(SECRET, 'web');
  const result = verifyFormToken(`${SECRET}x`, token, Date.now() + 10_000);
  assert.equal(result.ok, false);
});

test('form token rejects expired and too-fast submissions', () => {
  const now = Date.now();
  const { token } = signFormToken(SECRET, 'web', now);
  const expired = verifyFormToken(SECRET, token, now + 3 * 60 * 60 * 1000);
  assert.equal(expired.ok ? '' : expired.reason, 'expired');
  const tooFast = verifyFormToken(SECRET, token, now + 500);
  assert.equal(tooFast.ok ? '' : tooFast.reason, 'too_fast');
});

test('form token rejects malformed input', () => {
  for (const value of ['', 'nodot', 'a.b.c', '.']) {
    assert.equal(verifyFormToken(SECRET, value).ok, false, value);
  }
});

test('references avoid ambiguous characters and validate', () => {
  for (let index = 0; index < 200; index += 1) {
    const reference = generateReference();
    assert.equal(isReference(reference), true);
    assert.equal(/[ILOU]/.test(reference.slice(3)), false);
  }
  assert.equal(isReference('FB-ABC'), false);
  assert.equal(isReference('XX-ABCDEF'), false);
});

test('dedupe hash ignores whitespace and case but not subject', () => {
  const a = dedupeHash('general-feedback', 'Waited  20 minutes', 'Sara@Example.com');
  const b = dedupeHash('general-feedback', 'waited 20 minutes', 'sara@example.com');
  const c = dedupeHash('service', 'Waited  20 minutes', 'sara@example.com');
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('spam scorer quarantines obvious junk', () => {
  const result = scoreSpam({
    name: 'buy now',
    email: 'x@mailinator.com',
    message: 'casino bonus https://a.example https://b.example https://c.example',
    answers: {},
    ipSpamCount: 0,
  });
  assert.ok(result.score >= 6, `score was ${result.score}`);
  assert.equal(statusForScore(result.score), 'spam');
  assert.ok(result.reasons.includes('banned_phrase'));
});

test('spam scorer leaves a normal complaint alone', () => {
  const result = scoreSpam({
    name: 'Sara Ahmed',
    email: 'sara@example.com',
    message: 'We waited about 20 minutes for two coffees at 11am on Saturday.',
    answers: {},
    ipSpamCount: 0,
  });
  assert.equal(result.score, 0);
  assert.equal(statusForScore(result.score), 'new');
});

test('spam scorer escalates a failed challenge', () => {
  const result = scoreSpam({
    name: 'Sara',
    email: 'sara@example.com',
    message: 'A perfectly ordinary message about the menu.',
    answers: {},
    ipSpamCount: 0,
    turnstileFailed: true,
  });
  assert.equal(statusForScore(result.score), 'spam');
});
