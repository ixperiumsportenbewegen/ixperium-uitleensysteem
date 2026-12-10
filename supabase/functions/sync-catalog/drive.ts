type ServiceAccount = { client_email: string; private_key: string; token_uri: string };

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const value of bytes) binary += String.fromCharCode(value);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function pemBytes(pem: string): Uint8Array {
  const content = pem.replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  const binary = atob(content);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

export async function driveToken(rawAccount: string, write = false): Promise<string> {
  const account = JSON.parse(rawAccount) as ServiceAccount;
  if (!account.client_email || !account.private_key || !account.token_uri) throw new Error('Google-identiteit is niet volledig ingesteld.');
  const encoder = new TextEncoder();
  const issued = Math.floor(Date.now() / 1000);
  const header = base64url(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const payload = base64url(encoder.encode(JSON.stringify({
    iss: account.client_email,
    scope: write ? 'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/spreadsheets'
      : 'https://www.googleapis.com/auth/drive.readonly',
    aud: account.token_uri, iat: issued, exp: issued + 3600,
  })));
  const privateKey = await crypto.subtle.importKey('pkcs8', pemBytes(account.private_key).buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const signed = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey,
    encoder.encode(`${header}.${payload}`)));
  const assertion = `${header}.${payload}.${base64url(signed)}`;
  const response = await fetch(account.token_uri, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  if (!response.ok) throw new Error(`Google-aanmelding mislukt (${response.status}).`);
  const data = await response.json();
  return data.access_token;
}

export type DriveFile = { id: string; name: string; mimeType: string; md5Checksum?: string; modifiedTime?: string; size?: string; parents?: string[]; version?: string };
export const GOOGLE_SHEET = 'application/vnd.google-apps.spreadsheet';
export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// .xlsm: zelfde opbouw als .xlsx; we lezen alleen celwaarden, macro's worden nooit uitgevoerd.
export const XLSM = 'application/vnd.ms-excel.sheet.macroEnabled.12';

export async function driveJson(path: string, token: string): Promise<any> {
  const response = await fetch(`https://www.googleapis.com/drive/v3/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`Google Drive lezen mislukt (${response.status}).`);
  return response.json();
}

export async function fileMetadata(fileId: string, token: string): Promise<DriveFile> {
  return driveJson(`files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,md5Checksum,modifiedTime,size,parents,version&supportsAllDrives=true`, token);
}

export async function fileBytes(fileId: string, token: string): Promise<Uint8Array> {
  const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`Google Drive-bestand downloaden mislukt (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

export async function imageFiles(folderId: string, token: string): Promise<Map<string, DriveFile>> {
  const files = new Map<string, DriveFile>();
  let next = '';
  do {
    if (!/^[A-Za-z0-9_-]+$/.test(folderId)) throw new Error('Ongeldige Google Drive-map-ID.');
    const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
    const page = await driveJson(`files?q=${q}&fields=nextPageToken,files(id,name,mimeType,md5Checksum,size)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${next ? `&pageToken=${encodeURIComponent(next)}` : ''}`, token);
    for (const file of page.files || []) {
      if (files.has(file.name)) throw new Error(`Dubbele afbeelding in Google Drive: ${file.name}`);
      files.set(file.name, file);
    }
    next = page.nextPageToken || '';
  } while (next);
  return files;
}

// Een Google Spreadsheet heeft geen bestandsinhoud in Drive; laat Google er een .xlsx van maken.
export async function exportXlsx(fileId: string, token: string): Promise<Uint8Array> {
  const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(XLSX)}&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`Google Spreadsheet exporteren mislukt (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

// Vaste vingerafdruk van de huidige versie: md5 voor een .xlsx, versienummer voor een Google Spreadsheet.
export function sourceHash(file: DriveFile): string {
  if (file.mimeType === GOOGLE_SHEET) {
    if (!file.version) throw new Error('Google Spreadsheet zonder versienummer.');
    return `gsheet-${file.id}-v${file.version}`;
  }
  const mime = (file.mimeType || '').toLowerCase();
  if ((mime === XLSX || mime === XLSM.toLowerCase()) && file.md5Checksum) return file.md5Checksum;
  throw new Error(`De bron moet een Google Spreadsheet, .xlsx of .xlsm zijn (nu: ${file.mimeType}).`);
}
