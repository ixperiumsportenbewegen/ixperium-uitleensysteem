import {handle,json,body,db,randomToken,hash,sessionCookie,fail} from '../../lib/index.js';
import {hashPassword,verifyPassword,passwordProblem} from '../../lib/password.js';

const MAX_FAILS = 5, LOCK_MINUTES = 15;
const enc = encodeURIComponent;

async function startSession(res, email) {
  const token = randomToken();
  await db('staff_sessions',{method:'POST',body:{token_hash:hash(token),email,expires_at:new Date(Date.now()+8*3600000).toISOString()}});
  res.setHeader('Set-Cookie',sessionCookie(token));
}

// Nieuw wachtwoord instellen met de herstellink uit de mail.
async function setPassword(res, token, password) {
  const problem = passwordProblem(password);
  if (problem) fail(400, problem);
  const rows = await db('staff_password_resets',{query:`select=email,expires_at&token_hash=eq.${hash(String(token))}&limit=1`});
  if (!rows.length || new Date(rows[0].expires_at) <= new Date()) fail(400,'Deze herstellink is ongeldig of verlopen. Vraag een nieuwe aan via Wachtwoord vergeten.');
  const email = rows[0].email;
  await db('staff_allowed',{method:'PATCH',query:`email=eq.${enc(email)}`,body:{password_hash:await hashPassword(password),password_set_at:new Date().toISOString(),failed_logins:0,locked_until:null}});
  await db('staff_password_resets',{method:'DELETE',query:`email=eq.${enc(email)}`});
  // Bestaande sessies vervallen, zodat een oud apparaat niet ingelogd blijft.
  await db('staff_sessions',{method:'DELETE',query:`email=eq.${enc(email)}`});
  await startSession(res, email);
  json(res,200,{message:'Wachtwoord opgeslagen. Je bent ingelogd.'});
}

export default handle(async(req,res)=>{
  const input = body(req);
  // Uitloggen: sessie vervalt op de server en de cookie wordt gewist.
  if (input.logout) {
    const token = (req.headers.cookie || '').match(/(?:^|;\s*)ixstaff=([^;]+)/)?.[1];
    if (token) await db('staff_sessions',{method:'DELETE',query:`token_hash=eq.${hash(token)}`});
    res.setHeader('Set-Cookie','ixstaff=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
    return json(res,200,{message:'Uitgelogd.'});
  }
  if (input.reset_token) return setPassword(res, input.reset_token, input.password);

  const email = String(input.email||'').trim().toLowerCase(), password = String(input.password||'');
  if (!email || !password) fail(400,'Vul je e-mailadres en wachtwoord in.');
  const rows = await db('staff_allowed',{query:`select=email,password_hash,failed_logins,locked_until&email=eq.${enc(email)}&limit=1`});
  const staff = rows[0];
  if (staff?.locked_until && new Date(staff.locked_until) > new Date()) {
    fail(429,`Te veel mislukte pogingen. Probeer het over ${LOCK_MINUTES} minuten opnieuw of gebruik Wachtwoord vergeten.`);
  }
  const ok = await verifyPassword(password, staff?.password_hash);
  if (!ok) {
    if (staff) {
      const fails = (staff.failed_logins||0) + 1;
      await db('staff_allowed',{method:'PATCH',query:`email=eq.${enc(email)}`,body:fails>=MAX_FAILS
        ? {failed_logins:0,locked_until:new Date(Date.now()+LOCK_MINUTES*60000).toISOString()}
        : {failed_logins:fails}});
    }
    fail(401,'E-mailadres of wachtwoord klopt niet. Eerste keer of vergeten? Gebruik Wachtwoord vergeten.');
  }
  await db('staff_allowed',{method:'PATCH',query:`email=eq.${enc(email)}`,body:{failed_logins:0,locked_until:null}});
  await startSession(res, email);
  json(res,200,{message:'Ingelogd.'});
});
