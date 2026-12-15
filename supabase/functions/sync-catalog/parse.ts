import ExcelJS from 'npm:exceljs@4.4.0';
import { Buffer } from 'node:buffer';

const productHeaders = ['id','naam','categorie_naam','uitgelicht','one_liner','beschrijving','toepassing_onderwijs',
  'afbeeldingsbestand','youtube_url','reserveren','reserveringsadres','reserveringsonderwerp','reserveringstekst',
  'catalogus_status','sorteervolgorde','content_goedgekeurd','categorie_id','tablet_regel',
  'inventaris_gecontroleerd','in_catalogus'];
const unitHeaders = ['exemplaar_id','product_id','asset_of_serienummer','status','gecontroleerd_op','opmerking'];
const tabletHeaders = ['tablet_exemplaar_id','product_id','app_gecontroleerd','licentie_gecontroleerd',
  'licentie_geldig_tot','gecontroleerd_op','opmerking'];
const statuses = new Set(['concept','inzetbaar','buiten_gebruik','afgevoerd']);
const catalogStatuses = new Set(['beschikbaar','op-aanvraag','informeer-bij-balie','onbekend']);
const modes: Record<string,string> = { geen: 'none', verplicht: 'required', optioneel: 'optional' };

export type CatalogSnapshot = { products: Record<string, any>[]; units: Record<string, any>[];
  compatibility: Record<string, any>[]; imageNames: string[] };

function raw(sheet: any, row: number, col: number): unknown {
  return sheet.getRow(row).getCell(col).value;
}
function text(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object' && !(value instanceof Date)) {
    const object = value as Record<string,any>;
    if (typeof object.text === 'string') return object.text.trim();
    if (Array.isArray(object.richText)) return object.richText.map((part: any) => part.text || '').join('').trim();
    return '';
  }
  return String(value).trim();
}
function day(value: unknown, label: string, errors: string[]): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString().slice(0,10);
  if (typeof value === 'number') return new Date(Date.UTC(1899,11,30) + value*86400000).toISOString().slice(0,10);
  const string = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(string) || Number.isNaN(Date.parse(`${string}T00:00:00Z`))) {
    errors.push(`${label}: gebruik een datum als jjjj-mm-dd.`);
    return null;
  }
  return string;
}
function yes(value: unknown, label: string, errors: string[]): boolean {
  const string = text(value).toLowerCase();
  if (string !== 'ja' && string !== 'nee') errors.push(`${label}: kies ja of nee.`);
  return string === 'ja';
}
function checkHeaders(sheet: any, expected: string[], errors: string[]): void {
  for (let i=0;i<expected.length;i++) if (text(raw(sheet,6,i+1)) !== expected[i]) {
    errors.push(`${sheet.name}!${String.fromCharCode(65+i)}6: kolomkop moet ${expected[i]} zijn.`);
  }
}

export async function parseWorkbook(bytes: Uint8Array): Promise<CatalogSnapshot> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(bytes));
  const errors: string[] = [];
  const productsSheet = workbook.getWorksheet('Producten');
  const categoriesSheet = workbook.getWorksheet('Categorieën');
  const unitsSheet = workbook.getWorksheet('Exemplaren');
  const tabletSheet = workbook.getWorksheet('Tabletgeschiktheid');
  if (!productsSheet || !categoriesSheet || !unitsSheet || !tabletSheet)
    throw new Error('Excel mist Producten, Categorieën, Exemplaren of Tabletgeschiktheid.');
  checkHeaders(productsSheet,productHeaders,errors);
  checkHeaders(unitsSheet,unitHeaders,errors);
  checkHeaders(tabletSheet,tabletHeaders,errors);
  const categories = new Map<string,string>();
  for (let row=7;row<=categoriesSheet.rowCount;row++) {
    const id=text(raw(categoriesSheet,row,1));
    if (!id) continue;
    if (categories.has(id)) errors.push(`Categorieën!A${row}: dubbele categorie-ID.`);
    categories.set(id,text(raw(categoriesSheet,row,2)));
  }
  const products: Record<string,any>[]=[];
  const productIds=new Set<string>();
  // Kolommen W (let_op) en X (let_op_vinkje) zijn optioneel (U en V zijn berekende aantallen): een waarschuwing bij het reserveren met verplicht vinkje.
  const hasNotice=text(raw(productsSheet,6,23))==='let_op';
  if (hasNotice && text(raw(productsSheet,6,24))!=='let_op_vinkje') errors.push('Producten!X6: kolomkop moet let_op_vinkje zijn.');
  const imageNames=new Set<string>();
  for (let row=7;row<=productsSheet.rowCount;row++) {
    const values=Array.from({length:hasNotice?24:20},(_,i)=>raw(productsSheet,row,i+1));
    // U en V (berekende aantallen) tellen niet mee voor 'lege rij'.
    if (values.every((value,i)=>i===20 || i===21 || value===null || value===undefined || value==='')) continue;
    const id=text(values[0]);
    if (!/^ix-[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) errors.push(`Producten!A${row}: ongeldige vaste product-ID.`);
    if (productIds.has(id)) errors.push(`Producten!A${row}: dubbele product-ID.`);
    productIds.add(id);
    const categoryId=text(values[16]);
    if (!categories.has(categoryId) || categories.get(categoryId)!==text(values[2]))
      errors.push(`Producten!C${row}/Q${row}: categorie komt niet overeen met Categorieën.`);
    const mode=text(values[17]).toLowerCase();
    if (!modes[mode]) errors.push(`Producten!R${row}: kies geen, verplicht of optioneel.`);
    const image=text(values[7]);
    if (image && (!/^[a-zA-Z0-9_.-]+\.(jpg|jpeg|png|webp)$/i.test(image) || image.includes('..')))
      errors.push(`Producten!H${row}: gebruik alleen een geldige bestandsnaam.`);
    if (image) imageNames.add(image);
    const approved=yes(values[15],`Producten!P${row}`,errors);
    const visible=yes(values[19],`Producten!T${row}`,errors);
    if (visible && (!approved || !image)) errors.push(`Producten!P${row}/H${row}: zichtbaar product moet goedgekeurd zijn en een afbeelding hebben.`);
    if (!text(values[1]) || !text(values[5])) errors.push(`Producten!B${row}/F${row}: naam en beschrijving zijn verplicht.`);
    const catalogStatus=text(values[13]);
    if (!catalogStatuses.has(catalogStatus)) errors.push(`Producten!N${row}: ongeldig cataloguslabel.`);
    const order=Number(values[14]);
    if (!Number.isInteger(order)) errors.push(`Producten!O${row}: sorteervolgorde moet een getal zijn.`);
    const notice=hasNotice?text(values[22]).slice(0,600):'';
    const noticeAck=hasNotice?text(values[23]).slice(0,300):'';
    if (noticeAck && !notice) errors.push(`Producten!W${row}: vul ook de let_op-tekst in als er een vinkje is.`);
    products.push({id,name:text(values[1]),category_id:categoryId,category_name:text(values[2]),
      featured:yes(values[3],`Producten!D${row}`,errors),one_liner:text(values[4]),description:text(values[5]),
      education:text(values[6]),image_name:image,image_url:'',youtube_url:text(values[8]),
      catalog_status:catalogStatus,sort_order:order,tablet_mode:modes[mode]||'none',
      inventory_checked:yes(values[18],`Producten!S${row}`,errors),catalog_visible:visible,
      content_approved:approved,reservation_email:text(values[10]),
      reservation_subject:text(values[11]),reservation_body:text(values[12]),
      notice,notice_ack:notice?(noticeAck||'Ik heb dit gelezen.'):''});
  }
  if (!productIds.has('ix-ipad')) errors.push('Producten: ix-ipad ontbreekt.');
  const units: Record<string,any>[]=[];
  const unitIds=new Map<string,string>();
  // Kolom G (apps_licenties) is optioneel: wat er op dit exemplaar staat, zichtbaar voor leners.
  const hasApps=text(raw(unitsSheet,6,7))==='apps_licenties';
  for (let row=7;row<=unitsSheet.rowCount;row++) {
    const values=Array.from({length:hasApps?7:6},(_,i)=>raw(unitsSheet,row,i+1));
    if (values.every(value=>value===null || value===undefined || value==='')) continue;
    const code=text(values[0]);const productId=text(values[1]);const status=text(values[3]);
    if (!code || code.toLowerCase().startsWith('demo-')) errors.push(`Exemplaren!A${row}: gebruik een echt blijvend exemplaarnummer.`);
    if (unitIds.has(code.toLowerCase())) errors.push(`Exemplaren!A${row}: dubbel exemplaarnummer.`);
    unitIds.set(code.toLowerCase(),productId);
    if (!productIds.has(productId)) errors.push(`Exemplaren!B${row}: onbekende product-ID.`);
    if (!statuses.has(status)) errors.push(`Exemplaren!D${row}: ongeldige status.`);
    const checkedOn=day(values[4],`Exemplaren!E${row}`,errors);
    if (status==='inzetbaar' && !checkedOn) errors.push(`Exemplaren!E${row}: controleerdatum is verplicht.`);
    units.push({code,product_id:productId,asset_number:text(values[2]),source_status:status,
      checked_on:checkedOn,note:text(values[5]),apps:hasApps?text(values[6]).slice(0,500):''});
  }
  const compatibility: Record<string,any>[]=[];
  const pairs=new Set<string>();
  for (let row=7;row<=tabletSheet.rowCount;row++) {
    const values=Array.from({length:7},(_,i)=>raw(tabletSheet,row,i+1));
    if (values.every(value=>value===null || value===undefined || value==='')) continue;
    const code=text(values[0]);const productId=text(values[1]);const pair=`${code}\u0000${productId}`;
    const tabletProduct=products.find(p=>p.id===unitIds.get(code.toLowerCase()));
    if (!tabletProduct || tabletProduct.category_id!=='tablets') errors.push(`Tabletgeschiktheid!A${row}: geen bekende iXperium-tablet.`);
    // Ook producten met tablet_regel 'geen' mogen hier staan (alleen informatief: welke tablets de app hebben).
    if (!products.find(p=>p.id===productId)) errors.push(`Tabletgeschiktheid!B${row}: onbekende product-ID.`);
    if (pairs.has(pair)) errors.push(`Tabletgeschiktheid!A${row}: combinatie staat dubbel.`);
    pairs.add(pair);
    const appOk=yes(values[2],`Tabletgeschiktheid!C${row}`,errors);
    const licenseOk=yes(values[3],`Tabletgeschiktheid!D${row}`,errors);
    const expiresOn=day(values[4],`Tabletgeschiktheid!E${row}`,errors);
    const checkedOn=day(values[5],`Tabletgeschiktheid!F${row}`,errors);
    if ((appOk||licenseOk) && !checkedOn) errors.push(`Tabletgeschiktheid!F${row}: controleerdatum is verplicht.`);
    compatibility.push({code,product_id:productId,app_ok:appOk,license_ok:licenseOk,
      expires_on:expiresOn,checked_on:checkedOn});
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return {products,units,compatibility,imageNames:[...imageNames]};
}
