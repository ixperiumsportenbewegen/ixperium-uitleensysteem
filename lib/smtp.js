import tls from 'node:tls';
import crypto from 'node:crypto';

// Gmail SMTP over TLS 465. Message bodies are base64 encoded, so no user text
// can introduce SMTP commands or headers.
// Antwoorden van leners gaan naar het HAN-adres, niet naar het Gmail-verzendaccount.
export const REPLY_TO=process.env.MAIL_REPLY_TO||'ixperium.sportenbewegen@han.nl';
export const SENDER_NAME='iXperium Sport en Bewegen';
const SIGN_OFF=`Groet,\n${SENDER_NAME}`;
// Elke mail eindigt met het HAN-adres tussen haakjes en de uitnodiging om gewoon te antwoorden.
export function withFooter(text,kind='reservering'){
  const body=String(text).replace(/\s+$/,'');
  const ask=kind==='account'
    ?`Heb je een vraag? Mail dan naar ${REPLY_TO}.`
    :`Heb je een vraag over deze reservering? Mail dan naar ${REPLY_TO} of kom even langs bij het iXperium Sport en Bewegen (in de Work & Play in het Gymnasion).`;
  const sign=`${SIGN_OFF} (${REPLY_TO})`;
  if(body.endsWith(SIGN_OFF)) return `${body.slice(0,-SIGN_OFF.length).replace(/\s+$/,'')}\n\n${ask}\n\n${sign}`;
  return `${body}\n\n${ask}\n\n${sign}`;
}

const ADDRESS=/^[^\s@\r\n<>"]+@[^\s@\r\n<>"]+$/;
// footer:false voor interne meldingen aan het team; replyTo laat 'Beantwoorden' naar bijv. de lener gaan.
export async function sendSmtp({to,subject,text,replyTo,footer=true}) {
  const user=process.env.GMAIL_USER, pass=process.env.GMAIL_APP_PASSWORD;
  if(footer) text=withFooter(text,footer==='account'?'account':'reservering');
  const answer=replyTo&&ADDRESS.test(replyTo)?`<${replyTo}>`:`"${SENDER_NAME}" <${REPLY_TO}>`;
  if(!user||!pass) throw new Error('E-mail is nog niet ingericht.');
  if(!/^[^\s@\r\n]+@[^\s@\r\n]+$/.test(to)) throw new Error('Ongeldig e-mailadres.');
  const socket=tls.connect({host:'smtp.gmail.com',port:465,servername:'smtp.gmail.com',rejectUnauthorized:true});
  socket.setTimeout(20000,()=>socket.destroy(new Error('SMTP-timeout')));
  await new Promise((resolve,reject)=>{
    const onError=error=>{socket.off('secureConnect',onReady);reject(error);};
    const onReady=()=>{socket.off('error',onError);resolve();};
    socket.once('secureConnect',onReady);socket.once('error',onError);
  });
  let buffer='', lines=[], waiters=[], endedError=null;
  const flush=()=>{while(lines.length&&waiters.length) waiters.shift().resolve(lines.shift());};
  const close=error=>{endedError=error;while(waiters.length) waiters.shift().reject(error);};
  socket.on('data',chunk=>{
    buffer+=chunk.toString('utf8');
    let pos;
    while((pos=buffer.indexOf('\r\n'))>=0){ lines.push(buffer.slice(0,pos)); buffer=buffer.slice(pos+2); }
    flush();
  });
  socket.on('error',close);
  socket.on('close',()=>close(new Error('SMTP-verbinding gesloten')));
  const line=()=>lines.length?Promise.resolve(lines.shift()):endedError?Promise.reject(endedError):new Promise((resolve,reject)=>waiters.push({resolve,reject}));
  const reply=async(expected)=>{
    let value;
    do { value=await line(); } while(/^\d{3}-/.test(value));
    if(!String(value).startsWith(String(expected))) throw new Error(`SMTP antwoord ${String(value).slice(0,160)}`);
  };
  const command=async(value,expected)=>{socket.write(value+'\r\n');await reply(expected);};
  try{
    await reply(220);
    await command('EHLO ixperium.nl',250);
    await command('AUTH PLAIN '+Buffer.from(`\0${user}\0${pass}`).toString('base64'),235);
    await command(`MAIL FROM:<${user}>`,250);
    await command(`RCPT TO:<${to}>`,250);
    await command('DATA',354);
    const safeSubject=Buffer.from(String(subject),'utf8').toString('base64');
    const encoded=Buffer.from(String(text),'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n')||'';
    const headers=[`From: "${SENDER_NAME}" <${user}>`,`Reply-To: ${answer}`,`To: <${to}>`,`Subject: =?UTF-8?B?${safeSubject}?=`,
      `Date: ${new Date().toUTCString()}`,`Message-ID: <${crypto.randomUUID()}@ixperium.nl>`,
      'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64'];
    socket.write(headers.join('\r\n')+'\r\n\r\n'+encoded+'\r\n.\r\n');
    await reply(250);
    socket.write('QUIT\r\n');
  } finally { socket.end(); }
}
