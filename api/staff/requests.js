import {handle,json,requireStaff,db,QUEST} from '../../lib/index.js';
export default handle(async(req,res)=>{
  await requireStaff(req);
  if(req.query.view==='inventory'){
    const units=await db('inventory_units',{query:`select=id,code,product_id,source_status,temporarily_blocked&product_id=eq.${QUEST}&order=code.asc`});
    const syncRows=await db('catalog_sync_runs',{query:'select=created_at,state,details&order=created_at.desc&limit=1'});
    return json(res,200,{units:units.map(u=>({...u,active:!u.temporarily_blocked})),products:[{id:QUEST,name:'Meta Quest 3'}],sync:syncRows[0]||null});
  }
  const rows=await db('loan_requests',{query:'select=id,code,borrower_name,borrower_email,pickup_at,return_at,status&order=created_at.desc&limit=100'});
  const ids=rows.map(r=>r.id);
  const items=ids.length?await db('loan_request_items',{query:`select=request_id,product_id,quantity&request_id=in.(${ids.join(',')})`}):[];
  const allocations=ids.length?await db('unit_allocations',{query:`select=request_id,unit_id&active=eq.true&request_id=in.(${ids.join(',')})`}):[];
  const unitIds=[...new Set(allocations.map(a=>a.unit_id))];
  const units=unitIds.length?await db('inventory_units',{query:`select=id,code&id=in.(${unitIds.join(',')})`}):[];
  const codes=new Map(units.map(u=>[u.id,u.code]));
  json(res,200,{requests:rows.map(r=>({id:r.code,db_id:r.id,name:r.borrower_name,email:r.borrower_email,start:r.pickup_at,end:r.return_at,status:r.status,overdue:false,items:items.filter(i=>i.request_id===r.id).map(i=>({name:i.product_id===QUEST?'Meta Quest 3':i.product_id,quantity:i.quantity})),units:allocations.filter(a=>a.request_id===r.id).map(a=>({code:codes.get(a.unit_id)||'Onbekend'}))}))});
});
