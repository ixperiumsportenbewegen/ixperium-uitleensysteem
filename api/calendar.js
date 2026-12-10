import {handle,json,freeCount,amsterdamTime,QUEST,fail} from '../lib/index.js';
export default handle(async (req,res)=>{
  if(req.query.product!==QUEST) return json(res,200,{days:Array.from({length:7},(_,i)=>({date:new Date(Date.parse(req.query.from+'T12:00:00Z')+i*86400000).toISOString().slice(0,10),free:null}))});
  const from=req.query.from;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from||'') || !Number.isFinite(Date.parse(from+'T12:00:00Z'))) fail(400,'Ongeldige datum.');
  const days=await Promise.all(Array.from({length:7},async(_,i)=>{
    const date=new Date(Date.parse(from+'T12:00:00Z')+i*86400000).toISOString().slice(0,10);
    const next=new Date(Date.parse(from+'T12:00:00Z')+(i+1)*86400000).toISOString().slice(0,10);
    return {date,free:await freeCount(amsterdamTime(date),amsterdamTime(next))};
  }));
  json(res,200,{days});
});
