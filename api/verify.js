import {handle,json,body,hash,randomToken,rpc,db,sendEmail,origin,fail} from '../lib/index.js';
export default handle(async(req,res)=>{
  const token=String(body(req).token||'');
  if(token.length<30) fail(400,'Ongeldige bevestigingslink.');
  const personal=randomToken();
  let result;
  try { result=await rpc('reserve_verified_request',{p_verify_hash:hash(token),p_personal_hash:hash(personal)}); }
  catch(error){ fail(400,'De bevestigingslink is ongeldig of verlopen.'); }
  const rows=await db('loan_requests',{query:`select=code,borrower_email&verify_hash=eq.${hash(token)}&limit=1`});
  const request=rows[0];
  const statusUrl=`${origin(req)}/?request=${personal}`;
  const message=result.status==='pending'?'Je e-mailadres is bevestigd. Je aanvraag wacht op beoordeling; de bril is voorlopig vastgehouden.':'Je e-mailadres is bevestigd, maar de gevraagde periode is intussen niet meer beschikbaar.';
  try { await sendEmail(request.borrower_email,`Status van aanvraag ${request.code}`,`${message}\n\nVolg je aanvraag via de persoonlijke link.`,statusUrl); }
  catch(error){ console.error('Statusmail mislukt:',request.code); }
  json(res,200,{id:request.code,status:result.status,message,status_url:statusUrl});
});
