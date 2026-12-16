import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { driveToken, exportXlsx, fileBytes, fileMetadata, imageFiles, sourceHash, GOOGLE_SHEET, type DriveFile } from './drive.ts';
import { parseWorkbook } from './parse.ts';
import { restoreMissing, writeUnit, readCells, writeCells, addProduct, readCategories, type UnitOp, type NewProduct } from './sheets.ts';

const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const sharedSecret = Deno.env.get('CATALOG_SYNC_SECRET') || '';
// Drive IDs are ordinary references, not credentials. Secrets remain in Edge settings.
const sourceFolderId = Deno.env.get('GOOGLE_SOURCE_FOLDER_ID') || '1DHpC_AF7e7jLOpv-GGt1a0cHyFjZdZIl';
const workbookId = Deno.env.get('GOOGLE_WORKBOOK_FILE_ID') || '1anjqMDQcggKYv6WspDTBJ8nLjVjU3KGb10WWUjsKrp4';
const imageFolderId = Deno.env.get('GOOGLE_IMAGE_FOLDER_ID') || '1Sg7gOg5E-v6M7cJMZD6DroJjxo_fuDAm';
const serviceAccount = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_JSON') || '';
const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' };

function response(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

async function database(path: string, method = 'GET', body?: unknown, extra?: Record<string,string>): Promise<any> {
  const result = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
    method, headers: { ...headers, ...(extra || {}) }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!result.ok) throw new Error(`Databasefout ${result.status}: ${(await result.text()).slice(0,500)}`);
  const text = await result.text();
  return text ? JSON.parse(text) : null;
}

async function uploadImage(file: DriveFile, token: string): Promise<string> {
  if (!file.md5Checksum || !['image/jpeg','image/png','image/webp'].includes(file.mimeType))
    throw new Error(`Afbeelding ${file.name} heeft geen ondersteund formaat of checksum.`);
  if (Number(file.size || 0) > 10485760) throw new Error(`Afbeelding ${file.name} is groter dan 10 MB.`);
  const key = `products/${file.md5Checksum}-${file.name}`;
  const url = `${supabaseUrl}/storage/v1/object/catalog-images/${key.split('/').map(encodeURIComponent).join('/')}`;
  const bytes = await fileBytes(file.id, token);
  const afterDownload = await fileMetadata(file.id, token);
  if (afterDownload.md5Checksum !== file.md5Checksum)
    throw new Error(`Afbeelding ${file.name} veranderde tijdens de controle; probeer opnieuw.`);
  const result = await fetch(url, { method: 'POST', headers: {
    apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': file.mimeType,
    'Cache-Control': 'public, max-age=31536000, immutable', 'x-upsert': 'true',
  }, body: bytes });
  if (!result.ok && result.status !== 409) throw new Error(`Afbeelding ${file.name} kon niet worden opgeslagen (${result.status}).`);
  return `${supabaseUrl}/storage/v1/object/public/catalog-images/${key.split('/').map(encodeURIComponent).join('/')}`;
}

// Foto die beheer rechtstreeks heeft geüpload (Voorraad > + Product toevoegen): catalog-images/products/uploads/<naam>.
async function uploadedImageUrl(name: string): Promise<string> {
  const url = `${supabaseUrl}/storage/v1/object/public/catalog-images/products/uploads/${encodeURIComponent(name)}`;
  const result = await fetch(url, { method: 'HEAD' });
  await result.body?.cancel();
  return result.ok ? url : '';
}

async function recordError(hash: string, modified: string | undefined, message: string): Promise<void> {
  try {
    // Zelfde fout bij dezelfde versie niet elke 2 minuten opnieuw opslaan.
    const last = await database('catalog_sync_runs?select=source_hash,state,details&order=created_at.desc&limit=1');
    const details = message.split('\n').slice(0,100);
    if (last[0] && last[0].state === 'error' && last[0].source_hash === (hash || 'onbekend')
        && JSON.stringify(last[0].details) === JSON.stringify(details)) return;
    await database('catalog_sync_runs', 'POST', {
      source_hash: hash || 'onbekend', source_modified_at: modified || null,
      state: 'error', details,
    }, { Prefer: 'return=minimal' });
  } catch (error) {
    console.error('Synchronisatiefout kon niet worden opgeslagen:', error);
  }
}

// Toegang: CATALOG_SYNC_SECRET als die is ingesteld, anders het geheim uit Supabase Vault (catalog_sync_secret).
async function authorized(given: string): Promise<boolean> {
  if (given.length < 32) return false;
  if (sharedSecret) return given === sharedSecret;
  try { return (await database('rpc/catalog_sync_secret_matches', 'POST', { p_secret: given })) === true; }
  catch { return false; }
}


// Alleen de backend (met de service-sleutel van Supabase) mag voorraad wijzigen.
async function isBackend(request: Request): Promise<boolean> {
  const key = request.headers.get('apikey') || '';
  if (key.length < 20) return false;
  const auth: Record<string,string> = { apikey: key, 'Content-Type': 'application/json' };
  if (!key.startsWith('sb_')) auth.Authorization = `Bearer ${key}`;
  const probe = await fetch(`${supabaseUrl}/rest/v1/rpc/catalog_sync_secret_matches`, {
    method: 'POST', headers: auth, body: JSON.stringify({ p_secret: '' }),
  });
  await probe.body?.cancel();
  return probe.ok;
}

function dbError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const match = message.match(/"message":"([^"]+)"/);
  return match ? match[1] : message;
}

async function unitChange(request: Request): Promise<Response> {
  if (!(await isBackend(request))) return response({ error: 'Geen toegang.' }, 401);
  let input: { op?: UnitOp; staff?: string };
  try { input = await request.json(); } catch { return response({ error: 'Ongeldige invoer.' }, 400); }
  const op = input.op;
  if (!op || !['update','add','delete'].includes(op.type) || typeof op.code !== 'string')
    return response({ error: 'Ongeldige voorraadactie.' }, 400);
  let checked: Record<string, any>;
  try {
    checked = await database('rpc/staff_unit_change', 'POST', { p_op: op, p_apply: false, p_staff: input.staff || '' });
  } catch (error) { return response({ error: dbError(error) }, 409); }
  try {
    const token = await driveToken(serviceAccount, true);
    const metadata = await fileMetadata(workbookId, token);
    if (metadata.mimeType !== GOOGLE_SHEET)
      return response({ error: 'De inventaris is nog geen Google Spreadsheet. Zet de Excel eerst om, dan kan bewerken hier.' }, 409);
    await writeUnit(workbookId, token, op, checked);
  } catch (error) {
    return response({ error: error instanceof Error ? error.message : String(error) }, 502);
  }
  try {
    const result = await database('rpc/staff_unit_change', 'POST', { p_op: op, p_apply: true, p_staff: input.staff || '' });
    return response({ ok: true, result });
  } catch (error) {
    return response({ error: `Spreadsheet is bijgewerkt, maar het systeem nog niet: ${dbError(error)}. De volgende sync haalt het bij.` }, 409);
  }
}

// Nieuw product: categorieën ophalen of een rij toevoegen aan blad Producten.
async function productChange(request: Request): Promise<Response> {
  if (!(await isBackend(request)) && !(await authorized(request.headers.get('x-sync-secret') || '')))
    return response({ error: 'Geen toegang.' }, 401);
  let input: { action?: string; product?: NewProduct };
  try { input = await request.json(); } catch { return response({ error: 'Ongeldige invoer.' }, 400); }
  try {
    const token = await driveToken(serviceAccount, true);
    if (input.action === 'categories') return response({ ok: true, categories: await readCategories(workbookId, token) });
    if (input.action !== 'add' || !input.product) return response({ error: 'Ongeldige productactie.' }, 400);
    const p = input.product;
    if (!(await uploadedImageUrl(p.image_name)) && !(await imageFiles(imageFolderId, token)).has(p.image_name))
      return response({ error: 'De foto is niet gevonden. Upload hem opnieuw.' }, 409);
    const metadata = await fileMetadata(workbookId, token);
    if (metadata.mimeType !== GOOGLE_SHEET) return response({ error: 'De inventaris is geen Google Spreadsheet.' }, 409);
    return response({ ok: true, result: await addProduct(workbookId, token, p) });
  } catch (error) {
    return response({ error: error instanceof Error ? error.message : String(error) }, 502);
  }
}

Deno.serve(async request => {
  if (request.method !== 'POST') return response({ error: 'Alleen POST is toegestaan.' }, 405);
  if (!supabaseUrl || !serviceKey || !workbookId || !imageFolderId || !serviceAccount)
    return response({ error: 'Synchronisatie is nog niet volledig geconfigureerd.' }, 503);
  if (request.headers.get('x-unit-change') === '1') return unitChange(request);
  if (request.headers.get('x-product-change') === '1') return productChange(request);
  // Handmatig 'Nu vernieuwen' vanuit beheer: zonder de wachttijd voor een stabiele opslag.
  const force = request.headers.get('x-force-sync') === '1';
  if (force ? !(await isBackend(request)) : !(await authorized(request.headers.get('x-sync-secret') || '')))
    return response({ error: 'Geen toegang.' }, 401);
  const input = await request.json().catch(() => ({}));
  const action = input?.action;
  if (action === 'read_cells' || action === 'write_cells') {
    try {
      const token = await driveToken(serviceAccount, true);
      if (action === 'read_cells') return response({ state: 'ok', cells: await readCells(workbookId, token, input.ranges || []) });
      return response({ state: 'ok', written: await writeCells(workbookId, token, input.cells || []) });
    } catch (error) {
      return response({ state: 'error', error: error instanceof Error ? error.message : String(error) }, 502);
    }
  }
  if (action === 'restore_missing') {
    // Eenmalig op verzoek: ontbrekende exemplaren als afgevoerd terugzetten in de spreadsheet.
    try {
      const token = await driveToken(serviceAccount, true);
      const units = await database('inventory_units?select=code,product_id,asset_number,checked_on,note&order=code.asc');
      return response({ state: 'restored', codes: await restoreMissing(workbookId, token, units) });
    } catch (error) {
      return response({ state: 'error', error: error instanceof Error ? error.message : String(error) }, 502);
    }
  }
  let metadata: DriveFile | undefined;
  try {
    const token = await driveToken(serviceAccount);
    metadata = await fileMetadata(workbookId, token);
    if (!metadata.parents?.includes(sourceFolderId))
      throw new Error('Het Excel-bestand staat niet in de ingestelde gedeelde bronmap.');
    const hash = sourceHash(metadata);
    const states = await database('catalog_sync_state?select=observed_hash,observed_at,published_hash&singleton=eq.true');
    const state = states[0];
    if (!state) throw new Error('Synchronisatiestatus ontbreekt in Supabase.');
    if (state.published_hash === hash) return response({ state: 'unchanged' });
    if (!force && state.observed_hash !== hash) {
      await database('catalog_sync_state?singleton=eq.true', 'PATCH',
        { observed_hash: hash, observed_at: new Date().toISOString() }, { Prefer: 'return=minimal' });
      return response({ state: 'waiting_for_stable_save' });
    }
    if (!force && (!state.observed_at || Date.now() - new Date(state.observed_at).getTime() < 110000))
      return response({ state: 'waiting_for_stable_save' });
    const bytes = metadata.mimeType === GOOGLE_SHEET ? await exportXlsx(workbookId, token) : await fileBytes(workbookId, token);
    const afterDownload = await fileMetadata(workbookId, token);
    if (sourceHash(afterDownload) !== hash) return response({ state: 'changed_during_download' });
    const snapshot = await parseWorkbook(bytes);
    const images = await imageFiles(imageFolderId, token);
    const urls = new Map<string,string>();
    for (const name of snapshot.imageNames) {
      const image = images.get(name);
      if (image) { urls.set(name, await uploadImage(image, token)); continue; }
      // Niet in Drive: misschien rechtstreeks geüpload vanuit beheer.
      const uploaded = await uploadedImageUrl(name);
      if (!uploaded) throw new Error(`Producten!H: afbeelding ${name} ontbreekt in de gedeelde afbeeldingsmap.`);
      urls.set(name, uploaded);
    }
    for (const product of snapshot.products) product.image_url = product.image_name ? urls.get(product.image_name) : '';
    const result = await database('rpc/publish_catalog_snapshot', 'POST', {
      snapshot: { products: snapshot.products, units: snapshot.units, compatibility: snapshot.compatibility },
      p_source_hash: hash, p_source_modified_at: metadata.modifiedTime || null,
    });
    return response({ state: 'published', result });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('Catalogussynchronisatie:', message);
    let failedHash = '';
    try { failedHash = metadata ? sourceHash(metadata) : ''; } catch { failedHash = metadata?.id || ''; }
    await recordError(failedHash, metadata?.modifiedTime, message);
    return response({ state: 'error', error: message.split('\n').slice(0,10) }, 422);
  }
});
