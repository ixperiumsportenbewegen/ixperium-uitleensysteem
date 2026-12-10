import {handle,json,body,hash,rpc,fail} from '../../lib/index.js';
export default handle(async(req,res)=>{
  const input=body(req);
  if(input.action!=='cancel' || String(input.token||'').length<30) fail(400,'Ongeldige actie.');
  try { await rpc('pilot_cancel',{p_personal_hash:hash(input.token)}); }
  catch(error){ fail(400,'Deze aanvraag kan niet worden geannuleerd.'); }
  json(res,200,{message:'Aanvraag geannuleerd.'});
});
