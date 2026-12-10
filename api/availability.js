import {handle,json,period,freeCount,QUEST,db,body,itemList,rpc} from '../lib/index.js';
export default handle(async (req,res)=>{
  if(req.method==='POST'){
    const input=body(req),{start,end}=period(input.start,input.end),items=itemList(input.items);
    const chosen=await rpc('pick_loan_units',{p_items:items,p_start:start,p_end:end});
    return json(res,200,{available:Array.isArray(chosen) && chosen.length===items[0].quantity});
  }
  const {start,end}=period(req.query.start,req.query.end);
  const free=await freeCount(start,end);
  const units=await db('inventory_units',{query:`select=id&product_id=eq.${QUEST}&source_status=eq.inzetbaar&temporarily_blocked=eq.false`});
  json(res,200,{availability:{[QUEST]:{free,total:units.length}}});
});
