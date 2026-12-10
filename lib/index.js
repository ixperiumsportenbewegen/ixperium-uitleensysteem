import crypto from 'node:crypto';
import {sendSmtp} from './smtp.js';

export const QUEST = 'ix-meta-quest-3';
const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

export function fail(status, message) { const error = new Error(message); error.status = status; throw error; }
export function randomToken() { return crypto.randomBytes(32).toString('base64url'); }
export function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
export function codeHash(email, code) {
  if (!process.env.SESSION_SECRET) fail(503, 'Beheer is nog niet ingericht.');
  return crypto.createHmac('sha256', process.env.SESSION_SECRET).update(email + ':' + code).digest('hex');
}
export function json(res, status, value) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(value);
}
export function handle(fn, {requiresDb=true}={}) {
  return async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'POST') fail(405, 'Methode niet toegestaan.');
      if (req.method === 'POST' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) fail(403, 'Ongeldige herkomst.');
      if (requiresDb && (!base || !key)) fail(503, 'De online proef is nog niet verbonden met de database.');
      await fn(req, res);
    } catch (error) {
      console.error('API:', error?.message || error);
      json(res, error.status || 500, { error: error.status ? error.message : 'Er ging iets mis. Probeer het opnieuw.' });
    }
  };
}
export async function db(table, { method='GET', query='', body, prefer }={}) {
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (!key.startsWith('sb_secret_')) headers.Authorization = `Bearer ${key}`;
  if (prefer) headers.Prefer = prefer;
  const result = await fetch(`${base}/rest/v1/${table}${query ? '?' + query : ''}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store'
  });
  const raw = await result.text();
  const data = raw ? JSON.parse(raw) : null;
  if (!result.ok) { console.error('Database:', table, result.status, data?.message || ''); fail(result.status >= 500 ? 502 : 400, 'Databasebewerking is niet gelukt.'); }
  return data;
}
export async function rpc(name, body) { return db(`rpc/${name}`, { method:'POST', body }); }
export function body(req) { return typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}); }
export function period(start, end, {openingHours=false}={}) {
  const a = new Date(start), b = new Date(end);
  if (!/[zZ]|[+-]\d\d:\d\d$/.test(start || '') || !/[zZ]|[+-]\d\d:\d\d$/.test(end || '') ||
      !Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime()) ||
      a.getTime() < Date.now() - 60000 || b <= a || b - a > 30 * 86400000) fail(400, 'Kies een geldige toekomstige periode van maximaal 30 dagen.');
  if (openingHours && (!withinOpeningHours(a) || !withinOpeningHours(b))) fail(400, OPENING_HOURS_TEXT);
  return {start:a.toISOString(), end:b.toISOString()};
}

// Openingstijden van de balie: maandag t/m vrijdag, 09:00 tot 17:00 uur (Nederlandse tijd).
export const OPENING_HOURS_TEXT = 'Ophalen en inleveren kan op werkdagen (ma t/m vr) tussen 9.00 en 17.00 uur.';
export function amsterdamParts(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {timeZone:'Europe/Amsterdam', weekday:'short', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23'})
    .formatToParts(new Date(date)).map(p => [p.type, p.value]));
  return {day:`${parts.year}-${parts.month}-${parts.day}`, weekday:parts.weekday, minutes:Number(parts.hour) * 60 + Number(parts.minute)};
}
export function withinOpeningHours(date) {
  const {weekday, minutes} = amsterdamParts(date);
  return !['Sat', 'Sun'].includes(weekday) && minutes >= 9 * 60 && minutes <= 17 * 60;
}
export function dutchDate(date) {
  return new Intl.DateTimeFormat('nl-NL', {timeZone:'Europe/Amsterdam', weekday:'long', day:'numeric', month:'long', hour:'2-digit', minute:'2-digit'}).format(new Date(date));
}
export function isOverdue(row, now = Date.now()) { return row.status === 'issued' && new Date(row.return_at).getTime() < now; }
export function staffAddress() { return process.env.STAFF_NOTIFY_EMAIL || process.env.GMAIL_USER || ''; }
export async function notifyStaff(subject, text, req) {
  const to = staffAddress();
  if (!to) return;
  try { await sendEmail(to, subject, text, req ? `${origin(req)}/beheer` : ''); }
  catch (error) { console.error('Melding aan medewerkers mislukt:', subject); }
}
export function itemList(items) {
  if (!Array.isArray(items) || items.length !== 1 || items[0]?.product_id !== QUEST ||
      !Number.isInteger(Number(items[0].quantity)) || Number(items[0].quantity) < 1 || Number(items[0].quantity) > 7) {
    fail(400, 'Deze online proef ondersteunt alleen Meta Quest 3.');
  }
  return [{product_id:QUEST, quantity:Number(items[0].quantity), optional_tablet:false}];
}
export async function freeCount(start, end) {
  const units = await db('inventory_units', {query:`select=id&product_id=eq.${QUEST}&source_status=eq.inzetbaar&temporarily_blocked=eq.false`});
  if (!units.length) return 0;
  const query = new URLSearchParams({select:'unit_id',active:'eq.true',start_at:`lt.${end}`,end_at:`gt.${start}`});
  const allocations = await db('unit_allocations', {query:query.toString()});
  const occupied = new Set(allocations.map(row => row.unit_id));
  return units.filter(unit => !occupied.has(unit.id)).length;
}
export function amsterdamTime(day, hour=10) {
  const noon = new Date(`${day}T12:00:00Z`);
  const text = new Intl.DateTimeFormat('en-US', {timeZone:'Europe/Amsterdam', timeZoneName:'shortOffset'}).formatToParts(noon).find(x=>x.type==='timeZoneName').value;
  const match = text.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  const offset = `${match[1]}${match[2].padStart(2,'0')}:${match[3] || '00'}`;
  return new Date(`${day}T${String(hour).padStart(2,'0')}:00:00${offset}`).toISOString();
}
export function origin(req) { return process.env.APP_ORIGIN || `https://${process.env.VERCEL_URL || req.headers.host}`; }
export async function sendEmail(to, subject, text, link='') {
  const sender = process.env.GMAIL_USER, password = process.env.GMAIL_APP_PASSWORD;
  const rows = await db('loan_outbox', {method:'POST',query:'select=id',prefer:'return=representation',body:{recipient:to,subject,body:text,link,state:'pending'}});
  const id = rows[0].id;
  try {
    if (!sender || !password) fail(503, 'E-mail is nog niet ingericht.');
    await sendSmtp({to,subject,text:text + (link ? `\n\n${link}` : '')});
    await db('loan_outbox', {method:'PATCH',query:`id=eq.${id}`,body:{state:'sent',sent_at:new Date().toISOString()}});
    return id;
  } catch (error) {
    await db('loan_outbox', {method:'PATCH',query:`id=eq.${id}`,body:{state:'failed'}});
    throw error;
  }
}
export function sessionCookie(token) { return `ixstaff=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800`; }
export async function requireStaff(req) {
  const token = (req.headers.cookie || '').match(/(?:^|;\s*)ixstaff=([^;]+)/)?.[1];
  if (!token) fail(401, 'Log eerst in als medewerker.');
  const rows = await db('staff_sessions', {query:`select=email,expires_at&token_hash=eq.${hash(token)}&limit=1`});
  if (!rows.length || new Date(rows[0].expires_at) <= new Date()) fail(401, 'Log opnieuw in als medewerker.');
  return rows[0].email;
}
