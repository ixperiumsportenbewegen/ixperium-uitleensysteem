import {handle,json,staffAccount,fail,db,isOverdue,needsTablet,closureList,closureAt,amsterdamTime} from '../../lib/index.js';
const FIELDS='kind,purpose,closure_ack_at,closure_ack_by,created_by,unit_issue_ack_at,unit_issue_ack_by,modified_at,modified_by,id,code,borrower_name,borrower_email,pickup_at,return_at,status,created_at,prepared_at,prepared_by,issued_at,issued_by,returned_at,returned_by,return_note,staff_note,location,workshop_location,workshop_place,contact_name,contact_email';
export default handle(async(req,res)=>{
  const me=await staffAccount(req), email=me.email;
  const adminView=['inventory','report','accounts'].includes(req.query.view);
  if(adminView && me.role!=='beheerder') fail(403,'Dit onderdeel is alleen voor beheerders.');
  if(req.query.view==='accounts'){
    const rows=await db('staff_allowed',{query:'select=email,name,role,password_set_at,created_at,created_by&order=role.asc,email.asc'});
    return json(res,200,{me,accounts:rows.map(r=>({email:r.email,name:r.name||'',role:r.role,active:!!r.password_set_at,created_at:r.created_at,created_by:r.created_by||''}))});
  }
  if(req.query.view==='inventory'){
    const units=await db('inventory_units',{query:'select=id,code,product_id,asset_number,source_status,checked_on,note,temporarily_blocked,updated_at&order=code.asc'});
    const products=await db('catalog_products',{query:'select=id,name,category_name,sort_order&order=sort_order.asc'});
    const syncRows=await db('catalog_sync_runs',{query:'select=created_at,state,details&order=created_at.desc&limit=1'});
    const now=new Date().toISOString();
    const allocations=units.length?await db('unit_allocations',{query:`select=unit_id,request_id,start_at,end_at&active=eq.true&end_at=gt.${now}&order=start_at.asc`}):[];
    const reqIds=[...new Set(allocations.map(a=>a.request_id))];
    const requests=reqIds.length?await db('loan_requests',{query:`select=id,code,status,borrower_name&id=in.(${reqIds.join(',')})`}):[];
    const byReq=new Map(requests.map(r=>[r.id,r]));
    const history=units.length?await db('unit_allocations',{query:'select=unit_id&limit=10000'}):[];
    const used=new Set(history.map(a=>a.unit_id));
    const out=units.map(u=>{
      const mine=allocations.filter(a=>a.unit_id===u.id).map(a=>({...a,request:byReq.get(a.request_id)||null}));
      const current=mine.find(a=>a.start_at<=now && a.request && a.request.status==='issued') || mine.find(a=>a.start_at<=now);
      const next=mine.find(a=>a.start_at>now);
      return {code:u.code,product_id:u.product_id,asset_number:u.asset_number,status:u.source_status,checked_on:u.checked_on,note:u.note,
        blocked:u.temporarily_blocked,updated_at:u.updated_at,deletable:!used.has(u.id),
        loaned:current&&current.request?{code:current.request.code,name:current.request.borrower_name,until:current.end_at,issued:current.request.status==='issued'}:null,
        next:next&&next.request?{code:next.request.code,name:next.request.borrower_name,from:next.start_at}:null,
        reservations:mine.length};
    });
    return json(res,200,{units:out,products:products.map(p=>({id:p.id,name:p.name,category:p.category_name})),sync:syncRows[0]||null});
  }
  if(req.query.view==='report') return json(res,200,await report(req.query.from,req.query.to));
  if(req.query.view==='overview') return json(res,200,await overview(req.query.from,req.query.to));
  const open=await db('loan_requests',{query:`select=${FIELDS}&status=in.(pending,confirmed,issued)&order=pickup_at.asc&limit=300`});
  const done=await db('loan_requests',{query:`select=${FIELDS}&status=in.(returned,rejected,cancelled,unavailable)&order=updated_at.desc&limit=30`});
  const rows=[...open,...done];
  const ids=rows.map(r=>r.id);
  const items=ids.length?await db('loan_request_items',{query:`select=request_id,product_id,quantity,optional_tablet,unit_codes&request_id=in.(${ids.join(',')})&order=product_id.asc`}):[];
  const allocations=ids.length?await db('unit_allocations',{query:`select=request_id,unit_id,active,start_at,end_at&request_id=in.(${ids.join(',')})`}):[];
  const catalog=await db('catalog_products',{query:'select=id,name,tablet_mode,inventory_checked,catalog_visible,content_approved&order=sort_order.asc'});
  const names=new Map(catalog.map(p=>[p.id,p.name])), modes=new Map(catalog.map(p=>[p.id,p.tablet_mode]));
  const usable=await db('inventory_units',{query:'select=product_id,code,apps&source_status=eq.inzetbaar&temporarily_blocked=eq.false&order=code.asc'});
  const counts=usable.reduce((m,u)=>m.set(u.product_id,(m.get(u.product_id)||0)+1),new Map());
  const products=catalog.filter(p=>p.catalog_visible&&p.content_approved&&counts.get(p.id)).map(p=>({id:p.id,name:p.name,total:counts.get(p.id),tablet_mode:p.tablet_mode,
    units:counts.get(p.id)>1?usable.filter(u=>u.product_id===p.id).map(u=>({code:u.code,apps:u.apps||''})):null,
    // Alle inzetbare exemplaren, ook als er maar één is: nodig om bij een meegegeven reservering te kunnen wisselen.
    all_units:usable.filter(u=>u.product_id===p.id).map(u=>({code:u.code,apps:u.apps||''}))}));
  const unitIds=[...new Set(allocations.map(a=>a.unit_id))];
  const units=unitIds.length?await db('inventory_units',{query:`select=id,code,product_id,source_status,temporarily_blocked,updated_at&id=in.(${unitIds.join(',')})`}):[];
  const unitMap=new Map(units.map(u=>[u.id,u]));
  const closures=await closureList();
  json(res,200,{staff:email,me,now:new Date().toISOString(),products,closures:closures.map(c=>({id:c.id,start:c.starts_at,end:c.ends_at,reason:c.reason})),requests:rows.map(r=>({
    id:r.code,kind:r.kind||'loan',name:r.borrower_name,email:r.borrower_email,start:r.pickup_at,end:r.return_at,status:r.status,created_at:r.created_at,
    prepared:!!r.prepared_at,location:r.location||'playground',workshop_location:r.workshop_location||null,workshop_place:r.workshop_place||'',contact_name:r.contact_name||'',contact_email:r.contact_email||'',prepared_at:r.prepared_at,prepared_by:r.prepared_by,issued_at:r.issued_at,issued_by:r.issued_by,
    returned_at:r.returned_at,returned_by:r.returned_by,return_note:r.return_note,staff_note:r.staff_note,overdue:isOverdue(r),
    items:items.filter(i=>i.request_id===r.id).map(i=>({product_id:i.product_id,name:names.get(i.product_id)||i.product_id,quantity:i.quantity,tablet:needsTablet(modes.get(i.product_id),i.optional_tablet),optional:!!i.optional_tablet,units:i.unit_codes||[]})),modified_at:r.modified_at,modified_by:r.modified_by,created_by:r.created_by,purpose:r.purpose,
    unit_issue_ack_at:r.unit_issue_ack_at,unit_issue_ack_by:r.unit_issue_ack_by,closure_ack_by:r.closure_ack_by,
    closure_issue:closureIssue(closures,r),
    ...unitInfo(currentUnits(allocations,r),unitMap,r)}))});
});

// Open reserveringen: alleen de actieve exemplaren. Afgeronde: de exemplaren van de laatste periode.
function currentUnits(allocations,r){
  const own=allocations.filter(a=>a.request_id===r.id);
  const open=['pending','confirmed','issued'].includes(r.status);
  const same=(x,y)=>new Date(x).getTime()===new Date(y).getTime();
  const list=open?own.filter(a=>a.active):own.filter(a=>same(a.start_at,r.pickup_at)&&same(a.end_at,r.return_at));
  return [...new Map(list.map(a=>[a.unit_id,a])).values()];
}

// Exemplaren bij een reservering, plus een melding als een exemplaar niet (meer) inzetbaar is.
function unitInfo(list,unitMap,r){
  const units=list.map(a=>{const u=unitMap.get(a.unit_id)||{};return {code:u.code||'Onbekend',product_id:u.product_id||'',status:u.source_status||'',ok:u.source_status==='inzetbaar'&&!u.temporarily_blocked,updated_at:u.updated_at};})
    .sort((a,b)=>a.code.localeCompare(b.code));
  const broken=['pending','confirmed','issued'].includes(r.status)?units.filter(u=>!u.ok):[];
  const ack=r.unit_issue_ack_at?new Date(r.unit_issue_ack_at).getTime():0;
  const acked=broken.length>0&&ack>0&&broken.every(u=>new Date(u.updated_at).getTime()<=ack);
  return {units:units.map(({updated_at,...u})=>u),unit_issue:broken.length?{codes:broken.map(u=>u.code),acked}:null};
}

// Valt het ophaal- of inlevermoment van een open reservering in een sluitingsperiode?
function closureIssue(closures,r){
  if(!['pending','confirmed','issued'].includes(r.status)) return null;
  const pickup=r.status!=='issued'?closureAt(closures,r.pickup_at):null, ret=closureAt(closures,r.return_at);
  if(!pickup&&!ret) return null;
  const hit=pickup||ret;
  const ack=r.closure_ack_at?new Date(r.closure_ack_at).getTime():0;
  const changed=Math.max(...[pickup,ret].filter(Boolean).map(c=>new Date(c.created_at||0).getTime()));
  return {pickup:!!pickup,return:!!ret,reason:hit.reason||'',acked:ack>0&&ack>=changed};
}

// Rapportage: voltooide uitleningen (ingeleverd) met ophaalmoment in de gekozen periode.
async function report(fromDay,toDay){
  const ok=d=>/^\d{4}-\d{2}-\d{2}$/.test(d||'');
  if(!ok(fromDay)||!ok(toDay)||toDay<fromDay) return {error:'Kies een geldige periode.'};
  const next=new Date(Date.parse(`${toDay}T12:00:00Z`)+86400000).toISOString().slice(0,10);
  const from=amsterdamTime(fromDay,0), to=amsterdamTime(next,0);
  const f='id,kind,code,borrower_name,borrower_email,borrower_hash,borrower_type,pickup_at,return_at,issued_at,returned_at,return_note,status,created_by,purpose,created_at';
  const loans=await db('loan_requests',{query:`select=${f}&status=eq.returned&pickup_at=gte.${from}&pickup_at=lt.${to}&order=pickup_at.asc&limit=5000`});
  const lost=await db('loan_requests',{query:`select=status&status=in.(cancelled,rejected,unavailable)&created_at=gte.${from}&created_at=lt.${to}&limit=5000`});
  const ids=loans.map(r=>r.id);
  const chunks=[];for(let i=0;i<ids.length;i+=150) chunks.push(ids.slice(i,i+150));
  const items=[],allocs=[];
  for(const c of chunks){
    items.push(...await db('loan_request_items',{query:`select=request_id,product_id,quantity,optional_tablet&request_id=in.(${c.join(',')})`}));
    allocs.push(...await db('unit_allocations',{query:`select=request_id,unit_id,start_at,end_at&request_id=in.(${c.join(',')})`}));
  }
  const catalog=await db('catalog_products',{query:'select=id,name,category_id,category_name,tablet_mode'});
  const prod=new Map(catalog.map(p=>[p.id,p]));
  const allUnits=await db('inventory_units',{query:'select=id,code,product_id,source_status'});
  const unitById=new Map(allUnits.map(u=>[u.id,u]));
  const days=(a,b)=>Math.max(0,(new Date(b)-new Date(a))/86400000);
  const periodDays=days(from,to);
  const kind=e=>/@student\.han\.nl$/i.test(e)?'student':(/@han\.nl$/i.test(e)?'medewerker':'overig');
  const rows=[],perProduct=new Map(),perMonth=new Map(),borrowers=new Map(),purposes=new Map(),notes=[];
  let unitsLent=0,loanDays=0,onTime=0,late=0,lateDays=0,tablets=0,byStaff=0;
  for(const r of loans){
    const own=items.filter(i=>i.request_id===r.id);
    const same=(x,y)=>new Date(x).getTime()===new Date(y).getTime();
    const myUnits=[...new Map(allocs.filter(a=>a.request_id===r.id&&same(a.start_at,r.pickup_at)&&same(a.end_at,r.return_at)).map(a=>[a.unit_id,a])).values()].map(a=>unitById.get(a.unit_id)).filter(Boolean);
    const tabletUnits=myUnits.filter(u=>prod.get(u.product_id)?.category_id==='tablets');
    const start=r.issued_at||r.pickup_at, end=r.returned_at||r.return_at;
    const d=Math.round(days(start,end)*10)/10;
    const lateBy=r.returned_at?days(r.return_at,r.returned_at):0;
    const isLate=lateBy>15/1440;
    if(isLate){late++;lateDays+=lateBy;} else onTime++;
    loanDays+=d; unitsLent+=myUnits.length||own.reduce((n,i)=>n+i.quantity,0);
    if(tabletUnits.length) tablets++;
    if(r.created_by) byStaff++;
    // Geanonimiseerde reserveringen (na afloop van het kalenderjaar) hebben geen e-mail meer,
    // wel een vaste code per lener en het soort lener.
    const email=(r.borrower_email||'').toLowerCase();
    const who=r.borrower_hash?'#'+r.borrower_hash:email;
    const type=r.borrower_type||kind(email);
    if(r.kind!=='workshop'){const b=borrowers.get(who)||{n:0,type};b.n++;borrowers.set(who,b);}
    const month=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Amsterdam',year:'numeric',month:'2-digit'}).format(new Date(r.pickup_at));
    perMonth.set(month,(perMonth.get(month)||0)+1);
    const purpose=(r.purpose||'').trim();
    if(purpose){const k=purpose.toLowerCase();const e=purposes.get(k)||{label:purpose,count:0};e.count++;purposes.set(k,e);}
    if(r.return_note) notes.push({code:r.code,date:r.returned_at,note:r.return_note,product:own.map(i=>prod.get(i.product_id)?.name||i.product_id).join(', ')});
    for(const i of own){
      const p=prod.get(i.product_id)||{name:i.product_id,category_name:'Onbekend'};
      const e=perProduct.get(i.product_id)||{id:i.product_id,name:p.name,category:p.category_name||'Onbekend',loans:0,units:0,unit_days:0};
      e.loans++; e.units+=i.quantity; e.unit_days+=i.quantity*d; perProduct.set(i.product_id,e);
      rows.push({code:r.code,name:r.borrower_name,email:r.borrower_email,type:r.kind==='workshop'?'workshop':type,product:p.name,category:p.category_name||'',
        quantity:i.quantity,units:myUnits.filter(u=>u.product_id===i.product_id).map(u=>u.code).join(' '),tablet:tabletUnits.map(u=>u.code).join(' '),
        picked_up:start,returned:r.returned_at,planned_return:r.return_at,days:d,on_time:!isLate,days_late:isLate?Math.round(lateBy*10)/10:0,
        note:r.return_note||'',placed_by:r.created_by||'lener zelf',purpose});
    }
  }
  const stock=new Map();for(const u of allUnits) if(u.source_status!=='afgevoerd') stock.set(u.product_id,(stock.get(u.product_id)||0)+1);
  const products=[...perProduct.values()].map(p=>({...p,unit_days:Math.round(p.unit_days*10)/10,stock:stock.get(p.id)||0,
    occupancy:stock.get(p.id)&&periodDays?Math.round(1000*p.unit_days/(stock.get(p.id)*periodDays))/10:null})).sort((a,b)=>b.loans-a.loans);
  const categories=new Map();for(const p of products){const c=categories.get(p.category)||{name:p.category,loans:0,units:0,unit_days:0};c.loans+=p.loans;c.units+=p.units;c.unit_days=Math.round((c.unit_days+p.unit_days)*10)/10;categories.set(p.category,c);}
  const types={medewerker:0,student:0,overig:0};for(const b of borrowers.values()) types[b.type]=(types[b.type]||0)+1;
  const count=s=>lost.filter(x=>x.status===s).length;
  return {from:fromDay,to:toDay,
    totals:{loans:loans.length,units:unitsLent,borrowers:borrowers.size,loan_days:Math.round(loanDays*10)/10,avg_days:loans.length?Math.round(10*loanDays/loans.length)/10:0},
    products,categories:[...categories.values()].sort((a,b)=>b.loans-a.loans),
    borrowers:{...types,returning:[...borrowers.values()].filter(b=>b.n>1).length},
    months:[...perMonth.entries()].sort().map(([month,loans])=>({month,loans})),
    quality:{on_time:onTime,late,avg_days_late:late?Math.round(10*lateDays/late)/10:0,notes},
    demand:{cancelled:count('cancelled'),rejected:count('rejected'),unavailable:count('unavailable')},
    extras:{with_tablet:tablets,by_staff:byStaff,by_borrower:loans.length-byStaff},
    purposes:[...purposes.values()].sort((a,b)=>b.count-a.count),
    rows};
}

// Overzicht (kalender): reserveringen die de gekozen dagen raken, voor beheerders en stagiaires.
// Te late uitleningen lopen door tot vandaag, dus die komen altijd mee.
async function overview(fromDay,toDay){
  const ok=d=>/^\d{4}-\d{2}-\d{2}$/.test(d||'')&&Number.isFinite(Date.parse(`${d}T12:00:00Z`));
  if(!ok(fromDay)||!ok(toDay)||toDay<fromDay) fail(400,'Kies een geldige periode.');
  const next=new Date(Date.parse(`${toDay}T12:00:00Z`)+86400000).toISOString().slice(0,10);
  if(Date.parse(`${next}T12:00:00Z`)-Date.parse(`${fromDay}T12:00:00Z`)>62*86400000) fail(400,'Kies hooguit acht weken.');
  const from=amsterdamTime(fromDay,0), to=amsterdamTime(next,0);
  const rows=await db('loan_requests',{query:`select=id,code,kind,borrower_name,pickup_at,return_at,status,prepared_at,workshop_location,workshop_place,contact_name&status=in.(pending,confirmed,issued,returned)&pickup_at=lt.${to}&or=(return_at.gt."${from}",status.eq.issued)&order=pickup_at.asc&limit=1000`});
  const ids=rows.map(r=>r.id), items=[];
  for(let i=0;i<ids.length;i+=150) items.push(...await db('loan_request_items',{query:`select=request_id,product_id,quantity&request_id=in.(${ids.slice(i,i+150).join(',')})&order=product_id.asc`}));
  const catalog=ids.length?await db('catalog_products',{query:'select=id,name'}):[];
  const names=new Map(catalog.map(p=>[p.id,p.name]));
  const closures=await closureList();
  return {from:fromDay,to:toDay,now:new Date().toISOString(),
    closures:closures.map(c=>({id:c.id,start:c.starts_at,end:c.ends_at,reason:c.reason})),
    requests:rows.map(r=>({id:r.code,kind:r.kind||'loan',name:r.borrower_name,workshop_location:r.workshop_location||null,workshop_place:r.workshop_place||'',contact_name:r.contact_name||'',start:r.pickup_at,end:r.return_at,status:r.status,prepared:!!r.prepared_at,overdue:isOverdue(r),
      items:items.filter(i=>i.request_id===r.id).map(i=>({name:names.get(i.product_id)||i.product_id,quantity:i.quantity}))}))};
}
