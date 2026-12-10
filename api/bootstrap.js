import {handle,db,json,QUEST} from '../lib/index.js';
export default handle(async (req,res) => {
  if (req.method !== 'GET') throw Object.assign(new Error('Methode niet toegestaan.'),{status:405});
  if(!process.env.SUPABASE_SERVICE_ROLE_KEY){
    const response=await fetch(`${process.env.SUPABASE_URL}/functions/v1/public-catalog`,{cache:'no-store'});
    if(!response.ok) return json(res,503,{error:'De catalogus is tijdelijk niet beschikbaar.'});
    const catalog=await response.json();
    return json(res,200,{products:catalog.products.map(p=>({id:p.id,name:p.naam,category:p.categorie_naam,one_liner:p.one_liner,description:p.beschrijving,education:p.toepassing_onderwijs,image:imageRef(p.afbeelding),tablet_mode:'none',total:null,kind:'material'})),pilot_product:QUEST,setup_pending:true});
  }
  const rows = await db('catalog_products',{query:'select=id,name,category_name,one_liner,description,education,image_url,tablet_mode,sort_order&catalog_visible=eq.true&content_approved=eq.true&order=sort_order.asc'});
  const units = await db('inventory_units',{query:`select=id&product_id=eq.${QUEST}&source_status=eq.inzetbaar&temporarily_blocked=eq.false`});
  json(res,200,{products:rows.map(p=>({id:p.id,name:p.name,category:p.category_name,one_liner:p.one_liner,description:p.description,education:p.education,image:imageRef(p.image_url),tablet_mode:p.tablet_mode,total:p.id===QUEST?units.length:null,kind:'material'})),pilot_product:QUEST});
},{requiresDb:false});

function imageRef(value){const v=String(value||'');if(/^https:\/\//.test(v)&&!/\/assets\//.test(v))return v;return v.split('/').pop();}
