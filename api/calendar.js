import {handle,json,bookableUnits,busyUnitIds,amsterdamTime,fail,db,tabletInfo,eligibleTablets} from '../lib/index.js';
export default handle(async (req,res)=>{
  const from=req.query.from, product=String(req.query.product||'');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from||'') || !Number.isFinite(Date.parse(from+'T12:00:00Z'))) fail(400,'Ongeldige datum.');
  if(!/^[a-z0-9-]{1,80}$/.test(product)) fail(400,'Ongeldig product.');
  const dates=Array.from({length:8},(_,i)=>new Date(Date.parse(from+'T12:00:00Z')+i*86400000).toISOString().slice(0,10));
  const [units,rows]=await Promise.all([bookableUnits(product),db('catalog_products',{query:`select=tablet_mode&id=eq.${product}`})]);
  if(!units.length) return json(res,200,{days:dates.slice(0,7).map(date=>({date,free:null}))});
  // Bij een verplichte tablet is het product alleen vrij als er ook een geschikte tablet vrij is.
  const tablets=rows[0]?.tablet_mode==='required'?await tabletInfo():null;
  const days=await Promise.all(dates.slice(0,7).map(async(date,i)=>{
    const busy=await busyUnitIds(amsterdamTime(date),amsterdamTime(dates[i+1]));
    let free=units.filter(u=>!busy.has(u.id)).length;
    if(tablets) free=Math.min(free,eligibleTablets(tablets,product,dates[i+1]).filter(u=>!busy.has(u.id)).length);
    return {date,free};
  }));
  json(res,200,{days});
});
