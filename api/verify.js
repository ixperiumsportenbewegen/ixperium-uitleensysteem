import {handle,json,body,hash,randomToken,rpc,db,sendEmail,notifyStaff,origin,fail,dutchDate,itemsText,newReservationMail,borrowerConfirmedMail,staffRequestLink} from '../lib/index.js';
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
  const inline=await itemsText(result.request_id,true);
  const statusUrl=`${origin(req)}/?request=${personal}`;
  const confirmed=result.status==='confirmed';
  const message=confirmed?'Je reservering is bevestigd. We leggen het voor je klaar.':'Je e-mailadres is bevestigd, maar de gevraagde periode is intussen niet meer beschikbaar.';
  const mail=confirmed
    ?borrowerConfirmedMail({code:request.code,name:request.borrower_name,items:{inline,list:what},pickup:request.pickup_at,ret:request.return_at})
    :{subject:`Niet meer beschikbaar: ${request.code}`,text:`Hoi ${request.borrower_name},\n\n${message}\n\nOphalen: ${dutchDate(request.pickup_at)}\nInleveren: ${dutchDate(request.return_at)}\nMateriaal: ${what}\n\nKies in de catalogus een ander moment of ander materiaal. Via de persoonlijke link hieronder bekijk je je aanvraag.`};
  try { await sendEmail(request.borrower_email,mail.subject,mail.text,statusUrl); }
  catch(error){ console.error('Bevestigingsmail aan lener mislukt:',request.code,error?.message||error); }
  if(confirmed){
    const staffMail=newReservationMail({code:request.code,name:request.borrower_name,email:request.borrower_email,purpose:request.purpose,
      items:{inline,list:what},pickup:request.pickup_at,ret:request.return_at,link:staffRequestLink(req,request.code)});
    await notifyStaff(staffMail.subject,staffMail.text,req,{link:staffMail.link,replyTo:request.borrower_email});
  }
  json(res,200,{id:request.code,status:result.status,message,status_url:statusUrl});
});
