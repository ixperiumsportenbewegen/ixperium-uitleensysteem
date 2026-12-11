import {handle,json,period,bookableUnits,busyUnitIds,body,itemList,rpc,db,tabletInfo,eligibleTablets,amsterdamParts} from '../lib/index.js';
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
    let tablet_missing=false;
    if(!available){
      // Verplichte tablet: is alleen de tablet bezet? Dan apart melden.
      const [p]=await db('catalog_products',{query:`select=tablet_mode&id=eq.${encodeURIComponent(items[0].product_id)}`});
      if(p?.tablet_mode==='required'){
        const [units,busy]=await Promise.all([bookableUnits(items[0].product_id),busyUnitIds(start,end)]);
        tablet_missing=units.filter(u=>!busy.has(u.id)).length>=items[0].quantity;
      }
    }
    return json(res,200,{available,without_tablet,tablet_missing});
  }
  const {start,end}=period(req.query.start,req.query.end);
  const [units,busy]=await Promise.all([bookableUnits(),busyUnitIds(start,end)]);
  const availability={};
  for(const u of units){
    const a=availability[u.product_id]||(availability[u.product_id]={free:0,total:0,busy:[]});
    a.total++; if(!busy.has(u.id)) a.free++; else a.busy.push(u.code);
  }
  // Verplichte tablet: het product is alleen zo vaak vrij als er ook geschikte tablets vrij zijn.
  const required=await db('catalog_products',{query:'select=id&tablet_mode=eq.required'});
  if(required.some(p=>availability[p.id])){
    const info=await tabletInfo(), endDay=amsterdamParts(end).day;
    for(const p of required){
      const a=availability[p.id]; if(!a) continue;
      const tabletsFree=eligibleTablets(info,p.id,endDay).filter(u=>!busy.has(u.id)).length;
      if(tabletsFree<a.free){a.free=tabletsFree;a.tablet_limited=true;}
    }
  }
  json(res,200,{availability});
});
