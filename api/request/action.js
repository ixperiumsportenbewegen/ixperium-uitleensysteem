import {handle,json,body,hash,rpc,fail,notifyStaff,dutchDate} from '../../lib/index.js';
export default handle(async(req,res)=>{
  const input=body(req);
  if(input.action!=='cancel' || String(input.token||'').length<30) fail(400,'Ongeldige actie.');
  let result;
  try { result=await rpc('pilot_cancel',{p_personal_hash:hash(input.token)}); }
  catch(error){ fail(400,'Deze aanvraag kan niet meer worden geannuleerd.'); }
  await notifyStaff(`Geannuleerd: ${result.code}${result.prepared?' (lag al klaar)':''}`,`${result.name} heeft reservering ${result.code} geannuleerd (ophalen was ${dutchDate(result.pickup_at)}).${result.prepared?'\n\nHet materiaal lag al klaar en kan terug in de kast.':''}`,req);
  json(res,200,{message:'Aanvraag geannuleerd.'});
});
