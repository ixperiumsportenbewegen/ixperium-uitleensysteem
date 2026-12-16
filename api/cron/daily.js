// Dagelijkse ronde (werkdagen, 's ochtends): herinneringen aan leners en een dagoverzicht voor de balie.
import {handle,json,db,rpc,sendEmail,notifyStaff,fail,dutchDate,amsterdamParts,itemsText,locationName,borrowerOverdue,staffReminderMail,staffRequestLink} from '../../lib/index.js';

function nextWorkdayEnd(now){
  const d=new Date(now);
  do { d.setUTCDate(d.getUTCDate()+1); } while(['Sat','Sun'].includes(amsterdamParts(d).weekday));
  return amsterdamParts(d).day;
}
async function mark(id,field){ await db('loan_requests',{method:'PATCH',query:`id=eq.${id}`,body:{[field]:new Date().toISOString()}}); }
async function remind(r,subject,text,field){
  try { await sendEmail(r.borrower_email,subject,`Hoi ${r.borrower_name},\n\n${text}\n\nGroet,\niXperium Sport en Bewegen`); await mark(r.id,field); return true; }
  catch(error){ console.error('Herinnering mislukt:',r.code,field); return false; }
}
// Herinneringen aan het team (Meegeven/Innemen), 5 minuten na het moment. pg_cron in Supabase kijkt elke
// minuut of er iets te herinneren is en roept dan deze route aan met het geheim uit Vault.
async function staffReminders(req,res){
  const given=String(req.headers['x-reminder-secret']||'');
  if(given.length<32 || !(await rpc('staff_reminder_secret_matches',{p_secret:given}))) fail(401,'Niet toegestaan.');
  const claimed=await rpc('ixp_claim_staff_reminders',{});
  const sent={meegeven:0,innemen:0};
  if(!claimed.length) return json(res,200,{ok:true,sent});
  const rows=await db('loan_requests',{query:`select=id,code,kind,borrower_name,borrower_email,pickup_at,return_at,location,prepared_at,workshop_place,contact_name,contact_email&id=in.(${[...new Set(claimed.map(c=>c.id))].join(',')})`});
  for(const c of claimed){
    const r=rows.find(x=>x.id===c.id); if(!r) continue;
    const items={inline:await itemsText(r.id,true),list:await itemsText(r.id)};
    const mail=staffReminderMail(r,c.soort,items,staffRequestLink(req,r.code));
    await notifyStaff(mail.subject,mail.text,req,{link:mail.link,replyTo:mail.replyTo});
    sent[c.soort]++;
  }
  json(res,200,{ok:true,sent});
}
export default handle(async(req,res)=>{
  if(req.query?.run==='beheer') return staffReminders(req,res);
  const secret=process.env.CRON_SECRET;
  if(!secret || req.headers.authorization!==`Bearer ${secret}`) fail(401,'Niet toegestaan.');
  const now=new Date(), today=amsterdamParts(now).day, horizon=nextWorkdayEnd(now);
  const rows=await db('loan_requests',{query:'select=id,code,borrower_name,borrower_email,pickup_at,return_at,status,location,prepared_at,pickup_reminder_at,return_reminder_at,overdue_notified_at&status=in.(confirmed,issued)&kind=eq.loan&order=pickup_at.asc&limit=500'});
  const dayOf=iso=>amsterdamParts(iso).day;
  const sent={pickup:0,return:0,overdue:0};
  for(const r of rows){
    if(r.status==='confirmed' && !r.pickup_reminder_at && dayOf(r.pickup_at)<=horizon){
      if(await remind(r,`Herinnering: ophalen ${r.code}`,`Een herinnering: je kunt je ${await itemsText(r.id,true)} ophalen op ${dutchDate(r.pickup_at)} bij ${locationName(r.location)}. Kun je niet? Annuleer dan via de link in je bevestigingsmail, zodat een ander het kan gebruiken.`,'pickup_reminder_at')) sent.pickup++;
    }
    if(r.status==='issued' && !r.return_reminder_at && new Date(r.return_at)>=now && dayOf(r.return_at)<=horizon){
      if(await remind(r,`Herinnering: inleveren ${r.code}`,`Een herinnering: lever je ${await itemsText(r.id,true)} uiterlijk ${dutchDate(r.return_at)} in bij ${locationName(r.location)} (werkdagen 9.00 tot 17.00 uur).`,'return_reminder_at')) sent.return++;
    }
    if(borrowerOverdue(r,now) && (!r.overdue_notified_at || dayOf(r.overdue_notified_at)<today)){
      if(await remind(r,`Te laat: lever ${r.code} zo snel mogelijk in`,`Je ${await itemsText(r.id,true)} had uiterlijk ${dutchDate(r.return_at)} ingeleverd moeten worden. Wil je het zo snel mogelijk terugbrengen naar ${locationName(r.location)}? Anderen wachten erop.`,'overdue_notified_at')) sent.overdue++;
    }
  }
  // Middagronde (na 12.00 uur): alleen herinneringen, geen tweede dagoverzicht voor de balie.
  if(req.query?.run==='middag') return json(res,200,{ok:true,sent,digest:false});
  const line=r=>`- ${r.code} · ${r.borrower_name} · ${dutchDate(r.status==='issued'?r.return_at:r.pickup_at)}${r.location==='receptie'?' · bij Algemene Receptie':''}`;
  const toPrepare=rows.filter(r=>r.status==='confirmed' && !r.prepared_at && dayOf(r.pickup_at)<=horizon);
  const pickups=rows.filter(r=>r.status==='confirmed' && dayOf(r.pickup_at)===today);
  const returns=rows.filter(r=>r.status==='issued' && dayOf(r.return_at)===today);
  const late=rows.filter(r=>r.status==='issued' && new Date(r.return_at)<now);
  const sections=[['Nog klaarleggen (vandaag of volgende werkdag)',toPrepare],['Vandaag ophalen',pickups],['Vandaag inleveren',returns],['Te laat',late]].filter(([,list])=>list.length);
  const syncRows=await db('catalog_sync_runs',{query:'select=state,details,created_at&order=created_at.desc&limit=1'}).catch(()=>[]);
  const syncError=syncRows[0]&&syncRows[0].state==='error'?syncRows[0]:null;
  const blocks=sections.map(([title,list])=>`${title}:\n${list.map(line).join('\n')}`);
  if(syncError) blocks.push(`Inventaris-Excel niet gesynchroniseerd (sinds ${dutchDate(syncError.created_at)}):\n${(Array.isArray(syncError.details)?syncError.details:[]).slice(0,10).map(d=>{const t=typeof d==='string'?d:JSON.stringify(d);const m=t.match(/"message":"([^"]+)"/);return `- ${m?m[1]:t}`;}).join('\n')}\nPas de Excel aan; het systeem probeert het daarna vanzelf opnieuw.`);
  if(blocks.length) await notifyStaff(`Werklijst uitleen ${today}: ${toPrepare.length} klaarleggen, ${late.length} te laat${syncError?', Excel-fout':''}`,blocks.join('\n\n'),req);
  json(res,200,{ok:true,sent,digest:blocks.length>0,sync_error:!!syncError});
});
