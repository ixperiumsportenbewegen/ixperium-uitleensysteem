import {handle,json,body,requireStaff,db,rpc,sendEmail,fail,dutchDate} from '../../lib/index.js';
const ACTIONS=['approve','prepare','unprepare','issue','return','reject'];
export default handle(async(req,res)=>{
  const staff=await requireStaff(req);
  const input=body(req);
  if(!ACTIONS.includes(input.action)) fail(400,'Onbekende actie.');
  const note=String(input.note||'').trim().slice(0,1000);
  const rows=await db('loan_requests',{query:`select=id&code=eq.${encodeURIComponent(input.id||'')}&limit=1`});
  if(!rows.length) fail(404,'Aanvraag niet gevonden.');
  let r;
  try { r=await rpc('staff_request_action',{p_request_id:rows[0].id,p_action:input.action,p_staff:staff,p_note:note}); }
  catch(error){ fail(409,'Deze actie past niet (meer) bij de status van de aanvraag. Ververs de werklijst.'); }
  const mail={
    approve:[`Reservering bevestigd: ${r.code}`,`Je reservering is bevestigd. Je kunt de bril ophalen op ${dutchDate(r.pickup_at)} bij de iXperium Playground.`],
    prepare:[`Je bril ligt klaar: ${r.code}`,`Je Meta Quest 3 ligt klaar bij de iXperium Playground. Je kunt hem ophalen op ${dutchDate(r.pickup_at)}. Neem je HAN-pas mee.`],
    issue:[`Meegegeven: ${r.code}`,`Je hebt de Meta Quest 3 opgehaald. Lever hem uiterlijk ${dutchDate(r.return_at)} weer in bij de iXperium Playground (werkdagen 9.00 tot 17.00 uur). Veel plezier!`],
    return:[`Ingeleverd: ${r.code}`,`Bedankt! We hebben je Meta Quest 3 weer ontvangen.`],
    reject:[`Reservering geannuleerd: ${r.code}`,`Je aanvraag of reservering is helaas door iXperium geannuleerd.${note?`\n\nReden: ${note}`:''}\n\nHeb je vragen? Mail dan naar het iXperium Sport en Bewegen.`]
  }[input.action];
  let mailed=false;
  if(mail){
    try { await sendEmail(r.email,mail[0],`Hoi ${r.name},\n\n${mail[1]}\n\nGroet,\niXperium Sport en Bewegen`); mailed=true; }
    catch(error){ console.error('Mail na actie mislukt:',r.code,input.action); }
  }
  json(res,200,{status:r.status,prepared:r.prepared,mailed});
});
