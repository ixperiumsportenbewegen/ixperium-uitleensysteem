import test from 'node:test';
import assert from 'node:assert/strict';
import {hashPassword, verifyPassword, passwordProblem} from '../lib/password.js';

test('wachtwoord hashen en controleren', async () => {
  const stored = await hashPassword('correct paard batterij');
  assert.match(stored, /^scrypt\$16384\$8\$1\$/);
  assert.equal(await verifyPassword('correct paard batterij', stored), true);
  assert.equal(await verifyPassword('verkeerd wachtwoord', stored), false);
  assert.notEqual(stored, await hashPassword('correct paard batterij'));
});
test('zonder hash nooit inloggen', async () => {
  assert.equal(await verifyPassword('iets', null), false);
  assert.equal(await verifyPassword('iets', 'onzin'), false);
});
test('eisen aan wachtwoord', () => {
  assert.ok(passwordProblem('kort'));
  assert.equal(passwordProblem('lang genoeg wachtwoord'), '');
});
