import {handle,json,body,staffAccount,unitNumber,needsTablet,db,rpc,sendEmail,fail,dutchDate,period,itemList,randomToken,hash,itemsText,origin,unavailableText,locationKey,locationName} from '../../lib/index.js';
import crypto from 'node:crypto';
import {sendSmtp} from '../../lib/smtp.js';
const ACTIONS=['approve','prepare','unprepare','issue','return','complete','reject','modify','mail','reassign','ack_unit_issue','ack_closure'];
// Workshopgegevens uit het formulier: plek (in het iXperium of extern, met adres) en een collega als contactpersoon.
function workshopFields(input){
  const where=input.workshop_location;
  if(!['ixperium','extern'].includes(where)) fail(400,'Kies waar de workshop is: in het iXperium Sport en Bewegen of extern.');
  const place=where==='extern'?String(input.workshop_place||'').trim().slice(0,200):'';
  const contactName=String(input.contact_name||'').trim().slice(0,120);
  const contactEmail=String(input.contact_email||'').trim().toLowerCase().slice(0,200);
  if(contactEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contactEmail)) fail(400,'Het e-mailadres van de collega klopt niet.');
  return {workshop_location:where,workshop_place:place||null,contact_name:contactName||null,contact_email:contactEmail||null};
}
const UNIT_ACTIONS={unit_update:'update',unit_add:'add',unit_delete:'delete'};
const SIGNATURE='\n\nGroet,\niXperium Sport en Bewegen';

function serviceHeaders(extra){
  const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  const headers={apikey:key,...extra};
  if(!key.startsWith('sb_')) headers.Authorization=`Bearer ${key}`;
  return headers;
}
async function syncNow(){
  let result,data;
  try{
    result=await fetch(`${process.env.SUPABASE_URL}/functions/v1/sync-catalog`,{method:'POST',headers:serviceHeaders({'Content-Type':'application/json','x-force-sync':'1'}),body:'{}'});
    data=await result.json().catch(()=>({}));
  }catch(error){ fail(502,'De spreadsheet is niet bereikbaar. Probeer het zo opnieuw.'); }
  if(result.status===401) fail(502,'Vernieuwen is niet toegestaan door de syncfunctie.');
  if(data.state==='error') fail(422,'De spreadsheet bevat een fout: '+[].concat(data.error||[]).join(' ').slice(0,400));
  if(data.state==='changed_during_download') fail(409,'De spreadsheet werd net bewerkt. Probeer het over een paar seconden opnieuw.');
  if(!result.ok) fail(502,data.error||'Vernieuwen is niet gelukt.');
  return data.state;
}

// ---- Nieuw product (Voorraad > + Product toevoegen): rij in blad Producten, foto rechtstreeks naar Supabase Storage. ----
const TABLET_RULES=['geen','optioneel','verplicht'];
export function productSlug(name){
  const base=String(name||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
    .replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,60).replace(/-+$/,'');
  return base?`ix-${base.replace(/^ix-/,'')}`:'';
}
async function productEdge(payload){
  let result,data;
  try{
    result=await fetch(`${process.env.SUPABASE_URL}/functions/v1/sync-catalog`,{method:'POST',headers:serviceHeaders({'Content-Type':'application/json','x-product-change':'1'}),body:JSON.stringify(payload)});
    data=await result.json().catch(()=>({}));
  }catch(error){ fail(502,'De spreadsheet is niet bereikbaar. Probeer het zo opnieuw.'); }
  if(!result.ok) fail(result.status>=500||result.status===401?502:409,data.error||'Het product toevoegen is niet gelukt.');
  return data;
}
async function freeProductId(name){
  const base=productSlug(name);
  if(!base||base==='ix-') fail(400,'Geef het product een naam met letters of cijfers.');
  const taken=new Set((await db('catalog_products',{query:'select=id'})).map(p=>p.id));
  let id=base,n=2;
  while(taken.has(id)) id=`${base}-${n++}`;
  return id;
}
function text(value,max){ return String(value??'').trim().slice(0,max); }
async function productAction(res,input){
  if(input.action==='product_form') return json(res,200,{categories:(await productEdge({action:'categories'})).categories||[]});
  if(input.action==='product_upload'){
    const id=await freeProductId(input.name);
    const image=`${id}-white.jpg`;
    const path=`products/uploads/${image}`;
    const r=await fetch(`${process.env.SUPABASE_URL}/storage/v1/object/upload/sign/catalog-images/${path}`,{method:'POST',headers:serviceHeaders({'Content-Type':'application/json','x-upsert':'true'}),body:'{}'});
    const data=await r.json().catch(()=>({}));
    if(!r.ok||!data.url) fail(502,'De foto kan nu niet worden geüpload. Probeer het zo opnieuw.');
    return json(res,200,{id,image_name:image,upload_url:`${process.env.SUPABASE_URL}/storage/v1${data.url}`});
  }
  const p=input.product||{};
  const product={
    id:text(p.id,80), name:text(p.name,120), category_id:text(p.category_id,60), description:text(p.description,2000),
    one_liner:text(p.one_liner,160), education:text(p.education,1000), youtube_url:text(p.youtube_url,200),
    tablet_rule:TABLET_RULES.includes(p.tablet_rule)?p.tablet_rule:'geen', featured:p.featured===true, visible:p.visible===true,
    notice:text(p.notice,600), notice_ack:text(p.notice_ack,300), image_name:text(p.image_name,120),
  };
  if(!product.name) fail(400,'Vul de naam in.');
  if(!product.category_id) fail(400,'Kies een categorie.');
  if(!product.description) fail(400,'Vul de beschrijving in.');
  if(!/^ix-[a-z0-9]+(-[a-z0-9]+)*$/.test(product.id)||product.image_name!==`${product.id}-white.jpg`) fail(400,'Voeg eerst een foto toe.');
  if(product.youtube_url && !/^https:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//.test(product.youtube_url)) fail(400,'De YouTube-link moet beginnen met https://www.youtube.com/ of https://youtu.be/.');
  if(!product.notice) product.notice_ack='';
  else if(!product.notice_ack) product.notice_ack='Ik heb dit gelezen.';
  const taken=await db('catalog_products',{query:`select=id&id=eq.${encodeURIComponent(product.id)}`});
  if(taken.length) fail(409,'Er bestaat al een product met deze naam. Upload de foto opnieuw, dan krijgt het een eigen ID.');
  const added=await productEdge({action:'add',product});
  // Meteen ophalen, zodat het product direct in beheer staat. Lukt dat niet, dan pakt de gewone sync het binnen een paar minuten op.
  let state='pending', warning='';
  try{ state=await syncNow(); }catch(error){ warning=error.message; }
  return json(res,200,{ok:true,id:product.id,row:added.result&&added.result.row,state,warning});
}

async function productNames(){
  const rows=await db('catalog_products',{query:'select=id,name,tablet_mode'});
  const names=new Map(rows.map(p=>[p.id,p.name]));
  names.modes=new Map(rows.map(p=>[p.id,p.tablet_mode]));
  return names;
}
function itemText(items,names,withUnits=true){
  return (items||[]).map(i=>`- ${i.quantity}× ${names.get(i.product_id)||i.product_id}${needsTablet(names.modes?.get(i.product_id),i.optional_tablet)?' + iPad':''}${withUnits&&i.unit_codes&&i.unit_codes.length?` (${i.unit_codes.map(unitNumber).join(', ')})`:''}`).join('\n');
}

export default handle(async(req,res)=>{
  const me=await staffAccount(req), staff=me.email;
  const input=body(req);
  const ADMIN_ONLY=[...Object.keys(UNIT_ACTIONS),'sync_now','product_form','product_upload','product_add','closure_add','closure_delete','account_add','account_update','account_delete','account_invite'];
  if(ADMIN_ONLY.includes(input.action) && me.role!=='beheerder') fail(403,'Dit onderdeel is alleen voor beheerders.');
  if(String(input.action||'').startsWith('account_')) return accountAction(req,res,staff,input);
  // Voorraad: wijziging gaat via de syncfunctie naar de Google Spreadsheet en daarna naar het systeem.
  if(UNIT_ACTIONS[input.action]){
    const u=input.unit||{};
    const op={type:UNIT_ACTIONS[input.action],code:String(u.code||'').trim().slice(0,80)};
    if(op.type!=='delete'){
      if(u.status!==undefined) op.status=String(u.status);
      if(u.asset_number!==undefined) op.asset_number=String(u.asset_number).trim().slice(0,120);
      if(u.note!==undefined) op.note=String(u.note).trim().slice(0,500);
      if(u.checked_on!==undefined) op.checked_on=/^\d{4}-\d{2}-\d{2}$/.test(u.checked_on||'')?u.checked_on:null;
      if(op.type==='add') op.product_id=String(u.product_id||'');
    }
    if(!op.code) fail(400,'Vul een exemplaarnummer in.');
    const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
    const headers={apikey:key,'Content-Type':'application/json','x-unit-change':'1'};
    if(!key.startsWith('sb_')) headers.Authorization=`Bearer ${key}`;
    let result,data;
    try{
      result=await fetch(`${process.env.SUPABASE_URL}/functions/v1/sync-catalog`,{method:'POST',headers,body:JSON.stringify({op,staff})});
      data=await result.json().catch(()=>({}));
    }catch(error){ fail(502,'De spreadsheet is niet bereikbaar. Probeer het zo opnieuw.'); }
    if(!result.ok) fail(result.status===401?502:(result.status>=500?502:409),data.error||'De wijziging is niet gelukt.');
    return json(res,200,{ok:true,result:data.result});
  }
  // Voorraad nu ophalen uit de spreadsheet, zonder de gebruikelijke wachttijd.
  if(input.action==='sync_now') return json(res,200,{ok:true,state:await syncNow()});
  if(input.action==='product_form'||input.action==='product_upload'||input.action==='product_add') return productAction(res,input);
  if(input.action==='create') return createForBorrower(req,res,staff,input);
  // Sluitingsperiodes (vakantie, studiedag) toevoegen of verwijderen.
  if(input.action==='closure_add'){
    const a=new Date(input.start), b=new Date(input.end);
    if(!/[zZ]|[+-]\d\d:\d\d$/.test(input.start||'')||!/[zZ]|[+-]\d\d:\d\d$/.test(input.end||'')||!Number.isFinite(a.getTime())||!Number.isFinite(b.getTime())||b<=a||b-a>366*86400000) fail(400,'Kies een geldige periode (einde na begin, maximaal een jaar).');
    const rows=await db('closures',{method:'POST',prefer:'return=representation',body:{starts_at:a.toISOString(),ends_at:b.toISOString(),reason:String(input.reason||'').trim().slice(0,120),created_by:staff}});
    return json(res,200,{ok:true,id:rows[0]?.id});
  }
  if(input.action==='closure_delete'){
    if(!/^[0-9a-f-]{36}$/.test(String(input.closure_id||''))) fail(400,'Onbekende sluiting.');
    await db('closures',{method:'DELETE',query:`id=eq.${input.closure_id}`});
    return json(res,200,{ok:true});
  }
  if(!ACTIONS.includes(input.action)) fail(400,'Onbekende actie.');
  const rows=await db('loan_requests',{query:`select=id,code,borrower_name,borrower_email,kind,status,prepared_at,workshop_location&code=eq.${encodeURIComponent(input.id||'')}&limit=1`});
  if(!rows.length) fail(404,'Aanvraag niet gevonden.');
  const request=rows[0], workshop=request.kind==='workshop';

  // Vrije mail van de beheerder aan de lener van deze reservering (bijv. na een wijziging).
  if(input.action==='mail'){
    if(workshop) fail(400,'Een workshop heeft geen lener om te mailen.');
    const subject=String(input.subject||'').trim().slice(0,200), text=String(input.body||'').trim().slice(0,5000);
    if(subject.length<3 || text.length<5) fail(400,'Vul een onderwerp en bericht in.');
    try { await sendEmail(request.borrower_email,subject,text); }
    catch(error){ fail(502,'De mail kon niet worden verstuurd. Hij staat onder Mislukte e-mails.'); }
    return json(res,200,{mailed:true});
  }

  // Exemplaar niet inzetbaar: zelfde reservering, ander exemplaar kiezen (lener merkt er niets van).
  if(input.action==='reassign'){
    const full=await db('loan_requests',{query:`select=id,pickup_at,return_at,status&id=eq.${request.id}`});
    const items=await db('loan_request_items',{query:`select=product_id,quantity,optional_tablet&request_id=eq.${request.id}`});
    if(!items.length || full[0].status==='issued') fail(409,'Kies hier via Wijzigen zelf een oplossing.');
    // Zonder vaste exemplaarkeuze opnieuw kiezen, zodat het niet-inzetbare exemplaar wordt vervangen.
    let result;
    try { result=await rpc('staff_modify_request_items',{p_request_id:request.id,p_items:items.map(i=>({product_id:i.product_id,quantity:i.quantity,optional_tablet:i.optional_tablet})),p_start:full[0].pickup_at,p_end:full[0].return_at,p_staff:staff}); }
    catch(error){ fail(409,'Er is in deze periode geen ander inzetbaar exemplaar vrij. Wijzig het moment of laat het staan.'); }
    return json(res,200,{units_changed:result.units_changed});
  }
  // Exemplaar niet inzetbaar: bewust laten staan (bijv. omdat het op tijd gerepareerd wordt).
  if(input.action==='ack_closure'){
    await db('loan_requests',{method:'PATCH',query:`id=eq.${request.id}`,body:{closure_ack_at:new Date().toISOString(),closure_ack_by:staff}});
    return json(res,200,{ok:true});
  }
  if(input.action==='ack_unit_issue'){
    await db('loan_requests',{method:'PATCH',query:`id=eq.${request.id}`,body:{unit_issue_ack_at:new Date().toISOString(),unit_issue_ack_by:staff}});
    return json(res,200,{ok:true});
  }

  // Wijzigen van de regels (producten, aantallen, tablet, exemplaren) en/of ophaal- en inlevermoment.
  if(input.action==='modify'){
    const start=new Date(input.start), end=new Date(input.end);
    if(!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end<=start) fail(400,'Kies een geldig ophaal- en inlevermoment.');
    // Workshop: plek en collega kunnen mee veranderen. Al meegegeven kan niet meer terug naar 'in het iXperium'.
    const wf=workshop&&input.workshop_location?workshopFields(input):null;
    if(wf && wf.workshop_location==='ixperium' && request.status==='issued' && request.workshop_location!=='ixperium') fail(409,'Deze workshop is al meegegeven. Neem het materiaal eerst in.');
    // Meegegeven reserveringen: zonder regellijst verandert alleen het inlevermoment. Met regellijst kunnen
    // ook producten en exemplaren veranderen (bijv. een exemplaar wisselen); het ophaalmoment blijft vast.
    const items=Array.isArray(input.items)&&input.items.length?itemList(input.items):[];
    let result;
    try { result=await rpc('staff_modify_request_items',{p_request_id:request.id,p_items:items,p_start:start.toISOString(),p_end:end.toISOString(),p_staff:staff}); }
    catch(error){ const from=request.status==='issued'?new Date(Math.max(Date.now(),start.getTime())):start; const why=items.length?await unavailableText(items,from.toISOString(),end.toISOString(),{excludeRequestId:request.id}):''; if(request.status==='issued'&&end.getTime()<=Date.now()) fail(409,'Kies een inlevermoment in de toekomst.'); fail(409,why||'Wijzigen lukt niet: in deze periode zijn niet genoeg exemplaren vrij, of de reservering kan niet meer worden aangepast.'); }
    if(wf){
      // Van extern naar het iXperium: klaarleggen vervalt.
      if(wf.workshop_location==='ixperium' && request.prepared_at){ wf.prepared_at=null; wf.prepared_by=null; }
      await db('loan_requests',{method:'PATCH',query:`id=eq.${request.id}`,prefer:'return=minimal',body:wf});
    }
    const names=await productNames();
    const lines=[];
    // Meegegeven: de exemplaren die de lener in handen heeft staan apart, dus de regels zonder exemplaarnummers.
    const out=result.status==='issued';
    const oldItems=itemText(result.old.items,names,!out), newItems=itemText(result.new.items,names,!out);
    if(oldItems!==newItems) lines.push(`Materiaal:\n${newItems}\n\nDat was:\n${oldItems}\n`); else lines.push(`Materiaal:\n${newItems}\n`);
    const unitName=u=>`${names.get(u.product_id)||u.product_id} ${unitNumber(u.code)}`;
    const oldCodes=(result.old.units||[]).map(u=>u.code), newCodes=(result.new.units||[]).map(u=>u.code);
    const gone=(result.old.units||[]).filter(u=>!newCodes.includes(u.code)), added=(result.new.units||[]).filter(u=>!oldCodes.includes(u.code));
    if(out && result.units_changed) lines.push(`Exemplaren:${added.length?`\nNieuw meegegeven: ${added.map(unitName).join(', ')}`:''}${gone.length?`\nTerug naar iXperium: ${gone.map(unitName).join(', ')}`:''}\n`);
    const samePickup=new Date(result.old.pickup_at).getTime()===new Date(result.new.pickup_at).getTime();
    const sameReturn=new Date(result.old.return_at).getTime()===new Date(result.new.return_at).getTime();
    lines.push(`Ophalen: ${dutchDate(result.new.pickup_at)}${samePickup?'':` (was ${dutchDate(result.old.pickup_at)})`}`);
    lines.push(`Inleveren: ${dutchDate(result.new.return_at)}${sameReturn?'':` (was ${dutchDate(result.old.return_at)})`}`);
    const draft={subject:`Je reservering ${result.code} is aangepast`,
      body:`Hoi ${result.name},\n\nWe hebben je reservering bij iXperium Sport en Bewegen aangepast. Dit zijn de nieuwe gegevens:\n\n${lines.join('\n')}\n\nKlopt er iets niet of past dit niet? Laat het ons dan weten.${SIGNATURE}`};
    const swap=out&&result.units_changed?{returned:gone.map(u=>u.code),added:added.map(u=>u.code)}:null;
    return json(res,200,{status:result.status,units_changed:result.units_changed,swap,draft:workshop?null:draft});
  }

  const note=String(input.note||'').trim().slice(0,1000);
  let r;
  try { r=await rpc('staff_request_action',{p_request_id:request.id,p_action:input.action,p_staff:staff,p_note:note}); }
  catch(error){ fail(409,'Deze actie past niet (meer) bij de status van de aanvraag. Ververs de werklijst.'); }
  // Bij Klaargelegd kiest de beheerder waar de lener het ophaalt en inlevert. Die plek geldt daarna voor alle mails.
  let location;
  if(input.action==='prepare'){
    location=locationKey(input.location);
    await db('loan_requests',{method:'PATCH',query:`id=eq.${request.id}`,prefer:'return=minimal',body:{location}});
  } else {
    location=(await db('loan_requests',{query:`select=location&id=eq.${request.id}`}))[0]?.location;
  }
  const place=locationName(location);
  const mail={
    approve:[`Reservering bevestigd: ${r.code}`,`Je reservering is bevestigd. Je kunt je materiaal ophalen op ${dutchDate(r.pickup_at)} bij ${place}.`],
    prepare:[`Je materiaal ligt klaar: ${r.code}`,`Je materiaal ligt klaar. Je kunt het ophalen op ${dutchDate(r.pickup_at)} bij ${place}. Neem je HAN-pas mee.\n\nInleveren doe je ook bij ${place}, uiterlijk ${dutchDate(r.return_at)}.`],
    issue:[`Meegegeven: ${r.code}`,`Je hebt je materiaal opgehaald. Lever het uiterlijk ${dutchDate(r.return_at)} weer in bij ${place} (werkdagen 9.00 tot 17.00 uur). Veel plezier!`],
    return:[`Ingeleverd: ${r.code}`,`Bedankt! We hebben je materiaal weer ontvangen.`],
    reject:[`Reservering geannuleerd: ${r.code}`,`Je aanvraag of reservering is helaas door iXperium geannuleerd.${note?`\n\nReden: ${note}`:''}\n\nHeb je vragen? Beantwoord dan deze mail.`]
  }[input.action];
  let mailed=false;
  if(mail && !workshop){
    try { await sendEmail(r.email,mail[0],`Hoi ${r.name},\n\n${mail[1]}${SIGNATURE}`); mailed=true; }
    catch(error){ console.error('Mail na actie mislukt:',r.code,input.action); }
  }
  json(res,200,{status:r.status,prepared:r.prepared,mailed});
});

// Beheer plaatst een reservering namens een lener (live of per mail gevraagd). Daarna gedraagt die zich
// als een reservering die de lener zelf heeft bevestigd: zelfde regels, werklijst, mails en herinneringen.
async function createForBorrower(req,res,staff,input){
  const {start,end}=period(input.start,input.end,{maxDays:null,allowPast:true}), items=itemList(input.items);
  // Workshop: geen lener, alleen een naam. Contact is de beheerder die hem inplant; er gaan geen mails uit.
  const workshop=input.kind==='workshop';
  const wf=workshop?workshopFields(input):null;
  // Ophaalmoment in het verleden: het materiaal is al mee. Dan leggen we het direct vast als meegegeven.
  // Workshop in het iXperium wordt nooit meegegeven: die blijft bevestigd tot Afronden.
  const alreadyOut=new Date(start).getTime()<Date.now() && !(wf&&wf.workshop_location==='ixperium');
  const name=String(input.name||'').trim(), email=workshop?staff:String(input.email||'').trim().toLowerCase();
  if(workshop && (name.length<2 || name.length>120)) fail(400,'Vul de naam van de workshop in.');
  if(!workshop && (name.length<2 || name.length>120 || !/^[^\s@]+@(student\.)?han\.nl$/.test(email))) fail(400,'Vul de naam en het HAN-e-mailadres van de lener in.');
  if(workshop) input.mail=false;
  const code='IX-'+crypto.randomBytes(5).toString('hex').toUpperCase();
  const verify=randomToken(), personal=randomToken();
  try { await rpc('pilot_create_request_items',{p_code:code,p_name:name,p_email:email,p_start:start,p_end:end,p_items:items,p_verify_hash:hash(verify),p_verify_expires_at:new Date(Date.now()+3600000).toISOString(),p_max_days:null,p_allow_past:true}); }
  catch(error){ fail(409,(await unavailableText(items,start,end))||'Niet beschikbaar: er is in deze periode niet genoeg vrij (of de tablet ontbreekt).'); }
  let result;
  try { result=await rpc('reserve_verified_request',{p_verify_hash:hash(verify),p_personal_hash:hash(personal)}); }
  catch(error){ fail(409,'De reservering kon niet worden vastgelegd.'); }
  await db('loan_requests',{method:'PATCH',query:`id=eq.${result.request_id}`,prefer:'return=minimal',body:{created_by:staff,kind:workshop?'workshop':'loan',purpose:String(input.purpose||'').trim().slice(0,200)||null,...(wf||{})}});
  if(result.status!=='confirmed') fail(409,'Niet beschikbaar: de periode is net door iemand anders gereserveerd.');
  if(alreadyOut){
    await rpc('staff_request_action',{p_request_id:result.request_id,p_action:'issue',p_staff:staff,p_note:''});
    await db('loan_requests',{method:'PATCH',query:`id=eq.${result.request_id}`,prefer:'return=minimal',body:{issued_at:start}});
  }
  const what=await itemsText(result.request_id);
  const statusUrl=`${origin(req)}/?request=${personal}`;
  let mailed=false;
  if(input.mail!==false){
    try {
      if(alreadyOut) await sendEmail(email,`Meegegeven: ${code}`,`Hoi ${name},\n\nWe hebben vastgelegd dat je materiaal van iXperium Sport en Bewegen hebt meegekregen.\n\nMeegekregen: ${dutchDate(start)}\nInleveren: uiterlijk ${dutchDate(end)}\nMateriaal: ${what}\n\nInleveren gebeurt bij de iXperium Playground, op werkdagen tussen 9.00 en 17.00 uur. Via de persoonlijke link hieronder bekijk je je lening.`,statusUrl);
      else await sendEmail(email,`Reservering bevestigd: ${code}`,`Hoi ${name},\n\nWe hebben voor je gereserveerd bij iXperium Sport en Bewegen. We leggen het voor je klaar.\n\nOphalen: ${dutchDate(start)}\nInleveren: ${dutchDate(end)}\nMateriaal: ${what}\n\nOphalen en inleveren gebeurt meestal bij de iXperium Playground, op werkdagen tussen 9.00 en 17.00 uur. Is het op een andere plek, bijvoorbeeld de Algemene Receptie van de Academie Sport en Bewegen? Dan staat dat in de mail die je krijgt zodra je materiaal klaarligt. Via de persoonlijke link hieronder volg je je reservering of annuleer je hem.`,statusUrl);
      mailed=true;
    } catch(error){ console.error('Bevestigingsmail mislukt:',code); }
  }
  json(res,200,{id:code,kind:workshop?'workshop':'loan',status:alreadyOut?'issued':'confirmed',mailed,what:await itemsText(result.request_id,true)});
}

// Beheeraccounts: toevoegen (met uitnodigingsmail), rol of naam wijzigen, uitnodiging opnieuw sturen, verwijderen.
const ROLES=['beheerder','stagiair'];
async function sendInvite(req,email,name,role,by){
  const token=randomToken();
  await db('staff_password_resets',{method:'DELETE',query:`email=eq.${encodeURIComponent(email)}`});
  await db('staff_password_resets',{method:'POST',body:{token_hash:hash(token),email,expires_at:new Date(Date.now()+7*86400000).toISOString(),requested_at:new Date().toISOString()}});
  const link=`${origin(req)}/beheer#herstel=${token}`;
  const what=role==='stagiair'?'Je kunt de werklijst gebruiken: reserveringen plaatsen, klaarleggen, meegeven en innemen.':'Je hebt toegang tot alle onderdelen van het beheer.';
  try{
    await sendSmtp({to:email,footer:'account',subject:'Je account voor het iXperium-uitleensysteem',text:
      `Hoi${name?' '+name:''},\n\n${by} heeft een account voor je aangemaakt in het beheer van het iXperium-uitleensysteem. ${what}\n\n`+
      `Open deze link om je wachtwoord te kiezen. De link is 7 dagen geldig en werkt één keer:\n\n${link}\n\n`+
      `Daarna log je in op ${origin(req)}/beheer met je e-mailadres en wachtwoord.${SIGNATURE}`});
  }catch(error){
    await db('staff_password_resets',{method:'DELETE',query:`email=eq.${encodeURIComponent(email)}`});
    fail(503,'Het account is opgeslagen, maar de uitnodiging kon niet worden verstuurd. Probeer Uitnodiging opnieuw sturen.');
  }
}
async function accountAction(req,res,staff,input){
  const email=String(input.email||'').trim().toLowerCase();
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)||email.length>200) fail(400,'Vul een geldig e-mailadres in.');
  const enc=encodeURIComponent(email);
  const rows=await db('staff_allowed',{query:`select=email,name,role&email=eq.${enc}&limit=1`});
  const role=ROLES.includes(input.role)?input.role:null;
  const name=input.name===undefined?undefined:String(input.name||'').trim().slice(0,120);
  if(input.action==='account_add'){
    if(rows.length) fail(409,'Er bestaat al een account met dit e-mailadres.');
    if(!role) fail(400,'Kies een rol.');
    if(!name) fail(400,'Vul een naam in.');
    await db('staff_allowed',{method:'POST',body:{email,name,role,created_by:staff}});
    if(input.invite!==false) await sendInvite(req,email,name,role,staff);
    return json(res,200,{ok:true});
  }
  if(!rows.length) fail(404,'Account niet gevonden.');
  if(input.action==='account_invite'){ await sendInvite(req,email,rows[0].name,rows[0].role,staff); return json(res,200,{ok:true}); }
  if(email===staff) fail(400,'Je eigen account kun je hier niet wijzigen of verwijderen.');
  if(input.action==='account_update'){
    const patch={};
    if(role) patch.role=role;
    if(name) patch.name=name;
    if(!Object.keys(patch).length) fail(400,'Er is niets gewijzigd.');
    await db('staff_allowed',{method:'PATCH',query:`email=eq.${enc}`,body:patch});
    // Nieuwe rol geldt direct: bestaande sessies vervallen.
    if(patch.role && patch.role!==rows[0].role) await db('staff_sessions',{method:'DELETE',query:`email=eq.${enc}`});
    return json(res,200,{ok:true});
  }
  if(input.action==='account_delete'){
    await db('staff_allowed',{method:'DELETE',query:`email=eq.${enc}`});
    return json(res,200,{ok:true});
  }
  fail(400,'Onbekende actie.');
}
