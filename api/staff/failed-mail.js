import {sendSmtp} from '../../lib/smtp.js';
import {handle,json,body,requireStaff,db,fail} from '../../lib/index.js';
export default handle(async(req,res)=>{
  await requireStaff(req, true);
  if(req.method==='GET'){
    const rows=await db('loan_outbox',{query:'select=id,recipient,subject,created_at&state=eq.failed&order=created_at.desc&limit=50'});
    return json(res,200,{messages:rows});
  }
  const id=Number(body(req).id);
  if(!Number.isInteger(id)||id<1) fail(400,'Ongeldig bericht.');
  const rows=await db('loan_outbox',{query:`select=id,recipient,subject,body,link&state=eq.failed&id=eq.${id}&limit=1`});
  if(!rows.length) fail(404,'Bericht niet gevonden.');
  const mail=rows[0];
  if(!process.env.GMAIL_USER||!process.env.GMAIL_APP_PASSWORD) fail(503,'E-mail is nog niet ingericht.');
  try { await sendSmtp({to:mail.recipient,subject:mail.subject,text:mail.body+(mail.link?'\n\n'+mail.link:'')}); }
  catch(error){ fail(502,'Opnieuw verzenden is niet gelukt.'); }
  await db('loan_outbox',{method:'PATCH',query:`id=eq.${id}`,body:{state:'sent',sent_at:new Date().toISOString()}});
  json(res,200,{message:'Bericht opnieuw verzonden.'});
});
