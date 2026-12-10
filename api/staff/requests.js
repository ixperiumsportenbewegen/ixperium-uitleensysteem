import {handle,json,requireStaff,db,QUEST,isOverdue} from '../../lib/index.js';
const FIELDS='modified_at,modified_by,id,code,borrower_name,borrower_email,pickup_at,return_at,status,created_at,prepared_at,prepared_by,issued_at,issued_by,returned_at,returned_by,return_note,staff_note';
export default handle(async(req,res)=>{
  const email=await requireStaff(req);
  if(req.query.view==='inventory'){
    const units=await db('inventory_units',{query:`select=id,code,product_id,source_status,temporarily_blocked&product_id=eq.${QUEST}&order=code.asc`});
    const syncRows=await db('catalog_sync_runs',{query:'select=created_at,state,details&order=created_at.desc&limit=1'});
    const now=new Date().toISOString();
    const busy=units.length?await db('unit_allocations',{query:`select=unit_id,request_id&active=eq.true&start_at=lte.${now}&unit_id=in.(${units.map(u=>u.id).join(',')})`}):[];
    const busyIds=new Set(busy.map(a=>a.unit_id));
    return json(res,200,{units:units.map(u=>({...u,active:!u.temporarily_blocked,in_use:busyIds.has(u.id)})),products:[{id:QUEST,name:'Meta Quest 3'}],sync:syncRows[0]||null});
  }
  const open=await db('loan_requests',{query:`select=${FIELDS}&status=in.(pending,confirmed,issued)&order=pickup_at.asc&limit=300`});
  const done=await db('loan_requests',{query:`select=${FIELDS}&status=in.(returned,rejected,cancelled,unavailable)&order=updated_at.desc&limit=30`});
  const rows=[...open,...done];
  const ids=rows.map(r=>r.id);
  const items=ids.length?await db('loan_request_items',{query:`select=request_id,product_id,quantity&request_id=in.(${ids.join(',')})`}):[];
  const allocations=ids.length?await db('unit_allocations',{query:`select=request_id,unit_id,active,start_at,end_at&request_id=in.(${ids.join(',')})`}):[];
  const catalog=await db('catalog_products',{query:'select=id,name,inventory_checked,catalog_visible,content_approved&order=sort_order.asc'});
  const names=new Map(catalog.map(p=>[p.id,p.name]));
  const usable=await db('inventory_units',{query:'select=product_id&source_status=eq.inzetbaar&temporarily_blocked=eq.false'});
  const counts=usable.reduce((m,u)=>m.set(u.product_id,(m.get(u.product_id)||0)+1),new Map());
  const products=catalog.filter(p=>p.inventory_checked&&p.catalog_visible&&p.content_approved&&counts.get(p.id)).map(p=>({id:p.id,name:p.name,total:counts.get(p.id)}));
  const unitIds=[...new Set(allocations.map(a=>a.unit_id))];
  const units=unitIds.length?await db('inventory_units',{query:`select=id,code&id=in.(${unitIds.join(',')})`}):[];
  const codes=new Map(units.map(u=>[u.id,u.code]));
  json(res,200,{staff:email,now:new Date().toISOString(),products,requests:rows.map(r=>({
    id:r.code,name:r.borrower_name,email:r.borrower_email,start:r.pickup_at,end:r.return_at,status:r.status,created_at:r.created_at,
    prepared:!!r.prepared_at,prepared_at:r.prepared_at,prepared_by:r.prepared_by,issued_at:r.issued_at,issued_by:r.issued_by,
    returned_at:r.returned_at,returned_by:r.returned_by,return_note:r.return_note,staff_note:r.staff_note,overdue:isOverdue(r),
    items:items.filter(i=>i.request_id===r.id).map(i=>({product_id:i.product_id,name:names.get(i.product_id)||i.product_id,quantity:i.quantity})),modified_at:r.modified_at,modified_by:r.modified_by,
    units:currentUnits(allocations,r).map(a=>({code:codes.get(a.unit_id)||'Onbekend'})).sort((a,b)=>a.code.localeCompare(b.code))}))});
});

// Open reserveringen: alleen de actieve exemplaren. Afgeronde: de exemplaren van de laatste periode.
function currentUnits(allocations,r){
  const own=allocations.filter(a=>a.request_id===r.id);
  const open=['pending','confirmed','issued'].includes(r.status);
  const same=(x,y)=>new Date(x).getTime()===new Date(y).getTime();
  const list=open?own.filter(a=>a.active):own.filter(a=>same(a.start_at,r.pickup_at)&&same(a.end_at,r.return_at));
  return [...new Map(list.map(a=>[a.unit_id,a])).values()];
}
