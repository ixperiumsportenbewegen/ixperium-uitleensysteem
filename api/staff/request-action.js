import {handle,json,body,requireStaff,db,rpc,sendEmail,fail,dutchDate} from '../../lib/index.js';
const ACTIONS=['approve','prepare','unprepare','issue','return','reject','modify','mail','reassign','ack_unit_issue'];
const UNIT_ACTIONS={unit_update:'update',unit_add:'add',unit_delete:'delete'};
const SIGNATURE='\n\nGroet,\niXperium Sport en Bewegen';

async function productNames(){
  const rows=await db('catalog_products',{query:'select=id,name'});
  return new Map(rows.map(p=>[p.id,p.name]));
}
function itemText(items,names){ return (items||[]).map(i=>`${i.quantity}× ${names.get(i.product_id)||i.product_id}`).join(', '); }

export default handle(async(req,res)=>{
  const staff=await requireStaff(req);
  const input=body(req);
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
  if(!ACTIONS.includes(input.action)) fail(400,'Onbekende actie.');
  const rows=await db('loan_requests',{query:`select=id,code,borrower_name,borrower_email&code=eq.${encodeURIComponent(input.id||'')}&limit=1`});
  if(!rows.length) fail(404,'Aanvraag niet gevonden.');
  const request=rows[0];

  // Vrije mail van de beheerder aan de lener van deze reservering (bijv. na een wijziging).
  if(input.action==='mail'){
    const subject=String(input.subject||'').trim().slice(0,200), text=String(input.body||'').trim().slice(0,5000);
    if(subject.length<3 || text.length<5) fail(400,'Vul een onderwerp en bericht in.');
    try { await sendEmail(request.borrower_email,subject,text); }
    catch(error){ fail(502,'De mail kon niet worden verstuurd. Hij staat onder Mislukte e-mails.'); }
    return json(res,200,{mailed:true});
  }

  // Exemplaar niet inzetbaar: zelfde reservering, ander exemplaar kiezen (lener merkt er niets van).
  if(input.action==='reassign'){
    const full=await db('loan_requests',{query:`select=id,pickup_at,return_at,status&id=eq.${request.id}`});
    const items=await db('loan_request_items',{query:`select=product_id,quantity&request_id=eq.${request.id}`});
    if(items.length!==1 || full[0].status==='issued') fail(409,'Kies hier via Wijzigen zelf een oplossing.');
    let result;
    try { result=await rpc('staff_modify_request',{p_request_id:request.id,p_product:items[0].product_id,p_quantity:items[0].quantity,p_start:full[0].pickup_at,p_end:full[0].return_at,p_staff:staff}); }
    catch(error){ fail(409,'Er is in deze periode geen ander inzetbaar exemplaar vrij. Wijzig het moment of laat het staan.'); }
    return json(res,200,{units_changed:result.units_changed});
  }
  // Exemplaar niet inzetbaar: bewust laten staan (bijv. omdat het op tijd gerepareerd wordt).
  if(input.action==='ack_unit_issue'){
    await db('loan_requests',{method:'PATCH',query:`id=eq.${request.id}`,body:{unit_issue_ack_at:new Date().toISOString(),unit_issue_ack_by:staff}});
    return json(res,200,{ok:true});
  }

  // Wijzigen van product, aantal en/of ophaal- en inlevermoment.
  if(input.action==='modify'){
    const start=new Date(input.start), end=new Date(input.end);
    if(!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end<=start) fail(400,'Kies een geldig ophaal- en inlevermoment.');
    const quantity=Number(input.quantity);
    let result;
    try { result=await rpc('staff_modify_request',{p_request_id:request.id,p_product:String(input.product_id||''),p_quantity:Number.isInteger(quantity)?quantity:null,p_start:start.toISOString(),p_end:end.toISOString(),p_staff:staff,p_tablet:typeof input.tablet==='boolean'?input.tablet:null}); }
    catch(error){ fail(409,'Wijzigen lukt niet: in deze periode zijn niet genoeg exemplaren vrij, of de reservering kan niet meer worden aangepast.'); }
    const names=await productNames();
    const lines=[];
    const oldItems=itemText(result.old.items,names), newItems=itemText(result.new.items,names);
    if(oldItems!==newItems) lines.push(`Materiaal: ${newItems} (was ${oldItems})`); else lines.push(`Materiaal: ${newItems}`);
    if(result.old_tablet!==result.new_tablet) lines.push(result.new_tablet?'Er gaat nu een iPad mee.':'Er gaat geen iPad meer mee; je gebruikt je eigen telefoon of tablet.');
    const samePickup=new Date(result.old.pickup_at).getTime()===new Date(result.new.pickup_at).getTime();
    const sameReturn=new Date(result.old.return_at).getTime()===new Date(result.new.return_at).getTime();
    lines.push(`Ophalen: ${dutchDate(result.new.pickup_at)}${samePickup?'':` (was ${dutchDate(result.old.pickup_at)})`}`);
    lines.push(`Inleveren: ${dutchDate(result.new.return_at)}${sameReturn?'':` (was ${dutchDate(result.old.return_at)})`}`);
    const draft={subject:`Je reservering ${result.code} is aangepast`,
      body:`Hoi ${result.name},\n\nWe hebben je reservering bij iXperium Sport en Bewegen aangepast. Dit zijn de nieuwe gegevens:\n\n${lines.join('\n')}\n\nKlopt er iets niet of past dit niet? Laat het ons dan weten.${SIGNATURE}`};
    return json(res,200,{status:result.status,units_changed:result.units_changed,draft});
  }

  const note=String(input.note||'').trim().slice(0,1000);
  let r;
  try { r=await rpc('staff_request_action',{p_request_id:request.id,p_action:input.action,p_staff:staff,p_note:note}); }
  catch(error){ fail(409,'Deze actie past niet (meer) bij de status van de aanvraag. Ververs de werklijst.'); }
  const mail={
    approve:[`Reservering bevestigd: ${r.code}`,`Je reservering is bevestigd. Je kunt je materiaal ophalen op ${dutchDate(r.pickup_at)} bij de iXperium Playground.`],
    prepare:[`Je materiaal ligt klaar: ${r.code}`,`Je materiaal ligt klaar bij de iXperium Playground. Je kunt het ophalen op ${dutchDate(r.pickup_at)}. Neem je HAN-pas mee.`],
    issue:[`Meegegeven: ${r.code}`,`Je hebt je materiaal opgehaald. Lever het uiterlijk ${dutchDate(r.return_at)} weer in bij de iXperium Playground (werkdagen 9.00 tot 17.00 uur). Veel plezier!`],
    return:[`Ingeleverd: ${r.code}`,`Bedankt! We hebben je materiaal weer ontvangen.`],
    reject:[`Reservering geannuleerd: ${r.code}`,`Je aanvraag of reservering is helaas door iXperium geannuleerd.${note?`\n\nReden: ${note}`:''}\n\nHeb je vragen? Mail dan naar iXperium Sport en Bewegen.`]
  }[input.action];
  let mailed=false;
  if(mail){
    try { await sendEmail(r.email,mail[0],`Hoi ${r.name},\n\n${mail[1]}${SIGNATURE}`); mailed=true; }
    catch(error){ console.error('Mail na actie mislukt:',r.code,input.action); }
  }
  json(res,200,{status:r.status,prepared:r.prepared,mailed});
});
