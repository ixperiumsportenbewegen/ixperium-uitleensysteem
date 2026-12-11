import crypto from 'node:crypto';
import {handle,json,body,period,itemList,db,rpc,randomToken,hash,sendEmail,origin,fail,isOverdue,dutchDate,withTablet,needsTablet,tabletInfo,tabletLabel,assertNotClosed} from '../lib/index.js';
export default handle(async(req,res)=>{
  if(req.method==='GET'){
    const token=String(req.query.token||'');
    if(token.length<30) fail(401,'Ongeldige persoonlijke link.');
    const rows=await db('loan_requests',{query:`select=id,code,borrower_name,pickup_at,return_at,status,prepared_at,issued_at,returned_at,staff_note&personal_hash=eq.${hash(token)}&limit=1`});
    if(!rows.length) fail(404,'Aanvraag niet gevonden.');
    const r=rows[0];
    const items=await db('loan_request_items',{query:`select=product_id,quantity,optional_tablet&request_id=eq.${r.id}`});
    const names=items.length?await db('catalog_products',{query:`select=id,name,tablet_mode&id=in.(${items.map(i=>encodeURIComponent(i.product_id)).join(',')})`}):[];
    return json(res,200,{request:{id:r.code,name:r.borrower_name,start:r.pickup_at,end:r.return_at,status:r.status,
      prepared:!!r.prepared_at,issued_at:r.issued_at,returned_at:r.returned_at,note:r.status==='rejected'?r.staff_note:'',
      overdue:isOverdue(r),items:items.map(x=>{const p=names.find(n=>n.id===x.product_id)||{};return {name:p.name||x.product_id,quantity:x.quantity,tablet:needsTablet(p.tablet_mode,x.optional_tablet)};}),units:[]}});
  }
  const input=body(req),{start,end}=period(input.start,input.end,{openingHours:true}),items=itemList(input.items);
  await assertNotClosed(start,end);
  const name=String(input.name||'').trim(), email=String(input.email||'').trim().toLowerCase();
  if(name.length<2 || name.length>120 || !/^[^\s@]+@(student\.)?han\.nl$/.test(email)) fail(400,'Vul je naam en HAN-e-mailadres in.');
  if(!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) fail(503,'De e-mailbevestiging is nog niet ingericht.');
  const token=randomToken(),code='IX-'+cryptoRandomCode();
  try { await rpc('pilot_create_request',{p_code:code,p_name:name,p_email:email,p_start:start,p_end:end,p_quantity:items[0].quantity,p_product:items[0].product_id,p_optional_tablet:items[0].optional_tablet,p_unit_codes:items[0].unit_codes||null,p_verify_hash:hash(token),p_verify_expires_at:new Date(Date.now()+24*3600000).toISOString()}); }
  catch(error){ fail(409,'Deze periode is intussen niet meer beschikbaar. Kies een ander moment.'); }
  const purpose=String(input.purpose||'').trim().slice(0,200);
  if(purpose) await db('loan_requests',{method:'PATCH',query:`code=eq.${code}`,prefer:'return=minimal',body:{purpose}});
  const product=(await db('catalog_products',{query:`select=name,tablet_mode&id=eq.${encodeURIComponent(items[0].product_id)}&limit=1`}))[0];
  let message='We hebben een bevestigingslink naar je HAN-adres gestuurd. Klik binnen 24 uur op de link, dan reserveren we het voor je.';
  try { await sendEmail(email,`Bevestig je iXperium-aanvraag ${code}`,`Hoi ${name},\n\nJe hebt ${withTablet(product?.name||items[0].product_id,items[0].quantity,needsTablet(product?.tablet_mode,items[0].optional_tablet),needsTablet(product?.tablet_mode,items[0].optional_tablet)?tabletLabel(await tabletInfo(),items[0].product_id):'iPad')}${items[0].unit_codes?` (${items[0].unit_codes.map(unitLabel).join(', ')})`:''} aangevraagd bij iXperium Sport en Bewegen.\n\nOphalen: ${dutchDate(start)}\nInleveren: ${dutchDate(end)}\n\nKlik op de link hieronder om je aanvraag te bevestigen. Pas daarna is de reservering definitief. De link verloopt na 24 uur.`,`${origin(req)}/?verify=${token}`); }
  catch(error){ message='De bevestigingsmail kon niet worden verzonden. Een medewerker ziet de fout en kan hem opnieuw versturen.'; }
  json(res,200,{id:code,message});
});
function unitLabel(code){const m=String(code).match(/(\d+)$/);return m?`nr. ${m[1]}`:code;}
function cryptoRandomCode(){return crypto.randomBytes(5).toString('hex').toUpperCase();}
