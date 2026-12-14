import {handle,json,body,hash,randomToken,rpc,db,sendEmail,notifyStaff,origin,fail,dutchDate,itemsText,newReservationMail,staffRequestLink} from '../lib/index.js';
export default handle(async(req,res)=>{
  const token=String(body(req).token||'');
  if(token.length<30) fail(400,'Ongeldige bevestigingslink.');
  const personal=randomToken();
  let result;
  try { result=await rpc('reserve_verified_request',{p_verify_hash:hash(token),p_personal_hash:hash(personal)}); }
  catch(error){ fail(400,'De bevestigingslink is ongeldig of verlopen.'); }
  const rows=await db('loan_requests',{query:`select=code,borrower_name,borrower_email,pickup_at,return_at,purpose&verify_hash=eq.${hash(token)}&limit=1`});
  const request=rows[0];
  const what=await itemsText(result.request_id);
  const statusUrl=`${origin(req)}/?request=${personal}`;
  const confirmed=result.status==='confirmed';
  const message=confirmed?'Je reservering is bevestigd. We leggen het voor je klaar.':'Je e-mailadres is bevestigd, maar de gevraagde periode is intussen niet meer beschikbaar.';
  const details=`Ophalen: ${dutchDate(request.pickup_at)}\nInleveren: ${dutchDate(request.return_at)}\nMateriaal: ${what}`;
  try { await sendEmail(request.borrower_email,`${confirmed?'Reservering bevestigd':'Niet meer beschikbaar'}: ${request.code}`,`Hoi ${request.borrower_name},\n\n${message}\n\n${details}\n\nOphalen en inleveren gebeurt meestal bij de iXperium Playground, op werkdagen tussen 9.00 en 17.00 uur. Is het op een andere plek, bijvoorbeeld de Algemene Receptie van de Academie Sport en Bewegen? Dan staat dat in de mail die je krijgt zodra je materiaal klaarligt. Via de persoonlijke link hieronder volg je je reservering of annuleer je hem.`,statusUrl); }
  catch(error){ console.error('Statusmail mislukt:',request.code); }
  if(confirmed){
    const mail=newReservationMail({code:request.code,name:request.borrower_name,email:request.borrower_email,purpose:request.purpose,
      items:{inline:await itemsText(result.request_id,true),list:what},pickup:request.pickup_at,ret:request.return_at,link:staffRequestLink(req,request.code)});
    await notifyStaff(mail.subject,mail.text,req,{link:mail.link,replyTo:request.borrower_email});
  }
  json(res,200,{id:request.code,status:result.status,message,status_url:statusUrl});
});
