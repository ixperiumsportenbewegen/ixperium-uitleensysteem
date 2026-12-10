import test from 'node:test';
import assert from 'node:assert/strict';
import {withinOpeningHours, period} from '../lib/index.js';

test('openingstijden: werkdagen 9.00 tot 17.00 uur Nederlandse tijd', () => {
  assert.equal(withinOpeningHours('2027-01-11T09:00:00+01:00'), true);   // maandag 9.00
  assert.equal(withinOpeningHours('2027-01-15T17:00:00+01:00'), true);   // vrijdag 17.00
  assert.equal(withinOpeningHours('2027-01-11T08:59:00+01:00'), false);
  assert.equal(withinOpeningHours('2027-01-11T17:01:00+01:00'), false);
  assert.equal(withinOpeningHours('2027-01-16T10:00:00+01:00'), false);  // zaterdag
  assert.equal(withinOpeningHours('2027-06-14T07:30:00Z'), true);        // zomertijd: 9.30 NL
});

test('aanvraag buiten openingstijden wordt geweigerd', () => {
  assert.throws(() => period('2027-01-16T10:00:00+01:00', '2027-01-18T10:00:00+01:00', {openingHours:true}), /werkdagen/);
  assert.doesNotThrow(() => period('2027-01-15T10:00:00+01:00', '2027-01-18T10:00:00+01:00', {openingHours:true}));
});
