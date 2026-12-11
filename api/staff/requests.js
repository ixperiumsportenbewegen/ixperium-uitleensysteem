import {handle,json,requireStaff,db,isOverdue,needsTablet,closureList,closureAt} from '../../lib/index.js';
const FIELDS='closure_ack_at,closure_ack_by,created_by,unit_issue_ack_at,unit_issue_ack_by,modified_at,modified_by,id,code,borrower_name,borrower_email,pickup_at,return_at,status,created_at,prepared_at,prepared_by,issued_at,issued_by,returned_at,returned_by,return_note,staff_note';
export default handle(async(req,res)=>{
  const email=await requireStaff(req);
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
  const open=await db('loan_requests',{query:`select=${FIELDS}&status=in.(pending,confirmed,issued)&order=pickup_at.asc&limit=300`});
  const done=await db('loan_requests',{query:`select=${FIELDS}&status=in.(returned,rejected,cancelled,unavailable)&order=updated_at.desc&limit=30`});
  const rows=[...open,...done];
  const ids=rows.map(r=>r.id);
  const items=ids.length?await db('loan_request_items',{query:`select=request_id,product_id,quantity,optional_tablet&request_id=in.(${ids.join(',')})`}):[];
  const allocations=ids.length?await db('unit_allocations',{query:`select=request_id,unit_id,active,start_at,end_at&request_id=in.(${ids.join(',')})`}):[];
  const catalog=await db('catalog_products',{query:'select=id,name,tablet_mode,inventory_checked,catalog_visible,content_approved&order=sort_order.asc'});
  const names=new Map(catalog.map(p=>[p.id,p.name])), modes=new Map(catalog.map(p=>[p.id,p.tablet_mode]));
  const usable=await db('inventory_units',{query:'select=product_id,code,apps&source_status=eq.inzetbaar&temporarily_blocked=eq.false&order=code.asc'});
  const counts=usable.reduce((m,u)=>m.set(u.product_id,(m.get(u.product_id)||0)+1),new Map());
  const products=catalog.filter(p=>p.catalog_visible&&p.content_approved&&counts.get(p.id)).map(p=>({id:p.id,name:p.name,total:counts.get(p.id),tablet_mode:p.tablet_mode,
    units:counts.get(p.id)>1?usable.filter(u=>u.product_id===p.id).map(u=>({code:u.code,apps:u.apps||''})):null}));
  const unitIds=[...new Set(allocations.map(a=>a.unit_id))];
  const units=unitIds.length?await db('inventory_units',{query:`select=id,code,source_status,temporarily_blocked,updated_at&id=in.(${unitIds.join(',')})`}):[];
  const unitMap=new Map(units.map(u=>[u.id,u]));
  const closures=await closureList();
  json(res,200,{staff:email,now:new Date().toISOString(),products,closures:closures.map(c=>({id:c.id,start:c.starts_at,end:c.ends_at,reason:c.reason})),requests:rows.map(r=>({
    id:r.code,name:r.borrower_name,email:r.borrower_email,start:r.pickup_at,end:r.return_at,status:r.status,created_at:r.created_at,
    prepared:!!r.prepared_at,prepared_at:r.prepared_at,prepared_by:r.prepared_by,issued_at:r.issued_at,issued_by:r.issued_by,
    returned_at:r.returned_at,returned_by:r.returned_by,return_note:r.return_note,staff_note:r.staff_note,overdue:isOverdue(r),
    items:items.filter(i=>i.request_id===r.id).map(i=>({product_id:i.product_id,name:names.get(i.product_id)||i.product_id,quantity:i.quantity,tablet:needsTablet(modes.get(i.product_id),i.optional_tablet)})),modified_at:r.modified_at,modified_by:r.modified_by,created_by:r.created_by,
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
  const units=list.map(a=>{const u=unitMap.get(a.unit_id)||{};return {code:u.code||'Onbekend',status:u.source_status||'',ok:u.source_status==='inzetbaar'&&!u.temporarily_blocked,updated_at:u.updated_at};})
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
