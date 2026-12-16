// Schrijft voorraadwijzigingen terug naar het blad Exemplaren van de Google Spreadsheet.
// Kolommen A-F vanaf rij 7: exemplaar_id, product_id, asset_of_serienummer, status, gecontroleerd_op, opmerking.
const SHEET = 'Exemplaren';
const FIRST_ROW = 7;

export type UnitOp = { type: 'update' | 'add' | 'delete'; code: string; product_id?: string; status?: string;
  asset_number?: string; checked_on?: string | null; note?: string };

async function sheets(path: string, token: string, method = 'GET', body?: unknown): Promise<any> {
  const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 403) throw new Error('Het systeem mag de spreadsheet niet bewerken. Deel de bronmap met het serviceaccount als Bewerker.');
  if (!response.ok) throw new Error(`Google Spreadsheet bijwerken mislukt (${response.status}).`);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

const range = (row: number, from = 'A', to = 'F') => encodeURIComponent(`'${SHEET}'!${from}${row}:${to}${row}`);

export async function writeUnit(fileId: string, token: string, op: UnitOp, result: Record<string, any>): Promise<void> {
  const id = encodeURIComponent(fileId);
  const data = await sheets(`${id}/values/${encodeURIComponent(`'${SHEET}'!A${FIRST_ROW}:F`)}?valueRenderOption=FORMATTED_VALUE`, token);
  const rows: string[][] = data?.values || [];
  const index = rows.findIndex(r => String(r[0] || '').trim().toLowerCase() === op.code.trim().toLowerCase());
  if (op.type === 'add') {
    if (index >= 0) throw new Error(`Exemplaarnummer ${op.code} staat al in de spreadsheet.`);
    let empty = rows.findIndex(r => r.every(v => String(v || '').trim() === ''));
    if (empty < 0) empty = rows.length;
    await sheets(`${id}/values/${range(FIRST_ROW + empty)}?valueInputOption=USER_ENTERED`, token, 'PUT', {
      values: [[op.code.trim(), op.product_id, op.asset_number || '', result.status, result.checked_on || '', op.note || '']],
    });
    return;
  }
  if (index < 0) throw new Error(`Exemplaar ${op.code} staat niet in de spreadsheet.`);
  const row = FIRST_ROW + index;
  if (op.type === 'delete') {
    await sheets(`${id}/values/${range(row, 'A', 'G')}:clear`, token, 'POST', {}); // ook kolom G (apps)
    return;
  }
  const current = rows[index];
  await sheets(`${id}/values/${range(row, 'C', 'F')}?valueInputOption=USER_ENTERED`, token, 'PUT', {
    values: [[
      op.asset_number !== undefined ? op.asset_number : (current[2] || ''),
      result.status,
      result.checked_on || '',
      op.note !== undefined ? op.note : (current[5] || ''),
    ]],
  });
}

// Zet exemplaren die wel in het systeem maar niet in de spreadsheet staan terug, met status afgevoerd.
export async function restoreMissing(fileId: string, token: string, units: Record<string, any>[]): Promise<string[]> {
  const id = encodeURIComponent(fileId);
  const data = await sheets(`${id}/values/${encodeURIComponent(`'${SHEET}'!A${FIRST_ROW}:F`)}?valueRenderOption=FORMATTED_VALUE`, token);
  const rows: string[][] = data?.values || [];
  const present = new Set(rows.map(r => String(r[0] || '').trim().toLowerCase()).filter(Boolean));
  const missing = units.filter(u => !present.has(String(u.code).trim().toLowerCase()));
  if (!missing.length) return [];
  const start = FIRST_ROW + rows.length;
  const target = encodeURIComponent(`'${SHEET}'!A${start}:F${start + missing.length - 1}`);
  await sheets(`${id}/values/${target}?valueInputOption=USER_ENTERED`, token, 'PUT', {
    values: missing.map(u => [u.code, u.product_id, u.asset_number || '', 'afgevoerd', u.checked_on || '', u.note || '']),
  });
  return missing.map(u => u.code);
}

// Beheeracties op verzoek (alleen met het sync-geheim): losse cellen lezen of schrijven.
const CELL = /^'?(Producten|Exemplaren|Categorieën|Tabletgeschiktheid)'?!([A-Z]{1,2}\d{1,4})(:[A-Z]{1,2}\d{1,4})?$/;
function checkRange(value: string): string {
  const m = String(value || '').match(CELL);
  if (!m) throw new Error(`Ongeldig bereik: ${value}`);
  return `'${m[1]}'!${m[2]}${m[3] || ''}`;
}
export async function readCells(fileId: string, token: string, ranges: string[]): Promise<Record<string, unknown>> {
  const id = encodeURIComponent(fileId);
  const out: Record<string, unknown> = {};
  for (const r of ranges.slice(0, 20)) {
    const data = await sheets(`${id}/values/${encodeURIComponent(checkRange(r))}?valueRenderOption=FORMATTED_VALUE`, token);
    out[r] = data?.values || [];
  }
  return out;
}
export async function writeCells(fileId: string, token: string,
  cells: { range: string; value?: string; values?: unknown[][] }[]): Promise<number> {
  const id = encodeURIComponent(fileId);
  // Een cel met value, of een blok met values (rijen x kolommen); samen maximaal 500 cellen.
  const data = cells.slice(0, 20).map(c => ({ range: checkRange(c.range),
    values: Array.isArray(c.values) ? c.values.map(row => (Array.isArray(row) ? row : [row]).map(v => String(v ?? '')))
      : [[String(c.value ?? '')]] }));
  const count = data.reduce((n, d) => n + d.values.reduce((m, row) => m + row.length, 0), 0);
  if (count > 500) throw new Error('Te veel cellen in één keer (max 500).');
  await sheets(`${id}/values:batchUpdate`, token, 'POST', { valueInputOption: 'USER_ENTERED', data });
  return count;
}

// ---- Nieuw product vanuit beheer (Voorraad > + Product toevoegen) ----
// Blad Producten: kolommen A-T vanaf rij 7, U en V zijn berekende aantallen, W en X de Let op-tekst.
export type NewProduct = { id: string; name: string; category_id: string; description: string; one_liner?: string;
  education?: string; youtube_url?: string; tablet_rule?: string; featured?: boolean; visible?: boolean;
  notice?: string; notice_ack?: string; image_name: string };

export async function readCategories(fileId: string, token: string): Promise<{ id: string; name: string }[]> {
  const data = await sheets(`${encodeURIComponent(fileId)}/values/${encodeURIComponent(`'Categorieën'!A${FIRST_ROW}:C`)}?valueRenderOption=FORMATTED_VALUE`, token);
  const rows: string[][] = data?.values || [];
  return rows.map(r => ({ id: String(r[0] || '').trim(), name: String(r[1] || '').trim(), order: Number(r[2]) || 0 }))
    .filter(c => c.id && c.name).sort((a, b) => a.order - b.order).map(({ id, name }) => ({ id, name }));
}

export async function addProduct(fileId: string, token: string, p: NewProduct): Promise<{ row: number; sort_order: number }> {
  const id = encodeURIComponent(fileId);
  if (!/^ix-[a-z0-9]+(-[a-z0-9]+)*$/.test(p.id)) throw new Error('Ongeldige product-ID.');
  if (!/^[a-zA-Z0-9_.-]+\.(jpg|jpeg|png|webp)$/i.test(p.image_name) || p.image_name.includes('..')) throw new Error('Ongeldige bestandsnaam voor de foto.');
  const rule = String(p.tablet_rule || 'geen');
  if (!['geen', 'optioneel', 'verplicht'].includes(rule)) throw new Error('Kies bij tablet: geen, optioneel of verplicht.');
  const category = (await readCategories(fileId, token)).find(c => c.id === p.category_id);
  if (!category) throw new Error('Deze categorie staat niet (meer) in de spreadsheet.');
  const data = await sheets(`${id}/values/${encodeURIComponent(`'Producten'!A${FIRST_ROW}:T`)}?valueRenderOption=UNFORMATTED_VALUE`, token);
  const rows: unknown[][] = data?.values || [];
  if (rows.some(r => String(r[0] ?? '').trim().toLowerCase() === p.id)) throw new Error(`Product-ID ${p.id} staat al in de spreadsheet.`);
  const maxOrder = rows.reduce((m: number, r) => Math.max(m, Number.isFinite(Number(r[14])) && String(r[14] ?? '') !== '' ? Number(r[14]) : 0), 0);
  const order = Math.floor(maxOrder / 10) * 10 + 10;
  let empty = rows.findIndex(r => r.every(v => String(v ?? '').trim() === ''));
  if (empty < 0) empty = rows.length;
  const row = FIRST_ROW + empty;
  const yn = (v?: boolean) => (v ? 'ja' : 'nee');
  const main = [p.id, p.name, category.name, yn(p.featured), p.one_liner || '', p.description, p.education || '',
    p.image_name, p.youtube_url || '', 'ja', 'ixperium.sportenbewegen@han.nl', `Uitleenaanvraag: ${p.name}`,
    'Naam, studentnummer en gewenste data', 'beschikbaar', order, 'ja', category.id, rule, 'nee', yn(p.visible)];
  const notice = String(p.notice || '').trim();
  // RAW: tekst komt letterlijk in de cel (een = aan het begin wordt geen formule).
  await sheets(`${id}/values:batchUpdate`, token, 'POST', { valueInputOption: 'RAW', data: [
    { range: `'Producten'!A${row}:T${row}`, values: [main] },
    { range: `'Producten'!W${row}:X${row}`, values: [[notice, notice ? String(p.notice_ack || '').trim() : '']] },
  ] });
  // Berekende aantallen (U en V) van de rij erboven doortrekken, als die formules heeft.
  try {
    if (row > FIRST_ROW) {
      const f = await sheets(`${id}/values/${encodeURIComponent(`'Producten'!U${row - 1}:V${row}`)}?valueRenderOption=FORMULA`, token);
      const [above = [], mine = []] = (f?.values || []) as string[][];
      const hasFormula = above.some(v => String(v || '').startsWith('='));
      if (hasFormula && mine.every(v => String(v || '') === '')) {
        const meta = await sheets(`${id}?fields=sheets.properties(sheetId,title)`, token);
        const sheet = (meta?.sheets || []).find((s: any) => s.properties?.title === 'Producten');
        if (sheet) await sheets(`${id}:batchUpdate`, token, 'POST', { requests: [{ copyPaste: {
          source: { sheetId: sheet.properties.sheetId, startRowIndex: row - 2, endRowIndex: row - 1, startColumnIndex: 20, endColumnIndex: 22 },
          destination: { sheetId: sheet.properties.sheetId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 20, endColumnIndex: 22 },
          pasteType: 'PASTE_FORMULA' } }] });
      }
    }
  } catch (error) { console.error('Aantallen-formules niet doorgetrokken:', error); }
  return { row, sort_order: order };
}
