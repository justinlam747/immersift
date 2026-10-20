import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEmailSuggestions } from '../public/email-suggestions.js';

test('domain suggestions begin after a single @ and filter providers as typed', () => {
  assert.deepEqual(getEmailSuggestions('creator'), []);
  assert.equal(getEmailSuggestions('creator@')[0], 'creator@gmail.com');
  assert.deepEqual(getEmailSuggestions('creator@gm'), ['creator@gmail.com']);
  assert.deepEqual(getEmailSuggestions('creator@gmail.c'), ['creator@gmail.com']);
  assert.deepEqual(getEmailSuggestions('creator@shaw.c'), ['creator@shaw.ca']);
  assert.deepEqual(getEmailSuggestions('creator+demo@OUT'), ['creator+demo@outlook.com']);
});

test('custom domains get common suffixes without inventing provider variants', () => {
  assert.deepEqual(getEmailSuggestions('creator@studio.c'), ['creator@studio.com', 'creator@studio.ca', 'creator@studio.co']);
  assert.ok(getEmailSuggestions('creator@mycompany').includes('creator@mycompany.ca'));
  for (const value of ['creator@gmail.com', 'creator@gmail.ca', 'creator@mycompany.ca', 'creator@mycompany.design']) {
    assert.deepEqual(getEmailSuggestions(value), [], value);
  }
});

test('suggestions never include malformed or overlong addresses', () => {
  for (const value of ['@', 'creator@@g', 'creator name@g', '.creator@g', 'creator..name@g', `${'x'.repeat(65)}@g`, 'creator@<script>']) {
    assert.deepEqual(getEmailSuggestions(value), [], value);
  }
});
