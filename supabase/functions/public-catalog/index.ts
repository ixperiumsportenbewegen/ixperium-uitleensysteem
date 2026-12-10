import 'jsr:@supabase/functions-js/edge-runtime.d.ts';

const base = Deno.env.get('SUPABASE_URL') || '';
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, apikey, Authorization' };

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'GET') return Response.json({ error: 'Alleen GET is toegestaan.' }, { status: 405, headers: cors });
  if (!base || !key) return Response.json({ error: 'Catalogus niet beschikbaar.' }, { status: 503, headers: cors });
  try {
    const url = `${base}/rest/v1/catalog_products?select=id,name,category_id,category_name,featured,one_liner,description,education,image_url,youtube_url,catalog_status,sort_order,reservation_email,reservation_subject,reservation_body&catalog_visible=eq.true&content_approved=eq.true&order=sort_order.asc`;
    const result = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    if (!result.ok) throw new Error(`Catalogusdatabase ${result.status}`);
    const rows = await result.json();
    const products = rows.map((p: Record<string, unknown>) => ({
      id: p.id, naam: p.name, categorie_id: p.category_id, categorie_naam: p.category_name,
      uitgelicht: p.featured, one_liner: p.one_liner, beschrijving: p.description,
      toepassing_onderwijs: p.education, afbeelding: p.image_url, youtube_url: p.youtube_url,
      status: p.catalog_status, sorteervolgorde: p.sort_order,
      reserveren: p.reservation_email ? { ontvanger: p.reservation_email,
        onderwerp: p.reservation_subject, standaard_body: p.reservation_body } : null,
    }));
    return Response.json({ products }, { headers: { ...cors, 'Cache-Control': 'public, max-age=120' } });
  } catch (error) {
    console.error('Openbare catalogus:', error);
    return Response.json({ error: 'Catalogus niet beschikbaar.' }, { status: 502, headers: cors });
  }
});
