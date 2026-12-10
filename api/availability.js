import {handle,json,period,bookableUnits,busyUnitIds,body,itemList,rpc} from '../lib/index.js';
export default handle(async (req,res)=>{
  if(req.method==='POST'){
    const input=body(req),{start,end}=period(input.start,input.end),items=itemList(input.items);
    const chosen=await rpc('pick_loan_units',{p_items:items,p_start:start,p_end:end});
    const available=Array.isArray(chosen) && chosen.length>=items[0].quantity;
    let without_tablet=null;
    if(!available && items[0].optional_tablet){
      const plain=await rpc('pick_loan_units',{p_items:[{...items[0],optional_tablet:false}],p_start:start,p_end:end});
      without_tablet=Array.isArray(plain) && plain.length>=items[0].quantity;
    }
    return json(res,200,{available,without_tablet});
  }
  const {start,end}=period(req.query.start,req.query.end);
  const [units,busy]=await Promise.all([bookableUnits(),busyUnitIds(start,end)]);
  const availability={};
  for(const u of units){
    const a=availability[u.product_id]||(availability[u.product_id]={free:0,total:0});
    a.total++; if(!busy.has(u.id)) a.free++;
  }
  json(res,200,{availability});
});
