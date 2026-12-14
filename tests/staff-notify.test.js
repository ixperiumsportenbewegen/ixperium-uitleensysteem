import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import tls from 'node:tls';
import {sendSmtp} from '../lib/smtp.js';
import {staffAddresses, newReservationMail, staffRequestLink} from '../lib/index.js';

test('meldingen gaan altijd naar het teamadres en eventueel ook naar STAFF_NOTIFY_EMAIL', () => {
  const old = process.env.STAFF_NOTIFY_EMAIL;
  try {
    delete process.env.STAFF_NOTIFY_EMAIL;
    assert.deepEqual(staffAddresses(), ['ixperium.sportenbewegen@han.nl']);
    process.env.STAFF_NOTIFY_EMAIL = 'IXperium.SportenBewegen@han.nl';
    assert.deepEqual(staffAddresses(), ['ixperium.sportenbewegen@han.nl']);
    process.env.STAFF_NOTIFY_EMAIL = 'iemand@han.nl';
    assert.deepEqual(staffAddresses(), ['ixperium.sportenbewegen@han.nl', 'iemand@han.nl']);
  } finally { if (old === undefined) delete process.env.STAFF_NOTIFY_EMAIL; else process.env.STAFF_NOTIFY_EMAIL = old; }
});

test('melding nieuwe reservering bevat samenvatting en directe link', () => {
  const link = staffRequestLink({headers:{host:'x.vercel.app'}}, 'IX-ABC123');
  assert.match(link, /\/beheer#reservering=IX-ABC123$/);
  const mail = newReservationMail({code:'IX-ABC123', name:'Sam', email:'sam@student.han.nl', purpose:'ALO jaar 2',
    items:{inline:'2× Meta Quest 3', list:'\n- 2× Meta Quest 3\n- 1× NEX Playground'}, pickup:'2026-12-15T09:00:00Z', ret:'2026-12-17T15:00:00Z', link});
  assert.match(mail.subject, /^Nieuwe reservering van Sam: 2× Meta Quest 3 \(IX-ABC123\)$/);
  for (const part of ['Lener: Sam (sam@student.han.nl)', 'Opleiding/doel: ALO jaar 2', '- 1× NEX Playground', 'Ophalen: dinsdag 15 december', 'Inleveren: donderdag 17 december']) assert.ok(mail.text.includes(part), part);
});

test('interne mail zonder lenersvoettekst en met Reply-To naar de lener', async () => {
  const original = tls.connect, oldUser = process.env.GMAIL_USER, oldPassword = process.env.GMAIL_APP_PASSWORD;
  process.env.GMAIL_USER = 'ixperium.test@gmail.com'; process.env.GMAIL_APP_PASSWORD = 'test-only';
  const commands = [];
  class FakeSocket extends EventEmitter {
    setTimeout(){}
    write(value){ commands.push(value);
      const r = value.startsWith('EHLO') ? '250 AUTH PLAIN\r\n' : value.startsWith('AUTH') ? '235 OK\r\n' : value.startsWith('DATA') ? '354 Go\r\n' : value.startsWith('QUIT') ? '221 Bye\r\n' : '250 OK\r\n';
      queueMicrotask(() => this.emit('data', Buffer.from(r))); }
    end(){ this.emit('close'); }
  }
  tls.connect = () => { const s = new FakeSocket(); queueMicrotask(() => { s.emit('secureConnect'); setTimeout(() => s.emit('data', Buffer.from('220 Ready\r\n')), 0); }); return s; };
  try {
    await sendSmtp({to:'ixperium.sportenbewegen@han.nl', subject:'Test', text:'Interne melding', replyTo:'sam@student.han.nl', footer:false});
    const message = commands.find(c => c.includes('Content-Transfer-Encoding: base64'));
    assert.ok(message.includes('Reply-To: <sam@student.han.nl>'));
    const body = Buffer.from(message.split('\r\n\r\n')[1].replace(/\r\n\.\r\n$/, '').replace(/\r\n/g, ''), 'base64').toString('utf8');
    assert.equal(body, 'Interne melding');
  } finally {
    tls.connect = original;
    if (oldUser === undefined) delete process.env.GMAIL_USER; else process.env.GMAIL_USER = oldUser;
    if (oldPassword === undefined) delete process.env.GMAIL_APP_PASSWORD; else process.env.GMAIL_APP_PASSWORD = oldPassword;
  }
});

test('bevestigingsmail aan de lener bevat samenvatting en standaard ophaalplek', async () => {
  const {borrowerConfirmedMail} = await import('../lib/index.js');
  const mail = borrowerConfirmedMail({code:'IX-ABC123', name:'Sam', items:{inline:'2× Meta Quest 3, 1× NEX Playground', list:'\n- 2× Meta Quest 3\n- 1× NEX Playground'},
    pickup:'2026-12-15T09:00:00Z', ret:'2026-12-17T15:00:00Z'});
  assert.equal(mail.subject, 'Reservering bevestigd: 2× Meta Quest 3, 1× NEX Playground (IX-ABC123)');
  for (const part of ['Hoi Sam,', 'Reservering: IX-ABC123', 'Materiaal:\n- 2× Meta Quest 3', 'Ophalen: dinsdag 15 december', 'Inleveren: donderdag 17 december',
    'Plek: de iXperium Playground', 'Algemene Receptie', 'HAN-pas']) assert.ok(mail.text.includes(part), part);
});
