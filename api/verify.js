import {handle,json,body,hash,randomToken,rpc,db,sendEmail,notifyStaff,origin,fail,dutchDate} from '../lib/index.js';
export default handle(async(req,res)=>{
  const token=String(body(req).token||'');
  if(token.length<30) fail(400,'Ongeldige bevestigingslink.');
  const personal=randomToken();
  let result;
  try { result=await rpc('reserve_verified_request',{p_verify_hash:hash(token),p_personal_hash:hash(personal)}); }
  catch(error){ fail(400,'De bevestigingslink is ongeldig of verlopen.'); }
  const rows=await db('loan_requests',{query:`select=code,borrower_name,borrower_email,pickup_at,return_at&verify_hash=eq.${hash(token)}&limit=1`});
  const request=rows[0];
  const items=await db('loan_request_items',{query:`select=quantity&request_id=eq.${result.request_id}`});
  const quantity=items.reduce((sum,item)=>sum+item.quantity,0);
  const statusUrl=`${origin(req)}/?request=${personal}`;
  const confirmed=result.status==='confirmed';
  const message=confirmed?'Je reservering is bevestigd. We leggen de bril voor je klaar bij de iXperium Playground.':'Je e-mailadres is bevestigd, maar de gevraagde periode is intussen niet meer beschikbaar.';
  const details=`Ophalen: ${dutchDate(request.pickup_at)}\nInleveren: ${dutchDate(request.return_at)}\nAantal: ${quantity}× Meta Quest 3`;
  try { await sendEmail(request.borrower_email,`${confirmed?'Reservering bevestigd':'Niet meer beschikbaar'}: ${request.code}`,`Hoi ${request.borrower_name},\n\n${message}\n\n${details}\n\nOphalen en inleveren gebeurt bij de iXperium Playground, op werkdagen tussen 9.00 en 17.00 uur. Via de persoonlijke link hieronder volg je je reservering of annuleer je hem.`,statusUrl); }
  catch(error){ console.error('Statusmail mislukt:',request.code); }
  if(confirmed) await notifyStaff(`Nieuwe reservering ${request.code}: ${quantity}× Meta Quest 3`,`Er is een nieuwe reservering die klaargelegd moet worden.\n\nNaam: ${request.borrower_name}\nE-mail: ${request.borrower_email}\n${details}\n\nOpen de werklijst om de bril klaar te leggen.`,req);
  json(res,200,{id:request.code,status:result.status,message,status_url:statusUrl});
});
