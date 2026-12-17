import test from 'node:test';
import assert from 'node:assert/strict';
import {earliestPickup, amsterdamMinute} from '../lib/index.js';

const at = s => earliestPickup(new Date(s)).toISOString();
test('ma/di/do tussen 9 en 16 uur: ophalen vanaf 1 uur later', () => {
  assert.equal(at('2027-01-11T10:20:00+01:00'), '2027-01-11T10:20:00.000Z'); // ma 10.20 -> 11.20 NL
  assert.equal(at('2027-01-12T15:59:00+01:00'), '2027-01-12T15:59:00.000Z'); // di 15.59 -> 16.59 NL
  assert.equal(at('2027-01-14T07:30:00+01:00'), '2027-01-14T09:00:00.000Z'); // do voor 9 -> 10.00 NL
});
test('na 16 uur, wo/vr en weekend: 10.00 uur op de volgende beheerdag', () => {
  assert.equal(at('2027-01-11T16:00:00+01:00'), '2027-01-12T09:00:00.000Z'); // ma 16.00 -> di 10.00
  assert.equal(at('2027-01-12T16:30:00+01:00'), '2027-01-14T09:00:00.000Z'); // di 16.30 -> do 10.00
  assert.equal(at('2027-01-13T09:30:00+01:00'), '2027-01-14T09:00:00.000Z'); // wo -> do 10.00
  assert.equal(at('2027-01-14T16:10:00+01:00'), '2027-01-18T09:00:00.000Z'); // do 16.10 -> ma 10.00
  assert.equal(at('2027-01-15T11:00:00+01:00'), '2027-01-18T09:00:00.000Z'); // vr -> ma 10.00
  assert.equal(at('2027-01-16T11:00:00+01:00'), '2027-01-18T09:00:00.000Z'); // za -> ma 10.00
});
test('zomertijd en sluitingsdagen', () => {
  assert.equal(amsterdamMinute('2027-06-14', 600).toISOString(), '2027-06-14T08:00:00.000Z');
  const closedTue = d => d.toISOString().startsWith('2027-01-12');
  assert.equal(earliestPickup(new Date('2027-01-11T16:30:00+01:00'), closedTue).toISOString(), '2027-01-14T09:00:00.000Z');
});
