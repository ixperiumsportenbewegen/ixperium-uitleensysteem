import {handle,json,period,bookableUnits,busyUnitIds,body,itemList,rpc,db,tabletInfo,eligibleTablets,amsterdamParts} from '../lib/index.js';
export default handle(async (req,res)=>{
  if(req.method==='POST'){
    const input=body(req),{start,end}=period(input.start,input.end),items=itemList(input.items);
    const pick=list=>rpc('pick_loan_units',{p_items:list,p_start:start,p_end:end}).then(r=>Array.isArray(r));
    const available=await pick(items);
    // Niet alles vrij: per regel uitzoeken wat het probleem is, zodat het mandje het kan tonen.
    const lines=[];
    let without_tablet=null, tablet_missing=false;
    if(!available){
      const products=await db('catalog_products',{query:`select=id,tablet_mode&id=in.(${items.map(i=>encodeURIComponent(i.product_id)).join(',')})`});
      const busy=await busyUnitIds(start,end);
      for(const item of items){
        const line={product_id:item.product_id,ok:await pick([item])};
        if(!line.ok && item.optional_tablet) line.without_tablet=await pick([{...item,optional_tablet:false}]);
        if(!line.ok && products.find(p=>p.id===item.product_id)?.tablet_mode==='required'){
          const units=await bookableUnits(item.product_id);
          line.tablet_missing=units.filter(u=>!busy.has(u.id)).length>=item.quantity;
        }
        lines.push(line);
      }
      // Elke regel los wel vrij, samen niet: dan zijn er te weinig tablets voor alles tegelijk.
      if(lines.every(l=>l.ok)) lines.forEach(l=>{l.combined=true;});
      if(items.length===1){ without_tablet=lines[0].without_tablet??null; tablet_missing=!!lines[0].tablet_missing; }
    }
    return json(res,200,{available,without_tablet,tablet_missing,lines});
  }
  const {start,end}=period(req.query.start,req.query.end,{maxDays:null,allowPast:true});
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
