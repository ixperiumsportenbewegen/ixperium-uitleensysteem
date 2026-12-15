import {handle,db,json,bookableUnits,tabletInfo,tabletLabel,closureList} from '../lib/index.js';
export default handle(async (req,res) => {
  if (req.method !== 'GET') throw Object.assign(new Error('Methode niet toegestaan.'),{status:405});
  if(!process.env.SUPABASE_SERVICE_ROLE_KEY){
    const response=await fetch(`${process.env.SUPABASE_URL}/functions/v1/public-catalog`,{cache:'no-store'});
    if(!response.ok) return json(res,503,{error:'De catalogus is tijdelijk niet beschikbaar.'});
    const catalog=await response.json();
    return json(res,200,{products:catalog.products.map(p=>({id:p.id,name:p.naam,category:p.categorie_naam,one_liner:p.one_liner,description:p.beschrijving,education:p.toepassing_onderwijs,image:imageRef(p.afbeelding),tablet_mode:'none',total:null,kind:'material'})),setup_pending:true});
  }
  const rows = await db('catalog_products',{query:'select=id,name,category_name,one_liner,description,education,image_url,tablet_mode,sort_order,notice,notice_ack&catalog_visible=eq.true&content_approved=eq.true&order=sort_order.asc'});
  const [units,tablets,closures] = await Promise.all([bookableUnits(),tabletInfo(),closureList()]);
  const counts = units.reduce((m,u)=>m.set(u.product_id,(m.get(u.product_id)||0)+1),new Map());
  json(res,200,{products:rows.map(p=>({id:p.id,name:p.name,category:p.category_name,one_liner:p.one_liner,description:p.description,education:p.education,image:imageRef(p.image_url),tablet_mode:p.tablet_mode,units:unitList(units,p.id),tablet_name:p.tablet_mode==='none'?null:tabletLabel(tablets,p.id),total:counts.get(p.id)||null,kind:'material',notice:p.notice||'',notice_ack:p.notice?(p.notice_ack||'Ik heb dit gelezen.'):''})),closures:closures.map(c=>({start:c.starts_at,end:c.ends_at,reason:c.reason}))});
},{requiresDb:false});

// Exemplaren tonen (om te kiezen) zodra bij minstens één exemplaar apps/licenties zijn ingevuld.
function unitList(units,pid){const own=units.filter(u=>u.product_id===pid);return own.length>1&&own.some(u=>u.apps)?own.map(u=>({code:u.code,apps:u.apps||''})):null;}
function imageRef(value){const v=String(value||'');if(/^https:\/\//.test(v)&&!/\/assets\//.test(v))return v;return v.split('/').pop();}
