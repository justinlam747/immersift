import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEmail, isValidEmail } from '../public/email-validation.js';

test('normalizes email casing and surrounding whitespace without coercing other input', () => {
  assert.equal(normalizeEmail('  Creator+Demo@Example.CA  '), 'creator+demo@example.ca');
  for (const value of [undefined, null, 123, {}, ['creator@example.com']]) {
    assert.equal(normalizeEmail(value), '');
    assert.equal(isValidEmail(value), false);
  }
});

test('accepts common providers, custom domains, plus addressing and subdomains', () => {
  for (const email of [
    'creator@gmail.com', 'Creator@Outlook.CA', '  creator@example.com  ',
    'creator+demo@studio.ca', 'first.last@video.studio.example.com',
    "o'connor@my-studio.ca", 'a!#$%&\'*+/=?^_`{|}~-z@example.com',
    'creator@xn--bcher-kva.example', `creator@${'a'.repeat(63)}.ca`,
  ]) {
    assert.equal(isValidEmail(email), true, email);
  }
});

test('accepts boundary lengths and rejects oversized addresses or domain labels', () => {
  const longest = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`;
  assert.equal(longest.length, 254);
  assert.equal(isValidEmail(longest), true);
  for (const email of [
    `${longest}e`, `${'a'.repeat(65)}@example.com`,
    `a@${'b'.repeat(64)}.ca`, `a@example.${'b'.repeat(64)}`,
  ]) {
    assert.equal(isValidEmail(email), false, email);
  }
});

test('rejects malformed addresses, internal whitespace, control characters and numeric TLDs', () => {
  for (const email of [
    '', 'invalid', '@example.com', 'creator@', 'creator@localhost',
    'creator@@example.com', 'creator@example.com@another.com',
    '.creator@example.com', 'creator.@example.com', 'first..last@example.com',
    'creator@example..com', 'creator@.example.com', 'creator@example.com.',
    'creator@-example.com', 'creator@example-.com', 'creator@exam_ple.com',
    'creator@example.123', 'creator@127.0.0.1',
    'first last@example.com', 'creator@exam ple.com', 'creator\t@example.com',
    'creator\n@example.com', 'creator@example\r\n.com',
    'creator@example.com\r\nBcc:other@example.com', 'creator\0@example.com',
    'créator@example.com', 'creator@exämple.com', '"creator"@example.com',
    '<creator@example.com>', 'creator@example.com,other@example.com',
  ]) {
    assert.equal(isValidEmail(email), false, JSON.stringify(email));
  }
});
