import {handle,json,body,requireStaff,db,rpc,sendEmail,fail} from '../../lib/index.js';
export default handle(async(req,res)=>{
  await requireStaff(req);
  const input=body(req);
  if(!['approve','reject'].includes(input.action)) fail(400,'Deze actie volgt in een latere proef.');
  const rows=await db('loan_requests',{query:`select=id&code=eq.${encodeURIComponent(input.id||'')}&limit=1`});
  if(!rows.length) fail(404,'Aanvraag niet gevonden.');
  let result;
  try { result=await rpc('pilot_staff_decide',{p_request_id:rows[0].id,p_action:input.action}); }
  catch(error){ fail(400,'Deze aanvraag kan niet worden beoordeeld.'); }
  const message=input.action==='approve'?'Je aanvraag is goedgekeurd.':'Je aanvraag is afgewezen; de bril is weer beschikbaar.';
  try { await sendEmail(result.email,`Besluit over iXperium-aanvraag ${result.code}`,message); }
  catch(error){ console.error('Besluitmail mislukt:',result.code); }
  json(res,200,{message,status:result.status});
});
