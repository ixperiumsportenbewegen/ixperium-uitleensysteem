import crypto from 'node:crypto';
import {handle,json,body,db,codeHash,sendEmail,fail} from '../../lib/index.js';
export default handle(async(req,res)=>{
  const email=String(body(req).email||'').trim().toLowerCase();
  const allowed=await db('staff_allowed',{query:`select=email&email=eq.${encodeURIComponent(email)}&limit=1`});
  if(!allowed.length) return json(res,200,{message:'Als dit adres toegang heeft, is een inlogcode verzonden.'});
  const previous=await db('staff_codes',{query:`select=requested_at&email=eq.${encodeURIComponent(email)}&limit=1`});
  if(previous.length && Date.now()-new Date(previous[0].requested_at).getTime()<60000) return json(res,200,{message:'Een recente code is al verzonden. Controleer je e-mail.'});
  const code=String(crypto.randomInt(0,1000000)).padStart(6,'0');
  await db('staff_codes',{method:'POST',query:'on_conflict=email',prefer:'resolution=merge-duplicates',body:{email,code_hash:codeHash(email,code),expires_at:new Date(Date.now()+10*60000).toISOString(),requested_at:new Date().toISOString(),attempts:0}});
  try { await sendEmail(email,'Inlogcode iXperium-beheer',`Je inlogcode is ${code}. Deze verloopt na 10 minuten.`); }
  catch(error){ fail(503,'De inlogmail kon niet worden verzonden. Controleer de mailinstellingen.'); }
  json(res,200,{message:'Als dit adres toegang heeft, is een inlogcode verzonden.'});
});
