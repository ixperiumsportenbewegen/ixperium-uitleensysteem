import test from 'node:test';
import assert from 'node:assert/strict';
import {borrowerOverdue} from '../lib/index.js';

const row = ret => ({status:'issued', return_at:ret});
test('te-laatmail pas na de werkdag die volgt op de inleverdag', () => {
  const wo = row('2027-01-13T16:00:00+01:00');                              // woensdag 16.00
  assert.equal(borrowerOverdue(wo, Date.parse('2027-01-14T08:00:00+01:00')), false); // do 8.00
  assert.equal(borrowerOverdue(wo, Date.parse('2027-01-14T15:00:00+01:00')), false); // do 15.00, nog geen 24 uur
  assert.equal(borrowerOverdue(wo, Date.parse('2027-01-14T12:30:00+01:00')), false); // do 12.30, nog geen 24 uur
  assert.equal(borrowerOverdue(wo, Date.parse('2027-01-15T08:00:00+01:00')), true);  // vr 8.00
  const vr = row('2027-01-15T16:00:00+01:00');                              // vrijdag
  assert.equal(borrowerOverdue(vr, Date.parse('2027-01-18T08:00:00+01:00')), false); // ma 8.00
  assert.equal(borrowerOverdue(vr, Date.parse('2027-01-18T11:59:00+01:00')), false); // ma 11.59
  assert.equal(borrowerOverdue(vr, Date.parse('2027-01-18T12:05:00+01:00')), true);  // ma 12.05
  assert.equal(borrowerOverdue({...vr, status:'returned'}, Date.parse('2027-01-25T08:00:00+01:00')), false);
});
