import crypto from 'node:crypto';
import {sendSmtp, REPLY_TO} from './smtp.js';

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
// maxDays: 30 voor leners; beheer mag langer (null = geen eigen maximum, technisch hooguit 5 jaar).
export const STAFF_MAX_DAYS = 5 * 366;
export function period(start, end, {openingHours=false, maxDays=30, allowPast=false}={}) {
  const a = new Date(start), b = new Date(end), limit = maxDays || STAFF_MAX_DAYS;
  if (!/[zZ]|[+-]\d\d:\d\d$/.test(start || '') || !/[zZ]|[+-]\d\d:\d\d$/.test(end || '') ||
      !Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime()) ||
      (allowPast ? b.getTime() <= Date.now() : a.getTime() < Date.now() - 60000) || b <= a || b - a > limit * 86400000) fail(400, maxDays ? `Kies een geldige toekomstige periode van maximaal ${maxDays} dagen.` : (allowPast ? 'Kies een inlevermoment in de toekomst, na het ophaalmoment.' : 'Kies een geldig toekomstig ophaal- en inlevermoment.'));
  if (openingHours && (!withinOpeningHours(a) || !withinOpeningHours(b))) fail(400, OPENING_HOURS_TEXT);
  return {start:a.toISOString(), end:b.toISOString()};
}

// Openingstijden van de balie: maandag t/m vrijdag, 09:00 tot 17:00 uur (Nederlandse tijd).
// Plek waar de lener het materiaal ophaalt en inlevert. Standaard de Playground; de beheerder kan bij
// Klaargelegd de Algemene Receptie kiezen (bijv. op woensdag en vrijdag als de beheerder er niet is).
export const LOCATIONS = {
  playground: 'de iXperium Playground',
  receptie: 'de Algemene Receptie van de Academie Sport en Bewegen'
};
export const DEFAULT_LOCATION = 'playground';
export function locationKey(value) { return Object.hasOwn(LOCATIONS, value) ? value : DEFAULT_LOCATION; }
export function locationName(value) { return LOCATIONS[locationKey(value)]; }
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
// Sluitingsperiodes uit beheer (vakantie, studiedag). Een moment binnen een periode is dicht.
export async function closureList() {
  const since = new Date(Date.now() - 86400000).toISOString();
  return db('closures', {query:`select=id,starts_at,ends_at,reason,created_at&ends_at=gt.${since}&order=starts_at.asc&limit=200`});
}
export function closureAt(list, date) {
  const t = new Date(date).getTime();
  return list.find(c => t >= new Date(c.starts_at).getTime() && t < new Date(c.ends_at).getTime()) || null;
}
export async function assertNotClosed(start, end) {
  const list = await closureList();
  const hit = closureAt(list, start) || closureAt(list, end);
  if (hit) fail(400, `De balie is dan gesloten${hit.reason ? ` (${hit.reason})` : ''}. Kies een ander ophaal- of inlevermoment.`);
}
// Voorbereidingstijd voor leners (besluit Bart 17-12). Op beheerdagen (ma, di, do) tussen 9.00 en 16.00 uur
// aangevraagd: ophalen kan vanaf 1 uur later. Anders (na 16.00 uur, op wo/vr als de beheerder er niet is, of
// in het weekend): vanaf 10.00 uur op de eerstvolgende beheerdag, zodat de beheerder het kan klaarleggen.
// Sluitingsdagen slaan we over. Beheer-reserveringen hebben geen minimum. Zelfde regel staat in
// public/pickup-rule.js (website) en in de Smart Mirror-catalogus.
export const PICKUP_RULE = {staffDays:[1, 2, 4], sameDayUntil:16 * 60, leadMinutes:60, nextDayAt:10 * 60};
const WEEKDAY_INDEX = {Sun:0, Mon:1, Tue:2, Wed:3, Thu:4, Fri:5, Sat:6};
function dayPlus(dayKey, n) { const d = new Date(dayKey + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
// Tijdstip (minuten na middernacht, Nederlandse tijd) op een dag (JJJJ-MM-DD) als Date.
export function amsterdamMinute(dayKey, minutes) {
  const guess = Date.parse(dayKey + 'T00:00:00Z') + minutes * 60000;
  const name = new Intl.DateTimeFormat('en-US', {timeZone:'Europe/Amsterdam', timeZoneName:'shortOffset'}).formatToParts(new Date(guess)).find(x => x.type === 'timeZoneName').value;
  const m = name.match(/GMT([+-]\d+)(?::(\d+))?/), offset = m ? Number(m[1]) * 60 + Math.sign(Number(m[1])) * Number(m[2] || 0) : 0;
  return new Date(guess - offset * 60000);
}
export function earliestPickup(now = Date.now(), isClosed = () => false) {
  const {day, weekday, minutes} = amsterdamParts(now), r = PICKUP_RULE;
  if (r.staffDays.includes(WEEKDAY_INDEX[weekday]) && minutes < r.sameDayUntil) return amsterdamMinute(day, Math.max(minutes, 9 * 60) + r.leadMinutes);
  let d = day;
  for (let i = 0; i < 60; i++) {
    d = dayPlus(d, 1);
    const at = amsterdamMinute(d, r.nextDayAt);
    if (r.staffDays.includes(new Date(d + 'T12:00:00Z').getUTCDay()) && !isClosed(at)) return at;
  }
  return amsterdamMinute(dayPlus(day, 1), r.nextDayAt);
}
export async function assertPickupNotTooSoon(start, now = Date.now()) {
  const list = await closureList();
  const earliest = earliestPickup(now, at => !!closureAt(list, at));
  if (new Date(start).getTime() < earliest.getTime() - 60000) fail(400, `We hebben even tijd nodig om je materiaal klaar te leggen. Ophalen kan op zijn vroegst ${dutchDate(earliest)}.`);
}
export function isOverdue(row, now = Date.now()) { return row.status === 'issued' && new Date(row.return_at).getTime() < now; }
// Voor de lener pas 'te laat' vanaf 12.00 uur op de werkdag na de inleverdag, en minstens 24 uur na het
// inlevermoment. Op woensdag en vrijdag neemt de receptie in en verwerkt de beheerder dat pas de volgende
// werkdag; zo krijgt niemand onterecht een te-laatmail (vrijdag -> maandag na 12.00 uur).
export function borrowerOverdue(row, now = Date.now()) {
  if (row.status !== 'issued') return false;
  const due = new Date(row.return_at);
  if (now - due.getTime() < 24 * 3600000) return false;
  const d = new Date(due);
  do { d.setUTCDate(d.getUTCDate() + 1); } while (['Sat', 'Sun'].includes(amsterdamParts(d).weekday));
  const nu = amsterdamParts(now), next = amsterdamParts(d).day;
  return nu.day > next || (nu.day === next && nu.minutes >= 12 * 60);
}
export function staffAddress() { return process.env.STAFF_NOTIFY_EMAIL || process.env.GMAIL_USER || ''; }
// Meldingen gaan altijd naar het teamadres (@han.nl) en daarnaast naar STAFF_NOTIFY_EMAIL als dat anders is.
export function staffAddresses() {
  return [...new Set([REPLY_TO, process.env.STAFF_NOTIFY_EMAIL].map(a => String(a || '').trim().toLowerCase()).filter(Boolean))];
}
// Directe link naar één reservering in beheer; de werklijst scrolt ernaartoe en licht hem op.
export function staffRequestLink(req, code) { return `${origin(req)}/beheer#reservering=${encodeURIComponent(code)}`; }
export async function notifyStaff(subject, text, req, {link, replyTo} = {}) {
  const url = link || (req ? `${origin(req)}/beheer` : '');
  for (const to of staffAddresses()) {
    try { await sendEmail(to, subject, text, url, {replyTo, footer:false}); }
    catch (error) { console.error('Melding aan medewerkers mislukt:', subject); }
  }
}
// Samenvatting voor het team zodra een lener zelf een reservering bevestigt.
export function newReservationMail({code, name, email, purpose, items, pickup, ret, link}) {
  const subject = `Nieuwe reservering van ${name}: ${items.inline} (${code})`;
  const text = [`${name} heeft zelf een reservering geplaatst en bevestigd. Die staat nu bij Klaarleggen in de werklijst.`, '',
    `Reservering: ${code}`, `Lener: ${name} (${email})`, ...(purpose ? [`Opleiding/doel: ${purpose}`] : []), '',
    `Materiaal:${items.list.startsWith('\n') ? items.list : ' ' + items.list}`, '',
    `Ophalen: ${dutchDate(pickup)}`, `Inleveren: ${dutchDate(ret)}`, '',
    'Beantwoord je deze mail, dan gaat je antwoord rechtstreeks naar de lener.', '',
    'Direct naar deze reservering in de werklijst:'].join('\n');
  return {subject, text, link};
}
// Bevestiging aan de lener zodra die zelf het e-mailadres heeft bevestigd en het materiaal vastligt.
export function borrowerConfirmedMail({code, name, items, pickup, ret}) {
  const subject = `Reservering bevestigd: ${items.inline} (${code})`;
  const text = [`Hoi ${name},`, '',
    'Bedankt voor het bevestigen van je e-mailadres. Je reservering staat vast: het materiaal is beschikbaar en voor jou gereserveerd.', '',
    `Reservering: ${code}`, `Materiaal:${items.list.startsWith('\n') ? items.list : ' ' + items.list}`,
    `Ophalen: ${dutchDate(pickup)}`, `Inleveren: ${dutchDate(ret)}`, `Plek: ${locationName(DEFAULT_LOCATION)}`, '', OPENING_HOURS_TEXT, '',
    'We leggen je materiaal nu voor je klaar. Zodra het klaarligt, krijg je nog een mail. Ligt het op een andere plek klaar, bijvoorbeeld bij de Algemene Receptie van de Academie Sport en Bewegen? Dan staat dat in die mail. Neem bij het ophalen je HAN-pas mee.', '',
    'Via de persoonlijke link hieronder volg je je reservering of annuleer je hem.'].join('\n');
  return {subject, text};
}
// Winkelmandje: 1 tot 10 regels (elk product één keer), samen maximaal 20 stuks.
// Boekbaar = zichtbaar en goedgekeurd in de catalogus én minstens één inzetbaar exemplaar.
export const MAX_LINES = 10, MAX_UNITS = 20;
export function itemList(items) {
  if (!Array.isArray(items) || !items.length) fail(400, 'Kies minstens één product.');
  const merged = new Map();
  for (const item of items) {
    const quantity = Number(item?.quantity);
    if (!item || typeof item.product_id !== 'string' || !/^[a-z0-9-]{1,80}$/.test(item.product_id) ||
        !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_UNITS) fail(400, 'Kies een product en een geldig aantal.');
    // Optioneel: specifieke exemplaren (bijv. een bepaalde Quest-bril). Aantal volgt dan de keuze.
    let unit_codes = null;
    if (Array.isArray(item.units) && item.units.length) {
      unit_codes = [...new Set(item.units.map(String))];
      if (unit_codes.length > MAX_UNITS || unit_codes.some(c => !/^[a-z0-9-]{1,80}$/i.test(c))) fail(400, 'Ongeldige exemplaarkeuze.');
    }
    const prev = merged.get(item.product_id);
    if (prev) fail(400, 'Elk product mag maar één keer in je aanvraag staan. Pas het aantal aan.');
    merged.set(item.product_id, {product_id:item.product_id, quantity:unit_codes ? unit_codes.length : quantity,
      optional_tablet:!!(item.optional_tablet ?? item.tablet), ...(unit_codes ? {unit_codes} : {})});
  }
  const list = [...merged.values()];
  if (list.length > MAX_LINES) fail(400, `Je kunt maximaal ${MAX_LINES} verschillende producten in één aanvraag zetten.`);
  if (list.reduce((n, i) => n + i.quantity, 0) > MAX_UNITS) fail(400, `Je kunt maximaal ${MAX_UNITS} stuks in één aanvraag zetten.`);
  return list;
}
export async function bookableUnits(productId) {
  const filter = productId ? `&product_id=eq.${encodeURIComponent(productId)}` : '';
  return db('inventory_units', {query:`select=id,code,product_id,apps&source_status=eq.inzetbaar&temporarily_blocked=eq.false&order=code.asc${filter}`});
}
export async function busyUnitIds(start, end) {
  const query = new URLSearchParams({select:'unit_id',active:'eq.true',start_at:`lt.${end}`,end_at:`gt.${start}`});
  return new Set((await db('unit_allocations', {query:query.toString()})).map(row => row.unit_id));
}
export async function freeCount(start, end, productId) {
  const units = await bookableUnits(productId);
  if (!units.length) return 0;
  const occupied = await busyUnitIds(start, end);
  return units.filter(unit => !occupied.has(unit.id)).length;
}
// Tablets: exemplaren van producten in categorie 'tablets'. Per product bepaalt blad Tabletgeschiktheid
// welke tablets mogen (app/licentie ok, licentie niet verlopen); zonder regels elke inzetbare iPad.
export async function tabletInfo() {
  const [tabletProducts, rules] = await Promise.all([
    db('catalog_products', {query:'select=id,name&category_id=eq.tablets'}),
    db('tablet_suitability', {query:'select=unit_id,product_id,app_ok,license_ok,expires_on'})]);
  const ids = tabletProducts.map(p => p.id);
  const units = ids.length ? await db('inventory_units', {query:`select=id,product_id&source_status=eq.inzetbaar&temporarily_blocked=eq.false&product_id=in.(${ids.map(encodeURIComponent).join(',')})`}) : [];
  return {tabletProducts, rules, units};
}
// Welke tablet-exemplaren mogen mee met dit product (op de einddatum van de leenperiode)?
export function eligibleTablets(info, productId, endDay) {
  const own = info.rules.filter(r => r.product_id === productId);
  if (!own.length) return info.units.filter(u => u.product_id === 'ix-ipad');
  const ok = new Set(own.filter(r => r.app_ok && r.license_ok && (!r.expires_on || !endDay || r.expires_on >= endDay)).map(r => r.unit_id));
  return info.units.filter(u => ok.has(u.id));
}
// "iPad" of bijv. "Lenovo Tablet" als alle toegestane tablets van één ander tabletproduct zijn.
export function tabletLabel(info, productId) {
  const own = info.rules.filter(r => r.product_id === productId);
  if (!own.length) return 'iPad';
  const unitProduct = new Map(info.units.map(u => [u.id, u.product_id]));
  const kinds = new Set(own.map(r => unitProduct.get(r.unit_id)).filter(Boolean));
  if (kinds.size === 1 && !kinds.has('ix-ipad')) return (info.tabletProducts.find(p => kinds.has(p.id)) || {}).name || 'tablet';
  return kinds.has('ix-ipad') && kinds.size === 1 ? 'iPad' : 'tablet';
}
// "2× BlazePods + iPad" voor mails.
export function withTablet(name, quantity, tablet, label='iPad') { return `${quantity}× ${name}${tablet ? (quantity > 1 ? ` + ${quantity}× ${label}` : ` + ${label}`) : ''}`; }
export function needsTablet(mode, optionalTablet) { return mode === 'required' || (mode === 'optional' && !!optionalTablet); }
// Materiaal als tekst. Eén regel: "2× Meta Quest 3 (nr. 1, 2)". Meer regels: een opsomming met streepjes,
// tenzij inline gevraagd (bijv. voor een onderwerpregel).
export async function itemsText(requestId, inline = false) {
  const items = await db('loan_request_items', {query:`select=product_id,quantity,optional_tablet,unit_codes&request_id=eq.${requestId}&order=product_id.asc`});
  const ids = [...new Set(items.map(i => i.product_id))];
  const products = ids.length ? await db('catalog_products', {query:`select=id,name,tablet_mode&id=in.(${ids.map(encodeURIComponent).join(',')})`}) : [];
  const info = id => products.find(n => n.id === id) || {name:id};
  const tablets = items.some(i => needsTablet(info(i.product_id).tablet_mode, i.optional_tablet)) ? await tabletInfo() : null;
  const lines = items.map(i => withTablet(info(i.product_id).name, i.quantity, needsTablet(info(i.product_id).tablet_mode, i.optional_tablet), tablets ? tabletLabel(tablets, i.product_id) : 'iPad')
    + (!inline && i.unit_codes && i.unit_codes.length ? ` (${i.unit_codes.map(unitNumber).join(', ')})` : ''));
  if (!lines.length) return 'materiaal';
  return inline || lines.length === 1 ? lines.join(', ') : '\n' + lines.map(l => `- ${l}`).join('\n');
}
export function unitNumber(code) { const m = String(code).match(/(\d+)$/); return m ? `nr. ${Number(m[1])}` : code; }
export function amsterdamTime(day, hour=10) {
  const noon = new Date(`${day}T12:00:00Z`);
  const text = new Intl.DateTimeFormat('en-US', {timeZone:'Europe/Amsterdam', timeZoneName:'shortOffset'}).formatToParts(noon).find(x=>x.type==='timeZoneName').value;
  const match = text.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  const offset = `${match[1]}${match[2].padStart(2,'0')}:${match[3] || '00'}`;
  return new Date(`${day}T${String(hour).padStart(2,'0')}:00:00${offset}`).toISOString();
}
export function origin(req) { return process.env.APP_ORIGIN || `https://${process.env.VERCEL_URL || req.headers.host}`; }
export async function sendEmail(to, subject, text, link='', options={}) {
  const sender = process.env.GMAIL_USER, password = process.env.GMAIL_APP_PASSWORD;
  const rows = await db('loan_outbox', {method:'POST',query:'select=id',prefer:'return=representation',body:{recipient:to,subject,body:text,link,state:'pending'}});
  const id = rows[0].id;
  try {
    if (!sender || !password) fail(503, 'E-mail is nog niet ingericht.');
    await sendSmtp({to,subject,text:text + (link ? `\n\n${link}` : ''),...options});
    await db('loan_outbox', {method:'PATCH',query:`id=eq.${id}`,body:{state:'sent',sent_at:new Date().toISOString()}});
    return id;
  } catch (error) {
    console.error('Mail mislukt:', subject.slice(0, 60), '|', String(error?.message || error).slice(0, 200));
    await db('loan_outbox', {method:'PATCH',query:`id=eq.${id}`,body:{state:'failed'}});
    throw error;
  }
}
export function sessionCookie(token) { return `ixstaff=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800`; }
// Ingelogd account met rol: 'beheerder' mag alles, 'stagiair' alleen het overzicht en de werklijst.
export async function staffAccount(req) {
  const token = (req.headers.cookie || '').match(/(?:^|;\s*)ixstaff=([^;]+)/)?.[1];
  if (!token) fail(401, 'Log eerst in als medewerker.');
  const rows = await db('staff_sessions', {query:`select=email,expires_at&token_hash=eq.${hash(token)}&limit=1`});
  if (!rows.length || new Date(rows[0].expires_at) <= new Date()) fail(401, 'Log opnieuw in als medewerker.');
  const acc = await db('staff_allowed', {query:`select=email,role,name&email=eq.${encodeURIComponent(rows[0].email)}&limit=1`});
  if (!acc.length) fail(401, 'Log opnieuw in als medewerker.');
  return {email:acc[0].email, role:acc[0].role === 'stagiair' ? 'stagiair' : 'beheerder', name:acc[0].name || ''};
}
export async function requireStaff(req, adminOnly = false) {
  const account = await staffAccount(req);
  if (adminOnly && account.role !== 'beheerder') fail(403, 'Dit onderdeel is alleen voor beheerders.');
  return account.email;
}

// Niet beschikbaar: per regel uitzoeken welk product (of exemplaar) het probleem is, voor een duidelijke melding.
export async function unavailableText(items, start, end, {excludeRequestId=null}={}) {
  try {
    const ids = items.map(i => encodeURIComponent(i.product_id)).join(',');
    const products = await db('catalog_products', {query:`select=id,name,tablet_mode&id=in.(${ids})`});
    const q = new URLSearchParams({select:'unit_id', active:'eq.true', start_at:`lt.${end}`, end_at:`gt.${start}`});
    if (excludeRequestId) q.set('request_id', `neq.${excludeRequestId}`);
    const busy = new Set((await db('unit_allocations', {query:q.toString()})).map(r => r.unit_id));
    const pick = list => rpc('pick_loan_units', {p_items:list, p_start:start, p_end:end}).then(r => Array.isArray(r)).catch(() => false);
    const problems = [];
    for (const item of items) {
      if (!excludeRequestId && await pick([item])) continue;
      const p = products.find(x => x.id === item.product_id) || {name:item.product_id};
      const units = await bookableUnits(item.product_id);
      const free = units.filter(u => !busy.has(u.id));
      if (item.unit_codes && item.unit_codes.length) {
        const taken = item.unit_codes.filter(c => !free.some(u => u.code === c));
        if (taken.length) { problems.push(`${p.name}: ${taken.map(unitNumber).join(', ')} ${taken.length === 1 ? 'is' : 'zijn'} bezet`); continue; }
      } else if (free.length < item.quantity) {
        problems.push(`${p.name}: ${free.length} van ${units.length} vrij, ${item.quantity} nodig`); continue;
      }
      if (excludeRequestId) continue;
      if (p.tablet_mode === 'required') problems.push(`${p.name}: geen geschikte tablet vrij`);
      else if (item.optional_tablet) problems.push(`${p.name}: geen iPad vrij${await pick([{...item, optional_tablet:false}]) ? ' (zonder iPad wel vrij)' : ''}`);
      else problems.push(`${p.name}: niet vrij`);
    }
    if (!problems.length) return items.length > 1 ? 'Elk product is los wel vrij, maar samen niet: er zijn te weinig iPads vrij voor alles tegelijk.' : '';
    return 'Niet beschikbaar in deze periode: ' + problems.join('; ') + '.';
  } catch (error) { return ''; }
}

// Herinnering aan het team, 5 minuten na het ophaal- of inlevermoment (zie migratie beheer_herinneringen).
// soort 'meegeven': nog niet op Meegeven geklikt. soort 'innemen': nog niet op Innemen geklikt.
export function staffReminderMail(r, soort, items, link) {
  const workshop = r.kind === 'workshop';
  const who = workshop ? `Workshop: ${r.borrower_name}${r.workshop_place ? ` (${r.workshop_place})` : ''}` : `Lener: ${r.borrower_name} (${r.borrower_email})`;
  const contact = workshop ? (r.contact_email ? `${r.contact_name || r.contact_email} (${r.contact_email})` : '') : r.borrower_email;
  const receptie = r.location === 'receptie';
  const meegeven = soort === 'meegeven';
  const subject = meegeven
    ? `Meegeven? ${r.borrower_name}: ${items.inline} (${r.code})`
    : `Innemen? ${r.borrower_name}: ${items.inline} (${r.code})`;
  const intro = meegeven
    ? [`Het ophaalmoment van deze ${workshop ? 'workshop' : 'reservering'} was ${dutchDate(r.pickup_at)}, maar hij staat nog niet op Meegegeven.`, '',
       `Is het materiaal opgehaald? Klik dan in de werklijst op Meegeven.${receptie ? ' Gaat de uitgifte vandaag via de Algemene Receptie? Verwerk het dan zodra je er weer bent.' : ''}`,
       ...(!r.prepared_at ? ['', 'Let op: deze reservering staat ook nog niet op Klaargelegd.'] : []),
       '', `Niet opgehaald? Neem dan contact op met ${workshop ? 'de collega van de workshop' : 'de lener'}${contact ? ` (beantwoord deze mail, dan gaat je antwoord naar ${contact})` : ''} of annuleer de reservering in de werklijst.`]
    : [`De inlevertijd van deze ${workshop ? 'workshop' : 'reservering'} was ${dutchDate(r.return_at)}, maar hij staat nog niet op Ingeleverd.`, '',
       `Is alles terug? Klik dan in de werklijst op Innemen.${receptie ? ' Is het bij de Algemene Receptie ingeleverd? Verwerk het dan zodra je er weer bent.' : ''}`, '',
       `Nog niet terug? Herinner ${workshop ? 'de collega van de workshop' : 'de lener'} dan zelf${contact ? `: beantwoord deze mail, dan gaat je antwoord naar ${contact}` : ''}.`,
       workshop ? 'Bij workshops gaat er geen automatische te-laatmail uit.'
                : 'De lener krijgt daarnaast automatisch een te-laatmail vanaf 12.00 uur op de werkdag na de inleverdag, en daarna elke werkdag opnieuw tot het is ingeleverd.'];
  const text = [...intro, '',
    `Reservering: ${r.code}`, who, `Materiaal:${items.list.startsWith('\n') ? items.list : ' ' + items.list}`,
    `Ophalen: ${dutchDate(r.pickup_at)}`, `Inleveren: ${dutchDate(r.return_at)}`, `Plek: ${locationName(r.location)}`, '',
    'Direct naar deze reservering in de werklijst:'].join('\n');
  return {subject, text, link, replyTo: workshop ? (r.contact_email || undefined) : r.borrower_email};
}
