import test from 'node:test';
import assert from 'node:assert/strict';
import {borrowerOverdue} from '../lib/index.js';

const row = ret => ({status:'issued', return_at:ret});
test('te-laatmail pas na de werkdag die volgt op de inleverdag', () => {
  const wo = row('2027-01-13T16:00:00+01:00');                              // woensdag 16.00
  assert.equal(borrowerOverdue(wo, Date.parse('2027-01-14T08:00:00+01:00')), false); // do 8.00
  assert.equal(borrowerOverdue(wo, Date.parse('2027-01-14T17:00:00+01:00')), false); // do (beheerder verwerkt)
  assert.equal(borrowerOverdue(wo, Date.parse('2027-01-15T08:00:00+01:00')), true);  // vr 8.00
  const vr = row('2027-01-15T16:00:00+01:00');                              // vrijdag
  assert.equal(borrowerOverdue(vr, Date.parse('2027-01-18T08:00:00+01:00')), false); // ma 8.00
  assert.equal(borrowerOverdue(vr, Date.parse('2027-01-19T08:00:00+01:00')), true);  // di 8.00
  assert.equal(borrowerOverdue({...vr, status:'returned'}, Date.parse('2027-01-25T08:00:00+01:00')), false);
});
