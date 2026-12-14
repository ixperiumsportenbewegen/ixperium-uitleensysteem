// Wachtwoord vergeten: stuurt een herstellink (1 uur geldig, eenmalig) naar een toegestaan beheeradres.
import {handle,json,body,db,randomToken,hash,origin,fail} from '../../lib/index.js';
import {sendSmtp} from '../../lib/smtp.js';

const enc = encodeURIComponent;
const GENERIC = 'Als dit adres toegang heeft tot beheer, is er een mail met een herstellink verstuurd. Kijk ook in je spam.';

export default handle(async(req,res)=>{
  const email = String(body(req).email||'').trim().toLowerCase();
  if (!email) fail(400,'Vul je e-mailadres in.');
  const allowed = await db('staff_allowed',{query:`select=email&email=eq.${enc(email)}&limit=1`});
  if (!allowed.length) return json(res,200,{message:GENERIC});
  const recent = await db('staff_password_resets',{query:`select=requested_at&email=eq.${enc(email)}&requested_at=gt.${enc(new Date(Date.now()-60000).toISOString())}&limit=1`});
  if (recent.length) return json(res,200,{message:'Er is net al een herstellink verstuurd. Controleer je e-mail.'});

  const token = randomToken();
  await db('staff_password_resets',{method:'DELETE',query:`email=eq.${enc(email)}`});
  await db('staff_password_resets',{method:'POST',body:{token_hash:hash(token),email,expires_at:new Date(Date.now()+3600000).toISOString(),requested_at:new Date().toISOString()}});
  // De link staat achter # zodat hij niet in serverlogs komt. Niet via de outbox, want daar zou de link bewaard blijven.
  const link = `${origin(req)}/beheer#herstel=${token}`;
  try {
    await sendSmtp({to:email,footer:'account',subject:'Wachtwoord instellen voor iXperium-beheer',text:
      `Je hebt gevraagd om een (nieuw) wachtwoord voor het beheer van het iXperium-uitleensysteem.\n\n`+
      `Open deze link om een wachtwoord in te stellen. De link is 1 uur geldig en werkt één keer:\n\n${link}\n\n`+
      `Heb je dit niet zelf aangevraagd? Dan kun je deze mail negeren. Je huidige wachtwoord blijft dan gewoon werken.`});
  } catch (error) {
    await db('staff_password_resets',{method:'DELETE',query:`email=eq.${enc(email)}`});
    fail(503,'De mail kon niet worden verzonden. Probeer het later opnieuw.');
  }
  json(res,200,{message:GENERIC});
});
