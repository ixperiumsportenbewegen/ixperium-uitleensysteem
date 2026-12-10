import crypto from 'node:crypto';
import {handle,json,body,db,codeHash,randomToken,hash,sessionCookie,fail} from '../../lib/index.js';
export default handle(async(req,res)=>{
  const input=body(req),email=String(input.email||'').trim().toLowerCase(),code=String(input.code||'');
  if(!/^\d{6}$/.test(code)) fail(400,'Vul de code van zes cijfers in.');
  const rows=await db('staff_codes',{query:`select=code_hash,expires_at,attempts&email=eq.${encodeURIComponent(email)}&limit=1`});
  const candidate=codeHash(email,code);
  if(!rows.length || new Date(rows[0].expires_at)<=new Date() || rows[0].attempts>=5) fail(401,'Code ongeldig of verlopen.');
  await db('staff_codes',{method:'PATCH',query:`email=eq.${encodeURIComponent(email)}`,body:{attempts:rows[0].attempts+1}});
  if(!crypto.timingSafeEqual(Buffer.from(candidate),Buffer.from(rows[0].code_hash))) fail(401,'Code ongeldig of verlopen.');
  await db('staff_codes',{method:'DELETE',query:`email=eq.${encodeURIComponent(email)}`});
  const token=randomToken();
  await db('staff_sessions',{method:'POST',body:{token_hash:hash(token),email,expires_at:new Date(Date.now()+8*3600000).toISOString()}});
  res.setHeader('Set-Cookie',sessionCookie(token));
  json(res,200,{message:'Ingelogd.'});
});
