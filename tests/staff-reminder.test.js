import test from 'node:test';
import assert from 'node:assert/strict';
import {staffReminderMail} from '../lib/index.js';

const items = {inline:'2× Meta Quest 3', list:'2× Meta Quest 3 (nr. 1, 2)'};
const loan = {code:'IX-ABC', kind:'loan', borrower_name:'Sam', borrower_email:'sam@student.han.nl', pickup_at:'2026-12-17T09:00:00Z', return_at:'2026-12-18T15:00:00Z', location:'playground', prepared_at:null};

test('meegeven-herinnering voor een lening', () => {
  const m = staffReminderMail(loan, 'meegeven', items, 'https://x/beheer#reservering=IX-ABC');
  assert.equal(m.subject, 'Meegeven? Sam: 2× Meta Quest 3 (IX-ABC)');
  assert.equal(m.replyTo, 'sam@student.han.nl');
  for (const part of ['klik dan in de werklijst op Meegeven', 'nog niet op Klaargelegd', 'Lener: Sam (sam@student.han.nl)', 'Plek: de iXperium Playground'])
    assert.ok(m.text.toLowerCase().includes(part.toLowerCase()), part);
});

test('innemen-herinnering noemt de automatische te-laatmail en de receptie', () => {
  const m = staffReminderMail({...loan, location:'receptie', prepared_at:'2026-12-16T10:00:00Z'}, 'innemen', items, '');
  assert.match(m.subject, /^Innemen\? Sam/);
  assert.ok(m.text.includes('op Innemen'));
  assert.ok(m.text.includes('automatisch een te-laatmail'));
  assert.ok(m.text.includes('Algemene Receptie ingeleverd'));
  assert.ok(!m.text.includes('Klaargelegd.'));
});

test('externe workshop: antwoord naar de collega, geen automatische mail', () => {
  const m = staffReminderMail({...loan, kind:'workshop', borrower_name:'Clinic groep 7', borrower_email:'beheer@han.nl', workshop_place:'OBS De Linde', contact_name:'Kim', contact_email:'kim@han.nl'}, 'innemen', items, '');
  assert.equal(m.replyTo, 'kim@han.nl');
  assert.ok(m.text.includes('Workshop: Clinic groep 7 (OBS De Linde)'));
  assert.ok(m.text.includes('geen automatische te-laatmail'));
});
