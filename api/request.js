import crypto from 'node:crypto';
import {handle,json,body,period,itemList,db,rpc,randomToken,hash,sendEmail,origin,fail,borrowerOverdue,dutchDate,needsTablet,locationName,assertNotClosed,assertPickupNotTooSoon,itemsText,unavailableText} from '../lib/index.js';
export default handle(async(req,res)=>{
  if(req.method==='GET'){
    const token=String(req.query.token||'');
    if(token.length<30) fail(401,'Ongeldige persoonlijke link.');
    const rows=await db('loan_requests',{query:`select=id,code,borrower_name,pickup_at,return_at,status,location,prepared_at,issued_at,returned_at,staff_note&personal_hash=eq.${hash(token)}&limit=1`});
    if(!rows.length) fail(404,'Aanvraag niet gevonden.');
    const r=rows[0];
    const items=await db('loan_request_items',{query:`select=product_id,quantity,optional_tablet,unit_codes&request_id=eq.${r.id}`});
    const names=items.length?await db('catalog_products',{query:`select=id,name,tablet_mode&id=in.(${items.map(i=>encodeURIComponent(i.product_id)).join(',')})`}):[];
    return json(res,200,{request:{id:r.code,name:r.borrower_name,start:r.pickup_at,end:r.return_at,status:r.status,
      prepared:!!r.prepared_at,location:r.location||'playground',location_name:locationName(r.location),issued_at:r.issued_at,returned_at:r.returned_at,note:r.status==='rejected'?r.staff_note:'',
      overdue:borrowerOverdue(r),items:items.map(x=>{const p=names.find(n=>n.id===x.product_id)||{};return {name:p.name||x.product_id,quantity:x.quantity,tablet:needsTablet(p.tablet_mode,x.optional_tablet),units:x.unit_codes||[]};}),units:[]}});
  }
  const input=body(req),{start,end}=period(input.start,input.end,{openingHours:true}),items=itemList(input.items);
  await assertNotClosed(start,end);
  await assertPickupNotTooSoon(start);
  const name=String(input.name||'').trim(), email=String(input.email||'').trim().toLowerCase();
  if(name.length<2 || name.length>120 || !/^[^\s@]+@(student\.)?han\.nl$/.test(email)) fail(400,'Vul je naam en HAN-e-mailadres in.');
  await assertNoticesAcknowledged(items,input.acks);
  if(!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) fail(503,'De e-mailbevestiging is nog niet ingericht.');
  const token=randomToken(),code='IX-'+cryptoRandomCode();
  let requestId;
  try { requestId=await rpc('pilot_create_request_items',{p_code:code,p_name:name,p_email:email,p_start:start,p_end:end,p_items:items,p_verify_hash:hash(token),p_verify_expires_at:new Date(Date.now()+24*3600000).toISOString()}); }
  catch(error){ const why=await unavailableText(items,start,end); fail(409,(why?why+' ':'Deze periode is intussen niet meer (helemaal) beschikbaar. ')+'Kies een ander moment of pas je mandje aan.'); }
  const purpose=String(input.purpose||'').trim().slice(0,200);
  if(purpose) await db('loan_requests',{method:'PATCH',query:`code=eq.${code}`,prefer:'return=minimal',body:{purpose}});
  const what=await itemsText(requestId);
  let message='We hebben een bevestigingslink naar je HAN-adres gestuurd. Klik binnen 24 uur op de link, dan reserveren we het voor je.';
  try { await sendEmail(email,`Bevestig je iXperium-aanvraag ${code}`,`Hoi ${name},\n\nJe hebt materiaal aangevraagd bij iXperium Sport en Bewegen.\n\nMateriaal: ${what}\n\nOphalen: ${dutchDate(start)}\nInleveren: ${dutchDate(end)}\n\nKlik op de link hieronder om je aanvraag te bevestigen. Pas daarna is de reservering definitief. De link verloopt na 24 uur.`,`${origin(req)}/?verify=${token}`); }
  catch(error){ message='De bevestigingsmail kon niet worden verzonden. Een medewerker ziet de fout en kan hem opnieuw versturen.'; }
  json(res,200,{id:code,message});
});
// "Let op bij dit product": zonder aangevinkte waarschuwing geen aanvraag.
async function assertNoticesAcknowledged(items,acks){
  const ids=[...new Set(items.map(i=>i.product_id))];
  const rows=await db('catalog_products',{query:`select=id,name,notice&id=in.(${ids.map(encodeURIComponent).join(',')})`});
  const given=new Set(Array.isArray(acks)?acks.map(String):[]);
  const missing=rows.filter(r=>r.notice&&!given.has(r.id));
  if(missing.length) fail(400,`Vink bij "Let op" aan dat je de waarschuwing voor ${missing.map(r=>r.name).join(' en ')} hebt gelezen.`);
}
function cryptoRandomCode(){return crypto.randomBytes(5).toString('hex').toUpperCase();}
