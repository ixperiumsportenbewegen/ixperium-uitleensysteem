import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import tls from 'node:tls';
import {sendSmtp} from '../lib/smtp.js';

test('Gmail SMTP sends a UTF-8 message without exposing text as SMTP commands', async()=>{
  const original=tls.connect;
  const oldUser=process.env.GMAIL_USER,oldPassword=process.env.GMAIL_APP_PASSWORD;
  process.env.GMAIL_USER='ixperium.sportenbewegen@gmail.com';
  process.env.GMAIL_APP_PASSWORD='test-only';
  const commands=[];
  class FakeSocket extends EventEmitter {
    setTimeout(){}
    write(value){
      commands.push(value);
      const response=value.startsWith('EHLO')?'250-smtp.gmail.com\r\n250 AUTH PLAIN\r\n':
        value.startsWith('AUTH')?'235 OK\r\n':
        value.startsWith('DATA')?'354 Go ahead\r\n':
        value.startsWith('QUIT')?'221 Bye\r\n':'250 OK\r\n';
      queueMicrotask(()=>this.emit('data',Buffer.from(response)));
    }
    end(){this.emit('close');}
  }
  tls.connect=()=>{const socket=new FakeSocket();queueMicrotask(()=>{socket.emit('secureConnect');setTimeout(()=>socket.emit('data',Buffer.from('220 Ready\r\n')),0);});return socket;};
  try {
    await sendSmtp({to:'student@student.han.nl',subject:'Aanvraag bevestigd',text:'Regel 1\r\n.Bijzondere regel'});
    assert.ok(commands.some(command=>command.startsWith('AUTH PLAIN ')));
    const message=commands.find(command=>command.includes('Content-Transfer-Encoding: base64'));
    assert.ok(message);
    assert.ok(!message.includes('.Bijzondere regel'));
  } finally {
    tls.connect=original;
    if(oldUser===undefined) delete process.env.GMAIL_USER; else process.env.GMAIL_USER=oldUser;
    if(oldPassword===undefined) delete process.env.GMAIL_APP_PASSWORD; else process.env.GMAIL_APP_PASSWORD=oldPassword;
  }
});

test('voettekst noemt het teamadres en het iXperium in het Gymnasion', async () => {
  const {withFooter} = await import('../lib/smtp.js');
  const t = withFooter('Hoi Sam,\n\nTekst.');
  assert.ok(t.includes('Heb je een vraag over deze reservering? Mail dan naar ixperium.sportenbewegen@han.nl of kom even langs bij het iXperium Sport en Bewegen (in de Work & Play in het Gymnasion).'));
  assert.ok(!withFooter('Tekst', 'account').includes('reservering'));
});
